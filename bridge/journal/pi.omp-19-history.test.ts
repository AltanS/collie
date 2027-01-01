import { describe, expect, test } from "bun:test";

import { createPiReducer, parsePiTranscript, piContextOf } from "./pi.ts";
import type { ToolCall } from "./tool-call.ts";

/** A JSON document; `undefined` in an object stands for an absent key, as `JSON.stringify` drops it. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

/** One row of the log, with its own id and its parent's. */
const plain = (id: string, parentId: string | null, body: Record<string, JsonValue>) =>
  JSON.stringify({ id, parentId, timestamp: "2026-12-30T12:00:00.000Z", ...body });

const says = (id: string, parentId: string | null, message: Record<string, JsonValue>) => plain(id, parentId, { type: "message", message });
const user = (id: string, parentId: string | null, text: string) => says(id, parentId, { role: "user", content: [{ type: "text", text }] });

/** A call and, when `answer` is given, its result: the one tool part they draw. */
function ran(name: string, args: JsonValue, answer?: { text?: string; details?: JsonValue; isError?: boolean }) {
  const rows = [says("a1", null, { role: "assistant", content: [{ type: "toolCall", id: "c1", name, arguments: args }] })];
  if (answer !== undefined)
    rows.push(
      says("r1", "a1", {
        role: "toolResult",
        toolCallId: "c1",
        toolName: name,
        content: [{ type: "text", text: answer.text ?? "done" }],
        details: answer.details ?? null,
        isError: answer.isError === true,
      }),
    );
  const parts = parsePiTranscript(rows.join("\n")).flatMap((e) => e.parts);
  expect(parts).toHaveLength(1);
  const part = parts[0]!;
  if (part.kind !== "tool") throw new Error(`a ${part.kind} part, not a tool`);
  return part;
}

const callOf = <K extends ToolCall["kind"]>(part: { call?: ToolCall }, kind: K): Extract<ToolCall, { kind: K }> => {
  expect(part.call?.kind).toBe(kind);
  // SAFETY: the line above just checked the discriminator.
  return part.call as Extract<ToolCall, { kind: K }>;
};

