import { afterEach, describe, expect, it, vi } from "vitest";

import { canCopyText, copyText, copyTextLater } from "./clipboard";

const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  Reflect.deleteProperty(document, "queryCommandSupported");
  Reflect.deleteProperty(globalThis, "ClipboardItem");
});

describe("copyText over plain HTTP (no navigator.clipboard)", () => {
  function insecure(exec: (cmd: string) => boolean) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    let selected = "";
    const execCommand = vi.fn((cmd: string) => {
      selected = document.querySelector<HTMLTextAreaElement>("textarea")?.value ?? "";
      return exec(cmd);
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    Object.defineProperty(document, "queryCommandSupported", { configurable: true, value: () => true });
    return { execCommand, selected: () => selected };
  }

  it("copies through the legacy command, text intact, and leaves no field behind", async () => {
    const { execCommand, selected } = insecure(() => true);
    const text = "  indented\n\ttabbed\n\nlast";
    await copyText(text);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(selected()).toBe(text);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("rejects when the browser refuses the command, and still removes the field", async () => {
    insecure(() => false);
    await expect(copyText("x")).rejects.toThrow();
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("is offered only where some copy path exists", () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    expect(canCopyText()).toBe(false);
    Object.defineProperty(document, "queryCommandSupported", { configurable: true, value: () => true });
    expect(canCopyText()).toBe(true);
  });
});

describe("copyText with the async API", () => {
  it("uses navigator.clipboard and never the legacy command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const execCommand = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    await copyText("hi");
    expect(writeText).toHaveBeenCalledWith("hi");
    expect(execCommand).not.toHaveBeenCalled();
  });
});

// A text that is not in hand yet. A source that REJECTS (the copy chip does it on purpose, to open its sheet before
// anything is copied) must leave the clipboard exactly as it was, on every path.
describe("copyTextLater", () => {
  class FakeItem {
    readonly items: Record<string, Promise<Blob>>;
    constructor(items: Record<string, Promise<Blob>>) {
      this.items = items;
    }
  }

  /** A clipboard that holds what was written, as a browser's does: `write` waits on the item's promise. */
  function fakeClipboard(withItem: boolean) {
    const held = { text: "before" };
    const write = vi.fn(async (items: FakeItem[]) => {
      for (const item of items) held.text = await (await Promise.all(Object.values(item.items)))[0]!.text();
    });
    const writeText = vi.fn(async (text: string) => {
      held.text = text;
    });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    if (withItem) Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: FakeItem });
    return { held, write, writeText };
  }

  it("writes the text the source resolves to, on the ClipboardItem path", async () => {
    const fake = fakeClipboard(true);
    await copyTextLater(async () => "fetched");
    expect(fake.held.text).toBe("fetched");
    expect(fake.writeText).not.toHaveBeenCalled();
  });

  it("writes the text the source resolves to, on the fallback path", async () => {
    const fake = fakeClipboard(false);
    await copyTextLater(async () => "fetched");
    expect(fake.held.text).toBe("fetched");
    expect(fake.write).not.toHaveBeenCalled();
  });

  it("leaves the clipboard untouched when the source rejects, on the ClipboardItem path", async () => {
    const fake = fakeClipboard(true);
    await expect(copyTextLater(() => Promise.reject(new Error("marker")))).rejects.toThrow();
    // The write started inside the tap, and ended with nothing written: no empty text either.
    expect(fake.write).toHaveBeenCalledTimes(1);
    expect(fake.held.text).toBe("before");
    expect(fake.writeText).not.toHaveBeenCalled();
  });

  it("leaves the clipboard untouched when the source rejects, on the fallback path", async () => {
    const fake = fakeClipboard(false);
    await expect(copyTextLater(() => Promise.reject(new Error("marker")))).rejects.toThrow("marker");
    expect(fake.held.text).toBe("before");
    expect(fake.write).not.toHaveBeenCalled();
    expect(fake.writeText).not.toHaveBeenCalled();
  });

  it("writes nothing through the legacy command when the source rejects, with no clipboard API at all", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    await expect(copyTextLater(() => Promise.reject(new Error("marker")))).rejects.toThrow("marker");
    expect(execCommand).not.toHaveBeenCalled();
    expect(document.querySelector("textarea")).toBeNull();
  });
});
