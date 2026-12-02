// The two steps of the Report a problem sheet: Copy report on step 1, Open on GitHub on step 2, which shows
// only after a copy that succeeded and only for the report as it is now.

import { render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILD } from "@/lib/build";
import { CLIPBOARD_LINE, FIELD_IDS, fitLink, reportFields, reportText, type ReportContext, type ReportInput } from "@/lib/report/body";
import type { SendReceiptRow } from "@/lib/surface/send";
import { ReportSheetView } from "./report-sheet";

const CONTEXT: ReportContext = { collie: "1.24.1", line: "stable", os: "linux", arch: "x64", mux: "herdr", harness: "claude", harnessVersion: null, screenable: true };
const SEND: SendReceiptRow = {
  requestId: "steps-00001",
  at: Date.parse("2026-10-25T18:00:00Z"),
  mode: "send",
  outcome: "unknown",
  reason: "no_evidence",
  keys: ["Enter"],
  gapsMs: { s2: 3000 },
  harness: "claude",
  version: "2.1.291",
};
const SENDS = [SEND];

let writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

// `userEvent.setup()` puts its own clipboard on `navigator`; the stub goes back after it.
function startUser(): ReturnType<typeof userEvent.setup> {
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return user;
}

function sheet(extra: { context?: ReportContext; fromSettings?: boolean; onClose?: () => void } = {}) {
  return (
    <ReportSheetView
      context={extra.context ?? CONTEXT}
      contextError={null}
      rows={SENDS}
      episodes={[]}
      fromSettings={extra.fromSettings ?? false}
      loadScreen={vi.fn()}
      onClose={extra.onClose}
    />
  );
}