describe("an Oh My Pi edit", () => {
  const moved = (part: { call?: ToolCall }) => {
    const { path, added, removed, diff } = callOf(part, "edit");
    return { path, added, removed, headers: diff?.map((h) => h.header) };
  };

  test("names its file, counts its lines and shows the diff", () => {
    const part = ran(
      "edit",
      { path: "beds.txt", old_string: "basil", new_string: "mint\nsage" },
      { details: { path: "/garden/beds.txt", diff: " 1|tomatoes\n-2|basil\n+2|mint\n+3|sage\n 3|peppers" } },
    );
    expect(callOf(part, "edit")).toEqual({
      kind: "edit",
      path: "beds.txt",
      added: 2,
      removed: 1,
      diff: [{ header: "@@ -1,3 +1,4 @@", lines: [" tomatoes", "-basil", "+mint", "+sage", " peppers"] }],
    });
  });

  test.each<[string, string, string[], number, number]>([
    ["a blank row is a gap", "-2|a\n+2|b\n+3|c\n\n 9|x\n-10|y", ["@@ -2,1 +2,2 @@", "@@ -9,2 +10,1 @@"], 2, 2],
    ["a jump with no blank row is one too", " 4|x\n 16|y\n-17|z", ["@@ -4,1 +4,1 @@", "@@ -16,2 +16,1 @@"], 0, 1],
    ["a new file has no old side", "+1|a\n+2|b", ["@@ -0,0 +1,2 @@"], 2, 0],
    ["an emptied file has no new side", "-1|a", ["@@ -1,1 +0,0 @@"], 0, 1],
    ["a line that itself reads as a diff marker counts", "-1|-- old\n+1|++ new", ["@@ -1,1 +1,1 @@"], 1, 1],
  ])("%s", (_label, diff, headers, added, removed) => {
    expect(moved(ran("edit", { path: "b.txt" }, { details: { path: "/g/b.txt", diff } }))).toEqual({ path: "b.txt", added, removed, headers });
  });

  const batch = "[beds.txt#A1B2]\nPUT 1\n+mint\n[paths.txt#C3D4]\nCUT 2";
  test("over several files counts them all and names each file at its first hunk", () => {
    const perFileResults = [
      { path: "/g/beds.txt", diff: "+1|mint\n\n-7|old" },
      { path: "/g/paths.txt", diff: "-2|gravel" },
    ];
    const part = ran("edit", { input: batch }, { details: { diff: "ignored", perFileResults } });
    expect(part.summary).toBe("beds.txt, paths.txt");
    expect(moved(part)).toEqual({
      path: "beds.txt",
      added: 1,
      removed: 2,
      headers: ["beds.txt @@ -0,0 +1,1 @@", "@@ -7,1 +7,0 @@", "paths.txt @@ -2,1 +1,0 @@"],
    });
    // A file outside the call's own directory keeps its whole path, and so do all when the call names none.
    const away = [{ path: "/g/beds.txt", diff: "+1|mint" }, { path: "/h/paths.txt", diff: "-2|gravel" }];
    expect(moved(ran("edit", { input: batch }, { details: { perFileResults: away } })).headers).toEqual(["beds.txt @@ -0,0 +1,1 @@", "/h/paths.txt @@ -2,1 +1,0 @@"]);
    expect(moved(ran("edit", {}, { details: { perFileResults: away } })).headers).toEqual(["/g/beds.txt @@ -0,0 +1,1 @@", "/h/paths.txt @@ -2,1 +1,0 @@"]);
  });

  test("that failed keeps its file and counts nothing; one that failed in part counts what landed", () => {
    const failed = ran("edit", { input: batch }, { isError: true, text: "No match", details: { diff: "", errorKind: "no-match" } });
    expect(moved(failed)).toEqual({ path: "beds.txt", added: 0, removed: 0, headers: undefined });
    expect(failed.result).toEqual({ text: "No match", isError: true });
    const perFileResults = [
      { path: "/g/beds.txt", diff: "+1|mint" },
      { path: "/g/paths.txt", diff: "", isError: true, errorText: "No match" },
    ];
    const partly = ran("edit", { input: batch }, { isError: true, text: "No match", details: { diff: "", perFileResults } });
    expect(moved(partly)).toMatchObject({ path: "beds.txt", added: 1, removed: 0 });
    expect(partly.result?.isError).toBe(true);
  });

  test.each<[string, JsonValue, JsonValue, string]>([
    ["the path comes from the result when the input names none", { i: "x" }, { path: "/g/b.txt", diff: "+1|a" }, "/g/b.txt"],
    ["a patch header names it", { input: "*** Begin Patch\n*** Update File: beds.txt\n@@\n-a" }, {}, "beds.txt"],
    ["a diff in no known format draws no hunk", { path: "b.txt" }, { path: "/g/b.txt", diff: "…\nwords" }, "b.txt"],
    ["malformed details are passed over", { path: "b.txt" }, { path: 7, diff: [], perFileResults: ["x"] }, "b.txt"],
  ])("%s", (_label, args, details, path) => {
    expect(moved(ran("edit", args, { details })).path).toBe(path);
  });
});

