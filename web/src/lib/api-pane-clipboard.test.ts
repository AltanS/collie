import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/setup";
import { readPaneClipboard } from "./api";

// The client half of the copied text (ADR 0206): the answer is `{ text, lines, masked? }`, and an older bridge sends
// only `text`. The texts here are made up.

/** The bodies a bridge may send: the new shape, an older one with only `text`, and a malformed one. */
interface Answer {
  text?: string;
  lines?: number | string;
  masked?: boolean | string;
  error?: string;
}

const answer = (body: Answer, status = 200) => server.use(http.post(/\/api\/pane\/[^/]+\/clipboard$/, () => HttpResponse.json(body, { status })));

describe("readPaneClipboard", () => {
  it("reads the text with its line count and the masked flag", async () => {
    answer({ text: "a\nb\nc", lines: 3, masked: true });
    expect(await readPaneClipboard("%1", "c1")).toEqual({ kind: "text", text: "a\nb\nc", lines: 3, masked: true });
  });

  it("reads masked as false when the bridge leaves it out", async () => {
    answer({ text: "one", lines: 1 });
    expect(await readPaneClipboard("%1", "c1")).toEqual({ kind: "text", text: "one", lines: 1, masked: false });
  });

  it("counts the lines itself on an older bridge that sends only the text", async () => {
    answer({ text: "a\nb" });
    expect(await readPaneClipboard("%1", "c1")).toEqual({ kind: "text", text: "a\nb", lines: 2, masked: false });
    answer({ text: "plain" });
    expect(await readPaneClipboard("%1", "c1")).toMatchObject({ lines: 1, masked: false });
  });

  it("counts the lines itself when the line count is not a whole number of one or more", async () => {
    answer({ text: "a\nb", lines: 0 });
    expect(await readPaneClipboard("%1", "c1")).toMatchObject({ lines: 2 });
    answer({ text: "a\nb", lines: "2" });
    expect(await readPaneClipboard("%1", "c1")).toMatchObject({ lines: 2 });
  });

  it("reads only a masked of true as masked", async () => {
    answer({ text: "x", lines: 1, masked: "yes" });
    expect(await readPaneClipboard("%1", "c1")).toMatchObject({ masked: false });
  });

  it("reads a 404 as gone, and an answer with no text as gone", async () => {
    answer({ error: "gone" }, 404);
    expect(await readPaneClipboard("%1", "c1")).toEqual({ kind: "gone" });
    answer({ lines: 2 });
    expect(await readPaneClipboard("%1", "c1")).toEqual({ kind: "gone" });
  });
});
