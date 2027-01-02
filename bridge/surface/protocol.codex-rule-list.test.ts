import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { idleFor, readScreen, rowsOf } from "../../web/src/test/surface-corpus.ts";
import { FakePane, OFFERED, rig, useScratchDir } from "./protocol.rig.ts";
import { ClearService } from "./clear.ts";

useScratchDir();

const fixtures = join(import.meta.dir, "../../web/src/fixtures");
const capture = (name: string, width = 120): string => readFileSync(
  join(fixtures, "surface", `codex--v0-179-0-${name}--w${width}.txt`), "utf8",
).trimEnd();

// Restore the ghost's faint attribute to recordings that omit viewport styling.
const hint = "Ask Codex to do anything";
const styledHint = (screen: string): string => screen.replace("› " + hint, "› \x1b[2m" + hint + "\x1b[0m");
const empty = capture("empty");

function scene(shown: string, text: string, draft = "") {
  const pane = new FakePane("codex");
  const stem = empty.split("\n").slice(1);
  pane.box = draft;
  pane.beforeRead = (p) => {
    if (p.box === text) p.fixed = shown;
    else if (p.box !== "") {
      const draftRows = p.box.split("\n").map((row, i) => i === 0 ? `› ${row}` : row === "" ? "" : `  ${row}`);
      p.fixed = ["", stem[0], ...draftRows, stem[2], stem[3]].join("\n");
    }
    else p.fixed = [...p.transcript, "", empty].join("\n");
  };
  return rig({ pane, harness: "codex", version: "0.179.0" });
}

test("Send from an empty idle box runs the proof and submits", async () => {
  const text = "Review the checklist";
  const { pane, send } = scene(capture("plain"), text);
  const answer = await send(text);
  expect(answer.receipt?.outcome).toBe("sent");
  expect(pane.keysSeen).toEqual(["Backspace", "Tab"]);
});

for (const width of [48, 120]) {
  test(`Send queues a third message at ${width} columns`, async () => {
    const pane = new FakePane("codex");
    const queued = capture("queued-two", width);
    pane.beforeRead = (p) => {
      p.fixed = p.box === "" ? styledHint(queued) : queued
        .replace("› Ask Codex to do anything", `› ${p.box}`)
        .replace("← for agents · ? for shortcuts", "tab to queue message");
    };
    const { send } = rig({ pane, harness: "codex", version: "0.179.0", promptEdges: false });
    const answer = await send("Third follow-up");
    expect(pane.keysSeen).toEqual(["Backspace", "Tab"]);
    expect(answer.receipt?.outcome).toBe("sent");
  });
}

describe("Codex 0.179.0 queue with an empty status_line setting", () => {
  const text = "Second follow-up";

  test("Send queues a message over the recorded empty box with a message waiting", async () => {
    const pane = new FakePane("codex");
    const queued = capture("empty-status-queued", 48);
    const writes: string[] = [];
    pane.afterInput = (_pane, write) => writes.push(write);
    pane.beforeRead = (current) => {
      if (writes.includes("keys:Tab")) current.fixed = capture("empty-status-after-tab", 48);
      else if (current.box === text) current.fixed = capture("empty-status-draft", 48);
      else current.fixed = current.box === "" ? styledHint(queued) : queued.replace("› Ask Codex to do anything", `› ${current.box || "Ask Codex to do anything"}`);
    };
    const { send } = rig({ pane, harness: "codex", version: "0.179.0", promptEdges: false });
    const answer = await send(text, { fromPhone: true });
    expect(writes).toEqual(["type:⌁", "keys:Backspace", `paste:${text}`, "keys:Tab"]);
    expect(answer.receipt?.outcome).toBe("sent");
  });
});

