import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lineText } from "../../blocks";
import { rowsOf, readScreen } from "../../../test/surface-corpus";
import { liftDialog, readerBlocks } from "../../surface/lift";
import { requireProfile } from "../../surface/profile";
import { askOf, isFree } from "../../surface/surface";
import { verifyPromptBinding } from "../../../../../bridge/prompt-binding";
import { DIALOG_CONTRACT } from "../dialog-contract";
import { agyAdapter } from "./index";
import { detectAgyAlertRegion } from "./alert";

// agy 1.5.26 (lab 2026-12-09: a scratch tmux server, tmux 3.7c, 120 by 40, a scratch HOME, a sandbox
// folder, six model turns; account and folder scrubbed at the same cell width), and three screens cut
// from live panes the same day (w130, w131: the transcript above the box replaced by neutral text, the
// names in the rail and the tool call too). Under the box agy draws a rail of subagents, swarms and
// background tasks, and `↓ N more` under the rows it shows. Over the box it draws an alert when a
// subagent waits on the person: `┃ self needs approval for Bash` or `┃ self has a question`.
//
// What each key does there, as the lab saw it:
//  - ctrl+k under `needs approval`: approves at once, the alert goes, the subagent runs on
//    (agy--v1526-subagent-approval to agy--v1526-subagent-approved). With a draft in the box the same,
//    and the draft stays (agy--v1526-subagent-approval-draft to agy--v1526-subagent-approved-draft).
//  - ctrl+k under `has a question`: opens the subagent's view, agy's own question dialog at its foot
//    (agy--v1526-subagent-question to agy--v1526-subagent-question-picker); after the answer the view
//    stays, `esc back` (agy--v1526-subagent-question-answered).
//  - alt+j: opens the subagent's view with its own picker, `1. Yes, approve` / `2. No, deny`
//    (agy--v1526-subagent-view-approval); there `2` denied at once (agy--v1526-subagent-view-denied);
//    Escape leaves the picker and keeps the view (agy--v1526-subagent-view). Sent as one burst,
//    alt+j then 2 then Escape put the `2` into the main box and left the approval waiting
//    (agy--v1526-subagent-approval-draft).

const IDLE = requireProfile("agy").idle;
const LOCAL = join(import.meta.dirname, "fixtures");
const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const rawOf = (name: string) => readFileSync(existsSync(join(LOCAL, name)) ? join(LOCAL, name) : join(PANES, name), "utf8");
const rowsOfFixture = (name: string) => rowsOf(rawOf(name));
const surfaceOf = (name: string) => readScreen(rowsOfFixture(name), "agy", IDLE).surface;
const kindsOf = (name: string) => agyAdapter.buildBlocks(rowsOfFixture(name)).map((block) => block.kind);
/** The blocks the phone builds, the unread-dialog card included. */
const cardsOf = (name: string) => readerBlocks(rowsOfFixture(name), "agy").map((block) => block.kind);

