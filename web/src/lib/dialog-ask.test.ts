import { readFileSync } from "node:fs";
import { join } from "node:path";

import { postAskAnswer } from "./api";
import { parseAnsi } from "./ansi";
import { lineText, splitLines } from "./blocks";
import { answerAsk, cardHashesOf } from "./dialog-ask";
import { liftDialog, readerBlocks } from "./surface/lift";
import type { Ask } from "./surface/surface";
import { displayWidth } from "./text-width";

vi.mock("./liveness", async (importOriginal) => ({ ...(await importOriginal<typeof import("./liveness")>()), isLive: () => true }));
vi.mock("./api", async (importOriginal) => ({ ...(await importOriginal<typeof import("./api")>()), postAskAnswer: vi.fn() }));

const OPTIONS = [{ id: "1", label: "Set as default" }, { id: "2", label: "Use this session only" }, { id: "3", label: "Cancel" }];
const menuAsk = (id: string, hash: string): Ask => ({ id, kind: "menu", options: OPTIONS, channel: "keys", hash });
const HELD = menuAsk("ask-held0000000000", "aaaaaaaaaaaaaa");
const TAP = { card: "menu", index: 1, label: "Use this session only" } as const;

describe("answerAsk with the card's hash (`seen`)", () => {
  const post = vi.mocked(postAskAnswer);
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ outcome: "sent", reason: null, ask: null, surface: null, detail: null, replayed: false });
  });

  it("the held ask has the card's hash: one post under it, no fresh read", async () => {
    const fresh = vi.fn();
    expect(await answerAsk({ paneId: "w1:p1", ask: HELD, tap: TAP, seen: [HELD.hash], fresh })).toEqual({ status: "sent" });
    expect(fresh).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(HELD.id, { pane: "w1:p1", hash: HELD.hash, optionId: "2", origin: "person_tap" }, undefined);
  });

  it("the held ask is another state: the fresh ask with the card's hash is the one posted", async () => {
    const newer = menuAsk("ask-fresh000000000", "bbbbbbbbbbbbbb");
    const fresh = vi.fn(async () => newer);
    expect(await answerAsk({ paneId: "w1:p1", ask: HELD, tap: TAP, seen: [newer.hash], fresh })).toEqual({ status: "sent" });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(newer.id, { pane: "w1:p1", hash: newer.hash, optionId: "2", origin: "person_tap" }, undefined);
  });

  it("the fresh ask is not the card's dialog either: nothing is posted, and the fresh ask comes back", async () => {
    const other = menuAsk("ask-other000000000", "cccccccccccccc");
    const result = await answerAsk({ paneId: "w1:p1", ask: HELD, tap: TAP, seen: ["bbbbbbbbbbbbbb"], fresh: async () => other });
    expect(result).toEqual({ status: "changed", ask: other, why: "card" });
    expect(post).not.toHaveBeenCalled();
  });

  it("a card whose dialog did not lift posts nothing and reads nothing", async () => {
    const fresh = vi.fn();
    expect(await answerAsk({ paneId: "w1:p1", ask: HELD, tap: TAP, seen: null, fresh })).toEqual({ status: "changed", ask: null, why: "card" });
    expect(fresh).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});

