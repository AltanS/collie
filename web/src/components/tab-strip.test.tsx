import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { __resetOperatorCommands } from "@/lib/operator-config";
import { __resetShortcutRegistry, runShortcutAction } from "@/lib/shortcuts/registry";
import { server } from "@/test/setup";
import { cn } from "@/lib/utils";
import { TabStrip } from "./tab-strip";
import { STRIP_TAP_TARGET } from "./ui/labelled-strip";
import type { AgentStatus, AgentView, MuxCapability, TabView } from "@/lib/types";
import type { WidthClass } from "@/lib/wide-layout";

// The theme on screen, with its `tabs` word set by the test (lib/tab-look.ts). Left undefined it is the
// real active theme with no `tabs` word, which is the plain look (the default theme itself names `folder`).
interface ThemeTabs {
  word: "plain" | "folder" | undefined;
}
const themeTabs = vi.hoisted((): ThemeTabs => ({ word: undefined }));
vi.mock("@/lib/theme/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/theme/store")>();
  return {
    ...original,
    useActiveTheme: () => {
      const active = original.useActiveTheme();
      // Left undefined, the theme names no `tabs` word: the plain look, as for a theme without the word.
      if (themeTabs.word === undefined) return { ...active, theme: { ...active.theme, surface: { ...active.theme.surface, tabs: undefined } } };
      return { ...active, theme: { ...active.theme, surface: { ...active.theme.surface, tabs: themeTabs.word } } };
    },
  };
});
afterEach(() => {
  themeTabs.word = undefined;
});

// The window's width class (ADR 0120), set by the test. The row steps up with it (tab-strip.tsx § STEP);
// every case that does not set it runs at compact, the phone, as the cases above always did.
interface WindowWidth {
  now: WidthClass;
}
const widthClass = vi.hoisted((): WindowWidth => ({ now: "compact" }));
vi.mock("@/hooks/use-width-class", () => ({ useWidthClass: () => widthClass.now }));
afterEach(() => {
  widthClass.now = "compact";
});

// What the eye reads on a cell: its text without the `aria-hidden` semibold copy each label keeps
// to reserve its width (`StableLabel` in tab-strip.tsx).
function visibleText(el: Element): string {
  let text = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('[aria-hidden="true"]')) text += node.textContent ?? "";
  }
  return text;
}

const tabs: TabView[] = [
  { tabId: "w1:t1", workspaceId: "w1", number: 1, label: "1", focused: true, paneCount: 2 },
  { tabId: "w1:t2", workspaceId: "w1", number: 2, label: "2", focused: false, paneCount: 1 },
  { tabId: "w2:t1", workspaceId: "w2", number: 1, label: "1", focused: false, paneCount: 1 },
];

