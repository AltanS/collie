import { describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonObject } from "../json.ts";
import {
  claudeJournal,
  ClaudeTranscriptSource,
  createClaudeReducer,
  isAgentId,
  parseClaudeTranscript,
  readClaudeSubagent,
} from "./claude.ts";

const SESSION_ID = "fa52de65-e7ac-4f05-b746-cfe1eb44deb7";
const AGENT_ID = "af52a45b4a25847ac";

const assistantToolUse = (uuid: string, toolUseId: string, input: JsonObject) =>
  JSON.stringify({
    type: "assistant",
    uuid,
    timestamp: "2026-10-18T01:00:00.000Z",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: toolUseId, name: "Agent", input }],
    },
  });

const userToolResult = (
  uuid: string,
  toolUseId: string,
  text: string,
  toolUseResult?: JsonObject,
) => {
  const row: JsonObject = {
    type: "user",
    uuid,
    timestamp: "2026-10-18T01:00:01.000Z",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: [{ type: "text", text }] }],
    },
  };
  if (toolUseResult !== undefined) row.toolUseResult = toolUseResult;
  return JSON.stringify(row);
};

const userNotification = (uuid: string, xml: string) =>
  JSON.stringify({
    type: "user",
    uuid,
    timestamp: "2026-10-18T01:00:15.000Z",
    message: { role: "user", content: xml },
  });

describe("isAgentId", () => {
  test("accepts Claude subagent hex ids and rejects traversal or internal side files", () => {
    expect(isAgentId("a639123")).toBe(true);
    expect(isAgentId("af52a45b4a25847ac")).toBe(true);
    expect(isAgentId("acompact-ca8f91")).toBe(false);
    expect(isAgentId("aside_question-4ddba0f33846e65d")).toBe(false);
    expect(isAgentId("../secret")).toBe(false);
    expect(isAgentId("")).toBe(false);
  });
});

describe("async_launched subagent lifecycle in createClaudeReducer", () => {
  test("keeps an async_launched Agent call running without internal launch text until task-notification arrives", () => {
    const reducer = createClaudeReducer();

    const r1 = reducer.push(
      assistantToolUse("turn-1", "toolu_sub1", {
        subagent_type: "Explore",
        description: "Check CI failure",
        prompt: "Inspect solo-baseline.test.ts",
      }),
    );
    expect(r1.added).toHaveLength(1);
    const part = r1.added[0]!.parts[0]!;
    expect(part.kind).toBe("tool");
    if (part.kind !== "tool") throw new Error("expected tool part");
    expect(part.result).toBeUndefined();

    const r2 = reducer.push(
      userToolResult(
        "turn-2",
        "toolu_sub1",
        "Async agent launched successfully. (This tool result is internal metadata)",
        {
          isAsync: true,
          status: "async_launched",
          agentId: AGENT_ID,
        },
      ),
    );
    expect(r2.added).toHaveLength(0);
    expect([...r2.changed]).toEqual(["turn-1"]);
    expect(part.call).toEqual({
      kind: "task",
      agent: "Explore",
      summary: "Check CI failure",
      agentId: AGENT_ID,
    });
    expect(part.result).toBeUndefined();

    const r3 = reducer.push(
      userNotification(
        "turn-3",
        [
          "<task-notification>",
          `<task-id>${AGENT_ID}</task-id>`,
          "<tool-use-id>toolu_sub1</tool-use-id>",
          "<status>completed</status>",
          '<summary>Agent "Check CI failure" finished</summary>',
          "<result>Missing route in solo-baseline.test.ts:48.</result>",
          "</task-notification>",
        ].join("\n"),
      ),
    );
    // The card takes the report, and the row that delivered it draws it as a note too.
    expect(r3.added.map((entry) => entry.role)).toEqual(["note"]);
    expect([...r3.changed]).toEqual(["turn-1"]);
    expect(part.result).toEqual({ text: "Missing route in solo-baseline.test.ts:48." });
  });

  test("marks the card as failed when task-notification reports a killed or failed status", () => {
    const entries = parseClaudeTranscript(
      [
        assistantToolUse("turn-1", "toolu_sub2", {
          subagent_type: "Plan",
          description: "Verify bundle",
        }),
        userToolResult("turn-2", "toolu_sub2", "Async agent launched successfully.", {
          isAsync: true,
          status: "async_launched",
          agentId: AGENT_ID,
        }),
        userNotification(
          "turn-3",
          [
            "<task-notification>",
            `<task-id>${AGENT_ID}</task-id>`,
            "<tool-use-id>toolu_sub2</tool-use-id>",
            "<status>killed</status>",
            '<summary>Agent "Verify bundle" was stopped</summary>',
            "</task-notification>",
          ].join("\n"),
        ),
      ].join("\n"),
    );
    // A stopped subagent is a return too: the card fails, and the note says so where it arrived.
    expect(entries.map((entry) => entry.role)).toEqual(["assistant", "note"]);
    expect(entries[1]!.parts).toEqual([{ kind: "text", text: 'Agent "Verify bundle" was stopped' }]);
    const part = entries[0]!.parts[0]!;
    if (part.kind !== "tool") throw new Error("expected tool part");
    expect(part.result).toEqual({
      text: 'Agent "Verify bundle" was stopped',
      isError: true,
    });
  });

  test("folds a mid-turn task-notification delivered via queue-operation and queued_command attachment without a user row", () => {
    const notification = [
      "<task-notification>",
      `<task-id>${AGENT_ID}</task-id>`,
      "<tool-use-id>toolu_mid</tool-use-id>",
      "<status>completed</status>",
      '<summary>Agent "Demo subagent" finished</summary>',
      "<result>Mid-turn subagent report.</result>",
      "</task-notification>",
    ].join("\n");
    const entries = parseClaudeTranscript(
      [
        assistantToolUse("turn-1", "toolu_mid", {
          subagent_type: "general-purpose",
          description: "Demo subagent",
        }),
        userToolResult("turn-2", "toolu_mid", `Async agent launched.\nagentId: ${AGENT_ID}`, {
          isAsync: true,
          status: "async_launched",
          agentId: AGENT_ID,
        }),
        JSON.stringify({
          type: "queue-operation",
          operation: "enqueue",
          content: notification,
        }),
        JSON.stringify({
          type: "queue-operation",
          operation: "remove",
          reason: "absorbed_mid_turn",
          content: notification,
        }),
        JSON.stringify({
          type: "attachment",
          uuid: "att-1",
          attachment: {
            type: "queued_command",
            prompt: notification,
            commandMode: "task-notification",
            origin: { kind: "task-notification", producer: "session-task" },
          },
        }),
      ].join("\n"),
    );
    // The queue rows fold the card only; the attachment that delivered the report draws it as a note.
    expect(entries.map((entry) => [entry.uuid, entry.role])).toEqual([["turn-1", "assistant"], ["att-1", "note"]]);
    const part = entries[0]!.parts[0]!;
    if (part.kind !== "tool") throw new Error("expected tool part");
    expect(part.result).toEqual({
      text: "Mid-turn subagent report.",
    });
  });

  test("preserves synchronous completed Agent tool results while attaching agentId", () => {
    const entries = parseClaudeTranscript(
      [
        assistantToolUse("turn-1", "toolu_sync", {
          subagent_type: "Explore",
          description: "Sync agent",
        }),
        userToolResult("turn-2", "toolu_sync", "Synchronous final report.", {
          status: "completed",
          agentId: AGENT_ID,
        }),
      ].join("\n"),
    );
    const part = entries[0]!.parts[0]!;
    if (part.kind !== "tool") throw new Error("expected tool part");
    expect(part.call).toEqual({
      kind: "task",
      agent: "Explore",
      summary: "Sync agent",
      agentId: AGENT_ID,
    });
    expect(part.result).toEqual({ text: "Synchronous final report." });
  });
});