describe("Oh My Pi's /clear", () => {
  const before = [user("u1", null, "Plan the beds"), says("a1", "u1", { role: "assistant", content: [{ type: "text", text: "Planned." }] })];
  const clear = plain("x1", "a1", { type: "reset_boundary" });
  const shown = (rows: string[]) => parsePiTranscript(rows.join("\n")).flatMap((e) => (e.abandoned === true ? [] : [e.uuid]));

  test("the cleared turns leave the view, and a live reader is told which", () => {
    const reducer = createPiReducer();
    for (const line of before) reducer.push(line);
    expect([...reducer.push(clear).changed].toSorted()).toEqual(["a1", "u1"]);
    expect([...reducer.unknowns().rows.keys()]).toEqual([]);
    expect(shown(before)).toEqual(["u1", "a1"]);
    expect(shown([...before, clear])).toEqual([]);
    expect(shown([...before, clear, user("u2", "x1", "Now the paths")])).toEqual(["u2"]);
  });

  test("a rewind after the clear keeps them away; a jump back to one of them brings it back", () => {
    const after = [...before, clear, user("u2", "x1", "Now the paths"), user("u3", "u2", "And gravel")];
    expect(shown([...after, user("u4", "u2", "Or bark")])).toEqual(["u2", "u4"]);
    expect(shown([...after, user("u5", "a1", "Back to the beds")])).toEqual(["u1", "a1", "u5"]);
  });

  test("the context reading does not outlive it", () => {
    const turn = (id: string, parentId: string, input: number) =>
      says(id, parentId, { role: "assistant", content: [], usage: { input, output: 1, cacheRead: 0, cacheWrite: 0 } });
    expect(piContextOf([turn("t1", "a1", 900)])?.tokens).toBe(900);
    expect(piContextOf([turn("t1", "a1", 900), plain("x1", "t1", { type: "reset_boundary" })])).toBeUndefined();
    expect(piContextOf([turn("t1", "a1", 900), plain("x1", "t1", { type: "reset_boundary" }), turn("t2", "x1", 40)])?.tokens).toBe(40);
  });
});

