import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  /** Every text that reached the clipboard, by either path. A write that ended in a rejection adds none. */
  written: string[];
}

function installClipboard(withItem: boolean): Fake {
  // Like a browser, `write` waits on the promise each item holds, and rejects when that promise does.
  const written: string[] = [];
  const write = vi.fn(async (items: FakeItem[]) => {
    for (const item of items) for (const blob of await Promise.all(Object.values(item.items))) written.push(await blob.text());
  });
  const writeText = vi.fn(async (value: string) => {
    written.push(value);
  });
  const fake: Fake = { write, writeText, written };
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

/** What the bridge answers for a text: the lines counted from the text, `masked` only when given. */
const text = (body: string, masked = false): PaneClipboardText => ({ kind: "text", text: body, lines: body.split("\n").length, masked });

const copy = { id: "c1", tooLarge: false };
const mount = (onGone = vi.fn(), over: Partial<{ tooLarge: boolean; bytes: number }> = {}) => {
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
    await act(async () => answer(text(SECRET)));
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
    api.read.mockResolvedValue(text(SECRET));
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
    api.read.mockResolvedValue(text(SECRET));
    const onGone = mount();
    tap();
    await vi.waitFor(() => expect(currentStatus()).not.toBeNull());
    expect(currentStatus()).toMatchObject({ text: "Couldn't copy to clipboard", tone: "error" });
    expect(currentStatus()?.text).not.toContain(SECRET);
    expect(onGone).not.toHaveBeenCalled();
  });

  it("keeps the text out of the page, the status line and storage after a copy", async () => {
    installClipboard(false);
    api.read.mockResolvedValue(text(SECRET));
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

const LONG = "alpha\nbeta\ngamma";

describe("CopiedTextChip, the size", () => {
  it("shows the size after the words, in the files views' format, and no age", () => {
    mount(vi.fn(), { bytes: 1229 });
    const chip = document.querySelector('[data-slot="copy-chip"]')!;
    expect(chip).toHaveTextContent("Copied text · 1.2 KB");
    expect(chip.textContent).not.toMatch(/ago|min|\bs\b/);
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("shows bytes under a kilobyte as bytes, and only the words when the mark has no size", () => {
    const { unmount } = render(<CopiedTextChip paneId="%7" copy={{ id: "c1", tooLarge: false, bytes: 148 }} scope={undefined} onGone={vi.fn()} />);
    expect(document.querySelector('[data-slot="copy-chip"]')).toHaveTextContent("Copied text · 148 B");
    unmount();
    mount();
    expect(document.querySelector('[data-slot="copy-chip"]')!.textContent).toMatch(/^Copied text\s*Copy$/);
  });
});

describe("CopiedTextChip, one line", () => {
  it("copies at once with one tap and opens no sheet", async () => {
    const fake = installClipboard(true);
    api.read.mockResolvedValue(text("just one line"));
    mount();
    tap();
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(fake.written).toEqual(["just one line"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("CopiedTextChip, the sheet", () => {
  it.each([true, false])("opens a sheet for two lines and writes nothing until Copy all (ClipboardItem %s)", async (withItem) => {
    const fake = installClipboard(withItem);
    api.read.mockResolvedValue(text(LONG));
    const onGone = mount(vi.fn(), { bytes: 16 });
    tap();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Copied text")).toBeInTheDocument();
    expect(within(sheet).getByText("3 lines · 16 B")).toBeInTheDocument();
    expect(sheet.querySelector('[data-slot="copy-sheet-text"]')!.textContent).toBe(LONG);
    // The tap's own write ended with nothing written: no text, and no empty text, on either path.
    expect(fake.written).toEqual([]);
    expect(currentStatus()).toBeNull();
    expect(onGone).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Copy all" }));
    await vi.waitFor(() => expect(fake.written).toEqual([LONG]));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body).not.toHaveTextContent("alpha");
  });

  it("draws Copy all as a tall primary button, the text read only, selectable and scrolling inside itself", async () => {
    installClipboard(true);
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("button", { name: "Copy all" }).className).toContain("h-11");
    const block = sheet.querySelector('[data-slot="copy-sheet-text"]')!;
    expect(block.tagName).toBe("PRE");
    expect(block.className).toContain("max-h-[calc(8*1.25rem+1rem+2px)]");
    expect(block.className).toContain("overflow-auto");
    expect(block.className).toContain("whitespace-pre");
    expect(block.className).not.toContain("select-none");
    expect(block.className).toContain("font-mono");
  });

  it("says the singular for one line when only a secret was hidden", async () => {
    installClipboard(true);
    api.read.mockResolvedValue(text("one hidden line", true));
    mount();
    tap();
    expect(await within(await screen.findByRole("dialog")).findByText("1 line · 15 B")).toBeInTheDocument();
  });

  it.each([true, false])("opens the sheet with the notice for a masked text, also of one line (ClipboardItem %s)", async (withItem) => {
    const fake = installClipboard(withItem);
    api.read.mockResolvedValue(text("key=[hidden]", true));
    mount();
    tap();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Collie hid values that look like secrets.")).toBeInTheDocument();
    expect(sheet.querySelector('[data-slot="copy-sheet-text"]')!.textContent).toBe("key=[hidden]");
    expect(fake.written).toEqual([]);
  });

  it("shows no notice when nothing was hidden", async () => {
    installClipboard(true);
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).queryByText("Collie hid values that look like secrets.")).toBeNull();
  });

  it.each([true, false])("copies nothing and keeps no text when the sheet is closed with Escape (ClipboardItem %s)", async (withItem) => {
    const fake = installClipboard(withItem);
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    await screen.findByRole("dialog");
    expect(document.body).toHaveTextContent("alpha");
    fireEvent.keyDown(window, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fake.written).toEqual([]);
    expect(document.body).not.toHaveTextContent("alpha");
    expect(document.body).not.toHaveTextContent("gamma");
    expect(currentStatus()?.text ?? "").not.toContain("alpha");
    expect(JSON.stringify({ ...localStorage })).not.toContain("alpha");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("alpha");
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("copies nothing and keeps no text when the sheet's close button is tapped", async () => {
    const fake = installClipboard(true);
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fake.written).toEqual([]);
    expect(document.body).not.toHaveTextContent("beta");
  });

  it("asks again on the next tap, from a fresh fetch, so a closed sheet kept nothing", async () => {
    installClipboard(true);
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    await screen.findByRole("dialog");
    fireEvent.keyDown(window, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    tap();
    await screen.findByRole("dialog");
    expect(api.read).toHaveBeenCalledTimes(2);
  });

  it("keeps the sheet open and says only that the copy failed when the clipboard refuses Copy all", async () => {
    const fake = installClipboard(true);
    fake.writeText.mockRejectedValue(new Error(`NotAllowedError ${LONG}`));
    api.read.mockResolvedValue(text(LONG));
    mount();
    tap();
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy all" }));
    await vi.waitFor(() => expect(currentStatus()).not.toBeNull());
    expect(currentStatus()).toMatchObject({ text: "Couldn't copy to clipboard", tone: "error" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("still says gone, and opens no sheet, when the text has gone", async () => {
    installClipboard(true);
    api.read.mockResolvedValue({ kind: "gone" });
    const onGone = mount();
    tap();
    await vi.waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
