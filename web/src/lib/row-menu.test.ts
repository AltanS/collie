import { canMarkSeen, rowMenu, type RowFacts, type RowKind } from "./row-menu";

const KINDS: readonly RowKind[] = ["list-pane", "sidebar-pane", "pane-pill", "open-pane", "tab"];

// The row menu table (ADR 0201): which entries each kind of row has. Pure, so every rule is asserted here and
// not through a rendered sheet; the sheets' own tests check that they draw what this says.

const SETTLED = { status: "idle", lastActiveAt: 100 } as const;
const base = (kind: RowKind, more: Partial<RowFacts> = {}): RowFacts => ({ kind, pane: SETTLED, paneSeen: 1, branchOff: true, ...more });

describe("rowMenu: the entries of each row kind", () => {
  it("gives the phone's list every pane entry, with Close last", () => {
    expect(rowMenu(base("list-pane"))).toEqual(["pin", "rename", "focus", "branch_off", "mark_seen", "close"]);
  });

  it("gives the sidebar row the whole pane menu, led by Open here and Open beside", () => {
    expect(rowMenu(base("sidebar-pane"))).toEqual(["open_here", "open_beside", "pin", "rename", "focus", "branch_off", "mark_seen", "close"]);
  });

  it("gives a pill the list's entries, and the pane you have open no Mark as unseen", () => {
    expect(rowMenu(base("pane-pill"))).toEqual(rowMenu(base("list-pane")));
    expect(rowMenu(base("open-pane"))).toEqual(["pin", "rename", "focus", "branch_off", "close"]);
    expect(rowMenu(base("pane-pill", { open: true }))).not.toContain("mark_seen");
    expect(rowMenu(base("sidebar-pane", { open: true }))).not.toContain("mark_seen");
  });

  it("gives a tab chip Rename and Close", () => {
    expect(rowMenu({ kind: "tab" })).toEqual(["rename", "close"]);
  });

  it("always ends on Close when Close is there, for every kind", () => {
    for (const kind of KINDS) {
      const entries = rowMenu(base(kind));
      expect({ kind, last: entries.at(-1) }).toEqual({ kind, last: "close" });
    }
  });
});

describe("rowMenu: a fact takes an entry away, and none adds one", () => {
  it("drops a row the machine cannot do, and keeps one it said nothing about", () => {
    expect(rowMenu(base("list-pane", { can: { rename: false, close: false } }))).toEqual(["pin", "focus", "branch_off", "mark_seen"]);
    expect(rowMenu(base("list-pane", { can: {} }))).toEqual(rowMenu(base("list-pane")));
  });

  it("offers a worktree only when the caller can open one and the machine can make one", () => {
    expect(rowMenu(base("list-pane", { branchOff: false }))).not.toContain("branch_off");
    expect(rowMenu(base("list-pane", { can: { worktree: false } }))).not.toContain("branch_off");
  });

  it("offers no pin and no mark for a durable agent's conversation", () => {
    const entries = rowMenu(base("list-pane", { conversation: true }));
    expect(entries).not.toContain("pin");
    expect(entries).not.toContain("mark_seen");
    expect(entries).toContain("close");
  });
});

describe("rowMenu: the seen mark", () => {
  it("is offered only where the machine says it has the route", () => {
    expect(rowMenu(base("list-pane", { paneSeen: undefined }))).not.toContain("mark_seen");
    expect(rowMenu(base("list-pane", { paneSeen: 0 }))).not.toContain("mark_seen");
    expect(rowMenu(base("list-pane", { paneSeen: 1 }))).toContain("mark_seen");
    expect(rowMenu(base("list-pane", { paneSeen: 2 }))).toContain("mark_seen");
  });

  it("needs a finished session the bridge has seen move", () => {
    expect(canMarkSeen({ status: "done", lastActiveAt: 5 })).toBe(true);
    expect(canMarkSeen({ status: "idle", lastActiveAt: 5 })).toBe(true);
    for (const pane of [
      { status: "working", lastActiveAt: 5 },
      { status: "blocked", lastActiveAt: 5 },
      { status: "idle", lastActiveAt: 0 },
      { status: "idle" },
      { status: "idle", lastActiveAt: 5, kind: "shell" },
      { status: "idle", lastActiveAt: 5, trick: true },
    ]) {
      expect({ pane, ok: canMarkSeen(pane) }).toEqual({ pane, ok: false });
    }
  });

  it("is offered to a row with no pane facts never", () => {
    expect(rowMenu({ kind: "list-pane", paneSeen: 1 })).not.toContain("mark_seen");
  });
});

