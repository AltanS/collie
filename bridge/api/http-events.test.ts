import { describe, expect, test } from "bun:test";

import { EventBus, type PublishInput } from "../events/bus.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonObject, asJsonString } from "../../web/src/lib/json.ts";
import { answerEvents, END_CHECK_MS, HTTP_WAITS_PER_TOKEN, HttpWaitLedger } from "./http-events.ts";
import { buildTable } from "./operations.ts";
import { wireEvent } from "./event-wire.ts";

// THE EVENTS ROUTE'S OWN LOGIC (M109 spec 02): the query, the wait slots, the end of a wait, and the one
// guard that matters most, that no event ever carries text. The route on a real server is
// http-events-server.test.ts.

const SESSION = "ses_abcdefgh";

function rig() {
  const bus = new EventBus({ machine: () => "machine-1", bootId: "bootone" });
  const row = buildTable({ version: () => "1.0.0", bus }).get("events");
  if (row === undefined) throw new Error("the table has no events row");
  const ledger = new HttpWaitLedger();
  return { bus, row, ledger };
}

const ask = (query: string, over: { signal?: AbortSignal; stillValid?: () => boolean; key?: string } = {}) => ({
  url: new URL(`http://x/api/events${query}`),
  signal: over.signal ?? new AbortController().signal,
  key: over.key ?? "token:aaaaaaaa",
  stillValid: over.stillValid ?? (() => true),
});

// ── No text in an event ───────────────────────────────────────────────────────────────────────────
// The allowlist is the whole of what an event may say. A later event type, or a later field, that is not
// listed here fails this test first: it must be added here on purpose, after someone decided it holds no
// screen text, no message text and no path.

const isText = (value: JsonValue | undefined): boolean => asJsonString(value) !== undefined;

/** The top-level fields of an event on the wire, each with the test its value must pass. */
const EVENT_FIELDS = new Map<string, (value: JsonValue | undefined) => boolean>([
  ["v", (value) => value === 1],
  ["id", isText],
  ["cursor", isText],
  ["ts", isText],
  ["type", isText],
  ["machine", isText],
  ["session", (value) => value === null || isText(value)],
  ["data", (value) => asJsonObject(value) !== undefined],
]);

/** The fields of `data` for each event type, each with the words it may hold. A state word is from a closed set. */
const DATA_FIELDS = new Map<string, ReadonlyMap<string, readonly string[]>>([
  ["session.status", new Map([["state", ["idle", "working", "blocked", "done", "unknown"]]])],
  ["turn.end", new Map()],
  ["ask.open", new Map()],
  ["gap", new Map([["reason", ["evicted"]]])],
  ["reset", new Map([["reason", ["other-boot", "unreadable"]]])],
]);

/** Every way one wire event leaves the allowlist; empty when it is inside it. */
function allowlistProblems(event: JsonValue): string[] {
  const object = asJsonObject(event);
  if (object === undefined) return ["the event is not an object"];
  const problems: string[] = [];
  for (const [field, value] of Object.entries(object)) {
    const accepts = EVENT_FIELDS.get(field);
    if (accepts === undefined) problems.push(`field ${field} is not on the allowlist`);
    else if (!accepts(value)) problems.push(`field ${field} holds a value of the wrong kind`);
  }
  const type = asJsonString(object.type) ?? "";
  const allowed = DATA_FIELDS.get(type);
  if (allowed === undefined) return [...problems, `event type ${type} is not on the allowlist`];
  const data = asJsonObject(object.data) ?? {};
  for (const [field, value] of Object.entries(data)) {
    const words = allowed.get(field);
    const word = asJsonString(value);
    if (words === undefined) problems.push(`${type}: data.${field} is not on the allowlist`);
    else if (word === undefined || !words.includes(word)) problems.push(`${type}: data.${field} holds a word outside its set`);
  }
  return problems;
}

describe("events hold no text", () => {
  test("an event with a field outside the allowlist fails the test", () => {
    const { bus } = rig();
    // The bus's own events, of every type and marker, are inside the allowlist.
    const inputs: PublishInput[] = [
      { type: "session.status", session: SESSION, data: { state: "blocked" } },
      { type: "turn.end", session: SESSION },
      { type: "ask.open", session: SESSION },
    ];
    for (const input of inputs) bus.publish(input);
    const live = bus.since("bootone.0").events.map(wireEvent);
    // A `gap` needs a cursor older than the buffer: a bus that keeps one event, after three.
    const small = new EventBus({ machine: () => "machine-1", bootId: "bootone", maxCount: 1 });
    for (const input of inputs) small.publish(input);
    const markers = [small.since("bootone.0").events[0]!, bus.since("nothing").events[0]!].map(wireEvent);
    const seen: string[] = [...new Set([...live, ...markers].map((e) => e.type))].toSorted();
    expect(seen).toEqual([...DATA_FIELDS.keys()].toSorted());
    for (const event of [...live, ...markers]) expect({ type: event.type, problems: allowlistProblems(event) }).toEqual({ type: event.type, problems: [] });

    // The negative controls: a field, a data field, a word and a type outside the lists are each a problem.
    const base: JsonObject = { ...live[0] };
    expect(allowlistProblems({ ...base, title: "a terminal title" })).toEqual(["field title is not on the allowlist"]);
    expect(allowlistProblems({ ...base, data: { state: "blocked", text: "Shall I delete it?" } })).toEqual(["session.status: data.text is not on the allowlist"]);
    expect(allowlistProblems({ ...base, data: { state: "Shall I delete it?" } })).toEqual(["session.status: data.state holds a word outside its set"]);
    expect(allowlistProblems({ ...base, type: "message.text" })).toEqual(["event type message.text is not on the allowlist"]);
  });
});

