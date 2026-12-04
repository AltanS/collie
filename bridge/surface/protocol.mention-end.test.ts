// The Send Protocol and a text that ENDS on a word that opens the harness's file list (ADR 0203, ADR 0208). The
// harness opens its own list for the word at the cursor when it starts with the profile's `opens`, and on Claude
// Code Enter then takes that list's highlight instead of sending.
// A profile whose `mention.end` is `space` gets one space typed after such a text, which closes the list; a
// profile whose end is `submit` (omp) needs nothing, because its submit key ignores the list. The rig is
// `protocol.rig.ts`. Claude Code ships the `space` end since ADR 0208, so these tests use its own block, and take it
// away where a case needs a profile without one.

import { describe, expect, test } from "bun:test";
import type { Profile } from "../../web/src/lib/surface/profile.ts";
import { endsOnMention, mentionAsMessage, withMentionEnd, type SendRequest } from "./protocol.ts";
import { FakePane, neverEscape, omp, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

/** The same profile with no `mention` block: a harness that offers no files. */
const noMention = ({ mention: _mention, ...profile }: Profile): Profile => profile;

/**
 * A Claude box whose own file list is open while the last word is an `@` mention: Enter then takes the
 * list's highlight into the box and sends nothing, as Claude Code's docs say of its `@` list.
 */
function pickerPane(): FakePane {
  const pane = new FakePane("claude");
  const open = (): boolean => /(?:^|\s)@\S+$/u.test(pane.box);
  pane.beforeWrite = (p, what) => {
    if (what === "keys:Enter") p.enterSubmits = !open();
  };
  pane.afterInput = (p, what) => {
    if (what === "keys:Enter" && open()) p.box = p.box.replace(/@\S+$/u, "@docs/");
  };
  return pane;
}

describe("endsOnMention", () => {
  test("a last word of the list sign alone, with a path or a partial name, bare or in double quotes", () => {
    expect(endsOnMention("look at @src/a.ts", "@")).toBe(true);
    expect(endsOnMention("look at @READ", "@")).toBe(true);
    expect(endsOnMention("look at @src/", "@")).toBe(true);
    expect(endsOnMention("look at @", "@")).toBe(true);
    expect(endsOnMention("@a.ts", "@")).toBe(true);
    expect(endsOnMention('look at @"my notes.md"', "@")).toBe(true);
    expect(endsOnMention("look at @file:src/a.ts", "@file:")).toBe(true);
  });

  test("a mention in the middle, an address, a plain path and a trailing space do not end on one", () => {
    expect(endsOnMention("look at @src/a.ts please", "@")).toBe(false);
    expect(endsOnMention("mail me@example.com", "@")).toBe(false);
    expect(endsOnMention("look at src/a.ts", "@")).toBe(false);
    expect(endsOnMention("look at @src/a.ts ", "@")).toBe(false);
    expect(endsOnMention('look at @"unclosed', "@")).toBe(false);
  });

  test("the sign is taken literally", () => {
    expect(endsOnMention("see x.ts", ".")).toBe(false);
    expect(endsOnMention("see .x.ts", ".")).toBe(true);
  });
});

describe("withMentionEnd", () => {
  const request = (over: Partial<SendRequest> = {}): SendRequest => ({ id: "req-mention-0001", text: "look at @src/a.ts", mode: "send", ...over });

  test("adds one space for a typing mode on a space-end profile, and nothing anywhere else", async () => {
    const match = await rig().deps.profile("claude");
    for (const mode of ["send", "command", "append", "replace"] as const) expect(withMentionEnd(request({ mode }), match).text).toBe("look at @src/a.ts ");
    for (const mode of ["submit", "discard"] as const) expect(withMentionEnd(request({ mode }), match).text).toBe("look at @src/a.ts");
    expect(withMentionEnd(request({ secret: true }), match).text).toBe("look at @src/a.ts");
    expect(withMentionEnd(request({ text: "look at @src/a.ts now" }), match).text).toBe("look at @src/a.ts now");
    const plain = await rig({ edit: noMention }).deps.profile("claude");
    expect(withMentionEnd(request(), plain).text).toBe("look at @src/a.ts");
    // A plain-path pick (ADR 0208, Codex): the end reads `opens`, not `lead`. A text that ends on `@word` gets the
    // space; one that ends on the plain path the pick wrote does not, because nothing opened a list.
    const plainPick = await rig({ edit: (profile) => ({ ...profile, mention: { lead: "", opens: "@", quote: "double", end: "space", note: "test" } }) }).deps.profile("claude");
    expect(withMentionEnd(request(), plainPick).text).toBe("look at @src/a.ts ");
    expect(withMentionEnd(request({ text: "look at src/a.ts" }), plainPick).text).toBe("look at src/a.ts");
    expect(withMentionEnd(request(), null).text).toBe("look at @src/a.ts");
  });
});

describe("mentionAsMessage", () => {
  const request = (over: Partial<SendRequest> = {}): SendRequest => ({ id: "req-mention-0002", text: "@README.md", mode: "command", ...over });

  test("a command that starts with the mention lead runs as a send where the profile does not reserve the lead", async () => {
    const match = await omp().deps.profile("omp");
    expect(mentionAsMessage(request(), match).mode).toBe("send");
    expect(mentionAsMessage(request({ text: "  @a.ts @b.ts" }), match).mode).toBe("send");
    expect(mentionAsMessage(request({ text: "/model" }), match).mode).toBe("command");
    expect(mentionAsMessage(request({ text: "!ls" }), match).mode).toBe("command");
    expect(mentionAsMessage(request({ mode: "replace" }), match).mode).toBe("replace");
    expect(mentionAsMessage(request(), null).mode).toBe("command");
  });

  test("a profile that reserves the lead, or names no mention, keeps the command", async () => {
    const reserved = await omp({ edit: (profile) => ({ ...profile, reservedLeads: [...profile.reservedLeads, "@"] }) }).deps.profile("omp");
    expect(mentionAsMessage(request(), reserved).mode).toBe("command");
    // Claude Code's own profile reserves `@` (ADR 0208, the start question): a text that starts with it stays a command.
    const claude = await rig().deps.profile("claude");
    expect(mentionAsMessage(request(), claude).mode).toBe("command");
    const unnamed = await omp({ edit: noMention }).deps.profile("omp");
    expect(mentionAsMessage(request(), unnamed).mode).toBe("command");
  });

  test("the start test reads the list sign, not the lead: a plain-path pick still opens its list on @ (ADR 0208)", async () => {
    const plain = await omp({ edit: (profile) => ({ ...profile, mention: { lead: "", opens: "@", quote: "double", end: "submit", note: "test" } }) }).deps.profile("omp");
    expect(mentionAsMessage(request(), plain).mode).toBe("send");
    expect(mentionAsMessage(request({ text: "README.md" }), plain).mode).toBe("command");
    // Codex's own block: `@` is not in its reservedLeads, so `@README.md` is a message.
    const codex = await rig().deps.profile("codex");
    expect(mentionAsMessage(request(), codex).mode).toBe("send");
  });
});

describe("a send that ends on a mention", () => {
  test("space end: one space goes in after the text, the list closes, Enter sends; the record keeps the text sent", async () => {
    const { send, pane, deps } = rig({ pane: pickerPane() });
    const answer = await send("look at @src/a.ts", { id: "mention-space-01" });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.calls.join("")).toContain("look at @src/a.ts ");
    expect(pane.transcript.at(-1)).toBe("> look at @src/a.ts ");
    expect(pane.box).toBe("");
    expect(deps.store.get("mention-space-01")).toMatchObject({ textHash: deps.store.hashText("look at @src/a.ts"), textLength: 17 });
    neverEscape(pane);
  });

  test("a retry of the same id answers the stored receipt: the text the client sent still matches", async () => {
    const { send, pane } = rig({ pane: pickerPane() });
    await send("look at @src/a.ts", { id: "mention-space-02" });
    const calls = pane.calls.length;
    const again = await send("look at @src/a.ts", { id: "mention-space-02" });
    expect(again.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.calls.length).toBe(calls);
  });

  test("without the block the same text is not sent: Enter took the list's highlight (the case the space prevents)", async () => {
    const { send, pane } = rig({ pane: pickerPane(), edit: noMention });
    const answer = await send("look at @src/a.ts", { id: "mention-none-001" });
    expect(answer.receipt?.outcome).not.toBe("sent");
    expect(pane.transcript.at(-1)).not.toContain("@src/a.ts");
  });

  test("a mention in the middle gets no space", async () => {
    const { send, pane } = rig({ pane: pickerPane() });
    const answer = await send("look at @src/a.ts please", { id: "mention-mid-0001" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.transcript.at(-1)).toBe("> look at @src/a.ts please");
  });

  test("submit end (omp): no space; Ctrl+Q goes out with the text as typed", async () => {
    const { send, pane } = omp();
    const answer = await send("please read @README.md", { id: "mention-omp-0001" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.transcript.at(-1)).toBe(" > please read @README.md");
  });

  test("submit end (omp): a text that starts and ends on a mention, sent as a command by the web, goes out with Ctrl+Q", async () => {
    const { send, pane, deps } = omp();
    const answer = await send("@README.md", { id: "mention-omp-0002", mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.transcript.at(-1)).toBe(" > @README.md");
    expect(deps.store.get("mention-omp-0002")?.mode).toBe("command");
  });
});