// ADR 0202 (pull request 708): every row's menu moves its row, so a phone never needs a drag.
describe("rowMenu: the Move entries", () => {
  const MIDDLE = { atStart: false, atEnd: false } as const;

  it("are offered to every list row, above Mark seen and Close, where the door says where the row stands", () => {
    // ADR 0201: Mark seen stands right above Close, so the Move entries sit above both.
    for (const kind of ["list-pane", "sidebar-pane", "pane-pill"] as const) {
      const entries = rowMenu(base(kind, { move: MIDDLE }));
      expect(entries.slice(-6)).toEqual(["move_back", "move_forward", "move_start", "move_end", "mark_seen", "close"]);
    }
    expect(rowMenu(base("tab", { move: MIDDLE })).slice(-5)).toEqual(["move_back", "move_forward", "move_start", "move_end", "close"]);
    expect(rowMenu({ kind: "space", move: MIDDLE })).toEqual(["rename", "move_back", "move_forward", "move_start", "move_end"]);
    expect(rowMenu({ kind: "group", move: MIDDLE })).toEqual(["move_back", "move_forward", "move_start", "move_end"]);
  });

  it("are absent with no place: an older bridge, the activity or cache view, the open pane's header menu", () => {
    expect(rowMenu(base("list-pane"))).not.toContain("move_back");
    expect(rowMenu(base("open-pane"))).not.toContain("move_back");
    expect(rowMenu({ kind: "group" })).toEqual([]);
  });

  it("are offered on the open pane's pill, which stands in the pane row", () => {
    expect(rowMenu(base("open-pane", { move: MIDDLE })).slice(-2)).toEqual(["move_end", "close"]);
  });

  it("drop the steps past an edge", () => {
    expect(rowMenu({ kind: "group", move: { atStart: true, atEnd: false } })).toEqual(["move_forward", "move_end"]);
    expect(rowMenu({ kind: "group", move: { atStart: false, atEnd: true } })).toEqual(["move_back", "move_start"]);
    expect(rowMenu({ kind: "group", move: { atStart: true, atEnd: true } })).toEqual([]);
  });
});

// THE TWO ENTRIES OF ADR 0205: put a session under another one, and out of its parent. The table says who gets which; the
// sheet adds the facts it alone knows (the machine's `paneRelation`, the device's right to write).
describe("rowMenu: Move under and Move out", () => {
  const place = (parent: RowFacts["parent"], kind: RowKind = "list-pane") => rowMenu(base(kind, { parent }));

  it("a row that may be placed has Move under, and a child under a person's or a tag's parent also has Move out", () => {
    expect(place({})).toContain("move_under");
    expect(place({})).not.toContain("move_out");
    expect(place({ source: "person" })).toEqual(expect.arrayContaining(["move_under", "move_out"]));
    expect(place({ source: "tag" })).toEqual(expect.arrayContaining(["move_under", "move_out"]));
  });

  it("the multiplexer's record stands: a mux child and an unpaned row have neither", () => {
    expect(place({ source: "mux" })).not.toContain("move_under");
    expect(place({ source: "mux" })).not.toContain("move_out");
    expect(place({ unpaned: true })).not.toContain("move_under");
    expect(place({ source: "tag", unpaned: true })).not.toContain("move_out");
  });

  it("no session to go under means no Move under, and Move out stays", () => {
    expect(place({ source: "person", targets: 0 })).not.toContain("move_under");
    expect(place({ source: "person", targets: 0 })).toContain("move_out");
  });

  it("a door that gives no facts has neither, so the header menu and a list in another order are as they were", () => {
    expect(rowMenu(base("list-pane"))).not.toContain("move_under");
    expect(rowMenu(base("open-pane"))).not.toContain("move_out");
  });

  it("they follow the four Move entries and come before Mark seen and Close, on every pane kind", () => {
    const moves = ["move_back", "move_forward", "move_start", "move_end"] as const;
    for (const kind of ["list-pane", "sidebar-pane", "pane-pill", "open-pane"] as const) {
      const entries = rowMenu(base(kind, { move: { atStart: false, atEnd: false }, parent: { source: "person" } }));
      const at = (e: (typeof entries)[number]) => entries.indexOf(e);
      expect(at("move_under")).toBe(at(moves[3]) + 1);
      expect(at("move_out")).toBe(at("move_under") + 1);
      expect(at("close")).toBeGreaterThan(at("move_out"));
      if (entries.includes("mark_seen")) expect(at("mark_seen")).toBeGreaterThan(at("move_out"));
    }
  });

  it("a tab, a space and a group have neither", () => {
    for (const kind of ["tab", "space", "group"] as const) {
      expect(rowMenu({ kind, parent: { source: "person" } })).not.toContain("move_under");
    }
  });
});