describe("Codex 0.179.0 command list above the composer", () => {
  for (const width of [48, 54]) {
    for (const rowsHash of [undefined, OFFERED]) {
      test(`Submit refuses recorded /id at ${width} columns (hash: ${rowsHash ?? "none"})`, async () => {
        const { pane, send } = scene(capture("slash-id", width), "/id", "/id");
        const answer = await send("/id", { mode: "submit", rowsHash });
        expect(pane.keysSeen).toEqual([]);
        expect(answer.receipt).toMatchObject({ outcome: "refused" });
        expect(pane.box).toBe("/id");
      });
    }

    test(`Command /id at ${width} columns leaves the paste without choosing /ide`, async () => {
      const { pane, send } = scene(capture("slash-id", width), "/id");
      const answer = await send("/id", { mode: "command" });
      expect(pane.keysSeen).toEqual(["Backspace"]);
      expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "modal_cue" });
      expect(pane.box).toBe("/id");
    });
  }

  const open = [
    ["slash", "/"],
    ["slash-prefix", "/per"],
    ["slash-exact", "/permissions"],
  ] as const;

  for (const [name, text] of open) {
    test(`Submit without a screen hash leaves ${text} and its list alone`, async () => {
      const { pane, send } = scene(capture(name), text, text);
      const answer = await send(text, { mode: "submit" });
      expect(pane.keysSeen).toEqual([]);
      expect(answer.receipt).toMatchObject({ outcome: "refused" });
      expect(pane.box).toBe(text);
    });
  }

  test("pasting /per from empty leaves the partial command typed without Enter", async () => {
    const { pane, send } = scene(capture("slash-prefix"), "/per");
    const answer = await send("/per", { mode: "command" });
    expect(pane.keysSeen).not.toContain("Enter");
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "modal_cue" });
    expect(pane.box).toBe("/per");
  });

  test("Submit with a current screen hash still leaves the active list alone", async () => {
    const { pane, send } = scene(capture("slash-exact"), "/permissions", "/permissions");
    const answer = await send("/permissions", { mode: "submit", rowsHash: OFFERED });
    expect(pane.keysSeen).toEqual([]);
    expect(answer.receipt).toMatchObject({ outcome: "refused" });
  });

  test("Send and Command write nothing when history search owns an empty box", async () => {
    const { pane, send } = rig({ pane: new FakePane("codex"), harness: "codex", version: "0.179.0" });
    pane.fixed = empty.split("\n").slice(0, -1).concat("  reverse-i-search: Review").join("\n");
    for (const mode of ["send", "command"] as const) {
      const answer = await send(mode === "send" ? "hello" : "/status", { mode });
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free" });
    }
    expect(pane.keysSeen).toEqual([]);
  });

  const statusList = capture("status-command").split("\n");

  test("explicit /status from empty selects the exact pointed item", async () => {
    const { pane, send } = scene(statusList.join("\n"), "/status");
    const answer = await send("/status", { mode: "command" });
    expect(pane.keysSeen).toEqual(["Backspace", "Enter"]);
    expect(answer.receipt?.outcome).toBe("sent");
  });

  const [blank, pointed, entry, ...box] = statusList;
  for (const [name, rows] of [
    ["unknown row above", [blank, "unknown", pointed, entry, ...box]],
    ["viewport cut after the boundary", [pointed, entry, ...box]],
    ["duplicate pointer", [blank, pointed, pointed, entry, ...box]],
    ["missing pointer", [blank, entry, ...box]],
    ["different pointer", [blank, pointed!.replace("› ", "  "), entry!.replace(/^ {2}/u, "› "), ...box]],
    ["history search", [blank, pointed, entry, ...box.slice(0, 3), "  reverse-i-search: status"]],
  ] as const) {
    test(`Command leaves /status unsubmitted with ${name}`, async () => {
      const { pane, send } = scene(rows.join("\n"), "/status");
      const answer = await send("/status", { mode: "command" });
      expect(pane.keysSeen).toEqual(["Backspace"]);
      expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "modal_cue" });
    });
  }

  test("ordinary send stops if the row above the box fills after the paste", async () => {
    const text = "Review the checklist";
    const shown = capture("plain").replace(/^\n/u, "new surface content\n");
    const { pane, send } = scene(shown, text);
    const answer = await send(text);
    expect(pane.keysSeen).toEqual(["Backspace"]);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "modal_cue", terminalOnly: true });
    expect(answer.offers).toEqual([]);
    expect(pane.box).toBe(text);
  });
});

