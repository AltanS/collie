import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DisplayPrefsContent, type PaneViewControl } from "./display-prefs";
import type { DisplayPrefs } from "@/hooks/use-display-prefs";

// The dock answers for the body ON SCREEN. Five of the six terminal rows do nothing over a Chat
// stream, so drawing them there was six controls of which one worked and no way to tell which.

const PREFS: DisplayPrefs = {
  wrap: true,
  fontSize: 10,
  draftFontSize: 14,
  chatFontSize: 14,
  fontFamily: "system",
  rawTerminal: false,
  tapToFocus: true,
  expandClippedReply: true,
  stretchText: false,
};

function draw(paneView?: Partial<PaneViewControl>, fullScreen?: boolean) {
  const onChange = vi.fn();
  const setShowToolCalls = vi.fn();
  const stepChatFontSize = vi.fn();
  const stepFontSize = vi.fn();
  render(
    <DisplayPrefsContent
      prefs={PREFS}
      setWrap={vi.fn()}
      stepFontSize={stepFontSize}
      setRawTerminal={vi.fn()}
      setTapToFocus={vi.fn()}
      mirrorNative={false}
      setMirrorNative={vi.fn()}
      setExpandClippedReply={vi.fn()}
      setStretchText={vi.fn()}
      fullScreen={fullScreen}
      paneView={
        paneView && {
          chosen: "terminal",
          showing: "terminal",
          onChange,
          showToolCalls: false,
          setShowToolCalls,
          showCompactions: false,
          setShowCompactions: vi.fn(),
          chatFontSize: 14,
          stepChatFontSize,
          ...paneView,
        }
      }
    />,
  );
  return { onChange, setShowToolCalls, stepChatFontSize, stepFontSize };
}

describe("DisplayPrefsContent", () => {
  it("says nothing about Chat when the caller passes no body switch", () => {
    draw();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByLabelText("Wrap lines")).toBeInTheDocument();
  });

  it.each([
    [true, "Not applied to this pane: a program draws the whole screen, so its lines stay whole and pan sideways."],
    [false, "Off pans the whole pane, column-faithful. You no longer need it for a table. A table pans by itself while Wrap is on."],
  ])("with a full-screen program %s, the Wrap row says what this pane does and the switch keeps the setting", (fullScreen, hint) => {
    draw(undefined, fullScreen);
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Wrap lines" })).toBeChecked();
  });

  it("puts text size first, above the switches", () => {
    draw();
    const labels = [...document.querySelectorAll("label, .font-medium")].map((n) =>
      n.textContent?.trim(),
    );
    expect(labels[0]).toBe("Text size");
  });

  it("offers the body switch when the caller passes one", async () => {
    const user = userEvent.setup();
    const { onChange } = draw({ chosen: "terminal", showing: "terminal" });
    await user.click(screen.getByRole("radio", { name: "Chat" }));
    expect(onChange).toHaveBeenCalledWith("chat");
  });

  it("over a Chat stream it draws the stream's rows, not the mirror's", () => {
    draw({ chosen: "chat", showing: "chat" });
    expect(screen.getByLabelText("Tool calls")).toBeInTheDocument();
    expect(screen.queryByLabelText("Wrap lines")).toBeNull();
    expect(screen.queryByLabelText("Raw terminal")).toBeNull();
  });

  it("offers the stretchtext switch over both bodies, since Chat draws replies too", () => {
    draw({ chosen: "chat", showing: "chat" });
    expect(screen.getByLabelText("Short form of long replies")).toBeInTheDocument();
  });

  it("offers the stretchtext switch over the mirror, where the Full reply card draws a reply", () => {
    draw({ chosen: "terminal", showing: "terminal" });
    expect(screen.getByLabelText("Short form of long replies")).toBeInTheDocument();
  });

  it("the stream's text size is its own number, not the mirror's", async () => {
    const user = userEvent.setup();
    const { stepChatFontSize, stepFontSize } = draw({ chosen: "chat", showing: "chat" });
    expect(screen.getByText("14")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Increase font size" }));
    expect(stepChatFontSize).toHaveBeenCalledWith(1);
    expect(stepFontSize).not.toHaveBeenCalled();
  });

  it("a pane with no journal keeps the mirror's rows and says why Chat is closed", () => {
    draw({ chosen: "chat", showing: "terminal", note: "No session. The terminal stays here." });
    expect(screen.getByRole("radio", { name: "Chat" })).toBeDisabled();
    expect(screen.getByText("No session. The terminal stays here.")).toBeInTheDocument();
    expect(screen.getByLabelText("Wrap lines")).toBeInTheDocument();
  });
});