describe("Oh My Pi's own notices", () => {
  const notice = (customType: string, details: JsonValue | undefined, content: string) =>
    parsePiTranscript(plain("n1", null, { type: "custom_message", customType, display: true, content, details: details ?? null }));
  const drawn = (customType: string, details: JsonValue | undefined, content: string) =>
    notice(customType, details, content).flatMap((e) => {
      expect(e.role).toBe("note");
      return e.parts.map((p) => (p.kind === "tool" ? [p.name, p.summary, p.result?.text, p.result?.isError === true] : [p.kind]));
    });

  test("a finished job is a row with its output behind it", () => {
    const content = "<system-notice>\nBackground job soil has completed.\nResume your work using the result below.\nsoil is moist\n</system-notice>";
    expect(drawn("async-result", { jobs: [{ jobId: "soil", type: "bash", status: "completed", label: "check the soil", exitCode: 0 }] }, content)).toEqual([
      ["Background job completed", "[bash] soil: check the soil", "Background job soil has completed.\nResume your work using the result below.\nsoil is moist", false],
    ]);
  });

  test("several jobs are a row each, with their own part of the text", () => {
    const content =
      '<system-notice>\n2 background jobs have completed. Resume your work using the results below.\n\n── Job Ada (scout) ──\n<task-result id="Ada" agent="scout" status="failed">\n<output>\nno beds found\n</output>\n</task-result>\n\n── Job soil ──\nmoist\n\n</system-notice>';
    expect(drawn("async-result", { jobs: [{ jobId: "Ada", type: "task", label: "Ada" }, { jobId: "soil", type: "bash" }] }, content)).toEqual([
      ["Background job failed", "[task] Ada", "── Job Ada (scout) ──\nno beds found", true],
      ["Background job completed", "[bash] soil", "── Job soil ──\nmoist", false],
    ]);
  });

  test.each<[string, string, JsonValue, string, [string, string, string, boolean]]>([
    ["one job inline, as older sessions wrote it", "async-result", { jobId: "j1", type: "bash", label: "seq 3" }, "<system-notice>\nDone\n</system-notice>", ["Background job completed", "[bash] j1: seq 3", "Done", false]],
    ["a cancelled job", "async-result", { jobs: [{ jobId: "j1", type: "bash", status: "cancelled" }] }, "Stopped", ["Background job cancelled", "[bash] j1", "Stopped", false]],
    ["a bad exit code", "async-result", { jobs: [{ jobId: "j1", exitCode: 1 }] }, "Broke", ["Background job failed", "j1", "Broke", true]],
    ["watched output", "async-notify", { reports: [{ id: "soil", type: "bash", lines: ["dry", "moist"], omitted: 3 }] }, "<system-notice>raw</system-notice>", ["Background job output", "soil (5 lines)", "dry\nmoist\n… plus 3 not shown", false]],
    ["one line of a service", "async-notify", { reports: [{ id: "web", type: "service", lines: ["up"], omitted: 0 }] }, "raw", ["Supervised process output", "web (1 line)", "up", false]],
    ["a service that ended", "launch-completion", { daemons: [{ name: "web", state: "exited", exitCode: 2 }] }, "<system-notice>\nweb ended\n</system-notice>", ["Supervised process failed", "web (exit 2)", "web ended", true]],
    ["a command that printed a tag", "async-result", { jobs: [{ jobId: "j1", type: "bash" }] }, '<system-notice>\n<meta charset="utf-8">\n</system-notice>', ["Background job completed", "[bash] j1", '<meta charset="utf-8">', false]],
    ["a message in", "irc:incoming", { from: "Ada", message: "Beds are\nready" }, "<irc>\nIncoming\n</irc>", ["IRC ← Ada", "Beds are ready", "Beds are\nready", false]],
    ["an automatic reply", "irc:autoreply", { to: "Ben", body: "Busy" }, "<irc>x</irc>", ["IRC → Ben", "Busy", "Busy", false]],
    ["traffic between two others", "irc:relay", { from: "Ada", to: "Ben", body: "Hi" }, "x", ["IRC Ada → Ben", "Hi", "Hi", false]],
    ["work handed out", "irc:workpool", { pool: "beds", to: "Ada", body: "Bed 1" }, "x", ["Pool beds → Ada", "Bed 1", "Bed 1", false]],
    ["a skill", "skill-prompt", { name: "prune", args: "roses", lineCount: 2 }, "# Prune\nCut above a bud.", ["Skill", "prune roses", "# Prune\nCut above a bud.", false]],
    ["late diagnostics", "lsp-late-diagnostic", { files: [] }, "<system-notice>\nLate LSP diagnostics arrived\nbeds.ts\n</system-notice>", ["Late diagnostics", "Late LSP diagnostics arrived", "Late LSP diagnostics arrived\nbeds.ts", false]],
  ])("%s", (_label, type, details, content, row) => {
    expect(drawn(type, details, content)).toEqual([row]);
  });

  test("each ended process keeps its own line", () => {
    const content = "Supervised process web exited with exit code 0.\nSupervised process db failed with exit code 1.";
    expect(drawn("launch-completion", { daemons: [{ key: "web", state: "exited", exitCode: 0 }, { key: "db", state: "failed", exitCode: 1 }] }, content)).toEqual([
      ["Supervised process completed", "web (exit 0)", "Supervised process web exited with exit code 0.", false],
      ["Supervised process failed", "db (exit 1)", "Supervised process db failed with exit code 1.", true],
    ]);
  });

  test.each<[string, string, JsonValue | undefined]>([
    ["a type nobody knows", "greenhouse", { jobs: [{ jobId: "j1" }] }],
    ["an unknown kind of message", "irc:later", { from: "Ada", message: "x" }],
    ["a known type without its details", "async-result", undefined],
    ["a known type with malformed details", "async-notify", { reports: ["x", { id: "soil" }] }],
  ])("%s keeps its text visible", (_label, type, details) => {
    expect(notice(type, details, "The vents are open").map((e) => [e.role, e.parts])).toEqual([["note", [{ kind: "text", text: "The vents are open" }]]]);
  });
});

