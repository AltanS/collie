import { act, fireEvent, render } from "@testing-library/react";
import { stubPart } from "@/test/stub";
import { useState } from "react";

import { useAutoScroll } from "./use-auto-scroll";

// use-auto-scroll's stickiness needs a real DOM ref (scrollRef attached to an element) plus a
// ResizeObserver — jsdom has neither the layout nor the observer, so we mount a tiny harness, pin
// the element's scroll metrics by hand, and drive a mocked ResizeObserver's callback ourselves.

type Observed = { el: Element; cb: ResizeObserverCallback };

// Every constructed observer, so tests can fire container and/or content observations.
let observers: Observed[] = [];
class MockResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element) {
    observers.push({ el, cb: this.cb });
  }
  unobserve() {}
  disconnect() {
    observers = observers.filter((o) => o.cb !== this.cb);
  }
}

function setMetrics(
  el: HTMLElement,
  m: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, "scrollHeight", { value: m.scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: m.clientHeight, configurable: true });
  Object.defineProperty(el, "scrollTop", { value: m.scrollTop, configurable: true, writable: true });
}

function Harness({ dep = "constant" }: { dep?: unknown }) {
  const { scrollRef, onScroll } = useAutoScroll<HTMLDivElement>({ dep });
  return (
    <div ref={scrollRef} onScroll={onScroll} data-testid="scroll">
      <div data-testid="content">body</div>
    </div>
  );
}

function GrowingHarness() {
  const [dep, setDep] = useState("a");
  const { scrollRef, onScroll, scrollToBottom } = useAutoScroll<HTMLDivElement>({ dep });
  return (
    <div>
      <div ref={scrollRef} onScroll={onScroll} data-testid="scroll">
        <div data-testid="content">body</div>
      </div>
      <button type="button" onClick={() => setDep("b")} data-testid="grow-dep">
        grow dep
      </button>
      <button type="button" onClick={() => scrollToBottom()} data-testid="jump">
        jump
      </button>
    </div>
  );
}

function ReportingHarness({ onAtBottomChange }: { onAtBottomChange: (b: boolean) => void }) {
  const { scrollRef, onScroll } = useAutoScroll<HTMLDivElement>({ onAtBottomChange });
  return (
    <div ref={scrollRef} onScroll={onScroll} data-testid="scroll">
      <div data-testid="content">body</div>
    </div>
  );
}

function fireResize(el: Element) {
  for (const o of observers.filter((x) => x.el === el)) {
    o.cb([], stubPart<ResizeObserver>({}));
  }
}

describe("useAutoScroll — resize re-pin", () => {
  // jsdom has no Element.scrollTo; the mount-time follow effect calls it, so keep a harmless default
  // on the prototype and shadow it per-test with a spy on the specific element.
  beforeAll(() => {
    if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  });
  beforeEach(() => {
    observers = [];
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-pins to the bottom when the container resizes while following", () => {
    const { getByTestId } = render(<Harness />);
    const el = getByTestId("scroll");
    // Content taller than the viewport; the observer fired on mount is a no-op until we drive it.
    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo;

    // Following by default (autoScroll = true), so a resize snaps the tail back into view — pinned
    // to scrollHeight, NOT a recomputed at-bottom (the shrink already pushed the tail off-screen).
    act(() => fireResize(el));

    expect(scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "auto" });
  });

  it("re-pins when CONTENT grows while following (pane open / AnsiOutput layout)", () => {
    // Opening a pane paints the scroll container at its final flex height first; the terminal
    // mirror's content then grows inside it. That does NOT resize the container — only the child —
    // so stickiness must observe content too, or the view stays stuck at the top of scrollback.
    const { getByTestId } = render(<Harness />);
    const el = getByTestId("scroll");
    const content = getByTestId("content");
    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 0 });
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo;

    act(() => fireResize(content));

    expect(scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "auto" });
  });

  it("does NOT yank the view down on resize when the user has scrolled up", () => {
    const { getByTestId } = render(<Harness />);
    const el = getByTestId("scroll");
    // Scrolled up: 500 - 0 - 200 = 300px from the bottom, past the 24px threshold → not following.
    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 0 });
    fireEvent.scroll(el); // onScroll captures the scrolled-up intent (autoScroll = false)

    const scrollTo = vi.fn();
    el.scrollTo = scrollTo;
    act(() => fireResize(el));

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("pins to the bottom on mount / when dep changes while following", () => {
    const { getByTestId } = render(<GrowingHarness />);
    const el = getByTestId("scroll");
    setMetrics(el, { scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo;

    act(() => fireEvent.click(getByTestId("grow-dep")));

    expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: "auto" });
  });

  it("no-ops without a ResizeObserver (jsdom / older browsers)", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    // Mounting must not throw when the observer is absent — the effect bails on the typeof guard.
    expect(() => render(<Harness />)).not.toThrow();
  });
});