describe("the wait slots", () => {
  test("four slots per token, a release gives one back once, and tokens count apart", () => {
    const ledger = new HttpWaitLedger();
    const releases = Array.from({ length: HTTP_WAITS_PER_TOKEN }, () => ledger.claim("a"));
    expect(releases.every((r) => r !== null)).toBe(true);
    expect(ledger.claim("a")).toBeNull();
    expect(ledger.claim("b")).not.toBeNull();
    releases[0]?.();
    releases[0]?.();
    expect(ledger.held("a")).toBe(HTTP_WAITS_PER_TOKEN - 1);
    expect(ledger.claim("a")).not.toBeNull();
  });
});

describe("the query", () => {
  test("no cursor answers the head with no events, like the socket's events", async () => {
    const { bus, row, ledger } = rig();
    bus.publish({ type: "turn.end", session: SESSION });
    const answer = await answerEvents(row, ledger, ask(""));
    expect(answer).toEqual({ status: 200, body: { events: [], next: bus.head() } });
  });

  test("a cursor answers the events after it, in the socket's shapes", async () => {
    const { bus, row, ledger } = rig();
    bus.publish({ type: "turn.end", session: SESSION });
    const answer = await answerEvents(row, ledger, ask("?after=bootone.0"));
    expect(answer.status).toBe(200);
    expect(answer.status === 200 ? answer.body.events : null).toEqual([wireEvent(bus.since("bootone.0").events[0]!)]);
  });

  test("a cursor of another boot answers a reset first, and one text that is no cursor does too", async () => {
    const { bus, row, ledger } = rig();
    bus.publish({ type: "turn.end", session: SESSION });
    for (const cursor of ["otherboot.3", "not-a-cursor"]) {
      const answer = await answerEvents(row, ledger, ask(`?after=${cursor}`));
      const events = answer.status === 200 ? answer.body.events : null;
      expect(Array.isArray(events) ? asJsonObject(events[0])?.type : null).toBe("reset");
    }
  });

  test("a wait of more than 25 seconds, a word, an empty cursor and a repeated field are 400", async () => {
    const { row, ledger } = rig();
    for (const query of ["?wait=26", "?wait=ten", "?wait=-1", "?wait=1.5", "?after=", "?wait=1&wait=2", "?after=a&after=b"]) {
      const answer = await answerEvents(row, ledger, ask(query));
      expect({ query, status: answer.status }).toEqual({ query, status: 400 });
    }
  });

  test("events refuse ?host=", async () => {
    const { row, ledger } = rig();
    const answer = await answerEvents(row, ledger, ask("?host=other-machine"));
    expect(answer).toEqual({ status: 400, text: "events are per machine in this build: ?host= is not supported" });
  });
});

describe("a wait", () => {
  test("a see token waits for an event and gets it", async () => {
    const { bus, row, ledger } = rig();
    const pending = answerEvents(row, ledger, ask("?wait=10"));
    await Bun.sleep(30);
    expect(ledger.held("token:aaaaaaaa")).toBe(1);
    bus.publish({ type: "session.status", session: SESSION, data: { state: "done" } });
    const answer = await pending;
    expect(answer.status).toBe(200);
    const events = answer.status === 200 ? answer.body.events : null;
    expect(Array.isArray(events) ? events.map((e) => asJsonObject(e)?.type) : null).toEqual(["session.status"]);
    expect(ledger.held("token:aaaaaaaa")).toBe(0);
    expect(bus.listeners().waits).toBe(0);
  });

  test("a fifth open wait is 429, with a retry-after, and the first four are untouched", async () => {
    const { bus, row, ledger } = rig();
    const open = Array.from({ length: HTTP_WAITS_PER_TOKEN }, () => answerEvents(row, ledger, ask("?wait=10")));
    await Bun.sleep(30);
    const fifth = await answerEvents(row, ledger, ask("?wait=10"));
    expect(fifth.status).toBe(429);
    expect(fifth.status === 429 ? fifth.retryAfterSeconds : null).toBe(1);
    // Another token is not held back by the first one's waits.
    const other = answerEvents(row, ledger, ask("?wait=10", { key: "token:bbbbbbbb" }));
    await Bun.sleep(10);
    expect(ledger.held("token:bbbbbbbb")).toBe(1);
    bus.publish({ type: "turn.end", session: SESSION });
    for (const done of [...open, other]) expect((await done).status).toBe(200);
    expect(ledger.held("token:aaaaaaaa")).toBe(0);
  });

  test("a revoked token's wait ends within two seconds, and says the token no longer works", async () => {
    const { bus, row, ledger } = rig();
    let valid = true;
    const started = Date.now();
    const pending = answerEvents(row, ledger, ask("?wait=25", { stillValid: () => valid }));
    await Bun.sleep(50);
    valid = false;
    const answer = await pending;
    expect(answer).toEqual({ status: 403, text: "this token no longer works" });
    expect(Date.now() - started).toBeLessThan(END_CHECK_MS + 1000);
    expect(ledger.held("token:aaaaaaaa")).toBe(0);
    expect(bus.listeners().waits).toBe(0);
  });

  test("a caller that goes away ends its wait and gives its slot back", async () => {
    const { bus, row, ledger } = rig();
    const gone = new AbortController();
    const pending = answerEvents(row, ledger, ask("?wait=25", { signal: gone.signal }));
    await Bun.sleep(30);
    gone.abort();
    expect((await pending).status).toBe(503);
    expect(ledger.held("token:aaaaaaaa")).toBe(0);
    expect(bus.listeners().waits).toBe(0);
  });
});