// A report a subagent returns is the input the next reply answers, so the chat shows it where the model read it:
// a `note` at the notification's delivery row (Code Mode, and any session where the subagent has no
// SubagentHandback). A notification that only points at a hand-back shows nothing of its own.
describe("a returned subagent report draws as a note where it was delivered", () => {
  const launch = (toolUseId: string) => [
    assistantToolUse("turn-1", toolUseId, { subagent_type: "general-purpose", description: "Lab review" }),
    userToolResult("turn-2", toolUseId, "", { isAsync: true, status: "async_launched", agentId: AGENT_ID }),
  ];
  const notification = (fields: { toolUseId?: string; status?: string; summary?: string; result?: string }) =>
    [
      "<task-notification>",
      `<task-id>${AGENT_ID}</task-id>`,
      ...(fields.toolUseId === undefined ? [] : [`<tool-use-id>${fields.toolUseId}</tool-use-id>`]),
      `<status>${fields.status ?? "completed"}</status>`,
      `<summary>${fields.summary ?? 'Agent "Lab review" finished'}</summary>`,
      ...(fields.result === undefined ? [] : [`<result>${fields.result}</result>`]),
      "</task-notification>",
    ].join("\n");

  test("a Code Mode report delivered on a user row adds one note: the summary, then the report", () => {
    const reducer = createClaudeReducer();
    for (const row of launch("repl_launch")) reducer.push(row);
    const r = reducer.push(userNotification("turn-3", notification({ toolUseId: "repl_launch", result: "LAB-R1" })));
    expect(r.added).toHaveLength(1);
    expect(r.added[0]!.uuid).toBe("turn-3");
    expect(r.added[0]!.role).toBe("note");
    expect(r.added[0]!.parts).toEqual([{ kind: "text", text: 'Agent "Lab review" finished\n\nLAB-R1' }]);
    expect([...r.changed]).toEqual(["turn-1"]);
  });

  const attachment = (uuid: string, prompt: string, extra: JsonObject = {}) =>
    JSON.stringify({
      type: "attachment",
      uuid,
      timestamp: "2026-12-23T08:59:40.000Z",
      attachment: {
        type: "queued_command",
        prompt,
        commandMode: "task-notification",
        origin: { kind: "task-notification", producer: "session-task" },
        delivery_id: `delivery-${uuid}`,
        ...extra,
      },
    });

  test("a report delivered mid-turn as a queued_command attachment adds one note, and a re-read adds none", () => {
    const reducer = createClaudeReducer();
    for (const row of launch("toolu_launch")) reducer.push(row);
    const row = attachment("att-1", notification({ toolUseId: "toolu_launch", result: "LAB-PONG-B" }));
    const first = reducer.push(row);
    expect(first.added.map((entry) => [entry.uuid, entry.role])).toEqual([["att-1", "note"]]);
    expect(first.added[0]!.parts).toEqual([{ kind: "text", text: 'Agent "Lab review" finished\n\nLAB-PONG-B' }]);
    expect(reducer.push(row).added).toHaveLength(0);
  });

  const pointer = `This agent's report was delivered to you as a message from "${AGENT_ID}" (its SubagentHandback call). Read it there; it is not repeated here.`;
  const userRow = (uuid: string, xml: string, extra: JsonObject = {}) =>
    JSON.stringify({ type: "user", uuid, timestamp: "2026-12-23T09:00:00.000Z", message: { role: "user", content: xml }, ...extra });
  const notesOf = (rows: string[]) => parseClaudeTranscript(rows.join("\n")).filter((entry) => entry.role === "note");

  test("a notification that only points at a hand-back draws nothing, by its reportPointer field or by its opening sentence", () => {
    const field = { reportPointer: { note: pointer, flagged: false } };
    expect(notesOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: pointer }), field)])).toEqual([]);
    expect(notesOf([...launch("toolu_launch"), attachment("att-1", notification({ toolUseId: "toolu_launch", result: pointer }), field)])).toEqual([]);
    // Before 2.1.352 the row carries no field, and the sentence it opens with is all there is.
    expect(notesOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: pointer }))])).toEqual([]);
    const waiting = "This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.";
    expect(notesOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: waiting }))])).toEqual([]);
  });

  test("a report that mentions SubagentHandback, or says no report came, is still drawn", () => {
    const mentions = "Code Mode subagents can also use SubagentHandback (lab, 2026-12-23).";
    expect(notesOf([...launch("repl_launch"), userRow("turn-3", notification({ toolUseId: "repl_launch", result: mentions }))]).map((n) => n.parts)).toEqual([
      [{ kind: "text", text: `Agent "Lab review" finished\n\n${mentions}` }],
    ]);
    const noReport = "The subagent ended without delivering a report through SubagentHandback, so no report was delivered.";
    expect(notesOf([...launch("repl_launch"), userRow("turn-3", notification({ toolUseId: "repl_launch", result: noReport }))])).toHaveLength(1);
  });

  test("with no card to fold onto, the report still draws as one note and a pointer as none", () => {
    const report = notesOf([userRow("turn-3", notification({ toolUseId: "repl_gone", result: "LAB-R1" }))]);
    expect(report.map((n) => n.parts)).toEqual([[{ kind: "text", text: 'Agent "Lab review" finished\n\nLAB-R1' }]]);
    expect(notesOf([userRow("turn-3", notification({ toolUseId: "repl_gone", result: pointer }))])).toEqual([]);
  });

  test("a queue-operation only folds the card: the note waits for the delivery row", () => {
    const enqueue = JSON.stringify({ type: "queue-operation", operation: "enqueue", content: notification({ toolUseId: "toolu_launch", result: "LAB-R1" }) });
    expect(notesOf([...launch("toolu_launch"), enqueue])).toEqual([]);
  });

  test("a background shell task's notification keeps its one-line note", () => {
    const shell = ["<task-notification>", "<task-id>bvygn6mjn</task-id>", "<status>completed</status>", '<summary>Background command "sleep 40" completed (exit code 0)</summary>', "</task-notification>"].join("\n");
    expect(notesOf([userRow("turn-3", shell)]).map((n) => n.parts)).toEqual([[{ kind: "text", text: 'Background command "sleep 40" completed (exit code 0)' }]]);
  });

  test("a subagent sent on with SendMessage draws a note for each return, and the card ends on the newest report", () => {
    const entries = parseClaudeTranscript(
      [
        ...launch("toolu_launch"),
        userRow("turn-3", notification({ toolUseId: "toolu_launch", result: "LAB-R1" })),
        // Resumed by SendMessage: the same agent id, and the next notification names the SendMessage call.
        userRow("turn-4", notification({ toolUseId: "toolu_sendmessage", result: "LAB-R2" })),
      ].join("\n"),
    );
    expect(entries.filter((e) => e.role === "note").map((e) => e.parts[0])).toEqual([
      { kind: "text", text: 'Agent "Lab review" finished\n\nLAB-R1' },
      { kind: "text", text: 'Agent "Lab review" finished\n\nLAB-R2' },
    ]);
    const card = entries[0]!.parts[0]!;
    if (card.kind !== "tool") throw new Error("expected tool part");
    expect(card.result).toEqual({ text: "LAB-R2" });
  });

  const handbackPrompt = (report: string) =>
    `<agent-message from="${AGENT_ID}">\n[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:\n  ${report}\n</agent-message>`;
  const peerAttachment = (uuid: string, prompt: string, origin: JsonObject) =>
    JSON.stringify({
      type: "attachment",
      uuid,
      timestamp: "2026-12-23T09:00:10.000Z",
      attachment: { type: "queued_command", prompt, commandMode: "prompt", isMeta: true, origin, delivery_id: `delivery-${uuid}`, source_uuid: `source-${uuid}` },
    });

  test("a hand-back taken mid-turn as a queued_command attachment draws as one note, and a re-read adds none", () => {
    const reducer = createClaudeReducer();
    for (const row of launch("toolu_launch")) reducer.push(row);
    const origin = { kind: "peer", from: AGENT_ID, senderTaskId: AGENT_ID, handback: true, handbackReportText: "LAB-A3", name: "general-purpose" };
    const row = peerAttachment("att-hb", handbackPrompt("LAB-A3"), origin);
    const first = reducer.push(row);
    expect(first.added.map((entry) => [entry.uuid, entry.role])).toEqual([["att-hb", "note"]]);
    expect(first.added[0]!.parts).toEqual([{ kind: "text", text: handbackPrompt("LAB-A3") }]);
    expect(reducer.push(row).added).toHaveLength(0);
  });

  const handbackRow = (uuid: string, report: string) =>
    JSON.stringify({
      type: "user",
      uuid,
      timestamp: "2026-12-23T09:00:05.000Z",
      isMeta: true,
      promptSource: "system",
      turnOrigin: "peer",
      origin: { kind: "peer", from: AGENT_ID, senderTaskId: AGENT_ID, handback: true, handbackReportText: report, name: "general-purpose" },
      message: { role: "user", content: `Another Claude session sent a message:\n${handbackPrompt(report)}` },
    });
  const cardOf = (rows: string[]) => {
    const part = parseClaudeTranscript(rows.join("\n"))[0]!.parts[0]!;
    if (part.kind !== "tool") throw new Error("expected tool part");
    return part.result;
  };
  const pointerRow = (uuid: string, toolUseId: string) =>
    userRow(uuid, notification({ toolUseId, result: pointer }), { reportPointer: { note: pointer, flagged: false } });

  test("the card shows the report a hand-back carries, whichever of the hand-back and its pointer arrives first", () => {
    expect(cardOf([...launch("toolu_launch"), handbackRow("turn-3", "LAB-A3"), pointerRow("turn-4", "toolu_launch")])).toEqual({ text: "LAB-A3" });
    expect(cardOf([...launch("toolu_launch"), pointerRow("turn-3", "toolu_launch"), handbackRow("turn-4", "LAB-A3")])).toEqual({ text: "LAB-A3" });
    const origin = { kind: "peer", from: AGENT_ID, handback: true, handbackReportText: "LAB-MID" };
    expect(cardOf([...launch("toolu_launch"), peerAttachment("att-hb", handbackPrompt("LAB-MID"), origin)])).toEqual({ text: "LAB-MID" });
  });

  test("after SendMessage the card ends on the newest return, a hand-back or a report", () => {
    expect(
      cardOf([...launch("toolu_launch"), handbackRow("turn-3", "LAB-R1"), pointerRow("turn-4", "toolu_launch"), handbackRow("turn-5", "LAB-R2"), pointerRow("turn-6", "toolu_sendmessage")]),
    ).toEqual({ text: "LAB-R2" });
    expect(
      cardOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: "LAB-R1" })), handbackRow("turn-4", "LAB-R2"), pointerRow("turn-5", "toolu_sendmessage")]),
    ).toEqual({ text: "LAB-R2" });
  });

  // The pointer names no report, but it is still the word on how the subagent ended.
  const pointerXml = (status: string, toolUseId = "toolu_launch") => notification({ toolUseId, status, result: pointer });
  const queueRow = (operation: string, xml: string) => JSON.stringify({ type: "queue-operation", operation, content: xml });
  const waitingText = "This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.";

  test("a delivered pointer with no hand-back row ends the card on the pointer's own words", () => {
    const reducer = createClaudeReducer();
    const card = launch("toolu_launch").flatMap((row) => reducer.push(row).added)[0]!;
    const r = reducer.push(pointerRow("turn-3", "toolu_launch"));
    expect(r.added).toEqual([]);
    expect([...r.changed]).toEqual(["turn-1"]);
    expect(card.parts[0]).toMatchObject({ kind: "tool", result: { text: pointer } });
    // The same pointer read again changes nothing, and the real hand-back takes its place.
    expect([...reducer.push(pointerRow("turn-3", "toolu_launch")).changed]).toEqual([]);
    expect([...reducer.push(handbackRow("turn-4", "LAB-LATE")).changed]).toEqual(["turn-1"]);
    expect(card.parts[0]).toMatchObject({ kind: "tool", result: { text: "LAB-LATE" } });
  });

  test("a pointer that says the subagent failed or was killed marks the card failed, on every row that carries it", () => {
    for (const status of ["failed", "killed", "stopped"]) {
      const failed = { text: pointer, isError: true };
      expect(cardOf([...launch("toolu_launch"), userRow("turn-3", pointerXml(status))])).toEqual(failed);
      expect(cardOf([...launch("toolu_launch"), attachment("att-1", pointerXml(status))])).toEqual(failed);
      expect(cardOf([...launch("toolu_launch"), queueRow("enqueue", pointerXml(status))])).toEqual(failed);
    }
  });

  test("a failed pointer and its hand-back leave the report and the failure, whichever arrives first", () => {
    const failed = { text: "LAB-HALF", isError: true };
    const xml = pointerXml("failed");
    const reducer = createClaudeReducer();
    for (const row of [...launch("toolu_launch"), handbackRow("turn-3", "LAB-HALF")]) reducer.push(row);
    expect([...reducer.push(userRow("turn-4", xml)).changed]).toEqual(["turn-1"]);
    expect(cardOf([...launch("toolu_launch"), handbackRow("turn-3", "LAB-HALF"), userRow("turn-4", xml)])).toEqual(failed);
    expect(cardOf([...launch("toolu_launch"), userRow("turn-3", xml), handbackRow("turn-4", "LAB-HALF")])).toEqual(failed);
    // Queued first, handed back in between, then delivered: one pointer, read three times.
    expect(
      cardOf([...launch("toolu_launch"), queueRow("enqueue", xml), handbackRow("turn-3", "LAB-HALF"), queueRow("remove", xml), attachment("att-1", xml)]),
    ).toEqual(failed);
    // A hand-back row read twice does not wash the failure off.
    expect(
      cardOf([...launch("toolu_launch"), handbackRow("turn-3", "LAB-HALF"), userRow("turn-4", xml), handbackRow("turn-3", "LAB-HALF")]),
    ).toEqual(failed);
  });

  test("after a failure, a resumed subagent that completes clears it, whichever of its two rows arrives first", () => {
    const failedRun = [...launch("toolu_launch"), handbackRow("turn-3", "LAB-R1"), userRow("turn-4", pointerXml("failed"))];
    expect(cardOf([...failedRun, handbackRow("turn-5", "LAB-R2"), pointerRow("turn-6", "toolu_sendmessage")])).toEqual({ text: "LAB-R2" });
    expect(cardOf([...failedRun, pointerRow("turn-5", "toolu_sendmessage"), handbackRow("turn-6", "LAB-R2")])).toEqual({ text: "LAB-R2" });
    // And a resumed one that fails is failed in both orders too.
    const doneRun = [...launch("toolu_launch"), handbackRow("turn-3", "LAB-R1"), pointerRow("turn-4", "toolu_launch")];
    const again = pointerXml("failed", "toolu_sendmessage");
    expect(cardOf([...doneRun, handbackRow("turn-5", "LAB-R2"), userRow("turn-6", again)])).toEqual({ text: "LAB-R2", isError: true });
    expect(cardOf([...doneRun, userRow("turn-5", again), handbackRow("turn-6", "LAB-R2")])).toEqual({ text: "LAB-R2", isError: true });
  });

  test("a hand-back with the same words as an earlier report is still the hand-back a pointer leaves alone", () => {
    expect(
      cardOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: "Done." })), handbackRow("turn-4", "Done."), pointerRow("turn-5", "toolu_sendmessage")]),
    ).toEqual({ text: "Done." });
  });

  test("a pointer that says no report came yet leaves the card running until the hand-back", () => {
    const waiting = userRow("turn-3", notification({ toolUseId: "toolu_launch", result: waitingText }));
    const reducer = createClaudeReducer();
    const card = launch("toolu_launch").flatMap((row) => reducer.push(row).added)[0]!;
    expect(reducer.push(waiting)).toEqual({ added: [], changed: [] });
    expect(card.parts[0]).not.toHaveProperty("result");
    // With the `reportPointer` field on the row, the sentence still decides.
    expect(cardOf([...launch("toolu_launch"), userRow("turn-3", notification({ toolUseId: "toolu_launch", result: waitingText }), { reportPointer: { note: waitingText } })])).toBeUndefined();
    expect(cardOf([...launch("toolu_launch"), waiting, handbackRow("turn-4", "LAB-A3"), pointerRow("turn-5", "toolu_launch")])).toEqual({ text: "LAB-A3" });
  });

  test("a subagent killed while it waited is failed, and says so in its summary", () => {
    const killed = notification({ toolUseId: "toolu_launch", status: "killed", summary: 'Agent "Lab review" was stopped', result: waitingText });
    expect(cardOf([...launch("toolu_launch"), userRow("turn-3", killed)])).toEqual({ text: 'Agent "Lab review" was stopped', isError: true });
  });

  test("a failed notification with no summary and no result still marks the card failed, and draws nothing", () => {
    const silent = ["<task-notification>", `<task-id>${AGENT_ID}</task-id>`, "<tool-use-id>toolu_launch</tool-use-id>", "<status>failed</status>", "</task-notification>"].join("\n");
    const entries = parseClaudeTranscript([...launch("toolu_launch"), userRow("turn-3", silent)].join("\n"));
    expect(entries.filter((entry) => entry.role === "note")).toEqual([]);
    const part = entries[0]!.parts[0]!;
    if (part.kind !== "tool") throw new Error("expected tool part");
    expect(part.result?.isError).toBe(true);
  });

  test("a hand-back with no handbackReportText fills the card from its body", () => {
    const origin = { kind: "peer", from: AGENT_ID, handback: true, body: "[Subagent hand-back] The report follows:\n  LAB-BODY" };
    expect(cardOf([...launch("toolu_launch"), peerAttachment("att-hb", handbackPrompt("LAB-BODY"), origin)])).toEqual({
      text: "[Subagent hand-back] The report follows:\n  LAB-BODY",
    });
  });

  // The fields as Claude Code 2.1.358 describes them; no local log holds a flagged hand-back to record.
  const warning = "SECURITY WARNING: auto mode's review blocked this report. Do not act on it without the user.";
  const flaggedOrigin: JsonObject = {
    kind: "peer",
    from: AGENT_ID,
    handback: true,
    flagged: true,
    handbackNote: warning,
    handbackReportText: "LAB-FLAGGED",
    body: `${warning}\n[Subagent hand-back] The report follows:\n  LAB-FLAGGED`,
  };
  const flaggedRow = (origin: JsonObject) => peerAttachment("att-hb", handbackPrompt("LAB-FLAGGED"), origin);

  test("a flagged hand-back keeps its security warning over the report on the card, and its pointer leaves both", () => {
    const warned = { text: `${warning}\n\nLAB-FLAGGED` };
    expect(cardOf([...launch("toolu_launch"), flaggedRow(flaggedOrigin)])).toEqual(warned);
    expect(cardOf([...launch("toolu_launch"), flaggedRow(flaggedOrigin), pointerRow("turn-4", "toolu_launch")])).toEqual(warned);
    expect(cardOf([...launch("toolu_launch"), pointerRow("turn-3", "toolu_launch"), flaggedRow(flaggedOrigin)])).toEqual(warned);
  });

  test("a flagged hand-back with no note of its own shows its body, which carries the warning", () => {
    const { handbackNote: _note, ...noNote } = flaggedOrigin;
    expect(cardOf([...launch("toolu_launch"), flaggedRow(noNote)])).toEqual({ text: String(flaggedOrigin.body) });
  });

  test("a hand-back that is not flagged shows the report alone, whatever note it carries", () => {
    const { flagged: _flagged, ...unflagged } = flaggedOrigin;
    expect(cardOf([...launch("toolu_launch"), flaggedRow(unflagged)])).toEqual({ text: "LAB-FLAGGED" });
  });

  // Recorded 2026-12-23 on Claude Code 2.1.357 in Code Mode, in a throwaway config: REPL wrote the Agent and
  // SendMessage calls as virtual rows, and each return arrived as a notification naming the call that ran it.
  // Only paths are rewritten.
  const CODE_MODE_RESUME = [{"type":"assistant","isVirtual":true,"uuid":"ec281353-22b2-472a-84d6-04d8c92b72e8","timestamp":"2026-12-23T08:59:16.281Z","version":"2.1.357","isSidechain":false,"message":{"role":"assistant","model":"<synthetic>","content":[{"type":"tool_use","id":"repl_ad4246fd-9fad-4728-8860-761f2ba85656","name":"Agent","input":{"subagent_type":"general-purpose","model":"haiku","run_in_background":true,"description":"lab r1","prompt":"Reply with exactly LAB-R1 and nothing else."}}]}},{"type":"user","isVirtual":true,"uuid":"837d15cf-7459-4a83-8292-6202e714cd90","timestamp":"2026-12-23T08:59:16.281Z","version":"2.1.357","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"repl_ad4246fd-9fad-4728-8860-761f2ba85656","content":"","is_error":false}]},"toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"a9d2fb361f98188d5","description":"lab r1","resolvedModel":"claude-haiku-5-5","prompt":"Reply with exactly LAB-R1.","outputFile":"/tmp/claude/tasks/agent.output","canReadOutputFile":true,"canContinueAgent":true}},{"type":"user","uuid":"01e90dcb-8244-4f1e-b0b5-4d58531fd76a","timestamp":"2026-12-23T08:59:19.949Z","version":"2.1.357","isSidechain":false,"promptSource":"system","turnOrigin":"task_notification","origin":{"kind":"task-notification","producer":"session-task","runId":"0mxzwijkx-e56cf268"},"message":{"role":"user","content":"<task-notification>\n<task-id>a9d2fb361f98188d5</task-id>\n<tool-use-id>repl_ad4246fd-9fad-4728-8860-761f2ba85656</tool-use-id>\n<output-file>/tmp/claude/tasks/agent.output</output-file>\n<status>completed</status>\n<summary>Agent \"lab r1\" finished</summary>\n<note>A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.</note>\n<result>LAB-R1</result>\n<usage><subagent_tokens>14564</subagent_tokens><tool_uses>0</tool_uses><duration_ms>2952</duration_ms></usage>\n</task-notification>"}},{"type":"assistant","isVirtual":true,"uuid":"37ad8bb2-73df-41b6-8672-9991f443a6cd","timestamp":"2026-12-23T08:59:21.585Z","version":"2.1.357","isSidechain":false,"message":{"role":"assistant","model":"<synthetic>","content":[{"type":"tool_use","id":"repl_3e44586f-cc56-47f0-a719-37313c68bd3c","name":"SendMessage","input":{"to":"a9d2fb361f98188d5","message":"Now reply with exactly LAB-R2 and nothing else."}}]}},{"type":"user","isVirtual":true,"uuid":"0cd11ce4-1fd7-462b-82df-4afd369fd515","timestamp":"2026-12-23T08:59:21.585Z","version":"2.1.357","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"repl_3e44586f-cc56-47f0-a719-37313c68bd3c","content":"","is_error":false}]},"toolUseResult":{"success":true,"message":"Resuming agent a9d2fb3","resumedAgentId":"a9d2fb361f98188d5","revivedAgentId":"a9d2fb361f98188d5","pin":{"id":"a9d2fb361f98188d5","name":"a9d2fb361f98188d5","ref":"a9606a"}}},{"type":"user","uuid":"5fef6449-a344-441a-815b-fc5c569949e9","timestamp":"2026-12-23T08:59:23.697Z","version":"2.1.357","isSidechain":false,"promptSource":"system","turnOrigin":"task_notification","origin":{"kind":"task-notification","producer":"session-task","runId":"0mxzwinol-4d37a228"},"message":{"role":"user","content":"<task-notification>\n<task-id>a9d2fb361f98188d5</task-id>\n<tool-use-id>repl_3e44586f-cc56-47f0-a719-37313c68bd3c</tool-use-id>\n<output-file>/tmp/claude/tasks/agent.output</output-file>\n<status>completed</status>\n<summary>Agent \"lab r1\" finished</summary>\n<note>A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.</note>\n<result>LAB-R2</result>\n<usage><subagent_tokens>14687</subagent_tokens><tool_uses>0</tool_uses><duration_ms>6377</duration_ms></usage>\n</task-notification>"}}];

  test("a recorded Code Mode run and its SendMessage resume draw a note for each return, the card on the newest", () => {
    const reducer = createClaudeReducer();
    const added = CODE_MODE_RESUME.flatMap((row) => reducer.push(JSON.stringify(row)).added);
    expect(added.filter((entry) => entry.role === "note").map((entry) => entry.parts[0])).toEqual([
      { kind: "text", text: 'Agent "lab r1" finished\n\nLAB-R1' },
      { kind: "text", text: 'Agent "lab r1" finished\n\nLAB-R2' },
    ]);
    const card = added.find((entry) => entry.parts.some((part) => part.kind === "tool" && part.name === "Agent"))!.parts[0]!;
    if (card.kind !== "tool") throw new Error("expected tool part");
    expect(card.result).toEqual({ text: "LAB-R2" });
  });

  test("another session's message taken mid-turn still stays off screen", () => {
    const peer = peerAttachment("att-peer", `<agent-message from="${AGENT_ID}">\nping\n</agent-message>`, { kind: "peer", from: AGENT_ID });
    expect(notesOf([...launch("toolu_launch"), peer])).toEqual([]);
  });
});

