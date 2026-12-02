import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { http, HttpResponse } from "msw";

import { server } from "@/test/setup";
import { __resetOperatorCommands, loadOperatorCommands } from "@/lib/operator-config";
import { PaneStrip } from "./pane-strip";
import type { AgentView } from "@/lib/types";
import type { WidthClass } from "@/lib/wide-layout";

// The theme on screen, with its `tabs` word set by the test (lib/tab-look.ts). Left undefined it is the
// real active theme with no `tabs` word, which is the plain look (the default theme itself names `folder`).
interface ThemeTabs {
  word: "plain" | "folder" | undefined;
}
const themeTabs = vi.hoisted((): ThemeTabs => ({ word: undefined }));
interface WindowWidth {
  now: WidthClass;
}
const widthClass = vi.hoisted((): WindowWidth => ({ now: "compact" }));
vi.mock("@/hooks/use-width-class", () => ({ useWidthClass: () => widthClass.now }));
afterEach(() => {
  widthClass.now = "compact";
});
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

function pane(
  paneId: string,
  agent: string,
  kind: "agent" | "shell" = "agent",
  extra: Partial<AgentView> = {},
): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "proj",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent,
    status: "idle",
    cwd: "/home/proj",
    focused: false,
    kind,
    ...extra,
  };
}

