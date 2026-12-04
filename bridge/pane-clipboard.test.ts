import { describe, expect, test } from "bun:test";

import { muxOk, muxUnreachable } from "./mux/types.ts";
import { HTTP_ROUTES } from "./api/http-routes.ts";
import type { AuditEntry } from "./audit.ts";
import { CLIPBOARD_REFUSAL, clipboardAnswer, cleanCopy, copyBody, copyIdOf } from "./pane-clipboard.ts";
import { ALL, pane, rig } from "./pane-signals.rig.ts";
import { CLIPBOARD_KEEP_MS, CLIPBOARD_MAX_BYTES } from "./pane-signals-store.ts";
import { marksPaneSeen, paneGateLevel } from "./server.ts";

// A program's copy (OSC 52, ADR 0206): the store keeps its text under a random id for ten minutes, the row shows
// only the id, the size and the time, and the route hands the text, cleaned as the screen is, to a device.

describe("the store", () => {
  test("a copy with its text in the event: the row shows id, bytes and time, never the text", async () => {
    const { send, paneOf, inner, store } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "clipboard", text: "héllo" });
    const row = await paneOf("p");
    expect(row?.clipboard).toEqual({ id: "id-1", bytes: 6, at: 1_000_000 });
    expect(JSON.stringify(row)).not.toContain("héllo");
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "text", text: "héllo" });
  });

  test("a second copy replaces the first, whose id then answers gone", () => {
    const { send, store } = rig();
    send("p", { kind: "clipboard", text: "one" });
    send("p", { kind: "clipboard", text: "two" });
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
    expect(store.clipboardText("p", "id-2")).toEqual({ kind: "text", text: "two" });
    expect(store.clipboardText("q", "id-2")).toEqual({ kind: "gone" });
  });

  test("ten minutes on, the copy is gone from the row and the route", async () => {
    const { send, store, paneOf, inner, advance } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "clipboard", text: "x" });
    advance(CLIPBOARD_KEEP_MS);
    expect(store.clipboardText("p", "id-1").kind).toBe("text");
    advance(1);
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
    expect((await paneOf("p"))?.clipboard).toBeUndefined();
  });

  test("a copy over 256 KiB is marked too large and keeps no text", async () => {
    const { send, store, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "clipboard", text: "a".repeat(CLIPBOARD_MAX_BYTES + 1) });
    expect((await paneOf("p"))?.clipboard).toEqual({ id: "id-1", bytes: CLIPBOARD_MAX_BYTES + 1, at: 1_000_000, tooLarge: true });
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
    send("p", { kind: "clipboard", bytes: 8_000_000, ref: 7 });
    expect((await paneOf("p"))?.clipboard).toEqual({ id: "id-2", bytes: 8_000_000, at: 1_000_000, tooLarge: true });
  });

  test("a copy too large for the event is read from the multiplexer at once, with the cap; it shows once read", async () => {
    const { inner, adapter, store, changed } = rig();
    const asks: [string, number, number][] = [];
    inner.readClipboard = (paneId, ref, maxBytes) => {
      asks.push([paneId, ref, maxBytes]);
      return Promise.resolve(muxOk({ text: "big text", total: 8 }));
    };
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: 3 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(asks).toEqual([["p", 3, CLIPBOARD_MAX_BYTES]]);
    expect(changed).toEqual(["p"]);
    expect((await adapter.snapshot()).panes[0]?.clipboard).toEqual({ id: "id-1", bytes: 8, at: 1_000_000 });
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "text", text: "big text" });
  });

  test("a failed read drops the copy, and the pane's older copy is gone as well", async () => {
    const { inner, send, store } = rig();
    inner.readClipboard = () => Promise.resolve(muxUnreachable("gone"));
    send("p", { kind: "clipboard", text: "old" });
    inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: 3 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
    expect(store.clipboardText("p", "id-2")).toEqual({ kind: "gone" });
  });

  test("one read per pane at a time: refs that arrive meanwhile wait, only the newest is read next", async () => {
    const { inner, store } = rig();
    const asks: number[] = [];
    const held: (() => void)[] = [];
    inner.readClipboard = (_paneId, ref) => {
      asks.push(ref);
      return new Promise((resolve) => held.push(() => resolve(muxOk({ text: `copy ${String(ref)}`, total: 6 }))));
    };
    for (const ref of [1, 2, 3, 4]) inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref });
    inner.options!.onPaneSignal!("q", { kind: "clipboard", bytes: 60_000, ref: 9 });
    expect(asks).toEqual([1, 9]);
    held.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asks).toEqual([1, 9, 4]);
    held.shift()!();
    held.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asks).toEqual([1, 9, 4]);
    const read4 = store.facts("p").clipboard!;
    expect(store.clipboardText("p", read4.id)).toEqual({ kind: "text", text: "copy 4" });
    // A whole copy that arrives during a read is newer than any waiting ref: that ref is not read.
    inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: 5 });
    inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: 6 });
    inner.options!.onPaneSignal!("p", { kind: "clipboard", text: "inline" });
    held.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asks).toEqual([1, 9, 4, 5]);
    const last = store.facts("p").clipboard!;
    expect(store.clipboardText("p", last.id)).toEqual({ kind: "text", text: "inline" });
  });

  test("a pane that goes takes its copy with it", async () => {
    const { send, store, inner, adapter } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    await adapter.snapshot();
    send("p", { kind: "clipboard", text: "x" });
    inner.snap = { panes: [], spaces: [], tabs: [] };
    await adapter.snapshot();
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
  });

  test("with copies not declared, nothing is kept", () => {
    const { send, store } = rig(ALL.filter((k) => k !== "clipboard"));
    send("p", { kind: "clipboard", text: "x" });
    expect(store.clipboardText("p", "id-1")).toEqual({ kind: "gone" });
  });
});