// M102 spec 14 decision 3: a hook hold that ends at its limit hands the dialog on the screen to a new
// keys ask. A tap that arrives for the hold's old id gets `ask_gone` with that new ask. The phone used
// to drop the ask and say the dialog was gone; now the card becomes the screen's card in one step.
describe("a tap for a hold that ended while the screen dialog is open", () => {
  const post = vi.mocked(postAskAnswer);
  const HOLD_ASK: Ask = { id: "ask-hold000000000a", kind: "permission", options: [{ id: "1", label: "Yes" }, { id: "2", label: "No" }], channel: "hook", hash: "dddddddddddddd" };
  const SCREEN: Ask = { ...HOLD_ASK, id: "ask-keys000000000b", channel: "keys" };
  const YES = { card: "prompt-select", index: 0, label: "Yes" } as const;

  it("comes back moved, with the screen dialog's ask for the next tap", async () => {
    post.mockReset();
    post.mockResolvedValue({ outcome: "refused", reason: "ask_gone", ask: SCREEN, surface: null, detail: "Collie let the hook go. The dialog on the screen is a new card.", replayed: false });
    expect(await answerAsk({ paneId: "w1:p1", ask: HOLD_ASK, tap: YES, via: "hold-card" })).toEqual({ status: "moved", ask: SCREEN });
  });

  it("with no dialog left on the screen it is gone, as before", async () => {
    post.mockReset();
    post.mockResolvedValue({ outcome: "refused", reason: "ask_gone", ask: null, surface: null, detail: null, replayed: false });
    expect(await answerAsk({ paneId: "w1:p1", ask: HOLD_ASK, tap: YES })).toEqual({ status: "gone" });
  });
});

describe("cardHashesOf", () => {
  const picker = readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", "claude--menu-model-picker.txt"), "utf8");
  const blocks = readerBlocks(splitLines(parseAnsi(picker)), "claude");
  const menu = blocks.find((b) => b.kind === "menu");

  it("is the lifted hash for the card's own model, and null for any other model", () => {
    if (menu?.kind !== "menu") throw new Error("the fixture lifts no menu");
    // The hash this capture had before side panels were cut off a screen.
    expect(cardHashesOf(blocks, menu.menu)?.[0]).toBe("0b6c111b809338");
    expect(cardHashesOf(blocks, { ...menu.menu })).toBeNull();
  });
});

// A menu's footer key commits the highlighted row, so its tap carries the hashes of the card's own dialog.
// The bridge and the phone may read the screen on two sides of a panel opening or closing.
describe("a menu tap while a side panel opens or closes", () => {
  const post = vi.mocked(postAskAnswer);
  const picker = readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", "claude--menu-effort-slider--w80.txt"), "utf8");
  const beside = (raw: string) =>
    raw
      .split(/\r?\n/)
      .map((row) => {
        const width = displayWidth(splitLines(parseAnsi(row)).map(lineText).join(""));
        return `${row}\u001b[0m${" ".repeat(Math.max(0, 230 - width))}\u001b[48;2;63;5;53m│ panel   \u001b[0m`;
      })
      .join("\n");
  const read = (raw: string) => {
    const blocks = readerBlocks(splitLines(parseAnsi(raw)), "claude");
    const menu = blocks.find((b) => b.kind === "menu");
    if (menu?.kind !== "menu") throw new Error("no menu lifted");
    return { hash: liftDialog(blocks)!.hash, seen: cardHashesOf(blocks, menu.menu) };
  };
  const other = picker.replace("Faster", "Slower");

  it.each([
    ["opened since the bridge's read", beside(picker), picker, 1],
    ["closed since the bridge's read", picker, beside(picker), 0],
    ["still open", beside(picker), beside(picker), 0],
    ["open beside another list", other, beside(picker), 1],
  ])("the panel %s", async (_, card, bridge, freshReads) => {
    expect(other).not.toBe(picker);
    post.mockReset();
    post.mockResolvedValue({ outcome: "sent", reason: null, ask: null, surface: null, detail: null, replayed: false });
    const ask: Ask = { id: "ask-menu0000000001", kind: "menu", options: [{ id: "1", label: "Set as default" }], channel: "keys", hash: read(bridge).hash };
    const reads: string[] = [];
    // The bridge's next read sees what the phone sees now, and its ask then carries that screen's hash.
    const fresh = () => {
      reads.push("fresh");
      return Promise.resolve(card === other ? ask : { ...ask, hash: read(card).hash });
    };
    const tap = { card: "menu", index: 0, label: "Set as default" } as const;
    const reply = await answerAsk({ paneId: "w1:p1", ask, tap, seen: read(card).seen, fresh });
    expect(reply.status).toBe(card === other ? "changed" : "sent");
    expect(reads).toHaveLength(freshReads);
    expect(post).toHaveBeenCalledTimes(card === other ? 0 : 1);
  });
});