describe("occupied boundary on recorded free and draft Codex screens", () => {
  const idle = idleFor("codex");
  const groups = [
    ["panes", /^codex--v0-174-0-.*(?:space|picked|ends-on-form)(?:-spaced)?--w120\.txt$/u],
    ["surface", /^codex--v0-179-0-(?:composer-[de]|(?:empty|plain|numbered|slash-no-match|slash-argument|url|multiline|wrapped)--w120)\.txt$/u],
  ] as const;
  for (const [dir, filter] of groups) {
    for (const file of readdirSync(join(fixtures, dir)).filter((name) => filter.test(name))) {
      test(file, async () => {
        const raw = readFileSync(join(fixtures, dir, file), "utf8").trimEnd();
        const { frame, surface } = readScreen(rowsOf(raw), "codex", idle);
        expect(frame).not.toBeNull();
        expect(surface.composer).toBe(frame!.placeholder ? "empty" : "draft");
        const occupiedDraft = !frame!.placeholder;
        const rows = raw.split("\n");
        const top = frame!.top;
        const beforeBoundary = rows.slice(0, top - 1);
        const box = rows.slice(top, frame!.bottom + 1);
        const boundaries = [
          ...["x", "  › /status", "              description", " ".repeat(57) + "界"]
            .map((row) => beforeBoundary.concat(row)),
          [],
        ];
        for (const boundary of boundaries) {
          const occupied = [...boundary, ...box];
          const pane = new FakePane("codex");
          pane.fixed = occupiedDraft ? occupied.join("\n") : styledHint(occupied.join("\n"));
          expect(readScreen(rowsOf(pane.fixed), "codex", idle).frame?.coveredAbove).toBe(true);
          const { send } = rig({ pane, harness: "codex", version: dir === "panes" ? "0.174.0" : "0.179.0" });
          for (const rowsHash of [undefined, OFFERED]) {
            const answer = await send("hello", { rowsHash });
            expect(answer.receipt).toMatchObject({ outcome: "refused", reason: occupiedDraft ? "terminal_draft" : "not_free" });
            expect(pane.keysSeen).toEqual([]);
          }
        }
      });
    }
  }
});

for (const [name, after, width, text] of [
  ["queued-draft", "queued-twice", 120, "Third message"],
  ["queued-long-draft", "queued-long-after-tab", 120, "More context"],
  ["queued-dots-draft", "queued-dots-after-tab", 120, "More context"],
  ["queued-long-draft", "queued-long-after-tab", 62, "Fifth message"],
  ["queued-clipped-draft", "queued-clipped-after-tab", 62, "Third message"],
  ["queued-clipped-draft", "queued-clipped-after-tab", 120, "Third message"],
  ["queued-remapped-draft", "queued-remapped-after-tab", 120, "Third message"],
] as const) {
  test(`Send queues a follow-up over ${name} at ${width} columns`, async () => {
    const pane = new FakePane("codex");
    const beforeTab = capture(name, width);
    pane.beforeRead = (p) => {
      p.fixed = p.keysSeen.includes("Tab") ? capture(after, width) : beforeTab.replace(`› ${text}`, `› ${p.box || "Ask Codex to do anything"}`);
      if (p.box === "") p.fixed = styledHint(p.fixed);
    };
    const { send } = rig({ pane, harness: "codex", version: "0.179.0", promptEdges: false });
    const answer = await send(text);
    expect(pane.keysSeen).toEqual(["Backspace", "Tab"]);
    expect(answer.receipt?.outcome).toBe("sent");
  });
}

test("an open skill list prevents Send", async () => {
  const { pane, send } = scene(capture("skill-clipped"), "$", "$");
  const answer = await send("hello");
  expect(answer.receipt?.outcome).toBe("refused");
  expect(pane.keysSeen).toEqual([]);
});

test("Send writes no keys when extra text follows the shortcuts footer", async () => {
  const pane = new FakePane("codex");
  pane.fixed = styledHint(capture("queued-two")).replace("? for shortcuts", "? for shortcuts · Esc to cancel");
  const { send } = rig({ pane, harness: "codex", version: "0.179.0", promptEdges: false });
  const answer = await send("Third follow-up");
  expect(pane.keysSeen).toEqual([]);
  expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free" });
});