describe("useAutoScroll — resize-induced scroll is not a user scroll (#155)", () => {
  beforeAll(() => {
    if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  });
  beforeEach(() => {
    observers = [];
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps following when the soft keyboard / Keys dock shrinks the container", () => {
    const onAtBottomChange = vi.fn();
    const { getByTestId } = render(<ReportingHarness onAtBottomChange={onAtBottomChange} />);
    const el = getByTestId("scroll");
    el.scrollTo = vi.fn();

    // Settled at the tail: 500 - 300 - 200 = 0px from the bottom.
    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });
    fireEvent.scroll(el);
    expect(onAtBottomChange).toHaveBeenLastCalledWith(true);
    onAtBottomChange.mockClear();

    // The dock opens: the container loses 100px. scrollTop is already below the new maximum, so it
    // is left at 300, but the bottom edge moved and the naive test now reads 500 - 300 - 100 =
    // 100px from the bottom. Nobody scrolled.
    setMetrics(el, { scrollHeight: 500, clientHeight: 100, scrollTop: 300 });
    fireEvent.scroll(el);

    expect(onAtBottomChange).not.toHaveBeenCalledWith(false);
    // And the tail is put back under the new bottom edge.
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "auto" });
  });

  it("keeps following when a docked card leaves and the container grows back (ADR 0059)", () => {
    // The card dock sits below the scroller, so a card arriving shrinks it and a card leaving grows
    // it. The growing half: the browser clamps nothing, but the bottom edge still moved.
    const onAtBottomChange = vi.fn();
    const { getByTestId } = render(<ReportingHarness onAtBottomChange={onAtBottomChange} />);
    const el = getByTestId("scroll");
    el.scrollTo = vi.fn();

    // Pinned at the tail with the card docked: 500 - 400 - 100 = 0px from the bottom.
    setMetrics(el, { scrollHeight: 500, clientHeight: 100, scrollTop: 400 });
    fireEvent.scroll(el);
    onAtBottomChange.mockClear();

    // The card goes: the scroller gains 200px, and the tail is re-pinned rather than read as a scroll.
    setMetrics(el, { scrollHeight: 500, clientHeight: 300, scrollTop: 200 });
    fireEvent.scroll(el);
    expect(onAtBottomChange).not.toHaveBeenCalledWith(false);
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "auto" });
  });

  it("still freezes for a genuine user scroll (container height unchanged)", () => {
    const onAtBottomChange = vi.fn();
    const { getByTestId } = render(<ReportingHarness onAtBottomChange={onAtBottomChange} />);
    const el = getByTestId("scroll");
    el.scrollTo = vi.fn();

    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });
    fireEvent.scroll(el);
    onAtBottomChange.mockClear();

    // Same height, dragged up into backscroll.
    setMetrics(el, { scrollHeight: 500, clientHeight: 200, scrollTop: 0 });
    fireEvent.scroll(el);

    expect(onAtBottomChange).toHaveBeenLastCalledWith(false);
  });
});

// A pane a full-screen program draws (#977): its start is the top row, so the list opens there and
// nothing that arrives moves it.
describe("useAutoScroll — a list that does not follow", () => {
  const scrollTo = vi.fn();
  beforeEach(() => {
    observers = [];
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    Element.prototype.scrollTo = scrollTo;
    scrollTo.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  const seen = vi.fn();
  function Switching({ follow, dep }: { follow?: boolean; dep: string }) {
    const { scrollRef, onScroll, scrollToBottom, scrollToChild, isAtBottom } = useAutoScroll<HTMLDivElement>({ dep, follow, onAtBottomChange: seen });
    return (
      <div>
        <div ref={scrollRef} onScroll={onScroll} data-testid="scroll">
          body
        </div>
        <button type="button" onClick={scrollToBottom} data-testid="jump">
          {isAtBottom ? "at rest" : "away"}
        </button>
        <button type="button" onClick={() => scrollToChild(scrollRef.current, true)} data-testid="child">
          child
        </button>
      </div>
    );
  }
  const TOP = [{ top: 0, behavior: "auto" }];

  it("opens at the top and stays there through new content, a resize, a scroll and a jump", () => {
    const { getByTestId, rerender } = render(<Switching follow={false} dep="a" />);
    const el = getByTestId("scroll");
    setMetrics(el, { scrollHeight: 1000, clientHeight: 300, scrollTop: 0 });
    expect(scrollTo.mock.calls).toEqual([TOP]);
    seen.mockClear();
    rerender(<Switching follow={false} dep="b" />);
    act(() => fireResize(el));
    fireEvent.scroll(el);
    fireEvent.click(getByTestId("jump"));
    expect(scrollTo.mock.calls).toEqual([TOP]);
    // Not at the bottom, and still nothing says the reader left the live output.
    expect(seen).not.toHaveBeenCalled();
    expect(getByTestId("jump").textContent).toBe("at rest");
  });

  it("moves to a child without reporting the reader away", () => {
    const { getByTestId } = render(<Switching follow={false} dep="a" />);
    scrollTo.mockClear();
    seen.mockClear();
    fireEvent.click(getByTestId("child"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
    expect(getByTestId("jump").textContent).toBe("at rest");
  });

  it("goes to the top when a program takes the screen, and back to the tail when it ends", () => {
    const { getByTestId, rerender } = render(<Switching dep="a" />);
    const el = getByTestId("scroll");
    setMetrics(el, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    // The reader had scrolled away in the shell.
    fireEvent.scroll(el);
    expect(getByTestId("jump").textContent).toBe("away");
    scrollTo.mockClear();
    seen.mockClear();
    rerender(<Switching follow={false} dep="a" />);
    expect(scrollTo.mock.calls).toEqual([TOP]);
    expect(seen.mock.calls).toEqual([[true]]);
    expect(getByTestId("jump").textContent).toBe("at rest");
    scrollTo.mockClear();
    rerender(<Switching follow dep="a" />);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1000, behavior: "auto" });
  });
});