describe("PaneStrip", () => {
  it("renders nothing when the tab holds fewer than two panes", () => {
    const { container } = render(
      <PaneStrip panes={[pane("w1:p1", "claude")]} currentPaneId="w1:p1" onSelect={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("passes a saved copy to the sheet: a long-press shows a note in place of Rename and Close", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
        savedCopy
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: /codex/ }));
    expect(screen.getByText("Saved copy. Reconnect to make changes.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
  });

  it("carries an accessible name, so the row of pills is not an unnamed run of buttons", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Panes" })).toBeInTheDocument();
  });

  it("lists every pane in the tab and marks the current one", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex"), pane("w1:p3", "shell", "shell")]}
        currentPaneId="w1:p2"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("claude")).toBeInTheDocument();
    expect(screen.getByText("codex")).toBeInTheDocument();
    expect(screen.getByText("shell")).toBeInTheDocument(); // shell panes show a "shell" label
    // The current pane (codex / w1:p2) is the one marked active.
    expect(screen.getByRole("button", { name: /codex/ })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: /claude/ })).not.toHaveAttribute("aria-current");
  });

  // ── A PILL IS NUMBERED ONLY WHEN IT HAS TO BE ───────────────────────────────
  // Every pill used to carry the multiplexer's pane id suffix (`p1`, `p3`), whether or not there was
  // anything to tell apart. Altan, reading his own phone: "idk what pN means". The suffix is gone; a
  // pill now carries its 1-based place in the row, and only when a neighbour reads the same.
  it("numbers nothing when every pill already reads differently", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p3", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "claude" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "codex" })).toBeInTheDocument();
    // And no pane id anywhere on the row.
    expect(screen.queryByText(/^p\d+$/)).toBeNull();
  });

  it("numbers two pills that would otherwise read the same, by their place in the row", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p4", "claude"), pane("w1:p9", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    // The position in the row, which is what the reader can see — never the id suffix `p4`.
    expect(screen.getByRole("button", { name: "claude 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "claude 2" })).toBeInTheDocument();
    // The odd one out keeps its clean name: the number answers a question only the twins raise.
    expect(screen.getByRole("button", { name: "codex" })).toBeInTheDocument();
    expect(screen.queryByText("p4")).toBeNull();
  });

  it("shows Claude's /rename session name on a pill when no user label is set", () => {
    render(
      <PaneStrip
        panes={[
          pane("w1:p1", "claude", "agent", { sessionName: "auth-refactor" }),
          // A user label still wins over the session name.
          pane("w1:p2", "claude", "agent", { sessionName: "ignored", paneLabel: "deploy" }),
        ]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("auth-refactor")).toBeInTheDocument();
    expect(screen.getByText("deploy")).toBeInTheDocument();
    expect(screen.queryByText("ignored")).toBeNull();
  });

  // A tmux pane keeps its title after the program that printed it exits, so a bare shell can carry a
  // finished agent's sentence. The pill has one line and it is the pane's NAME, so a stale title has
  // no business on it — the row falls back to what it would say with no title at all.
  it("never names a pill after a stale terminal title", () => {
    render(
      <PaneStrip
        panes={[
          pane("w1:p1", "shell", "shell", {
            terminalTitle: "\u2733 waiting for soak time",
            terminalTitleStale: true,
          }),
          // The control: the same title, still being written by a live program, IS the pill's name.
          pane("w1:p2", "shell", "shell", { terminalTitle: "vim notes.md" }),
        ]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByText(/waiting for soak time/)).toBeNull();
    expect(screen.getByText("shell")).toBeInTheDocument();
    expect(screen.getByText("vim notes.md")).toBeInTheDocument();
  });

  it("fires onSelect with the pane id when a pane is tapped", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={onSelect}
      />,
    );
    await user.click(screen.getByRole("button", { name: /codex/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("w1:p2");
  });

  // A long-press on a pill reaches the DOM as a `contextmenu` event (Android Chrome / right-click);
  // with the write actions wired it opens the actions sheet. This is the path the on-device bug broke.
  it("opens the actions sheet on a long-press (contextmenu) when actions are wired", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    fireEvent.contextMenu(screen.getByRole("button", { name: /codex/ }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
  });

  it("stays inert on contextmenu when the write actions are not wired", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: /codex/ }));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  // Tapping the already-active pill used to be a dead re-navigate (onSelect with the same id it's
  // already on). With actions wired, that tap now opens the same sheet a long-press would — so the
  // pill is never a dead tap.
  it("opens the actions sheet on a plain tap of the ACTIVE pill when actions are wired", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={onSelect}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /claude/ }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("still navigates on a tap of an INACTIVE pill even when actions are wired", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={onSelect}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /codex/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("w1:p2");
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("a tap of the ACTIVE pill still just re-selects (no-op) when actions are NOT wired", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={onSelect}
      />,
    );
    await user.click(screen.getByRole("button", { name: /claude/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("w1:p1");
  });

  // iOS Safari does not scroll a `pointer-events: none` scroller from a `pointer-events: auto`
  // child (https://bugs.webkit.org/show_bug.cgi?id=183870): the row looked fine and did not move
  // under a thumb. jsdom cannot scroll, so this pins the cause: nothing from the scroller down to
  // a pill may opt out of hit-testing, and no z-index lifts any part of the row: nothing of the row
  // overhangs the content below it any more (see the hit-box test beside this one).
  it("lets the scroller take a touch itself, so a sideways swipe scrolls the row on iOS", () => {
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Panes" });
    const pill = screen.getByRole("button", { name: /claude/ });
    const scroller = nav.querySelector<HTMLElement>(".overflow-x-auto")!;
    for (let el: HTMLElement | null = pill; el && el !== nav.parentElement; el = el.parentElement) {
      expect(el.className).not.toMatch(/(?:^|\s)pointer-events-none(?=\s|$)/);
    }
    expect(nav.className).not.toMatch(/(?:^|\s)z-\[/);
    expect(scroller.firstElementChild!.className).not.toMatch(/(?:^|\s)z-\[/);
    expect(scroller.firstElementChild!.contains(pill)).toBe(true);
  });

  // THE STRIP MAY NOT OVERHANG THE CONTENT. A pill's `::before` reach used to hang 18px below the
  // row (`before:-bottom-5`, in an 18px `pb`/`-mb` clip room), which put it over the first lines of
  // the chat or terminal and took the tap off a file-path link there (measured 2026-10-07 with
  // `elementFromPoint`). jsdom has no layout, so this pins the classes that made it: the reach is
  // the row's own height and no more, and the scroller has no bottom padding or negative bottom margin to
  // extend a clip box below the row. On the phone the row is 44px: a 32px pill, 6px of air above and below,
  // and `-inset-y-[7px]` against the pill's padding box (ADR 0171); a wider window keeps the 26px row and
  // `-inset-y-[2px]`.
  it("keeps every pill's hit box inside its row, never over the content below", () => {
    widthClass.now = "medium";
    const wide = render(<PaneStrip panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]} currentPaneId="w1:p1" onSelect={vi.fn()} />);
    for (const pill of screen.getAllByRole("button")) {
      expect(pill.className).toMatch(/(?:^|\s)h-6(?=\s|$)/);
      expect(pill.className).toMatch(/(?:^|\s)before:-inset-y-\[2px\](?=\s|$)/);
    }
    expect(screen.getByRole("navigation", { name: "Panes" }).querySelector(".py-px")).not.toBeNull();
    wide.unmount();
    widthClass.now = "compact";
    render(
      <PaneStrip
        panes={[pane("w1:p1", "claude"), pane("w1:p2", "codex")]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Panes" });
    const scroller = nav.querySelector<HTMLElement>(".overflow-x-auto")!;
    for (const pill of screen.getAllByRole("button")) {
      const cls = pill.className;
      expect(cls).toMatch(/(?:^|\s)h-8(?=\s|$)/);
      expect(cls).toMatch(/(?:^|\s)before:-inset-y-\[7px\](?=\s|$)/);
      expect(cls).not.toMatch(/before:-inset-y-\[2px\]/);
      expect(cls).not.toMatch(/before:-bottom-/);
      expect(cls).not.toMatch(/before:z-/);
    }
    expect(scroller.className).not.toMatch(/(?:^|\s)(?:pb-|-mb-)/);
    expect(nav.querySelector(".py-1\\.5")).not.toBeNull();
  });
});

// THE FOLDER LOOK (theme word `tabs: folder`, lib/tab-look.ts). The default look is pinned by every test
// above; these pin what changes under the word, and that the plain classes are gone with it.
describe("PaneStrip under the folder look", () => {
  const panes = [pane("w1:p1", "claude"), pane("w1:p2", "codex")];
  const open = () => screen.getByRole("button", { name: /claude/ });
  const other = () => screen.getByRole("button", { name: /codex/ });

  it("stands on the page colour instead of the chrome ground", () => {
    themeTabs.word = "folder";
    render(<PaneStrip panes={panes} currentPaneId="w1:p1" onSelect={vi.fn()} />);
    const nav = screen.getByRole("navigation", { name: "Panes" });
    expect(nav.className).toMatch(/(?:^|\s)bg-background(?=\s|$)/);
    expect(nav.className).not.toMatch(/bg-chrome/);
  });

  it("draws the open pane as a tinted, ringed cell in full ink, and no inverted pill", () => {
    themeTabs.word = "folder";
    render(<PaneStrip panes={panes} currentPaneId="w1:p1" onSelect={vi.fn()} />);
    const cls = open().className;
    expect(cls).toMatch(/bg-\[color-mix\(in_oklab,var\(--tab-active\)_14%,var\(--background\)\)\]/);
    expect(cls).toMatch(/(?:^|\s)ring-1(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)ring-inset(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)ring-tab-active(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)text-foreground(?=\s|$)/);
    expect(cls).toMatch(/(?:^|\s)font-semibold(?=\s|$)/);
    expect(cls).not.toMatch(/bg-primary|text-primary-foreground/);
  });

  it("draws the other panes on secondary in the muted ink", () => {
    themeTabs.word = "folder";
    render(<PaneStrip panes={panes} currentPaneId="w1:p1" onSelect={vi.fn()} />);
    expect(other().className).toMatch(/(?:^|\s)bg-secondary(?=\s|$)/);
    expect(other().className).toMatch(/(?:^|\s)text-muted-foreground(?=\s|$)/);
    expect(other().className).not.toMatch(/bg-muted|ring-tab-active/);
  });

  it("keeps the pills' size and hit boxes, so the row does not move", () => {
    themeTabs.word = "folder";
    render(<PaneStrip panes={panes} currentPaneId="w1:p1" onSelect={vi.fn()} />);
    for (const pill of [open(), other()]) {
      expect(pill.className).toMatch(/(?:^|\s)h-8(?=\s|$)/);
      expect(pill.className).toMatch(/(?:^|\s)before:-inset-y-\[7px\](?=\s|$)/);
    }
  });

  it("draws the plain look when the theme says plain or says nothing", () => {
    for (const word of ["plain", undefined] as const) {
      themeTabs.word = word;
      const { unmount } = render(<PaneStrip panes={panes} currentPaneId="w1:p1" onSelect={vi.fn()} />);
      expect(screen.getByRole("navigation", { name: "Panes" }).className).toMatch(/bg-chrome/);
      expect(open().className).toMatch(/(?:^|\s)bg-primary(?=\s|$)/);
      expect(open().className).not.toMatch(/ring-tab-active/);
      unmount();
    }
  });
});

describe("PaneStrip — the seen toggle in a pill's menu", () => {
  it("draws no mark on a pill, and offers Mark as seen only on the sibling pills, never on the pane that is open", async () => {
    server.use(http.get("/api/config", () => HttpResponse.json({ push: false, vapidPublicKey: "", paneSeen: 1 })));
    __resetOperatorCommands();
    await loadOperatorCommands();
    const user = userEvent.setup();
    const onSeenChange = vi.fn();
    render(
      <PaneStrip
        panes={[
          pane("w1:p1", "claude", "agent", { status: "idle", lastActiveAt: 100, lastSeenAt: 200 }),
          pane("w1:p2", "codex", "agent", { status: "done", lastActiveAt: 500, lastSeenAt: 100 }),
        ]}
        currentPaneId="w1:p1"
        onSelect={vi.fn()}
        onRenamed={vi.fn()}
        onClosed={vi.fn()}
        onSeenChange={onSeenChange}
      />,
    );

    // The pill keeps its status dot: an unseen square on it was not asked for (ADR 0201).
    const sibling = screen.getByRole("button", { name: /codex/ });
    expect(sibling.querySelector("svg[aria-label='unseen']")).toBeNull();

    // Tapping the active pill opens its sheet WITHOUT Mark as unseen / Mark as seen.
    await user.click(screen.getByRole("button", { name: "claude" }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark as (un)?seen/ })).toBeNull();
    await user.keyboard("{Escape}");

    // Long-pressing a sibling unseen pill opens its sheet WITH Mark as seen.
    fireEvent.contextMenu(sibling);
    expect(screen.getByRole("button", { name: "Mark as seen" })).toBeInTheDocument();
    __resetOperatorCommands();
  });
});