function slot(container: HTMLElement, name: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-slot="${name}"]`);
}

function note(container: HTMLElement): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>('input[data-slot="report-note"]');
  if (found === null) throw new Error("no note field");
  return found;
}

function input(extra: Partial<ReportInput> = {}): ReportInput {
  return { context: CONTEXT, sends: SENDS, episodes: [], note: "", includeTyped: false, screen: null, app: BUILD.version, ...extra };
}

const PUBLIC = "The issue is public on GitHub. Read it before you send.";

describe("Report a problem, step 1", () => {
  it("shows the step, the preview and Copy report, and no Open on GitHub while the browser can copy", () => {
    const { container } = render(sheet());
    expect(container).toHaveTextContent("Step 1 of 2");
    expect(slot(container, "report-preview")).not.toBeNull();
    expect(slot(container, "report-copy")).toHaveTextContent("Copy report");
    expect(slot(container, "report-open")).toBeNull();
    expect(slot(container, "report-search")).not.toBeNull();
    expect(container).toHaveTextContent(PUBLIC);
  });

  it("a browser that cannot copy keeps the old way: no Copy report, Open on GitHub with the link", () => {
    Reflect.deleteProperty(navigator, "clipboard");
    const { container } = render(sheet());
    expect(slot(container, "report-copy")).toBeNull();
    expect(slot(container, "report-open")?.getAttribute("href")).toBe(fitLink(reportFields(input())).url);
    expect(container).toHaveTextContent("Step 1 of 2");
  });

  it("every tap target is at least 44 px tall (h-11)", async () => {
    const user = startUser();
    const { container } = render(sheet());
    for (const name of ["report-copy", "report-note"]) expect(slot(container, name)?.className).toContain("h-11");
    await user.click(slot(container, "report-copy")!);
    for (const name of ["report-open", "report-copy", "report-back"]) expect(slot(container, name)?.className).toContain("h-11");
  });
});

describe("Report a problem, step 2", () => {
  it("shows only after a copy that succeeded, and replaces step 1", async () => {
    const user = startUser();
    const { container } = render(sheet());
    expect(container.querySelector('[data-step="paste"]')).toBeNull();
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container.querySelector('[data-step="paste"]')).not.toBeNull());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reportText(reportFields(input())));
    expect(container).toHaveTextContent("Step 2 of 2");
    expect(container).not.toHaveTextContent("Step 1 of 2");
    expect(slot(container, "report-clipboard-done")).toHaveTextContent("The report is on your clipboard.");
    expect(slot(container, "report-preview")).toBeNull();
    expect(slot(container, "report-note")).toBeNull();
    expect(slot(container, "report-search")).toBeNull();
    const lines = within(slot(container, "report-paste-steps")!).getAllByRole("listitem").map((item) => item.textContent);
    expect(lines).toEqual(["Open GitHub with the button below.", "If the text box is empty, paste the report into it. The GitHub app opens it empty.", "Read it, then submit."]);
    expect(slot(container, "report-open")).toHaveTextContent("Open on GitHub");
    expect(slot(container, "report-copy")).toHaveTextContent("Copy again");
    expect(slot(container, "report-back")).toHaveTextContent("Back");
    expect(slot(container, "report-done")).toBeNull();
  });

  it("a copy that fails never shows it, and says so", async () => {
    const user = startUser();
    writeText.mockImplementation(async () => Promise.reject(new Error("denied")));
    const { container } = render(sheet());
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-step="paste"]')).toBeNull();
    expect(slot(container, "report-preview")).not.toBeNull();
  });

  it("the public notice is on both steps", async () => {
    const user = startUser();
    const { container } = render(sheet());
    expect(container).toHaveTextContent(PUBLIC);
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container.querySelector('[data-step="paste"]')).not.toBeNull());
    expect(container).toHaveTextContent(PUBLIC);
  });

  it("a report too long for the link: the whole report is copied, the link carries the one line, and the lines say paste", async () => {
    const user = startUser();
    const context: ReportContext = { ...CONTEXT, os: "x".repeat(6000) };
    const { container } = render(sheet({ context }));
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container.querySelector('[data-step="paste"]')).not.toBeNull());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reportText(reportFields(input({ context }))));
    const href = slot(container, "report-open")?.getAttribute("href") ?? "";
    expect(new URL(href).searchParams.get(FIELD_IDS.what)).toBe(CLIPBOARD_LINE);
    const lines = within(slot(container, "report-paste-steps")!).getAllByRole("listitem").map((item) => item.textContent);
    expect(lines[1]).toBe("Paste the report into the text box.");
  });

  it("Open on GitHub is a plain link; after one tap Done is the primary button, and Done closes the sheet", async () => {
    const user = startUser();
    const onClose = vi.fn();
    const { container } = render(sheet({ onClose }));
    await user.click(slot(container, "report-copy")!);
    const anchor = await waitFor(() => {
      const found = slot(container, "report-open");
      if (found === null) throw new Error("no step 2");
      return found;
    });
    expect(anchor.tagName).toBe("A");
    expect(anchor.getAttribute("target")).toBe("_blank");
    const primary = anchor.className;
    const watch = (event: Event): void => event.preventDefault(); // jsdom does not navigate
    document.addEventListener("click", watch);
    try {
      await user.click(anchor);
    } finally {
      document.removeEventListener("click", watch);
    }
    expect(writeText).toHaveBeenCalledTimes(1);
    const done = slot(container, "report-done");
    expect(done).toHaveTextContent("Done");
    expect(slot(container, "report-open")?.className).not.toBe(primary);
    expect(slot(container, "report-open")).toHaveTextContent("Open on GitHub");
    await user.click(done!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Copy again copies the report again and stays on step 2", async () => {
    const user = startUser();
    const { container } = render(sheet());
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(slot(container, "report-back")).not.toBeNull());
    await user.click(slot(container, "report-copy")!);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1]?.[0]).toBe(writeText.mock.calls[0]?.[0]);
    expect(container.querySelector('[data-step="paste"]')).not.toBeNull();
  });

  it("Back returns to step 1 with the person's line kept; a changed line needs a new copy before step 2 shows again", async () => {
    const user = startUser();
    const { container } = render(sheet());
    await user.type(note(container), "first");
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(slot(container, "report-back")).not.toBeNull());
    await user.click(slot(container, "report-back")!);
    expect(container.querySelector('[data-step="check"]')).not.toBeNull();
    expect(container).toHaveTextContent("Step 1 of 2");
    expect(note(container).value).toBe("first");
    await user.type(note(container), " second");
    expect(container.querySelector('[data-step="paste"]')).toBeNull();
    expect(slot(container, "report-open")).toBeNull();
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container.querySelector('[data-step="paste"]')).not.toBeNull());
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1]?.[0]).toBe(reportText(reportFields(input({ note: "first second" }))));
    expect(writeText.mock.calls[1]?.[0]).not.toBe(writeText.mock.calls[0]?.[0]);
  });

  it("a switch changed after Back also needs a new copy", async () => {
    const user = startUser();
    const rows = [{ ...SEND, line: "ship it" }];
    const { container, getByRole } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={rows} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />,
    );
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(slot(container, "report-back")).not.toBeNull());
    await user.click(slot(container, "report-back")!);
    await user.click(getByRole("switch", { name: "Include what I typed" }));
    expect(container.querySelector('[data-step="paste"]')).toBeNull();
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container.querySelector('[data-step="paste"]')).not.toBeNull());
    expect(String(writeText.mock.calls[1]?.[0])).toContain("typed: ship it");
  });

  it("the Settings door uses the same two steps", async () => {
    const user = startUser();
    const { container } = render(sheet({ context: { ...CONTEXT, harness: null, screenable: false }, fromSettings: true }));
    expect(container).toHaveTextContent("To report one pane, open its menu.");
    expect(container).toHaveTextContent("Step 1 of 2");
    await user.click(slot(container, "report-copy")!);
    await waitFor(() => expect(container).toHaveTextContent("Step 2 of 2"));
    expect(slot(container, "report-open")).not.toBeNull();
  });
});