for (const width of [120, 62]) {
  const draftScreen = capture("queued-long-draft", width);
  const queue = draftScreen.slice(draftScreen.indexOf("• Queued follow-up inputs")).split(/\n─{12,}/u, 1)[0];
  const mention = capture("queued-mention", width);
  for (const [name, screen, draft] of [
    ["slash list", capture("queued-slash", width), "/status"],
    ["mention list", mention, "@REVIEW"],
    // The mention recording shows the overlay from its working row down. Supply the queued rows
    // from the same width above that overlay to check that their presence cannot free the composer.
    ["mention list with visible queue", mention.replace("  Mentions", `\n${queue}\n  Mentions`), "@REVIEW"],
  ] as const) {
    test(`Submit sends no keys with ${name} at ${width} columns`, async () => {
      const { pane, send } = scene(screen, draft, draft);
      for (const rowsHash of [undefined, OFFERED]) {
        const answer = await send(draft, { mode: "submit", rowsHash });
        expect(answer.receipt?.outcome).toBe("refused");
        expect(pane.keysSeen).toEqual([]);
      }
    });
  }
}
import { AuditLog } from "../audit.ts";
import { loadConfig } from "../config.ts";
import type { MuxAdapter } from "../mux/types.ts";
import { keysPane } from "../server.ts";

const draftRefusal = { outcome: "refused", reason: "terminal_draft" } as const;
const historySearch = capture("plain").split("\n").slice(0, -1).concat("  reverse-i-search: Review").join("\n");

describe("a stopped WalkyTalky message", () => {
  const typed = "WalkyTalky from sample: review. Read it: wt_1";

  // The screen hides the box after the paste, so the send stops before its submit key. Then the box shows again.
  const stopped = async (shownAfter: string) => {
    const { pane, send } = scene("", "never in the box");
    const show = pane.beforeRead;
    const writes: string[] = [];
    let hidden = 0;
    pane.afterInput = (_pane, write) => writes.push(write);
    pane.beforeRead = (current) => {
      if (writes.includes(`paste:${typed}`) && ++hidden <= 6) {
        current.box = shownAfter;
        current.fixed = "\n  Your conversation moved to the background.\n\n  Nothing is selected.";
        return;
      }
      show?.(current, current.readsSeen);
    };
    const answer = await send(typed, { draftHolds: true });
    return { answer, pane, writes };
  };

  for (const [name, shownAfter] of [
    ["edited in the terminal", typed.replace("Read it:", "Read\n    it:")],
    ["unchanged", typed],
  ] as const) {
    test(`stays in the box without a Backspace when it is ${name}`, async () => {
      const { answer, pane, writes } = await stopped(shownAfter);
      expect(writes.at(-1)).toBe(`paste:${typed}`);
      expect(pane.box).toBe(shownAfter);
      expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", terminalOnly: true });
    });
  }
});

