import { act, fireEvent, render, screen } from "@testing-library/react";

import { useRowDrag, type DropTarget } from "./use-row-drag";

function Sidebar({
  locate,
  onDrop,
  onRelease,
  onMenu,
}: {
  locate: (x: number, y: number) => DropTarget | null;
  onDrop: (key: string, index: number) => void;
  onRelease: (key: string, x: number, y: number) => void;
  onMenu: (key: string) => void;
}) {
  const { drag, hostProps } = useRowDrag({
    onMenu,
    locate,
    onDrop,
    edgeScroll: vi.fn(),
    onRelease,
  });
  return (
    <div>
      <div data-testid="host" {...hostProps}>
        <button type="button" data-pane-key="p1">
          p1
        </button>
        <button type="button" data-pane-key="p2">
          p2
        </button>
      </div>
      {drag !== null && <div data-testid="ghost">{`${drag.key}@${String(drag.x)},${String(drag.y)}`}</div>}
    </div>
  );
}

const mouse = { pointerId: 1, pointerType: "mouse", button: 0 };

describe("useRowDrag", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("marks the dragged row with data-reordering, batches move updates per animation frame, and calls onRelease outside the strip", () => {
    const onDrop = vi.fn();
    const onRelease = vi.fn();
    const onMenu = vi.fn();
    render(<Sidebar locate={() => null} onDrop={onDrop} onRelease={onRelease} onMenu={onMenu} />);
    const row = screen.getByRole("button", { name: "p1" });

    fireEvent.pointerDown(row, { ...mouse, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(row, { ...mouse, clientX: 20, clientY: 35 });
    fireEvent.pointerMove(row, { ...mouse, clientX: 20, clientY: 90 });
    expect(row).toHaveAttribute("data-reordering", "");
    act(() => vi.advanceTimersByTime(20));
    expect(screen.getByTestId("ghost")).toHaveTextContent("p1@20,90");

    fireEvent.pointerUp(row, { ...mouse, clientX: 20, clientY: 90 });
    expect(onRelease).toHaveBeenCalledWith("p1", 20, 90);
    expect(onDrop).not.toHaveBeenCalled();
    expect(row).not.toHaveAttribute("data-reordering");
    expect(screen.queryByTestId("ghost")).toBeNull();
  });

  it("drops into the columns strip when locate returns a target", () => {
    const onDrop = vi.fn();
    const onRelease = vi.fn();
    render(<Sidebar locate={() => ({ index: 2, markerX: 300 })} onDrop={onDrop} onRelease={onRelease} onMenu={vi.fn()} />);
    const row = screen.getByRole("button", { name: "p1" });

    fireEvent.pointerDown(row, { ...mouse, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(row, { ...mouse, clientX: 300, clientY: 20 });
    fireEvent.pointerUp(row, { ...mouse, clientX: 300, clientY: 20 });
    expect(onDrop).toHaveBeenCalledWith("p1", 2);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it("clears data-reordering and cancels on Escape without dropping", () => {
    const onDrop = vi.fn();
    const onRelease = vi.fn();
    render(<Sidebar locate={() => null} onDrop={onDrop} onRelease={onRelease} onMenu={vi.fn()} />);
    const row = screen.getByRole("button", { name: "p1" });

    fireEvent.pointerDown(row, { ...mouse, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(row, { ...mouse, clientX: 20, clientY: 60 });
    expect(row).toHaveAttribute("data-reordering", "");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(row).not.toHaveAttribute("data-reordering");
    expect(onDrop).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();
  });
});