describe("TabStrip", () => {
  it("renders tabs in snapshot order even when their stable numbers differ", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={[
          { ...tabs[1]!, label: "Second" },
          { ...tabs[0]!, label: "First" },
        ]}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );

    const renderedTabs = screen
      .getAllByRole("button")
      .map((button) => visibleText(button))
      .filter((label) => label === "First" || label === "Second");
    expect(renderedTabs).toEqual(["Second", "First"]);
  });

  // The row draws no name any more — a folder tab announces itself by its shape, which is why the
  // operator asked for the word to go. The NAME is not the word: a run of buttons with no accessible
  // name is what LabelledStrip existed to prevent, so it moved to an aria-label and must stay.
  it("keeps its accessible name while drawing no visible label", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Tabs" })).toBeInTheDocument();
    expect(screen.queryByText("Tabs")).toBeNull();
  });

  // THE ROW MAY NOT OVERHANG THE CONTENT. A tab's `::before` reach used to hang 14px below the row
  // (`before:-bottom-3.5 before:z-[1]` in a `pb-3.5 -mb-3.5` clip room), over the first lines of the
  // chat or terminal, and took the tap off a file-path link there: measured 2026-10-07 at 412x915,
  // `elementFromPoint` over a link under the strip returned the tab's button for 13 of its 20px.
  // jsdom has no layout, so this pins the classes that made it: each tab's reach is the row's own 30px
  // (`before:inset-y-0`), none carries a z-index or a reach below, and the scroller has no bottom
  // padding or negative bottom margin to extend a clip box under the row. The same goes for the
  // square "+" (`TAB_ROW_SQUARE_TAP_TARGET`).
  it("keeps every hit box inside the 44px row, never over the content below", () => {
    const { container } = render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={tabs[0]!.tabId}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    const scroller = container.querySelector<HTMLElement>("nav > div")!;
    expect(scroller.className).not.toMatch(/(?:^|\s)(?:pb-|-mb-)/);
    const cells = screen.getAllByRole("button");
    expect(cells.length).toBeGreaterThan(1);
    for (const cell of cells) {
      expect(cell.className).not.toMatch(/before:-bottom-/);
      expect(cell.className).not.toMatch(/before:z-/);
      expect(cell.className).not.toMatch(/before:-inset-y-\[7px\]/);
    }
    const tab = screen.getByRole("button", { name: "tab 2" });
    expect(tab.className).toMatch(/(?:^|\s)before:inset-y-0(?=\s|$)/);
    expect(tab.className).toMatch(/(?:^|\s)h-11(?=\s|$)/);
    // The phone's "+" is drawn at the floor, a 44px square, the row's whole height (ADR 0171): no border, no reach.
    const plus = screen.getByRole("button", { name: "New tab" });
    expect(plus.className).toMatch(/(?:^|\s)size-11(?=\s|$)/);
    expect(plus.className).not.toMatch(/(?:^|\s)border(?=\s|$)/);
    expect(plus.className).not.toMatch(/before:-inset/);
  });

  // INK AND WEIGHT ARE THE ONLY MARK (option 3 of the 2026-09-23 top-bar deck): the open tab is
  // `text-foreground font-semibold`, the rest `text-muted-foreground font-medium`, and no cell draws
  // a border, an underline, a fill or a radius in either state. Every box-affecting class is
  // identical between the two states, and the weight change is held still by the label's semibold
  // copy. jsdom has no layout, so this pins the mechanism; `e2e/pane-top-bar.spec.ts` measures it.
  it("marks the open tab by ink and weight alone, with the box unchanged on selection", () => {
    const { rerender } = render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    const boxClasses = (el: Element) =>
      el.className
        .split(/\s+/)
        .filter((c) => /^(h-|min-w-|px-|py-|p-|my-|rounded|border)/.test(c))
        .toSorted();

    const inactive = screen.getByRole("button", { name: "tab 2" });
    expect(inactive.className).toContain("text-muted-foreground");
    // The clear type on the phone (ADR 0171): regular weight off the open tab.
    expect(inactive.className).toContain("font-normal");
    const inactiveBox = boxClasses(inactive);
    // No border and no radius at all: there is no box to reserve.
    expect(inactiveBox.filter((c) => /^(rounded|border)/.test(c))).toEqual([]);

    rerender(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t2"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    const active = screen.getByRole("button", { name: "tab 2" });
    expect(active).toHaveAttribute("aria-current", "true");
    expect(boxClasses(active)).toEqual(inactiveBox);
    expect(active.className).toContain("text-foreground");
    expect(active.className).toContain("font-semibold");
    expect(active.className).not.toMatch(/\bbg-primary\b|\bborder-b-2\b|outline-dashed/);
    // Rule E: the label reserves its semibold width in both states, so the weight change cannot
    // re-flow the row.
    expect(active.querySelector('[aria-hidden="true"].font-semibold')?.textContent).toBe("tab 2");
  });

  // NO HORIZONTAL RULE, AND NO HAIRLINE BETWEEN TABS EITHER. Altan, from the phone, on the row this
  // replaced: "the top tabs area has a lot of weird lines now. Completely remove horizontal borders
  // and just have vertical ones for tab items" — and then "the border left is weird": the `divide-x`
  // seam is gone too. The air between tabs is each tab's own padding, so the group has no gap.
  it("draws no horizontal rule of its own and no divider between tabs", () => {
    const { container } = render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t1"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    const nav = container.querySelector("nav")!;
    expect(nav.className).not.toMatch(/\bborder-[tb]\b/);
    expect(nav.className).toContain("bg-chrome");
    const group = nav.querySelector("div > div")!;
    expect(group.className).not.toContain("divide-x");
    expect(group.className).not.toContain("divide-border");
    const open = screen.getByRole("button", { name: "tab 1" });
    expect(open.className).not.toMatch(/\bborder\b/);
  });

  it("shows All plus only this workspace's tabs, and reports selection", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={onSelect}
        onNewTab={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "All" })).toBeInTheDocument();
    // w2's tab (also labelled "1") must be excluded, so there's exactly one "1".
    expect(screen.getAllByRole("button", { name: "tab 1" })).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "tab 2" }));
    expect(onSelect).toHaveBeenCalledWith("w1:t2");
  });

  it("creates a tab in the current workspace", async () => {
    const user = userEvent.setup();
    const onNewTab = vi.fn();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={onNewTab}
      />,
    );
    await user.click(screen.getByRole("button", { name: /new tab/i }));
    expect(onNewTab).toHaveBeenCalledWith("w1");
  });
});

// A POSITIONAL LABEL IS NOT A NAME (lib/pane-name.ts § tabTitle). Herdr labels an unnamed tab "1"
// and zellij calls it "Tab #2"; the tab reads its POSITION instead — "tab 1", "tab 3" — in a
// shade-lighter ink, on every surface alike. Only a tab with no label at all (no name, no digit)
// keeps the dot.
describe("TabStrip — a tab with no name of its own", () => {
  const strip = (label: string) =>
    render(
      <TabStrip
        workspaceId="w1"
        tabs={[{ ...tabs[0]!, label }]}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );

  it("draws its position, in the lighter ink, as the button's own spoken name", () => {
    widthClass.now = "medium";
    const wide = strip("1");
    const tab = screen.getByRole("button", { name: "tab 1" });
    expect(visibleText(tab)).toBe("tab 1");
    expect(visibleText(tab.querySelector('[class*="text-muted-foreground"]')!)).toBe("tab 1");
    wide.unmount();
    // On the phone (the clear type, ADR 0171) the position takes the tab's own muted ink, the lightest ink that
    // holds 4.5:1 there; the regular weight already sets it apart from the open tab.
    widthClass.now = "compact";
    strip("1");
    const phone = screen.getByRole("button", { name: "tab 1" });
    expect(phone.className).toMatch(/(?:^|\s)text-muted-foreground(?=\s|$)/);
    expect(phone.querySelector('[class*="text-muted-foreground/70"]')).toBeNull();
    expect(tab.querySelector(".sr-only")).toBeNull();
  });

  it("treats zellij's own default the same way", () => {
    strip("Tab #3");
    expect(visibleText(screen.getByRole("button", { name: "tab 3" }))).toBe("tab 3");
  });

  it("draws a real name as text, with no dot and no positional ink standing in for it", () => {
    strip("review");
    const tab = screen.getByRole("button", { name: "review" });
    expect(visibleText(tab)).toBe("review");
    expect(tab.querySelector(".sr-only")).toBeNull();
    expect(tab.querySelector('[class*="text-muted-foreground"]')).toBeNull();
  });

  it("keeps the dot only for a tab with no label at all", () => {
    const { container } = strip("");
    const tab = screen.getByRole("button", { name: "" });
    expect(tab.querySelector(".sr-only")?.textContent).toBe("");
    expect(container.querySelector(".rounded-full")).not.toBeNull(); // the dot stands in its place
  });
});

