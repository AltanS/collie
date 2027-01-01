import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadProfiles, profileFor, type Profile, type VersionRange } from "../../web/src/lib/surface/profile.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { muxAck, muxOk } from "../mux/types.ts";
import { ClearService } from "./clear.ts";
import { KeyGate } from "./key-gate.ts";
import { boxMatches, boxMatchesTail } from "./protocol.ts";
import { DIALOG, FakePane, rig, useScratchDir } from "./protocol.rig.ts";

const SENT =
  "This message is long enough that in a small pane it wraps past the height of the Claude Code input box. When that happens Claude Code scrolls the box and draws an up arrow with a count of hidden lines in the top border, and the prompt line with the caret scrolls out of view. Collie looks for that prompt line to find the box, so it cannot find it, and the send stops after typing without pressing Enter.";
const FIXTURE = join(import.meta.dirname, "..", "..", "web", "src", "fixtures", "panes", "claude--v2331-draft-scrolled-up--w59.txt");

describe("Claude Code 2.1.331 box scrolled to `↑ 5 more` after a 404-char send", () => {
  const rows = splitLines(parseAnsi(readFileSync(FIXTURE, "utf8")));
  const read = surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 1, rows, ask: null }, loadProfiles().get("claude")!.idle);

  test("the screen reads as an idle box holding a draft, not unknown/no-match", () => {
    expect(read.frame?.scrolled).toBe(true);
    expect(read.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
  });

  test("S1 confirms the send by the tail: the box shows only the end of what was typed", () => {
    const box = read.frame!.interior.text;
    expect(boxMatches(box, "", [SENT], null)).toBe(false);
    expect(boxMatchesTail(box, "", [SENT])).toBe(true);
    expect(boxMatchesTail(box, "", [SENT.replace("without pressing", "after pressing")])).toBe(false);
  });

  test("a view with no text is the tail of nothing", () => {
    expect(boxMatchesTail("", "", [SENT])).toBe(false);
    expect(boxMatchesTail("   ", "", [SENT])).toBe(false);
  });
});

useScratchDir();

const GREY = (s: string): string => `\u001b[38;2;136;136;136m${s}\u001b[0m`;
const RULE = "─".repeat(40);
/** The draft rows the fake box shows before it scrolls. */
const CAP = 3;

/**
 * A Claude pane whose box scrolls as Claude Code 2.1.331 does: past {@link CAP} draft rows the top edge
 * reads `─── ↑ N more ───`, only the last rows stay in view, and the `❯` row leaves the view.
 */
class ScrolledClaudePane extends FakePane {
  /** A named session's name, which Claude Code 2.1.332 draws at the right end of the top edge, after the mark (field read 2026-12-03). */
  title: string | null = null;
  private edge(lead: string): string {
    const tail = this.title === null ? "" : ` ${this.title} ─`;
    return GREY(lead + "─".repeat(40 - [...lead].length - [...tail].length) + tail);
  }
  override render(): string {
    if (this.dialog !== null || this.box === "") return super.render();
    const rows: string[] = [];
    this.box.split("\n").forEach((line, li) => {
      const chunks = line.length === 0 ? [""] : (line.match(/.{1,38}/gu) ?? [""]);
      chunks.forEach((chunk, ci) => rows.push(li === 0 && ci === 0 ? `❯ ${chunk}` : `  ${chunk}`));
    });
    const out = [...this.transcript, ""];
    if (rows.length <= CAP) out.push(this.edge(""), ...rows, GREY(RULE));
    else {
      const label = `─── ↑ ${String(rows.length - CAP)} more `;
      const shown = rows.slice(-CAP).map((row) => (row.startsWith("❯") ? `  ${row.slice(2)}` : row));
      out.push(this.edge(label), ...shown, GREY(RULE));
    }
    out.push(...this.status);
    return out.join("\n");
  }
}

const LONG = "This message is long enough that it wraps past the height of the input box, so the box scrolls and draws an up arrow.";
const idle = loadProfiles().get("claude")!.idle;
const readOf = (text: string): ReturnType<typeof surfaceOfScreen> =>
  surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 1, rows: splitLines(parseAnsi(text)), ask: null }, idle);