describe("ClaudeTranscriptSource.resolveSubagent", () => {
  test("resolves a subagent jsonl inside the parent session folder and refuses symlinks outside the root", async () => {
    const base = join(tmpdir(), `collie-subagent-test-${Date.now()}`);
    const root = join(base, "projects");
    const outside = join(base, "outside.jsonl");
    const proj = join(root, "-Users-test-repo");
    const subDir = join(proj, SESSION_ID, "subagents");
    await mkdir(subDir, { recursive: true });
    await writeFile(join(proj, `${SESSION_ID}.jsonl`), '{"uuid":"u1","type":"user"}\n');
    const subFile = join(subDir, `agent-${AGENT_ID}.jsonl`);
    await writeFile(subFile, '{"uuid":"s1","type":"user","isSidechain":true}\n');
    await writeFile(outside, '{"uuid":"evil"}\n');
    const escapedId = "a1111111111111111";
    await symlink(outside, join(subDir, `agent-${escapedId}.jsonl`));

    try {
      const source = new ClaudeTranscriptSource(root);
      const resolved = await source.resolveSubagent({ kind: "id", value: SESSION_ID }, AGENT_ID);
      expect(resolved).not.toBeNull();
      expect(resolved?.endsWith(`agent-${AGENT_ID}.jsonl`)).toBe(true);

      expect(await source.resolveSubagent({ kind: "id", value: SESSION_ID }, "../etc")).toBeNull();
      expect(await source.resolveSubagent({ kind: "id", value: SESSION_ID }, escapedId)).toBeNull();

      const siblingSession = join(proj, "99999999-9999-4999-8999-999999999999.jsonl");
      await writeFile(siblingSession, "{\"uuid\":\"sibling\"}\n");
      const siblingEscapeId = "a2222222222222222";
      await symlink(siblingSession, join(subDir, `agent-${siblingEscapeId}.jsonl`));
      expect(await source.resolveSubagent({ kind: "id", value: SESSION_ID }, siblingEscapeId)).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// ── Containment, adversarially (PR 504 review) ──────────────────────────────────────────────────
//
// The route's only client-chosen input is `agentId`; the session id comes from the pane's own ref.
// Each case below is a way a path could leave the session's own `subagents/` folder, and each must
// answer null, which the route turns into `available: false`, the same answer as "no such file".
describe("ClaudeTranscriptSource.resolveSubagent — containment", () => {
  const SIBLING_ID = "11111111-2222-4333-8444-555555555555";
  const ref = { kind: "id", value: SESSION_ID } as const;

  async function lab(): Promise<{ base: string; root: string; proj: string; other: string; subDir: string }> {
    const base = join(tmpdir(), `collie-subagent-contain-${process.pid}-${Math.random().toString(16).slice(2)}`);
    const root = join(base, "projects");
    const proj = join(root, "-Users-test-repo");
    const other = join(root, "-Users-test-other");
    const subDir = join(proj, SESSION_ID, "subagents");
    await mkdir(subDir, { recursive: true });
    await mkdir(join(proj, SIBLING_ID, "subagents"), { recursive: true });
    await mkdir(other, { recursive: true });
    await writeFile(join(proj, `${SESSION_ID}.jsonl`), '{"uuid":"u1","type":"user"}\n');
    await writeFile(join(proj, `${SIBLING_ID}.jsonl`), '{"uuid":"u2","type":"user"}\n');
    return { base, root, proj, other, subDir };
  }

  test("an agentId carrying a slash, a dot-dot, a backslash, a NUL or an encoded separator never resolves", async () => {
    const { base, root, subDir } = await lab();
    try {
      // A real file the traversal would land on if the id were joined unchecked.
      await writeFile(join(subDir, "agent-a1234567.jsonl"), '{"uuid":"s1"}\n');
      const source = new ClaudeTranscriptSource(root);
      for (const bad of [
        "a1234567/../a1234567",
        "../subagents/agent-a1234567",
        "a1234567/",
        "/etc/passwd",
        "a1234567\\..",
        "a1234567\u0000",
        "a1234567%2F..",
        "..",
        "a1234567.jsonl",
        "A123456Z",
        `a${"0".repeat(33)}`,
      ]) {
        expect(isAgentId(bad)).toBe(false);
        expect(await source.resolveSubagent(ref, bad)).toBeNull();
      }
      expect(await source.resolveSubagent(ref, "a1234567")).not.toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a symlinked agent file pointing at a sibling session's subagent log is refused", async () => {
    const { base, root, proj, subDir } = await lab();
    try {
      const siblingLog = join(proj, SIBLING_ID, "subagents", "agent-abbbbbbb.jsonl");
      await writeFile(siblingLog, '{"uuid":"sibling-sub"}\n');
      await symlink(siblingLog, join(subDir, "agent-abbbbbbb.jsonl"));
      expect(await new ClaudeTranscriptSource(root).resolveSubagent(ref, "abbbbbbb")).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a symlinked agent file pointing into another project, or outside the root, is refused", async () => {
    const { base, root, other, subDir } = await lab();
    try {
      const otherProject = join(other, "notes.jsonl");
      await writeFile(otherProject, '{"uuid":"other-project"}\n');
      await symlink(otherProject, join(subDir, "agent-acccccc1.jsonl"));
      const outside = join(base, "outside.jsonl");
      await writeFile(outside, '{"uuid":"outside"}\n');
      await symlink(outside, join(subDir, "agent-acccccc2.jsonl"));
      const source = new ClaudeTranscriptSource(root);
      expect(await source.resolveSubagent(ref, "acccccc1")).toBeNull();
      expect(await source.resolveSubagent(ref, "acccccc2")).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a symlinked subagents folder pointing at a sibling session's folder is refused", async () => {
    const { base, root, proj } = await lab();
    try {
      await rm(join(proj, SESSION_ID, "subagents"), { recursive: true });
      await writeFile(join(proj, SIBLING_ID, "subagents", "agent-adddddd1.jsonl"), '{"uuid":"sibling-sub"}\n');
      await symlink(join(proj, SIBLING_ID, "subagents"), join(proj, SESSION_ID, "subagents"));
      expect(await new ClaudeTranscriptSource(root).resolveSubagent(ref, "adddddd1")).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a session folder that is itself a symlink out of the root is refused", async () => {
    const { base, root, proj } = await lab();
    try {
      const away = join(base, "away");
      await mkdir(join(away, "subagents"), { recursive: true });
      await writeFile(join(away, "subagents", "agent-aeeeeee1.jsonl"), '{"uuid":"away"}\n');
      await rm(join(proj, SESSION_ID), { recursive: true });
      await symlink(away, join(proj, SESSION_ID));
      expect(await new ClaudeTranscriptSource(root).resolveSubagent(ref, "aeeeeee1")).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a session id reads the subagent folder beside its OWN log, never another project's", async () => {
    const { base, root, other } = await lab();
    try {
      // The other project holds a folder named after this session with a subagent log in it, but the
      // session's log lives in the first project: the read must not wander across.
      await mkdir(join(other, SESSION_ID, "subagents"), { recursive: true });
      await writeFile(join(other, SESSION_ID, "subagents", "agent-afffffff.jsonl"), '{"uuid":"wrong"}\n');
      expect(await new ClaudeTranscriptSource(root).resolveSubagent(ref, "afffffff")).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("readClaudeSubagent reports a small log as complete", async () => {
    const { base, root, subDir } = await lab();
    try {
      await writeFile(
        join(subDir, "agent-a7777777.jsonl"),
        `${JSON.stringify({ type: "user", uuid: "s1", isSidechain: true, message: { role: "user", content: "hi" } })}\n`,
      );
      const adapter = claudeJournal(root);
      const read = await readClaudeSubagent(adapter, ref, "a7777777");
      expect(read).not.toBeNull();
      expect(read!.fileTruncated).toBe(false);
      expect(read!.entries.length).toBe(1);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