describe("agy 1.5.26: a subagent's alert over the box is a menu card, and the pane reads blocked", () => {
  const ALERTS = [
    ["agy--v1526-subagent-approval--w120.txt", "self needs approval for Bash", "Approve"],
    ["agy--v1526-subagents-approval-two--w120.txt", "self needs approval for Bash", "Approve"],
    ["agy--v1526-subagents-approval-rail--w131.txt", "self needs approval for Bash", "Approve"],
    ["agy--v1526-subagent-approval-draft--w120.txt", "self needs approval for Bash", "Approve"],
    ["agy--v1526-subagent-approval-running--w120.txt", "self needs approval for RunCommand", "Approve"],
    ["agy--v1526-subagent-question--w120.txt", "self has a question", "Answer"],
  ] as const;

  it.each(ALERTS)("%s: one card, titled by the alert, whose one action is ctrl+k", (name, title, label) => {
    const blocks = agyAdapter.buildBlocks(rowsOfFixture(name));
    expect(blocks.map((block) => block.kind)).toEqual(["raw", "menu"]);
    const menu = blocks[1]!;
    if (menu.kind !== "menu") throw new Error("no menu");
    expect(menu.menu.title).toBe(title);
    expect(menu.menu.actions).toEqual([{ label, keys: ["ctrl+k"] }]);
    expect(lineText(menu.lines[0]!).trimEnd()).toBe(` ┃ ${title}`);
    expect(lineText(menu.lines.at(-1)!).trimEnd()).toMatch(/^ ┃ ctrl\+k (?:approve|answer) · alt\+j manage$/u);
  });

  it.each(ALERTS)("%s: the Surface carries the ask (the poll lifts the pane to blocked), and the composer is not ready", (name, _title, label) => {
    const surface = surfaceOf(name);
    const ask = askOf(surface.modal);
    expect(ask).toMatchObject({ kind: "menu", channel: "keys", options: [{ id: "1", label }] });
    expect(ask!.edge).toBeUndefined();
    expect(isFree(surface)).toBe(false);
    expect(agyAdapter.composerReady!(rowsOfFixture(name))).toBe(false);
  });

  it("the ask binds the alert's own rows, the tool call included: another call is another ask", () => {
    const one = liftDialog(readerBlocks(rowsOfFixture("agy--v1526-subagent-approval--w120.txt"), "agy"))!;
    const two = liftDialog(readerBlocks(rowsOfFixture("agy--v1526-subagents-approval-two--w120.txt"), "agy"))!;
    expect(one.region).toContain("● Bash(ls /tmp)");
    expect(two.region).toContain("● Bash(ls /usr)");
    expect(one.hash).not.toBe(two.hash);
  });

  it("the guarded route binds the alert above the box: a declared tail the bridge's verifier needs and takes", () => {
    for (const [name] of ALERTS) {
      const menu = agyAdapter.buildBlocks(rowsOfFixture(name)).find((block) => block.kind === "menu");
      if (menu?.kind !== "menu") throw new Error(name);
      const tail = DIALOG_CONTRACT.menu.tail!(menu.menu);
      expect(tail, name).toBeDefined();
      const raw = rawOf(name);
      expect(verifyPromptBinding(raw, menu.menu.signature, undefined, undefined, tail).ok, name).toBe(true);
      expect(verifyPromptBinding(raw, menu.menu.signature).ok, name).toBe(false);
    }
  });

  it("after ctrl+k the alert is gone: an idle box over the rail, with the draft that was there", () => {
    expect(surfaceOf("agy--v1526-subagent-approved--w120.txt")).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(surfaceOf("agy--v1526-subagent-approved-draft--w120.txt")).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
  });

  it("ctrl+k under a question opens agy's own question dialog, a question card", () => {
    const ask = askOf(surfaceOf("agy--v1526-subagent-question-picker--w120.txt").modal);
    expect(ask).toMatchObject({ kind: "question", options: [{ label: "Red" }, { label: "Blue" }] });
  });

  it("the subagent's view reads as a screen Collie cannot read: the unread card offers Escape", () => {
    for (const name of ["agy--v1526-subagent-view-approval--w120.txt", "agy--v1526-subagent-view--w120.txt", "agy--v1526-subagent-view-denied--w120.txt", "agy--v1526-subagent-question-answered--w120.txt"]) {
      expect(surfaceOf(name).modal, name).toBe("unreadable");
      expect(cardsOf(name), name).toEqual(["unread-dialog"]);
    }
  });

  it("agy's mode notice on the same rail is no alert: it names no ctrl+k", () => {
    const rows = rowsOfFixture("agy--v1526-mode-notice--w120.txt");
    expect(detectAgyAlertRegion(rows)).toBeNull();
    expect(kindsOf("agy--v1526-mode-notice--w120.txt")).not.toContain("menu");
  });

  it("an alert whose key row names another key, or another head, lifts nothing", () => {
    const raw = rawOf("agy--v1526-subagent-approval--w120.txt");
    for (const changed of [raw.replace("approve", "deny"), raw.replace("needs approval for", "wants"), raw.replace("alt+j", "alt+k")]) {
      expect(detectAgyAlertRegion(rowsOf(changed))).toBeNull();
    }
  });

  it("an alert with no box right under it lifts nothing", () => {
    const rows = rowsOfFixture("agy--v1526-subagent-approval--w120.txt");
    const at = rows.findIndex((row) => lineText(row).startsWith(" ┃ ctrl+k"));
    expect(detectAgyAlertRegion([...rows.slice(0, at + 1), ...rowsOf("\n"), ...rows.slice(at + 1)])).toBeNull();
    expect(detectAgyAlertRegion(rows.slice(0, at + 1))).toBeNull();
  });
});

