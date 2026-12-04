import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearStatus, currentStatus } from "@/lib/status";
import type { PaneClipboardText } from "@/lib/api";
import { CopiedTextChip, COPIED_MS } from "./pane-copy-chip";

// THE COPY CHIP'S FLOW with a fake clipboard. The text is the one thing that must never leave the call that moves it
// from the bridge's answer to the device's clipboard: not drawn, not stored, not in a message.

const SECRET = "tok-5f3a9c-clipboard-body";

const api = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  readPaneClipboard: api.read,
}));

class FakeItem {
  readonly items: Record<string, Promise<Blob>>;
  constructor(items: Record<string, Promise<Blob>>) {
    this.items = items;
  }
}

interface Fake {
  write: ReturnType<typeof vi.fn<(items: FakeItem[]) => Promise<void>>>;
  writeText: ReturnType<typeof vi.fn>;
}

function installClipboard(withItem: boolean): Fake {
  // Like a browser, `write` waits on the promise each item holds, and rejects when that promise does.
  const write = vi.fn(async (items: FakeItem[]) => {
    for (const item of items) await Promise.all(Object.values(item.items));
  });
  const fake: Fake = { write, writeText: vi.fn().mockResolvedValue(undefined) };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: fake });
  if (withItem) Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: FakeItem });
  else Reflect.deleteProperty(globalThis, "ClipboardItem");
  return fake;
}

const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
beforeEach(() => {
  clearStatus();
  api.read.mockReset();
});
afterEach(() => {
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(globalThis, "ClipboardItem");
  vi.useRealTimers();
});

const copy = { id: "c1", tooLarge: false };
const mount = (onGone = vi.fn(), over: Partial<{ tooLarge: boolean }> = {}) => {
  render(<CopiedTextChip paneId="%7" copy={{ ...copy, ...over }} scope={undefined} onGone={onGone} />);
  return onGone;
};
// A plain click: user-event's setup() swaps `navigator.clipboard` for its own stub, and these cases hold the fake.
const tap = () => fireEvent.click(screen.getByRole("button", { name: "Copy" }));

describe("CopiedTextChip", () => {
  it("shows the copy icon, the words and a Copy button, and never the text", () => {
    mount();
    const chip = document.querySelector('[data-slot="copy-chip"]')!;
    expect(chip.querySelector('[data-icon="copy"]')).not.toBeNull();
    expect(chip).toHaveTextContent("Copied text");
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(SECRET);
  });

  it("starts the write inside the tap, handing the clipboard the promise of the text, and reads Copied for 2 seconds", async () => {
    const fake = installClipboard(true);
    let answer!: (value: PaneClipboardText) => void;
    api.read.mockReturnValue(new Promise<PaneClipboardText>((resolve) => (answer = resolve)));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    tap();
    // The write is already out, before the fetch has answered: WebKit would lose the tap's permission across an await.
    expect(fake.write).toHaveBeenCalledTimes(1);
    expect(api.read).toHaveBeenCalledWith("%7", "c1", undefined);
    const item = fake.write.mock.calls[0]![0][0]!;
    expect(Object.keys(item.items)).toEqual(["text/plain"]);
    await act(async () => answer({ kind: "text", text: SECRET }));
    expect(await (await item.items["text/plain"]!).text()).toBe(SECRET);
    expect(fake.writeText).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 300);
    });
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("fetches first and writes text where ClipboardItem does not exist", async () => {
    const fake = installClipboard(false);
    api.read.mockResolvedValue({ kind: "text", text: SECRET });
    mount();
    tap();
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(fake.writeText).toHaveBeenCalledWith(SECRET);
    expect(fake.write).not.toHaveBeenCalled();
  });

  it.each([true, false])("takes the chip away and says the text is gone, on the answer gone (ClipboardItem %s)", async (withItem) => {
    const fake = installClipboard(withItem);
    api.read.mockResolvedValue({ kind: "gone" });
    const onGone = mount();
    tap();
    await vi.waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
    expect(currentStatus()?.text).toBe("The copied text is no longer kept.");
    expect(currentStatus()?.tone).toBe("info");
    expect(fake.writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it.each([true, false])("shows the existing error toast when the fetch fails (ClipboardItem %s), keeps the chip, and names no text", async (withItem) => {
    installClipboard(withItem);
    api.read.mockRejectedValue(new Error(`boom ${SECRET}`));
    const onGone = mount();
    tap();
    await vi.waitFor(() => expect(currentStatus()).not.toBeNull());
    expect(currentStatus()).toMatchObject({ text: "Couldn't copy to clipboard", tone: "error" });
    expect(onGone).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("shows the same error toast when the browser refuses the write, and never puts the text in it", async () => {
    const fake = installClipboard(false);
    fake.writeText.mockRejectedValue(new Error("NotAllowedError"));
    api.read.mockResolvedValue({ kind: "text", text: SECRET });
    const onGone = mount();
    tap();
    await vi.waitFor(() => expect(currentStatus()).not.toBeNull());
    expect(currentStatus()).toMatchObject({ text: "Couldn't copy to clipboard", tone: "error" });
    expect(currentStatus()?.text).not.toContain(SECRET);
    expect(onGone).not.toHaveBeenCalled();
  });

  it("keeps the text out of the page, the status line and storage after a copy", async () => {
    installClipboard(false);
    api.read.mockResolvedValue({ kind: "text", text: SECRET });
    mount();
    tap();
    await screen.findByRole("button", { name: "Copied" });
    expect(document.body).not.toHaveTextContent(SECRET);
    expect(currentStatus()?.text ?? "").not.toContain(SECRET);
    expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(SECRET);
  });

  it("reads too large with no button, and fetches nothing", () => {
    installClipboard(true);
    mount(vi.fn(), { tooLarge: true });
    expect(screen.getByText("Copied text, too large to fetch")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.read).not.toHaveBeenCalled();
  });
});