describe("TabStrip — long-press actions", () => {
  // A long-press on a chip reaches the DOM as a `contextmenu` event (Android Chrome / right-click);
  // with both actions wired it opens the actions sheet (rename / close), like the pane strip.
  it("opens the actions sheet on a long-press (contextmenu) when the actions are wired", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    fireEvent.contextMenu(screen.getByRole("button", { name: "tab 2" }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close tab" })).toBeInTheDocument();
  });

  it("the open tab says its menu is open while the sheet stands, and the other tabs say nothing", async () => {
    const user = userEvent.setup();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t2"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    const open = screen.getByRole("button", { name: "tab 2" });
    const other = screen.getByRole("button", { name: "tab 1" });
    expect(open).toHaveAttribute("aria-haspopup", "dialog");
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(open.className).toContain("aria-expanded:bg-(--state-open)");
    expect(other).not.toHaveAttribute("aria-expanded");
    await user.click(open);
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(open).toHaveAttribute("aria-expanded", "true");
    expect(other).not.toHaveAttribute("aria-expanded");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Rename" })).toBeNull());
    expect(open).toHaveAttribute("aria-expanded", "false");
  });

  it("passes a saved copy to the sheet: a note in place of Rename and Close tab", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        savedCopy
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "tab 2" }));
    expect(screen.getByText("Saved copy. Reconnect to make changes.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close tab" })).toBeNull();
  });

  it("stays inert on contextmenu when the actions are not wired", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "tab 2" }));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("stays inert when only onRenamed is wired (both callbacks are required)", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "tab 2" }));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  // Tapping the already-selected tab is otherwise a no-op re-select; with actions wired it opens the
  // same actions sheet a long-press would, so the chip is never a dead tap.
  it("opens the actions sheet on a plain tap of the already-selected tab", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t1"
        onSelect={onSelect}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "tab 1" }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("still switches on a tap of a non-selected tab even with actions wired", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t1"
        onSelect={onSelect}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "tab 2" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("w1:t2");
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  // The two-tap close wiring the call-site fallbacks hang off: long-press → Close tab → confirm hits
  // the bridge and fires the parent's onClosed with the tab id.
  it("closes a tab through a two-tap confirm and reports the closed tab id", async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    let url = "";
    server.use(
      http.post(/\/api\/tab\/[^/]+\/close$/, ({ request }) => {
        url = request.url;
        return HttpResponse.json({ ok: true });
      }),
    );
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected="w1:t1"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={onClosed}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "tab 2" })); // w1:t2, paneCount 1
    await user.click(screen.getByRole("button", { name: "Close tab" }));
    await user.click(screen.getByRole("button", { name: "Tap again to close 1 pane" }));

    await waitFor(() => expect(onClosed).toHaveBeenCalledExactlyOnceWith("w1:t2"));
    expect(url).toContain("/api/tab/w1%3At2/close");
  });

  // The tab label is user text — it must render as a plain text node, never markup (XSS boundary).
  it("renders a markup-looking tab label as literal text, injecting nothing", () => {
    const xss = "<img src=x onerror=alert(1)>";
    render(
      <TabStrip
        workspaceId="w1"
        tabs={[{ tabId: "w1:t1", workspaceId: "w1", number: 1, label: xss, focused: false, paneCount: 1 }]}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: xss })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("TabStrip — status on the chips", () => {
  const chipTabs: TabView[] = [
    { tabId: "w1:t1", workspaceId: "w1", number: 1, label: "code", focused: false, paneCount: 1 },
    { tabId: "w1:t2", workspaceId: "w1", number: 2, label: "empty", focused: false, paneCount: 0 },
  ];
  const pane = (tabId: string, status: AgentStatus, extra: Partial<AgentView> = {}): AgentView => ({
    paneId: `${tabId}:p1`,
    workspaceId: "w1",
    workspaceLabel: "ws",
    workspaceNumber: 1,
    tabId,
    agent: "claude",
    status,
    cwd: "/home/you/ws",
    focused: false,
    ...extra,
  });

  const strip = (agents: AgentView[]) =>
    render(
      <TabStrip
        workspaceId="w1"
        tabs={chipTabs}
        agents={agents}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );

  it("says what's going on in a tab, in words as well as colour", () => {
    strip([pane("w1:t1", "blocked")]);
    expect(screen.getByRole("button", { name: /code/ })).toHaveTextContent("needs you");
  });

  it("reports the most urgent pane when a tab holds several", () => {
    strip([pane("w1:t1", "idle"), { ...pane("w1:t1", "blocked"), paneId: "w1:t1:p2" }]);
    expect(screen.getByRole("button", { name: /code/ })).toHaveTextContent("needs you");
  });

  it("distinguishes a finished-but-unseen tab from a working one", () => {
    // An unseen tab carries the square, not a done dot: the square speaks "unseen".
    const { unmount } = strip([pane("w1:t1", "done", { lastActiveAt: 9, lastSeenAt: 1 })]);
    expect(screen.getByRole("button", { name: /code/ })).toHaveAccessibleName(/unseen/);
    unmount();
    strip([pane("w1:t1", "working")]);
    expect(screen.getByRole("button", { name: /code/ })).toHaveTextContent("working");
  });

  it("says idle rather than staying silent about a quiet tab", () => {
    strip([pane("w1:t1", "idle")]);
    expect(screen.getByRole("button", { name: /code/ })).toHaveTextContent("idle");
  });

  it("reports nothing for a tab with no agents — empty is not idle", () => {
    strip([pane("w1:t1", "idle")]);
    const empty = screen.getByRole("button", { name: /empty/ });
    for (const word of ["idle", "working", "done", "needs you"]) {
      expect(empty).not.toHaveTextContent(word);
    }
  });

  // A CELL NAMES WHAT THE HEADER NAMES (lib/pane-name.ts § tabCellTitle). A one-pane tab reads its
  // pane's name, the word the pane header shows, so the open cell and the header agree. The tab's
  // own label stays where the tab is a real group, where it holds no pane, and where its sole pane
  // has only a kind to its name. And no brand tile any more: the header carries the agent's mark
  // once, and a tile on every cell made the belt read as a list of agents.
  const logos = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('[role="img"]')).map((n) => n.getAttribute("aria-label"));

  it("names a one-pane tab after its pane, the way the header does", () => {
    strip([pane("w1:t1", "working", { sessionName: "plumbing", terminalTitle: "plumbing" })]);
    const cell = screen.getByRole("button", { name: /plumbing/ });
    expect(cell).toHaveTextContent("plumbing");
    expect(cell).not.toHaveTextContent("code");
    expect(screen.queryByRole("button", { name: /code/ })).toBeNull();
  });

  it("keeps the tab label when the sole pane has only a kind to its name", () => {
    strip([pane("w1:t1", "idle")]);
    expect(screen.getByRole("button", { name: /code/ })).not.toHaveTextContent("claude");
  });

  it("keeps the tab label when the tab holds several panes", () => {
    strip([
      pane("w1:t1", "idle", { terminalTitle: "one" }),
      { ...pane("w1:t1", "working", { terminalTitle: "two" }), paneId: "w1:t1:p2" },
    ]);
    expect(screen.getByRole("button", { name: /code/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /one|two/ })).toBeNull();
  });

  it("draws no brand tile on any cell", () => {
    strip([pane("w1:t1", "idle", { terminalTitle: "one" })]);
    expect(logos(screen.getByRole("button", { name: /one/ }))).toEqual([]);
    expect(logos(screen.getByRole("button", { name: /empty/ }))).toEqual([]);
  });

  it("keeps the sole visible parent's name when an unpaned child shares the tab, while reporting blocked status", () => {
    strip([
      pane("w1:t1", "idle", { paneId: "w1:t1:p1", sessionName: "plumbing", terminalTitle: "plumbing" }),
      pane("w1:t1", "blocked", { paneId: "w1:t1:p2", relation: { parent: { paneId: "w1:t1:p1" }, source: "mux" }, unpaned: true, sessionName: "child" }),
    ]);
    const cell = screen.getByRole("button", { name: /plumbing/ });
    expect(cell).toHaveTextContent("plumbing");
    expect(cell).toHaveTextContent("needs you");
    expect(screen.queryByRole("button", { name: /code/ })).toBeNull();
  });

  it("keeps the tab label when inTab has only a named unpaned agent (e.g. shell parent in shellPanes)", () => {
    strip([pane("w1:t1", "working", { paneId: "w1:t1:p2", relation: { parent: { paneId: "w1:t1:p1" }, source: "mux" }, unpaned: true, sessionName: "solo-child" })]);
    const cell = screen.getByRole("button", { name: /code/ });
    expect(cell).toHaveTextContent("code");
    expect(cell).toHaveTextContent("working");
    expect(screen.queryByRole("button", { name: /solo-child/ })).toBeNull();
  });
});