describe("an Oh My Pi ask", () => {
  const bed =
    '<form><fieldset><legend>Which bed first?</legend><label><input type="radio" name="bed" value="v0"> Tomatoes &amp; basil</label><label><input type="radio" name="bed" value="v1"> Peppers</label></fieldset></form>';
  const asked = (html: string, answers?: JsonValue) => {
    const part = ran("ask", { i: "Ask about the garden", html }, answers === undefined ? undefined : { text: "{}", details: { answers } });
    const call = callOf(part, "question");
    return { summary: part.summary, read: call.questions.map((q) => [q.question, q.multiple, q.options.map((o) => o.label)]), answers: call.answers };
  };

  test("reads as its question, options and pick", () => {
    expect(asked(bed, [{ name: "bed", question: "Which bed first?", answer: "Peppers" }])).toEqual({
      summary: "Which bed first?",
      read: [["Which bed first?", false, ["Tomatoes & basil", "Peppers"]]],
      answers: [["Peppers"]],
    });
  });

  test("several picks are told apart, a comma in a label and a typed answer included", () => {
    const html =
      '<form><p>Which crops?</p><label><input type="checkbox" name="c" value="0">Beans</label><label><input type="checkbox" name="c" value="1">Beans, dwarf</label><label><input type="checkbox" name="c" value="2">Kale</label></form>';
    expect(asked(html, [{ name: "c", question: "Which crops?", answer: "Beans, dwarf, Kale, Other: Leek" }])).toEqual({
      summary: "Which crops?",
      read: [["Which crops?", true, ["Beans", "Beans, dwarf", "Kale"]]],
      answers: [["Beans, dwarf", "Kale", "Other: Leek"]],
    });
  });

  test("two fields under one legend each keep their own answer", () => {
    const html = '<form><fieldset><legend>Water?</legend><label><input type="radio" name="w" value="y">Yes</label><label><input type="radio" name="w" value="n">No</label><textarea name="note">draft</textarea></fieldset></form>';
    const { read, answers } = asked(html, [
      { name: "w", question: "Water?", answer: "" },
      { name: "note", question: "Water?", answer: "At dawn" },
    ]);
    expect(read).toEqual([["Water?", false, ["Yes", "No"]], ["Water?", false, []]]);
    expect(answers).toEqual([[], ["At dawn"]]);
  });

  test.each<[string, string, ReturnType<typeof asked>["read"]]>([
    ["a select in its label", '<form><label>Soil <select name="s"><option value="1">Clay<option value="2">Sand</select></label></form>', [["Soil", false, ["Clay", "Sand"]]]],
    ["a label elsewhere", '<form><label for="n">Bed name</label><input id="n" name="n"></form>', [["Bed name", false, []]]],
    ["options labelled elsewhere", '<form><h3>Mulch?</h3><input type="radio" name="m" id="a" value="1"><label for="a">Bark</label><input type="radio" name="m" id="b" value="2"><label for="b">Straw</label></form>', [["Mulch?", false, ["Bark", "Straw"]]]],
    ["options nothing labels", '<form><p>Which bed?</p><input type="radio" name="bed" id="a"><input type="radio" name="bed" id="b" value="Peppers"></form>', [["Which bed?", false, ["bed", "Peppers"]]]],
    ["typographic entities", '<form><p>Soil &ndash; dry&hellip;</p><input name="s"></form>', [["Soil – dry…", false, []]]],
    ["a lone checkbox", '<form><label><input type="checkbox" name="ok" value="1"> Order seeds</label></form>', [["Order seeds", false, ["Order seeds"]]]],
    ["swiped cards", '<form><p>Jobs</p><booldeck yes="Do" no="Skip"><card name="weed"><p>Weed the bed</p><p>Before noon</p></card><card name="mow" yes="Mow"><p>Mow</p></card></booldeck></form>', [["Weed the bed", false, ["Do", "Skip"]], ["Mow", false, ["Mow", "Skip"]]]],
    ["a hidden field and a button ask nothing", '<form><input type="hidden" name="h" value="1"><p>Note?</p><input name="t"><input type="submit" value="Go"></form>', [["Note?", false, []]]],
  ])("%s", (_label, html, read) => {
    expect(asked(html).read).toEqual(read);
  });

  test("an answer that names no question never overwrites another's", () => {
    const html = '<form><p>Bed?</p><label><input type="radio" name="b" value="1">One</label><p>Seed?</p><label><input type="radio" name="s" value="2">Kale</label></form>';
    const { answers } = asked(html, [{ question: "Seed?", answer: "Kale" }, { question: "Gone?", answer: "Leek" }]);
    expect(answers).toEqual([[], ["Kale"]]);
  });

  test("a form past the shared limits keeps every question and option", () => {
    const options = Array.from({ length: 22 }, (_, i) => `<label><input type="radio" name="s" value="${i}">Seed ${i + 1}</label>`).join("");
    const more = Array.from({ length: 10 }, (_, i) => `<p>Row ${i + 1}?</p><input name="r${i}">`).join("");
    const { read } = asked(`<form><p>Seed?</p>${options}${more}</form>`);
    expect(read).toHaveLength(11);
    expect(read[0]?.[2]).toHaveLength(22);
  });

  test("a cancelled one keeps its question and picks nothing", () => {
    const part = ran("ask", { html: bed }, { isError: true, text: "Ask tool was cancelled by the user", details: {} });
    expect(callOf(part, "question").questions.map((q) => q.question)).toEqual(["Which bed first?"]);
    expect(callOf(part, "question").answers).toBeUndefined();
    expect(part.result).toEqual({ text: "Ask tool was cancelled by the user", isError: true });
  });

  test.each<[string, JsonValue, string]>([
    ["the stated intent", { html: "<form></form>", i: "Ask about the garden" }, "Ask about the garden"],
    ["the form's words", { html: "<form><b>Anything</b> else?<fieldset" }, "Anything else?"],
    ["words holding a bare angle bracket", { html: "<form>Is 5 < 6 > 4?</form>" }, "Is 5 < 6 > 4?"],
  ])("a form that asks nothing falls back to %s", (_label, args, summary) => {
    const part = ran("ask", args, { text: "{}", details: { answers: [] } });
    expect([part.summary, part.call]).toEqual([summary, { kind: "other", name: "ask", summary }]);
  });

  test("the older list of questions reads as before", () => {
    const part = ran("ask", { questions: [{ id: "bed", question: "Which bed?", options: [{ label: "Peppers" }], multi: false }] });
    expect(callOf(part, "question").questions.map((q) => q.question)).toEqual(["Which bed?"]);
  });
});