describe("Claude Code 2.1.332 scrolled box of a named session (`─── ↑ 1 more ─── <name> ─`, field read 2026-12-03)", () => {
  // The field screen's shape at 54 columns: the mark and the session name share the top edge.
  const WIDTH = 54;
  const edge = (label: string): string => {
    const lead = `─── ${label} `;
    const tail = " #21 my session ─";
    return GREY(lead + "─".repeat(WIDTH - [...lead].length - [...tail].length) + tail);
  };
  const screenOf = (label: string): string =>
    ["> an earlier question", "", edge(label), "  the tail of the draft", "  and its last row.", GREY("─".repeat(WIDTH)), "  ⏵⏵ bypass permissions on (shift+tab to cycle)"].join("\n");

  test("is the input box, scrolled, though the edge also carries the name", () => {
    const read = readOf(screenOf("↑ 1 more"));
    expect(read.frame?.scrolled).toBe(true);
    expect(read.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
  });

  test("a label that only starts like the mark is no scrolled box", () => {
    for (const label of ["↑ 3 more lines", "↑ 3 moreover"]) expect(readOf(screenOf(label)).frame).toBeNull();
  });
});

describe("a send into a Claude box that scrolls while Collie types", () => {
  test("a held send (draftHolds, as WalkyTalky sends) into a named session's box, whose edge carries the mark and the name: Enter goes, sent", async () => {
    const pane = new ScrolledClaudePane();
    pane.title = "#21 my session";
    const { send } = rig({ pane });
    const answer = await send(LONG, { draftHolds: true });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
  });

  test("an empty box, a long send: the box scrolls, S1 confirms by the tail, Enter goes, sent", async () => {
    const pane = new ScrolledClaudePane();
    const { send } = rig({ pane });
    const answer = await send(LONG);
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(answer.receipt?.detail).toContain("compared those with the end of the text");
    expect(pane.transcript.at(-1)).toBe(`> ${LONG}`);
    expect(pane.box).toBe("");
  });

  test("the same send with one word changed in the view: no Enter", async () => {
    const pane = new ScrolledClaudePane();
    pane.afterInput = (p) => {
      p.box = p.box.replace("up arrow", "up arrows");
    };
    const { send } = rig({ pane });
    const answer = await send(LONG);
    expect(answer.receipt?.outcome).not.toBe("sent");
    expect(pane.keysSeen).not.toContain("Enter");
    expect(pane.transcript.some((row) => row.includes("up arrow"))).toBe(false);
  });

  test("the person's draft ending in blank rows (a scrolled box whose view is blank) is no empty box: refused, no key", async () => {
    const pane = new ScrolledClaudePane();
    const draft = "rm -rf the build folder and then push to main\nsecond line of my own words\n\n\n";
    pane.box = draft;
    const s0 = readOf(pane.render());
    expect(s0.frame?.scrolled).toBe(true);
    expect(s0.frame?.interior.text).toBe("");
    expect(s0.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    const { send } = rig({ pane });
    const answer = await send("yes please");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present", keys: [] });
    expect(pane.calls).toEqual([]);
    expect(pane.box).toBe(draft);
  });

  test("a `↑ N more` row and a rule in the transcript over a dialog make no box: the screen reads as with none", () => {
    const pane = new ScrolledClaudePane();
    pane.transcript = ["> an earlier question", "─── ↑ 5 more ───────────────────────────", "  of view. Collie looks for that prompt", "  typing without pressing Enter.", RULE];
    pane.dialog = DIALOG;
    const read = readOf(pane.render());
    expect(read.frame).toBeNull();
    expect(read.surface).toMatchObject({ turn: "unknown", modal: "unreadable", composer: "unknown" });
  });

  test("Clear on the person's scrolled draft is refused before any key: nothing deleted", async () => {
    const pane = new ScrolledClaudePane();
    const draft = "HEAD my own long draft at the desk, the first part matters and it goes on past the cap of three rows of the box, so more words here, TAIL";
    pane.box = draft;
    const written: string[] = [];
    const mux = {
      readGrid: (paneId: string) => Promise.resolve(muxOk({ paneId, text: pane.render(), truncated: false, revision: 0 })),
      typeText: (_paneId: string, text: string) => {
        written.push(text);
        return Promise.resolve(muxAck());
      },
      writeKeys: (_paneId: string, keys: readonly string[]) => {
        written.push(...keys);
        return Promise.resolve(muxAck());
      },
    };
    const versions: readonly [VersionRange] = [
      { range: "0.0.0 - *", status: "verified", low: "0.0.0", high: null, verifiedThrough: "2.1.331", verifiedOn: "2026-11-24" },
    ];
    const profiles = new Map<string, Profile>([["claude", { ...loadProfiles().get("claude")!, versions }]]);
    const service = new ClearService({
      staleFrame: () => undefined,
      mux,
      gate: new KeyGate(mux),
      profile: (harness: string) => Promise.resolve(profileFor(harness, "2.1.331", { log: () => undefined, profiles })),
      sleep: () => Promise.resolve(),
    });
    const answer = await service.handle("clr-scrolled", "%1", "claude");
    expect(answer).toMatchObject({ kind: "receipt", receipt: { outcome: "refused", reason: "unreadable" }, pressed: false });
    expect(written).toEqual([]);
    expect(pane.box).toBe(draft);
  });
});

// Claude Code 2.1.358 at 80 columns (live, 2026-12-29): after a two-row prompt, a long message was typed and never
// submitted. The prompt's echo, `\u276f ` and its wrapped row, read as a list with a pointer once the box had scrolled.
describe("a long send with the person's own rows on the screen", () => {
  const ECHO = ["\u276f I am working on the release notes for the", "  project. Please just say ready now.", "", "\u25cf Ready.", ""];
  const sent = async (above: readonly string[], text: string) => {
    const pane = new ScrolledClaudePane("claude");
    pane.transcript = [...above];
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000001", text, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    return { receipt, pane };
  };

  test("under the echo of a prompt that wrapped: Enter goes, sent", async () => {
    const { receipt, pane } = await sent(ECHO, LONG);
    expect(receipt).toMatchObject({ outcome: "sent" });
    expect(pane.keysSeen.filter((key) => key === "Enter")).toHaveLength(1);
  });

  test("under a command's echo and its result: Enter goes, sent", async () => {
    const { receipt } = await sent(["\u276f /compact", "  \u23bf  Compacted (ctrl+o to see full summary)", ""], LONG);
    expect(receipt).toMatchObject({ outcome: "sent" });
  });

  // Rows of real dialogs (claude--plan-approval, claude--v2283-fullscreen-plugin-marketplaces-pending), drawn over the
  // box while the text goes in: right under the echo, where they look like more of it, and under a later answer.
  test.each([
    ["a plan's options under the echo", ECHO.slice(0, 2), ["   \u276f 1. Yes, and use auto mode", "     2. Yes, manually approve edits", "     3. Tell Claude what to change", "        shift+tab to approve with this feedback", "", "   ctrl+g to edit in nano"]],
    ["a list with a plain pointer", ECHO, ["\u276f Allow", "  Deny", "", "  Enter to confirm \u00b7 Esc to cancel"]],
    ["a list whose first row is an old message of mine", ["\u276f Allow", "", "\u25cf Ready.", ""], ["\u276f Allow", "  Deny"]],
    ["a wrapped key row alone", ECHO, ["   \u25cf Update 1 marketplace", "", "   Enter to apply changes \u00b7 Esc to", "   cancel"]],
  ])("%s came up while Collie typed: no Enter", async (_name, above, dialog) => {
    const pane = new ScrolledClaudePane("claude");
    pane.transcript = [...above];
    // Once the whole text is in: the probe before it reads the box too.
    pane.afterInput = (p) => {
      if (p.box.length >= LONG.length) p.transcript = [...above, ...dialog];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000002", text: LONG, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe(LONG);
    expect(pane.keysSeen).not.toContain("Enter");
  });

  const list = "Please do these in order, and stop at the first one that fails:\n1. Update the docs.\n2. Run the tests.\n3. Tell me the result.";

  test("a dialog with a gap and more text under it, while Collie typed a list: no Enter", async () => {
    const pane = new ScrolledClaudePane("claude");
    pane.transcript = [...ECHO];
    pane.afterInput = (p) => {
      if (p.box.length >= list.length) p.transcript = [...ECHO, "\u276f Allow", "  Deny", "", "  Enter to confirm \u00b7 Esc to cancel", "", "", "", "one more row", "and another", "and a third"];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000003", text: list, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.keysSeen).not.toContain("Enter");
  });

  // An answer had quoted the dialog word for word, so none of its rows is new when the real one opens.
  test("a dialog whose rows all stood on the screen before the typing: no Enter", async () => {
    const dialog = ["  shell \u00b7 sleep 600", "", "\u276f 1. Exit and stop tasks", "  2. Move to background and exit", "  3. Stay", "", "  Enter to confirm \u00b7 Esc to cancel", "", "\u25cf Ready.", ""];
    const pane = new ScrolledClaudePane("claude");
    pane.transcript = ["", ...ECHO, "", ...dialog];
    let open = false;
    pane.afterInput = (p) => {
      if (p.box.length < LONG.length) return;
      open = true;
      p.transcript = ["", ...dialog];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000006", text: LONG, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(open).toBe(true);
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.keysSeen).not.toContain("Enter");
  });

  // Claude Code lets snow fall over a fresh chat (protocol.snow.test.ts): the rows over the echo differ in every read.
  const snow = (n: number): string[] => [` \u2590\u259b\u2588\u2588\u2588\u259b\u2588   Claude Code v2.1.358${" ".repeat(n)}\u2804 \u273b`, `${" ".repeat(n)}\u2808\u2880  *   /snow to turn off`];

  test("snow falls over the person's own wrapped prompt: Enter goes, sent", async () => {
    const pane = new ScrolledClaudePane("claude");
    let reads = 0;
    pane.beforeRead = () => {
      pane.transcript = [...snow(++reads), ...ECHO, ...pane.transcript.filter((row) => row.startsWith("> "))];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000004", text: LONG, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(receipt).toMatchObject({ outcome: "sent" });
  });

  test("a dialog that comes up under the falling snow: no Enter", async () => {
    const pane = new ScrolledClaudePane("claude");
    let reads = 0;
    pane.beforeRead = () => {
      const dialog = pane.box.length >= LONG.length ? ["\u276f Allow", "  Deny", "", "  Enter to confirm \u00b7 Esc to cancel", ""] : [];
      pane.transcript = [...snow(++reads), ...ECHO, ...dialog];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000005", text: LONG, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.keysSeen).not.toContain("Enter");
  });

  // The snow's marks are `*`, `\u273b` and one-dot braille: an option may start with one.
  test.each([
    [["\u276f Allow", "    Deny"], ["\u276f Allow", "  * Deny"]],
    [["\u276f Allow", "    Deny"], ["\u276f Allow", "  \u273b Deny"]],
    [["\u276f   Allow", "  Deny"], ["\u276f * Allow", "  Deny"]],
    [["\u276f Allow   it", "  Deny"], ["\u276f Allow * it", "  Deny"]],
  ])("the old rows %j, then a dialog that differs by a snow mark %j: no Enter", async (old, dialog) => {
    const pane = new ScrolledClaudePane("claude");
    pane.transcript = [...old, ""];
    pane.afterInput = (p) => {
      if (p.box.length >= LONG.length) p.transcript = [...dialog, ""];
    };
    const { protocol } = rig({ pane, version: "2.1.358" });
    const { receipt } = await protocol.handle({ id: "own-rows-000007", text: LONG, mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.keysSeen.filter((key) => key === "Enter" || key === "Tab")).toEqual([]);
  });

  test("Claude's own survey over the box: Enter goes, sent", async () => {
    const { receipt } = await sent(["\u25cf Ready.", "", "\u25cf How is Claude doing this session? (optional)", "  1: Bad    2: Fine   3: Good   0: Dismiss", ""], LONG);
    expect(receipt).toMatchObject({ outcome: "sent" });
  });

  test("a message that is a list of its own: Enter goes, sent", async () => {
    const { receipt } = await sent(["\u25cf Ready.", ""], list);
    expect(receipt).toMatchObject({ outcome: "sent" });
  });
});