// The "+" gives no feedback while a create is in flight — the operator taps it, nothing visibly
// happens for a beat, and taps again. `creatingTab` is the fix: the caller (agent-chat.tsx,
// space.tsx) computes it from the hook's `creatingTab` set for THIS workspace, and the button
// disables itself and swaps its icon for a spinner rather than staying a live-looking no-op.
describe("TabStrip new-tab busy state", () => {
  it("disables the '+' and shows a spinner while its Space is creating", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        creatingTab
      />,
    );
    const button = screen.getByRole("button", { name: "New tab" });
    expect(button).toBeDisabled();
    expect(button.querySelector(".animate-spin")).not.toBeNull();
  });

  it("stays enabled with a plain plus when not creating", () => {
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "New tab" });
    expect(button).toBeEnabled();
    expect(button.querySelector(".animate-spin")).toBeNull();
  });

  it("a tap while creating never reaches onNewTab", async () => {
    const user = userEvent.setup();
    const onNewTab = vi.fn();
    render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={null}
        onSelect={vi.fn()}
        onNewTab={onNewTab}
        creatingTab
      />,
    );
    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNewTab).not.toHaveBeenCalled();
  });

  // The many-tabs defect (the whole reason `useRevealActive` exists): jsdom lays nothing out, so the
  // hook's own guard (`clientWidth === 0`) makes the MOUNT reveal a no-op here — that path is pinned
  // in `use-reveal-active.test.tsx` instead. What this proves is the WIRING: once the scroller has a
  // stubbed layout, a selection change that lands off-screen calls `scrollTo`, and one that lands
  // on-screen does not. Both buttons already exist in the DOM before the switch (only `aria-current`
  // toggles), so their rects can be stubbed ahead of the re-render that flips the selection.
  function stubRect(el: HTMLElement, rect: { left: number; right: number }): void {
    el.getBoundingClientRect = (): DOMRect => ({
      ...rect,
      top: 0,
      bottom: 0,
      width: rect.right - rect.left,
      height: 0,
      x: rect.left,
      y: 0,
      toJSON: () => ({}),
    });
  }

  it("scrolls the newly active tab into view on a selection change", () => {
    const { container, rerender } = render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={tabs[0]!.tabId}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    // SAFETY: TabStrip always renders one <nav> with one direct <div> scroller child (its own
    // structure — see the component's header comment on the -mx-4/px-4 pairing), so a render never
    // leaves this query unmatched.
    const scroller = container.querySelector<HTMLDivElement>("nav > div")!;
    Object.defineProperty(scroller, "clientWidth", { value: 100, configurable: true });
    scroller.scrollLeft = 0;
    stubRect(scroller, { left: 0, right: 100 });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo;
    const newlyActive = screen.getByRole("button", { name: "tab 2" });
    stubRect(newlyActive, { left: 300, right: 340 }); // well past the scroller's right edge

    rerender(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={tabs[1]!.tabId}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );

    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0]![0].left).toBeGreaterThan(0);
  });

  it("does not scroll when the newly active tab is already on screen", () => {
    const { container, rerender } = render(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={tabs[0]!.tabId}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );
    // SAFETY: TabStrip always renders one <nav> with one direct <div> scroller child (its own
    // structure — see the component's header comment on the -mx-4/px-4 pairing), so a render never
    // leaves this query unmatched.
    const scroller = container.querySelector<HTMLDivElement>("nav > div")!;
    Object.defineProperty(scroller, "clientWidth", { value: 100, configurable: true });
    scroller.scrollLeft = 0;
    stubRect(scroller, { left: 0, right: 100 });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo;
    const newlyActive = screen.getByRole("button", { name: "tab 2" });
    stubRect(newlyActive, { left: 20, right: 60 }); // comfortably inside the visible range

    rerender(
      <TabStrip
        workspaceId="w1"
        tabs={tabs}
        agents={[]}
        selected={tabs[1]!.tabId}
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
      />,
    );

    expect(scrollTo).not.toHaveBeenCalled();
  });
});