describe("R15 replay", () => {
  for (const shown of [stripVTControlCharacters(empty), empty.replace(hint, "   ")]) {
    test("a hint without styling or a blank draft cannot prove the box is empty", async () => {
      const pane = new FakePane("codex");
      pane.fixed = shown;
      const writes: string[] = [];
      pane.afterInput = (_pane, write) => writes.push(write);
      const { send } = rig({ pane, harness: "codex", version: "0.179.0" });
      const answer = await send("hello");
      expect(answer.receipt).toMatchObject(draftRefusal);
      expect(writes).toEqual([]);
    });
  }

  test("Submit and Discard leave the edited multiline draft alone with or without a hash", async () => {
    const { pane, send } = scene(capture("multiline"), "alpha\n\n    beta", "alpha beta");
    const { rowsHash } = await send("", { mode: "prepare" });
    expect(rowsHash).toBeTruthy();
    const writes: string[] = [];
    pane.afterInput = (_pane, write) => writes.push(write);
    pane.box = "alpha\n\n    beta";
    const results = [];
    for (const request of [
      { mode: "submit" }, { mode: "submit", rowsHash }, { mode: "discard" }, { mode: "discard", rowsHash },
    ] as const) {
      pane.box = "alpha\n\n    beta";
      results.push((await send("alpha beta", { ...request, fromPhone: true })).receipt);
    }
    expect(writes).toEqual([]);
    for (const receipt of results) expect(receipt).toMatchObject(draftRefusal);
  });

  test("a fresh Send ID cannot submit a draft edited after typed_not_submitted", async () => {
    const { pane, send } = scene(capture("multiline"), "alpha\n\n    beta");
    const read = pane.beforeRead;
    pane.beforeRead = (current) => {
      read?.(current, current.readsSeen);
      if (current.box === "alpha beta") current.fixed = "new surface content\n" + current.fixed!.slice(1);
    };
    const first = await send("alpha beta");
    expect(first.receipt?.outcome).toBe("typed_not_submitted");
    pane.box = "alpha\n\n    beta";
    const writes: string[] = [];
    pane.afterInput = (_pane, write) => writes.push(write);
    const answer = await send("alpha beta");
    expect(writes).toEqual([]);
    expect(answer.receipt).toMatchObject(draftRefusal);
  });

  test("Send, Replace and Append leave a leading-space draft alone", async () => {
    const draft = "  review sample";
    const { pane, send } = scene(capture("leading-spaces"), draft, draft);
    const writes: string[] = [];
    pane.afterInput = (_pane, write) => writes.push(write);
    const first = await send(draft.trim(), { fromPhone: true });
    const second = await send(draft.trim(), { mode: "replace", fromPhone: true, rowsHash: OFFERED });
    const append = await send(draft.trim(), { mode: "append", fromPhone: true, rowsHash: OFFERED });
    expect(writes).toEqual([]);
    expect(first.receipt).toMatchObject(draftRefusal);
    expect(second.receipt).toMatchObject(draftRefusal);
    expect(append.receipt).toMatchObject(draftRefusal);
    expect(first.offers ?? []).toEqual([]);
    expect(pane.box).toBe(draft);
  });

  test("Restore arriving during terminal history search writes nothing", async () => {
    const pane = new FakePane("codex");
    pane.fixed = historySearch;
    const writes: string[] = [];
    pane.afterInput = (_pane, write) => writes.push(write);
    // SAFETY: This route reaches only these mux methods for the supplied request.
    const mux = { readGrid: pane.readGrid, writeKeys: pane.writeKeys } as MuxAdapter;
    const req = new Request("http://local/api/pane/p1/keys", {
      method: "POST", body: JSON.stringify({ keys: ["R", "e"], intent: "restore_draft" }),
    });
    const answer = await keysPane(mux, loadConfig({}), "p1", req, new AuditLog(() => undefined), "phone", "main");
    expect(writes).toEqual([]);
    expect(await answer.json()).toMatchObject({ ok: false, code: "keys.terminal_draft", reason: "terminal_draft" });

    const raw = new Request("http://local/api/pane/p1/keys", {
      method: "POST", body: JSON.stringify({ keys: ["R", "e"] }),
    });
    const manual = await keysPane(mux, loadConfig({}), "p1", raw, new AuditLog(() => undefined), "phone", "main");
    expect(await manual.json()).toMatchObject({ ok: true });
    expect(writes).toEqual(["keys:R,e"]);
  });

  test("Clear leaves a draft alone when the editing cursor is inside it", async () => {
    const draft = "Review the checklist";
    const { pane, deps } = scene(capture("plain"), draft, draft);
    const writes: string[] = [];
    pane.afterInput = (current, write) => {
      writes.push(write);
      if (write === "type:⌁") current.box = "Rev⌁iew the checklist";
    };
    const clear = new ClearService({ ...deps, mux: pane, sleep: () => Promise.resolve() });
    const answer = await clear.handle("r15-clear-mid-draft", "p1", "codex");
    expect(writes).toEqual([]);
    expect(answer).toMatchObject({ kind: "receipt", receipt: draftRefusal });
    expect(pane.box).toBe(draft);
  });
});