test.each<[string, Record<string, JsonValue>, string, string, string | undefined]>([
  ["its title", { language: "py", title: "Count the seedlings", code: "print(15)" }, "Count the seedlings", "print(15)", "Count the seedlings"],
  ["its code without one", { language: "js", code: "const beds = 2;\nconsole.log(beds)" }, "const beds = 2; console.log(beds)", "const beds = 2;\nconsole.log(beds)", undefined],
  ["its code when the title is blank", { language: "py", title: " ", code: "print(15)" }, "print(15)", "print(15)", undefined],
])("an Oh My Pi eval says %s", (_label, args, summary, command, description) => {
  const part = ran("eval", args, { text: "15" });
  const described = description === undefined ? {} : { description };
  expect([part.summary, part.call, part.result?.text]).toEqual([summary, { kind: "execute", command, ...described, exitCode: 0 }, "15"]);
});

describe("a desk `$ python` run", () => {
  const python = (fields: Record<string, JsonValue>) => parsePiTranscript(says("p1", null, { role: "pythonExecution", cancelled: false, truncated: false, ...fields }));

  test("reads as a `!` run does", () => {
    expect(python({ code: "print(3)", output: "3\n", exitCode: 0 })).toEqual([
      {
        uuid: "p1",
        ts: "2026-12-30T12:00:00.000Z",
        role: "note",
        parts: [{ kind: "tool", name: "python", summary: "print(3)", call: { kind: "execute", command: "print(3)", exitCode: 0 }, result: { text: "3\n" } }],
      },
    ]);
  });

  test("a failed one says so, and one with no code draws nothing", () => {
    expect(python({ code: "1/0", output: "ZeroDivisionError", exitCode: 1 })[0]?.parts[0]).toMatchObject({ result: { text: "ZeroDivisionError", isError: true } });
    expect(python({ code: "", output: "" })).toEqual([]);
    expect(python({ code: 7 })).toEqual([]);
  });
});