// A machine that makes no tab by hand but offers its program's starters (a durable program, M51 spec
// 08): the "+" is drawn only when `starters` is DECLARED, and it opens the New page, not a create.
describe("TabStrip new-tab on a program that offers starters", () => {
  function serve(capabilities: Partial<Record<MuxCapability, boolean>>): void {
    server.use(
      http.get("/api/config", () =>
        HttpResponse.json({
          push: false,
          vapidPublicKey: "",
          mux: { name: "durable", capabilities, unsupportedKeys: [], notes: {} },
        }),
      ),
    );
  }

  beforeEach(() => __resetOperatorCommands());

  it("draws the '+' and sends it to the starters, never to a create", async () => {
    serve({ createTab: false, starters: true });
    const user = userEvent.setup();
    const onNewTab = vi.fn();
    const onNewStarters = vi.fn();
    render(
      <TabStrip workspaceId="w1" tabs={tabs} agents={[]} selected={null} onSelect={vi.fn()} onNewTab={onNewTab} onNewStarters={onNewStarters} />,
    );
    await user.click(await screen.findByRole("button", { name: "New tab" }));
    expect(onNewStarters).toHaveBeenCalledTimes(1);
    expect(onNewTab).not.toHaveBeenCalled();
  });

  it("hides the '+' when the program declared no starters", async () => {
    serve({ createTab: false, starters: false });
    render(
      <TabStrip workspaceId="w1" tabs={tabs} agents={[]} selected={null} onSelect={vi.fn()} onNewTab={vi.fn()} onNewStarters={vi.fn()} />,
    );
    await screen.findByRole("navigation");
    await waitFor(() => expect(screen.queryByRole("button", { name: "New tab" })).toBeNull());
  });

  it("keeps creating a tab where the machine can", async () => {
    serve({ createTab: true, starters: true });
    const user = userEvent.setup();
    const onNewTab = vi.fn();
    const onNewStarters = vi.fn();
    render(
      <TabStrip workspaceId="w1" tabs={tabs} agents={[]} selected={null} onSelect={vi.fn()} onNewTab={onNewTab} onNewStarters={onNewStarters} />,
    );
    await user.click(await screen.findByRole("button", { name: "New tab" }));
    expect(onNewTab).toHaveBeenCalledWith("w1");
    expect(onNewStarters).not.toHaveBeenCalled();
  });
});