describe("the text the phone gets", () => {
  test("escapes and control bytes out; line breaks and tabs stay; CRLF is one break", () => {
    const raw = "a\u001b[1mb\u001b[0m\u001b]0;title\u0007c\u001b]8;;http://x\u001b\\d\u0000e\u0007\u007f\u0085f\r\ng\th\rj";
    expect(cleanCopy(raw, false)).toBe("abcdef\ng\thj");
  });

  test("the 8-bit CSI takes its parameters with it; another lone C1 byte drops alone and keeps the text after it", () => {
    expect(cleanCopy("a\u009b31mb\u009b0mc", false)).toBe("abc");
    expect(cleanCopy("a\u009dtail", false)).toBe("atail");
  });

  test("direction marks are left as the screen leaves them", () => {
    expect(cleanCopy("a‮b‏c", false)).toBe("a‮b‏c");
  });

  test("the secret mask applies when it is on, and only then", () => {
    const key = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
    expect(cleanCopy(`key ${key}`, true)).not.toContain(key);
    expect(cleanCopy(`key ${key}`, false)).toContain(key);
  });

  test("an unended string escape takes the rest of the text with it", () => {
    expect(cleanCopy("ok\u001b]52;c;aGVsbG8=", false)).toBe("ok");
  });
});

describe("the route", () => {
  const audit = () => {
    const lines: AuditEntry[] = [];
    return { lines, audit: { record: (entry: AuditEntry) => void lines.push(entry) } };
  };

  test("answers the cleaned text; the audit line holds the id and the size, never the text", () => {
    const { send, store } = rig();
    send("p", { kind: "clipboard", text: "MARKER-COPY-7Q\u001b[31m!" });
    const { lines, audit: log } = audit();
    const answer = clipboardAnswer({ signals: store, audit: log, redact: true }, { paneId: "p", session: "s", device: "phone", body: { id: "id-1" } });
    expect(answer).toEqual({ status: 200, body: { text: "MARKER-COPY-7Q!", lines: 1 } });
    expect(lines).toEqual([{ action: "pane.clipboard", paneId: "p", session: "s", device: "phone", detail: { copyId: "id-1", bytes: 20 } }]);
    expect(JSON.stringify(lines)).not.toContain("MARKER");
  });

  test("an old id, an unknown pane and no store answer gone; a body without an id is refused", () => {
    const { send, store } = rig();
    send("p", { kind: "clipboard", text: "x" });
    const { lines, audit: log } = audit();
    expect(clipboardAnswer({ signals: store, audit: log, redact: false }, { paneId: "p", session: "s", device: "phone", body: { id: "nope" } }).status).toBe(404);
    expect(clipboardAnswer({ signals: store, audit: log, redact: false }, { paneId: "q", session: "s", device: "phone", body: { id: "id-1" } }).status).toBe(404);
    expect(clipboardAnswer({ signals: undefined, audit: log, redact: false }, { paneId: "p", session: "s", device: "phone", body: { id: "id-1" } }).status).toBe(404);
    expect(clipboardAnswer({ signals: store, audit: log, redact: false }, { paneId: "p", session: "s", device: "phone", body: {} }).status).toBe(400);
    expect(lines).toEqual([]);
    expect(copyIdOf("id-1")).toBeUndefined();
    expect(copyIdOf({ id: "x".repeat(65) })).toBeUndefined();
  });

  test("the pane gate asks a write, so a read-only device is refused; taking a copy marks nothing seen", () => {
    expect(paneGateLevel("clipboard", "POST")).toBe("write");
    expect(marksPaneSeen(new Request("http://x/api/pane/p/clipboard", { method: "POST", headers: { "x-collie-seen": "1" } }), "clipboard")).toBe(false);
  });

  test("the rights table: a device row with no owner mark, so no client token at any level reaches it", () => {
    const row = HTTP_ROUTES.find((r) => r.path.test("/api/pane/p1/clipboard"));
    expect(row?.level).toBe("device");
    expect(row?.owner).toBeUndefined();
  });
});