describe("an Oh My Pi write", () => {
  // As omp 19.9.0 records a file write: the resolved path and nothing about what was there before.
  const stored = (resolvedPath: string) => ({ text: "Successfully wrote 14 bytes", details: { resolvedPath } });
  const empty = (path: string) => ({ kind: "edit" as const, path, added: 0, removed: 0 });

  test("counts and shows the written lines, and does not claim the file is new", () => {
    const part = ran("write", { path: "beds.txt", content: "tomatoes\nmint\n" }, stored("/g/garden/beds.txt"));
    expect(callOf(part, "edit")).toEqual({
      kind: "edit",
      path: "beds.txt",
      added: 2,
      removed: 0,
      diff: [{ header: "@@ -0,0 +1,2 @@", lines: ["+tomatoes", "+mint"] }],
    });
  });

  test.each<[string, string, string, string, string[]]>([
    ["an internal url that names a file", "local://beds-plan.md", "/s/local/beds-plan.md", "a", ["+a"]],
    ["a Windows path", "beds.txt", "C:\\g\\beds.txt", "a\r\n\r\nb\r\n", ["+a", "+", "+b"]],
    ["a last line with no newline", "./sub/beds.txt", "/g/sub/beds.txt", "a\nb", ["+a", "+b"]],
  ])("%s", (_label, path, resolvedPath, content, lines) => {
    const call = callOf(ran("write", { path, content }, stored(resolvedPath)), "edit");
    expect({ added: call.added, lines: call.diff?.[0]?.lines }).toEqual({ added: lines.length, lines });
  });

  test.each<[string, string, JsonValue, JsonValue]>([
    ["an archive member", "beds.zip:notes.txt", "mint", { resolvedPath: "/g/beds.zip" }],
    ["a sqlite row", "garden.db:beds:1", "{\"name\":\"mint\"}", { resolvedPath: "/g/garden.db" }],
    ["a conflict resolution", "conflict://1", "mint", { resolvedPath: "/g/beds.txt" }],
    ["an internal url with no file", "agent://helper", "hello", {}],
    ["a write with no record, as pi's", "beds.txt", "mint", null],
    ["a malformed record", "beds.txt", "mint", { resolvedPath: 7 }],
    ["an empty file", "beds.txt", "", { resolvedPath: "/g/beds.txt" }],
    ["content that is no string", "beds.txt", 7, { resolvedPath: "/g/beds.txt" }],
  ])("%s draws no diff", (_label, path, content, details) => {
    expect(callOf(ran("write", { path, content }, { details }), "edit")).toEqual(empty(path));
  });

  test("whose content omp rewrote before writing draws no diff", () => {
    const text = "Successfully wrote 4 bytes to beds.txt\nNote: auto-stripped hashline display prefixes from content before writing.";
    const part = ran("write", { path: "beds.txt", content: "1:mint" }, { text, details: { resolvedPath: "/g/beds.txt" } });
    expect(callOf(part, "edit")).toEqual(empty("beds.txt"));
  });

  test.each<[string, string]>([
    ["failed", "Cannot write 'beds.txt': it is a socket, not a regular file or directory."],
    ["refused", "Tool call denied by user: write"],
  ])("that %s claims no lines", (label, text) => {
    const part = ran("write", { path: "beds.txt", content: "mint" }, { isError: true, text, details: { resolvedPath: "/g/beds.txt" } });
    expect(callOf(part, "edit")).toEqual(empty("beds.txt"));
    expect(part.result).toEqual(label === "refused" ? { text, isError: true, denied: true } : { text, isError: true });
  });

  test("still waiting for its result claims no lines", () => {
    expect(callOf(ran("write", { path: "beds.txt", content: "mint" }), "edit")).toEqual(empty("beds.txt"));
  });

  test.each<[string, string, number, number, string]>([
    ["at the size cap is shown whole", `${"x".repeat(99)}\n`.repeat(200), 200, 200, "@@ -0,0 +1,200 @@"],
    ["over the size cap counts every line and says how many it shows", `${"x".repeat(99)}\n`.repeat(300), 300, 200, "shortened: 200 of 300 lines shown @@ -0,0 +1,200 @@"],
    ["of one huge line is cut", "x".repeat(30_000), 1, 1, "shortened: 1 of 1 lines shown @@ -0,0 +1,1 @@"],
  ])("%s", (_label, content, added, shown, header) => {
    const call = callOf(ran("write", { path: "b.txt", content }, stored("/g/b.txt")), "edit");
    const lines = call.diff?.[0]?.lines ?? [];
    expect({ added: call.added, shown: lines.length, header: call.diff?.[0]?.header }).toEqual({ added, shown, header });
    expect(lines.join("").length).toBeLessThanOrEqual(20_000);
  });
});