// THE KEYBOARD (M108 spec 03): the shortcuts are a second path to the row's own controls, so each is
// offered only where that control is: not on the space page's row (it has an "All" and no tab of its own
// to step from), wrapping at the ends of the row, and not for a "+" the machine does not draw.
describe("TabStrip shortcuts", () => {
  afterEach(() => {
    __resetShortcutRegistry();
    // The last case declares a machine with no plus; the cases after this block must not inherit it.
    __resetOperatorCommands();
  });

  function renderRow(selected: string | null, extra: { onSelect?: () => void; onNewTab?: () => void; allowAll?: boolean } = {}) {
    const onSelect = vi.fn(extra.onSelect);
    const onNewTab = vi.fn(extra.onNewTab);
    render(<TabStrip workspaceId="w1" tabs={tabs} agents={[]} selected={selected} onSelect={onSelect} onNewTab={onNewTab} allowAll={extra.allowAll ?? false} />);
    return { onSelect, onNewTab };
  }

  it("steps to the tab after and before, wrapping at the ends", () => {
    const { onSelect } = renderRow("w1:t1");
    expect(runShortcutAction("next_tab")).toBe(true);
    expect(onSelect).toHaveBeenLastCalledWith("w1:t2");
    expect(runShortcutAction("previous_tab")).toBe(true);
    expect(onSelect).toHaveBeenLastCalledWith("w1:t2");
  });

  it("wraps from the last tab to the first and back", () => {
    const { onSelect } = renderRow("w1:t2");
    runShortcutAction("next_tab");
    expect(onSelect).toHaveBeenLastCalledWith("w1:t1");
  });

  it("has no tab to step to when the space has one", () => {
    render(<TabStrip workspaceId="w2" tabs={tabs} agents={[]} selected="w2:t1" onSelect={vi.fn()} onNewTab={vi.fn()} allowAll={false} />);
    expect(runShortcutAction("next_tab")).toBe(false);
    expect(runShortcutAction("previous_tab")).toBe(false);
  });

  it("opens a tab by its number, and does nothing for the open tab or a number past the row", () => {
    const { onSelect } = renderRow("w1:t1");
    runShortcutAction("switch_tab", 2);
    expect(onSelect).toHaveBeenCalledWith("w1:t2");
    onSelect.mockClear();
    runShortcutAction("switch_tab", 1);
    runShortcutAction("switch_tab", 7);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("makes a new tab the way the plus does", () => {
    const { onNewTab } = renderRow("w1:t1");
    expect(runShortcutAction("new_tab")).toBe(true);
    expect(onNewTab).toHaveBeenCalledWith("w1");
  });

  it("offers nothing on the space page's row", () => {
    const { onSelect, onNewTab } = renderRow(null, { allowAll: true });
    for (const id of ["new_tab", "previous_tab", "next_tab", "switch_tab"] as const) expect(runShortcutAction(id, 1), id).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onNewTab).not.toHaveBeenCalled();
  });

  it("makes no tab where the machine draws no plus", async () => {
    server.use(
      http.get("/api/config", () =>
        HttpResponse.json({ push: false, vapidPublicKey: "", mux: { name: "durable", capabilities: { createTab: false, starters: false }, unsupportedKeys: [], notes: {} } }),
      ),
    );
    const { onNewTab } = renderRow("w1:t1");
    await waitFor(() => expect(screen.queryByRole("button", { name: "New tab" })).toBeNull());
    expect(runShortcutAction("new_tab")).toBe(false);
    expect(onNewTab).not.toHaveBeenCalled();
  });
});

// THE FOLDER LOOK (theme word `tabs: folder`, lib/tab-look.ts). The plain look is pinned by every test
// above; these pin what the word adds, that every tab keeps one box, and that plain stays plain.
describe("TabStrip under the folder look", () => {
  function renderStrip() {
    return render(
      <TabStrip
        workspaceId="w1"
        tabs={[
          { ...tabs[0]!, label: "Alpha" },
          { ...tabs[1]!, label: "Beta" },
        ]}
        agents={[]}
        selected="w1:t1"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        allowAll={false}
      />,
    );
  }
  const open = () => screen.getByRole("button", { name: "Alpha" });
  const other = () => screen.getByRole("button", { name: "Beta" });

  it("fills the open tab with the page colour, a rule on each side and a tab-active top edge", () => {
    themeTabs.word = "folder";
    renderStrip();
    const cls = open().className;
    expect(cls).toMatch(/(?:^|\s)bg-background(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)border-x-\[1px\](?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)border-x-rule(?=\s|$)/);
    expect(cls).toMatch(/shadow-\[inset_0_2px_0_0_var\(--tab-active\)\]/);
    expect(cls).toMatch(/(?:^|\s)rounded-t-sm(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)text-foreground(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)font-semibold(?=\s|$)/);
    // No line below: the fill reaches the row's last pixel row and covers the row's rule.
    expect(cls).not.toMatch(/border-b|border-y|(?:^|\s)border(?=\s|$)/);
  });

  it("draws one rule under the whole row, on the chrome ground", () => {
    themeTabs.word = "folder";
    renderStrip();
    const nav = screen.getByRole("navigation", { name: "Tabs" });
    expect(nav.className).toMatch(/shadow-\[inset_0_-1px_0_0_var\(--rule\)\]/);
    expect(nav.className).toMatch(/(?:^|\s)bg-chrome(?=\s|$)/);
  });

  it("leaves the other tabs unboxed, with transparent side borders so a selection moves nothing", () => {
    themeTabs.word = "folder";
    renderStrip();
    const cls = other().className;
    expect(cls).toMatch(/(?:^|\s)border-x-\[1px\](?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)border-x-transparent(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)text-muted-foreground(?=\s|$)/);
    expect(cls).not.toMatch(/bg-background|shadow-|border-x-rule/);
  });

  it("keeps the phone's folder tab 38px under its 6px of ground, its hit box the row's whole 44px, and the stable label", () => {
    themeTabs.word = "folder";
    renderStrip();
    expect(open().parentElement!.className).toMatch(/(?:^|\s)pt-1\.5(?=\s|$)/);
    expect(screen.getByRole("navigation", { name: "Tabs" }).className).not.toMatch(/(?:^|\s)pt-1\.5(?=\s|$)/);
    for (const tab of [open(), other()]) {
      expect(tab.className).toMatch(/(?:^|\s)h-9\.5(?=\s|$)/);
      expect(tab.className).toMatch(/(?:^|\s)before:inset-y-0(?=\s|$)/);
      expect(tab.className).toMatch(/(?:^|\s)before:-top-1\.5(?=\s|$)/);
      expect(tab.querySelector('[aria-hidden="true"].invisible.font-semibold')).not.toBeNull();
    }
  });

  it("keeps the new-tab button 12px clear of the last tab's card, open or not", () => {
    themeTabs.word = "folder";
    renderStrip();
    expect(screen.getByRole("button", { name: "New tab" }).className).toMatch(/(?:^|\s)ml-3(?=\s|$)/);
  });

  it("draws exactly the plain look when the theme says plain or says nothing", () => {
    themeTabs.word = "plain";
    const plain = renderStrip();
    expect(screen.getByRole("button", { name: "New tab" }).className).not.toMatch(/(?:^|\s)ml-3(?=\s|$)/);
    plain.unmount();
    for (const word of ["plain", undefined] as const) {
      themeTabs.word = word;
      const { unmount } = renderStrip();
      // The one mark plain adds on the phone is the open tab's 2px bar of ink (ADR 0171), never a card.
      expect(open().className).toMatch(/shadow-\[inset_0_-2px_0_0_var\(--foreground\)\]/);
      expect(open().className.replace("shadow-[inset_0_-2px_0_0_var(--foreground)]", "")).not.toMatch(/border-x|shadow-|bg-background|rounded-t/);
      expect(other().className).not.toMatch(/border-x|shadow-/);
      expect(screen.getByRole("navigation", { name: "Tabs" }).className).not.toMatch(/shadow-/);
      unmount();
    }
  });
});

// THE LARGE SCREEN'S BAR (ADR 0171): both theme looks seated on the bar's firm edge (`--edge-firm`). The theme's
// word still picks the look; `bar` only seats it. Pixels and contrast: e2e/strip-head.spec.ts.
describe("TabStrip in the large screen's bar", () => {
  function renderBar() {
    return render(
      <TabStrip
        workspaceId="w1"
        tabs={[
          { ...tabs[0]!, label: "Alpha" },
          { ...tabs[1]!, label: "Beta" },
        ]}
        agents={[]}
        selected="w1:t1"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        allowAll={false}
        bar
      />,
    );
  }
  const open = () => screen.getByRole("button", { name: "Alpha" });
  const other = () => screen.getByRole("button", { name: "Beta" });

  it("folder: the open tab is the page colour inside the firm edge, top and sides, and the row stands on it", () => {
    themeTabs.word = "folder";
    renderBar();
    const cls = open().className;
    expect(cls).toMatch(/(?:^|\s)bg-background(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)border-x-edge-firm(?=\s|$)/);
    expect(cls).toMatch(/shadow-\[inset_0_2px_0_0_var\(--edge-firm\)\]/);
    expect(cls).not.toMatch(/border-x-rule|--tab-active/);
    expect(screen.getByRole("navigation", { name: "Tabs" }).className).toMatch(/shadow-\[inset_0_calc\(var\(--surface-border-width\)\*-1\)_0_0_var\(--edge-firm\)\]/);
  });

  it("plain: no card, a 2px bar of the theme's ink under the open tab, square ends", () => {
    themeTabs.word = "plain";
    renderBar();
    const cls = open().className;
    expect(cls).toMatch(/shadow-\[inset_0_-2px_0_0_var\(--foreground\)\]/);
    expect(cls).not.toMatch(/bg-background|border-x-edge-firm|rounded-md|rounded-t/);
    expect(other().className).not.toMatch(/shadow-\[inset/);
    expect(screen.getByRole("navigation", { name: "Tabs" }).className).not.toMatch(/shadow-/);
  });

  for (const word of ["folder", "plain"] as const) {
    it(`${word}: the open tab is full ink and semibold, every other tab regular in the muted ink with a hover layer`, () => {
      themeTabs.word = word;
      renderBar();
      expect(open().className).toMatch(/(?:^|\s)font-semibold(?=\s|$)/);
      expect(open().className).toMatch(/(?:^|\s)text-foreground(?=\s|$)/);
      const cls = other().className;
      expect(cls).toMatch(/(?:^|\s)font-normal(?=\s|$)/);
      expect(cls).toMatch(/(?:^|\s)text-muted-foreground(?=\s|$)/);
      expect(cls).toMatch(/(?:^|\s)hover:bg-foreground\/10(?=\s|$)/);
      expect(cls).not.toMatch(/font-medium/);
    });
  }

  it("leaves the row outside the bar and off the phone as it was: medium weight, no firm edge", () => {
    themeTabs.word = "folder";
    widthClass.now = "medium";
    render(<TabStrip workspaceId="w1" tabs={[{ ...tabs[0]!, label: "Alpha" }, { ...tabs[1]!, label: "Beta" }]} agents={[]} selected="w1:t1" onSelect={vi.fn()} onNewTab={vi.fn()} allowAll={false} />);
    expect(other().className).toMatch(/(?:^|\s)font-medium(?=\s|$)/);
    expect(open().className).not.toMatch(/edge-firm/);
  });
});

// THE ROW STEPS UP BY WIDTH CLASS (tab-strip.tsx § STEP). jsdom has no layout, so these pin the classes
// that draw each step; `e2e/wide-layout.spec.ts` measures the drawn heights.
describe("TabStrip at each width class", () => {
  function renderStrip() {
    return render(
      <TabStrip
        workspaceId="w1"
        tabs={[
          { ...tabs[0]!, label: "Alpha" },
          { ...tabs[1]!, label: "Beta" },
        ]}
        agents={[]}
        selected="w1:t1"
        onSelect={vi.fn()}
        onNewTab={vi.fn()}
        allowAll={false}
      />,
    );
  }
  const classesOf = (el: Element) => el.className.split(/\s+/).filter(Boolean).toSorted();
  const has = (el: Element, cls: string) =>
    expect(el.className).toMatch(new RegExp(`(?:^|\\s)${cls.replace(/[.[\]]/g, "\\$&")}(?=\\s|$)`));

  it.each([
    ["compact", "h-11", "text-[12px]", "min-w-11", "px-2", "size-11"],
    ["medium", "h-9", "text-[12px]", "min-w-13", "px-2", "size-7"],
    ["expanded", "h-10", "text-[13px]", "min-w-14", "px-2.5", "size-8"],
  ] as const)("draws the %s step: a %s cell of %s type", (step, height, text, minWidth, px, plus) => {
    widthClass.now = step;
    renderStrip();
    for (const name of ["Alpha", "Beta"]) {
      const tab = screen.getByRole("button", { name });
      for (const cls of [height, text, minWidth, px]) has(tab, cls);
      // The hit box is the drawn cell at every step: nothing reaches below the row or into the header.
      has(tab, "before:inset-y-0");
      expect(tab.className).not.toMatch(/before:-inset-y-|before:-bottom-|before:-top-/);
    }
    has(screen.getByRole("button", { name: "New tab" }), plus);
  });

  it("draws the phone's 44px row, class for class (ADR 0171)", () => {
    widthClass.now = "compact";
    renderStrip();
    const cell =
      "relative flex h-11 min-w-11 shrink-0 select-none items-center justify-center gap-1.5 [-webkit-touch-callout:none] whitespace-nowrap px-2 text-[12px] transition-colors before:inset-y-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
    // The ring 4 to 6px inside (`-outline-offset-6`), clear of the bar of ink (ADR 0171 rule 7).
    const open = cn(STRIP_TAP_TARGET, cell, "font-semibold text-foreground", "shadow-[inset_0_-2px_0_0_var(--foreground)]", "focus-visible:-outline-offset-6");
    const other = cn(STRIP_TAP_TARGET, cell, "font-normal text-muted-foreground hover:bg-foreground/10 hover:text-foreground", "focus-visible:-outline-offset-6");
    expect(classesOf(screen.getByRole("button", { name: "Alpha" }))).toEqual(open.split(" ").toSorted());
    expect(classesOf(screen.getByRole("button", { name: "Beta" }))).toEqual(other.split(" ").toSorted());
    const plus = screen.getByRole("button", { name: "New tab" });
    has(plus, "size-11");
    has(plus, "rounded-md");
    expect(screen.getByRole("button", { name: "Alpha" }).parentElement!.className).toMatch(/(?:^|\s)-mx-2(?=\s|$)/);
  });

  it("grows the folder look's padding and its group margin one step with the row", () => {
    themeTabs.word = "folder";
    for (const [step, px, mx] of [
      ["compact", "px-3", "-mx-3"],
      ["medium", "px-3.5", "-mx-3.5"],
      ["expanded", "px-4", "-mx-4"],
    ] as const) {
      widthClass.now = step;
      const { unmount } = renderStrip();
      const open = screen.getByRole("button", { name: "Alpha" });
      has(open, px);
      has(screen.getByRole("button", { name: "Beta" }), px);
      has(open.parentElement!, mx);
      // The plain padding gives way to the folder one: one horizontal padding per cell.
      expect(open.className.split(/\s+/).filter((c) => c.startsWith("px-"))).toEqual([px]);
      unmount();
    }
  });
});