// Live 2026-12-09: a subagent's call, a python heredoc, was taller than the screen. agy drew the call's tail
// and the key row over the box, and the head and its rule were off the top; the rail read `Blocked · Bash`.
// The terminal shows the person those rows and takes ctrl+k there, so the card offers the same one action,
// titled by the key row it prints and bound to the rows on screen. A synthetic screen of the same shape,
// agy--v1526-subagent-approval-tall--w120 (neutral text), in the phone's read (a line of the transcript
// above) and in the bridge's viewport read (the rail from the top row).
describe("agy 1.5.26: an alert taller than the screen", () => {
  const TALL = "agy--v1526-subagent-approval-tall--w120.txt";
  const fromTop = () => rowsOfFixture(TALL).slice(2);

  it.each([
    ["the phone's read", () => rowsOfFixture(TALL)],
    ["the bridge's viewport read", fromTop],
  ] as const)("%s: one card whose one action is ctrl+k, over the rows on screen, wrapped", (_read, rows) => {
    const blocks = agyAdapter.buildBlocks(rows());
    expect(blocks.map((block) => block.kind)).toEqual(blocks.length === 1 ? ["menu"] : ["raw", "menu"]);
    const menu = blocks.at(-1)!;
    if (menu.kind !== "menu") throw new Error("no menu");
    expect(menu.menu.title).toBe("ctrl+k approve · alt+j manage");
    expect(menu.menu.actions).toEqual([{ label: "Approve", keys: ["ctrl+k"] }]);
    expect(menu.menu.wrapRows).toBe(true);
    expect(lineText(menu.lines[0]!).trimEnd()).toBe(' ┃ print("rows written")');
  });

  it("a question's key row gives Answer", () => {
    const rows = rowsOf(rawOf(TALL).replace("approve", "answer"));
    const menu = agyAdapter.buildBlocks(rows).at(-1)!;
    if (menu.kind !== "menu") throw new Error("no menu");
    expect(menu.menu.actions).toEqual([{ label: "Answer", keys: ["ctrl+k"] }]);
  });

  it("the Surface carries the ask: the pane reads blocked and the box takes no text", () => {
    for (const rows of [rowsOfFixture(TALL), fromTop()]) {
      const surface = readScreen(rows, "agy", IDLE).surface;
      expect(askOf(surface.modal)).toMatchObject({ kind: "menu", channel: "keys", options: [{ id: "1", label: "Approve" }] });
      expect(isFree(surface)).toBe(false);
      expect(agyAdapter.composerReady!(rows)).toBe(false);
    }
  });

  it("the phone's read and the bridge's read bind the same rows: one hash", () => {
    const phone = liftDialog(readerBlocks(rowsOfFixture(TALL), "agy"))!;
    const bridge = liftDialog(readerBlocks(fromTop(), "agy"))!;
    expect(phone.hash).toBe(bridge.hash);
    expect(phone.region).toContain("PY)");
  });

  it("another call's tail on screen is another ask", () => {
    const one = liftDialog(readerBlocks(rowsOfFixture(TALL), "agy"))!;
    const two = liftDialog(readerBlocks(rowsOf(rawOf(TALL).replace("rows written", "rows kept")), "agy"))!;
    expect(one.hash).not.toBe(two.hash);
  });

  it("the guarded route binds it above the box, with a declared tail", () => {
    const menu = agyAdapter.buildBlocks(rowsOfFixture(TALL)).at(-1)!;
    if (menu.kind !== "menu") throw new Error("no menu");
    const tail = DIALOG_CONTRACT.menu.tail!(menu.menu);
    expect(tail).toBeDefined();
    expect(verifyPromptBinding(rawOf(TALL), menu.menu.signature, undefined, undefined, tail).ok).toBe(true);
  });

  it("rail rows past the bound above a key row lift no action: rows the card would not show", () => {
    const rows = fromTop();
    const call = rows.slice(0, 4);
    const taller = [...Array.from({ length: 30 }, () => call).flat(), ...rows];
    const region = detectAgyAlertRegion(taller)!;
    expect(region.model.actions).toEqual([]);
  });
});