describe("after the counsel round", () => {
  const log = { record: () => undefined };

  test("a call that names no device is refused by the answer itself, with the rights table's refusal, and reads nothing", () => {
    const { send, store } = rig();
    send("p", { kind: "clipboard", text: "MARKER-NODEVICE" });
    const lines: AuditEntry[] = [];
    const answer = clipboardAnswer({ signals: store, audit: { record: (entry) => void lines.push(entry) }, redact: false }, { paneId: "p", session: "s", device: null, body: { id: "id-1" } });
    expect(answer).toEqual({ status: 403, refusal: CLIPBOARD_REFUSAL });
    expect(JSON.stringify(answer)).not.toContain("MARKER");
    expect(lines).toEqual([]);
    expect(CLIPBOARD_REFUSAL).toBe("this token's level does not reach this route");
  });

  test("line breaks at the end go, line breaks inside stay", () => {
    expect(cleanCopy("one\ntwo\n", false)).toBe("one\ntwo");
    expect(cleanCopy("one\r\n\r\n\n", false)).toBe("one");
    expect(cleanCopy("a\n\nb", false)).toBe("a\n\nb");
    expect(cleanCopy("\n", false)).toBe("");
  });

  test("the answer is { text, lines, masked? }: lines counts the text's lines, masked only when the mask changed it", () => {
    const key = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
    expect(copyBody("plain", true)).toEqual({ text: "plain", lines: 1 });
    expect(copyBody("a\nb\nc\n", true)).toEqual({ text: "a\nb\nc", lines: 3 });
    expect(copyBody("", true)).toEqual({ text: "", lines: 1 });
    const masked = copyBody(`line one\nkey ${key}\n`, true);
    expect(masked.masked).toBe(true);
    expect(masked.lines).toBe(2);
    expect(masked.text).not.toContain(key);
    expect(copyBody(`key ${key}`, false)).toEqual({ text: `key ${key}`, lines: 1 });
    expect(Object.keys(copyBody("x", true)).toSorted()).toEqual(["lines", "text"]);
  });

  test("the route answers that shape, and the pane's mark is unchanged", async () => {
    const { send, store, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "clipboard", text: "x\ny\n" });
    expect(clipboardAnswer({ signals: store, audit: log, redact: true }, { paneId: "p", session: "s", device: "phone", body: { id: "id-1" } })).toEqual({ status: 200, body: { text: "x\ny", lines: 2 } });
    expect((await paneOf("p"))?.clipboard).toEqual({ id: "id-1", bytes: 4, at: 1_000_000 });
  });
});
