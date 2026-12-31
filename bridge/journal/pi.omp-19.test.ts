// `parsePiTranscript` on Oh My Pi 19.9 rows. Its own file: pi.test.ts is at its size ceiling.
import { describe, expect, test } from "bun:test";

import { createPiReducer, parsePiTranscript } from "./pi.ts";
import { latestPlanTodos } from "../todos.ts";

/** A JSON document; `undefined` in an object stands for an absent key, as `JSON.stringify` drops it. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

/** One row of the log, with its own id and its parent's. */
const plain = (id: string, parentId: string | null, body: Record<string, JsonValue>) =>
  JSON.stringify({ id, parentId, timestamp: "2026-09-30T12:00:00.000Z", ...body });

// Rows as Oh My Pi 19.9.0 wrote them in a real session (usage and ids of no use here left out).
describe("parsePiTranscript — Oh My Pi 19.9 rows", () => {
  const omp = (id: string, parentId: string | null, message: Record<string, JsonValue>) =>
    plain(id, parentId, { type: "message", runtime: { version: "19.9.0" }, message });
  const asks = omp("u1", null, { role: "user", content: [{ type: "text", text: "lab:todos." }] });

  test("a `developer` reminder is not the person's message, and is a known role", () => {
    const reminder = omp("d1", "u1", {
      role: "developer",
      content: [
        {
          type: "text",
          text: "<system-reminder>\nYou stopped with 3 incomplete todo item(s):\n- Beds\n  - Mulch the peppers\n  - Sow the basil\n  - Weed the mint\n\nPlease continue working on these tasks or mark them complete if finished.\n(Reminder 1/3)\n</system-reminder>",
        },
      ],
      attribution: "agent",
    });
    const reducer = createPiReducer();
    const added = [asks, reminder].flatMap((line) => reducer.push(line).added);
    expect(added.map((e) => [e.uuid, e.role])).toEqual([["u1", "user"]]);
    expect([...reducer.unknowns().rows.keys()]).toEqual([]);
  });

  const call = (id: string, parentId: string, callId: string, args: Record<string, JsonValue>) =>
    omp(id, parentId, { role: "assistant", content: [{ type: "toolCall", id: callId, name: "todo", arguments: args }], stopReason: "toolUse" });
  const answer = (id: string, parentId: string, callId: string, details: JsonValue) =>
    omp(id, parentId, { role: "toolResult", toolCallId: callId, toolName: "todo", content: [{ type: "text", text: "Remaining items (3)" }], details, isError: false });
  const beds = (statuses: string[]) => ({
    name: "Beds",
    tasks: ["Water the tomatoes", "Mulch the peppers", "Sow the basil", "Weed the mint"].map((content, i) => ({ content, status: statuses[i]! })),
  });
  const init = [
    asks,
    call("a1", "u1", "c1", { i: "plan", op: "init", list: [{ phase: "Beds", items: ["Water the tomatoes", "Mulch the peppers", "Sow the basil", "Weed the mint"] }] }),
    answer("r1", "a1", "c1", { op: "init", phases: [beds(["in_progress", "pending", "pending", "pending"])], storage: "session" }),
  ];
  /** The one plan card's tasks, after `init` and any rows that follow it. */
  const planned = (...more: string[]) => {
    const entries = parsePiTranscript([...init, ...more].join("\n"));
    const cards = entries.flatMap((e) => e.parts.flatMap((p) => (p.kind === "tool" && p.call?.kind === "plan" ? [p.call.tasks] : [])));
    expect(cards).toHaveLength(1);
    return cards[0]!.map((t) => `${t.status} ${t.title}`);
  };
  const next = (details: JsonValue) => [call("a2", "r1", "c2", { i: "start", op: "done", task: "Water the tomatoes" }), answer("r2", "a2", "c2", details)];

  test("the plan card takes its tasks from the result's `details.phases`", () => {
    expect(planned()).toEqual(["in_progress Water the tomatoes", "pending Mulch the peppers", "pending Sow the basil", "pending Weed the mint"]);
  });

  test("a later call folds into the card with the new list, and the Tasks mark reads it", () => {
    const rows = next({ op: "done", phases: [beds(["completed", "in_progress", "pending", "pending"])], storage: "session" });
    expect(planned(...rows)).toEqual(["done Water the tomatoes", "in_progress Mulch the peppers", "pending Sow the basil", "pending Weed the mint"]);
    expect(latestPlanTodos(parsePiTranscript([...init, ...rows].join("\n")))?.map((t) => t.status)).toEqual(["completed", "in_progress", "pending", "pending"]);
  });

  test("every phase's tasks are listed in order, and an abandoned one is dropped", () => {
    const phases = [beds(["completed", "abandoned", "pending", "pending"]), { name: "Paths", tasks: [{ content: "Lay gravel", status: "pending" }] }];
    expect(planned(...next({ op: "append", phases }))).toEqual([
      "done Water the tomatoes",
      "dropped Mulch the peppers",
      "pending Sow the basil",
      "pending Weed the mint",
      "pending Lay gravel",
    ]);
  });

  test.each([
    ["no phases at all", { op: "rm", phases: [] }, 0],
    ["a phase with no task", { op: "rm", phases: [{ name: "Beds", tasks: [] }] }, 0],
    ["`phases` that is no list", { op: "view", phases: "Beds" }, 4],
    ["phases without a task list", { op: "view", phases: [null, "Beds", { name: "Beds" }] }, 4],
    ["tasks this build cannot read", { op: "view", phases: [{ name: "Beds", tasks: [{ label: "Mulch" }] }] }, 4],
  ])("%s → %#: the card holds the expected number of tasks", (_label, details, count) => {
    expect(planned(...next(details))).toHaveLength(count);
  });

  test("a second `init` opens a card of its own, and the first keeps its list", () => {
    const again = [
      call("a2", "r1", "c2", { i: "replan", op: "init", list: [{ phase: "Paths", items: ["Lay gravel"] }] }),
      answer("r2", "a2", "c2", { op: "init", phases: [{ name: "Paths", tasks: [{ content: "Lay gravel", status: "in_progress" }] }] }),
    ];
    const cards = parsePiTranscript([...init, ...again].join("\n")).flatMap((e) =>
      e.parts.flatMap((p) => (p.kind === "tool" && p.call?.kind === "plan" ? [p.call.tasks.map((t) => t.title)] : [])),
    );
    expect(cards).toEqual([["Water the tomatoes", "Mulch the peppers", "Sow the basil", "Weed the mint"], ["Lay gravel"]]);
  });

  // Oh My Pi writes a `model_usage` row for a call made beside the turn (the title), hung off an OLDER
  // row. The next row still hangs off the old leaf, so nothing was rewound.
  test("a `model_usage` row hung off an older row is no rewind: the next todo call still folds", () => {
    const usage = (id: string, parentId: string) => plain(id, parentId, { type: "model_usage" });
    const reducer = createPiReducer();
    for (const line of init) reducer.push(line);
    expect([...reducer.push(usage("m1", "u1")).changed]).toEqual([]);
    const rest = [usage("m2", "r1"), plain("t1", "m2", { type: "title_change" }), call("a2", "t1", "c2", { i: "start", op: "done", task: "Water the tomatoes" }), answer("r2", "a2", "c2", { op: "done", phases: [beds(["completed", "in_progress", "pending", "pending"])] })];
    expect(planned(usage("m1", "u1"), ...rest)).toEqual(["done Water the tomatoes", "in_progress Mulch the peppers", "pending Sow the basil", "pending Weed the mint"]);
  });

  const stopped = (errorMessage: string, content: JsonValue[] = []) =>
    parsePiTranscript(omp("s1", null, { role: "assistant", content, stopReason: "aborted", errorMessage, errorId: 33558528 }));

  test("the silent abort after a proposed plan says nothing, and keeps what the model got out", () => {
    expect(stopped("__omp.silent_abort__")).toEqual([]);
    expect(stopped("__omp.silent_abort__", [{ type: "text", text: "Plan written." }]).map((e) => [e.uuid, e.role])).toEqual([["s1", "assistant"]]);
  });

  test("a real abort still has its note", () => {
    expect(stopped("Interrupted by user")).toMatchObject([{ uuid: "s1:stop", role: "note", parts: [{ text: "Interrupted by user" }] }]);
  });

  // The row omp 19.9.0 wrote for a 400 it does not retry. pi has no `errorId` and logs every attempt.
  test("only an error omp ended the turn on is marked `failed`: no abort, and nothing of pi's", () => {
    const ended = (fields: Record<string, JsonValue>) =>
      parsePiTranscript(omp("s1", null, { role: "assistant", content: [], errorMessage: "400 bad request", ...fields })).map((e) => [e.uuid, e.role, e.failed]);
    expect(ended({ stopReason: "error", errorId: 16777217 })).toEqual([["s1:stop", "note", true]]);
    expect(ended({ stopReason: "error" })).toEqual([["s1:stop", "note", undefined]]);
    expect(ended({ stopReason: "error", errorId: "x" })).toEqual([["s1:stop", "note", undefined]]);
    expect(ended({ stopReason: "aborted", errorId: 33558528 })).toEqual([["s1:stop", "note", undefined]]);
    expect(ended({ stopReason: "error", errorId: 16777217, errorMessage: "" })).toEqual([]);
  });
});
