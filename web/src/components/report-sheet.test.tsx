import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILD } from "@/lib/build";
import { fitLink, reportFields, reportText, FIELD_IDS, type ReportContext, type ReportInput } from "@/lib/report/body";
import type { ReportSilhouette } from "@/lib/report/context";
import type { SendReceiptRow } from "@/lib/surface/send";
import { server } from "@/test/setup";
import { ReportSheet, ReportSheetView, reportedSends } from "./report-sheet";

const CONTEXT: ReportContext = { collie: "1.24.1", line: "stable", os: "linux", arch: "x64", mux: "herdr", harness: "claude", harnessVersion: null, screenable: true };

function row(n: number, extra: Partial<SendReceiptRow> = {}): SendReceiptRow {
  return {
    requestId: `sheet-${String(n).padStart(5, "0")}`,
    at: Date.parse("2026-10-25T18:00:00Z") + n * 1000,
    mode: "send",
    outcome: "unknown",
    reason: "no_evidence",
    keys: ["Enter"],
    gapsMs: { s2: 3000 },
    harness: "claude",
    version: "2.1.291",
    ...extra,
  };
}

const SENDS = [row(3, { line: "ship it" }), row(2), row(1)];

function preview(container: HTMLElement): string {
  return container.querySelector('[data-slot="report-preview"]')?.textContent ?? "";
}

// The browser can copy in every case unless a case takes the clipboard away.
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

/** Taps Copy report on step 1 and returns the link step 2 opens. */
async function pasteHref(container: HTMLElement, user: ReturnType<typeof userEvent.setup>): Promise<string> {
  await user.click(container.querySelector('[data-slot="report-copy"]')!);
  const anchor = await waitFor(() => {
    const found = container.querySelector<HTMLAnchorElement>('[data-slot="report-open"]');
    if (found === null) throw new Error("step 2 not shown");
    return found;
  });
  return anchor.getAttribute("href") ?? "";
}

function base(extra: Partial<ReportInput> = {}): ReportInput {
  return { context: CONTEXT, sends: SENDS, episodes: [], note: "", includeTyped: false, screen: null, app: BUILD.version, ...extra };
}

describe("ReportSheetView (ADR 0123)", () => {
  it("the preview is the exact text the link carries, and Open on GitHub, on step 2, is that link", async () => {
    const user = startUser();
    const { container } = render(<ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />);
    const link = fitLink(reportFields(base()));
    expect(preview(container)).toBe(reportText(link.fields));
    expect(preview(container)).not.toContain("ship it");
    expect(container.querySelector('[data-slot="report-open"]')).toBeNull();
    expect(container).toHaveTextContent("The issue is public on GitHub. Read it before you send.");
    await pasteHref(container, user);
    const open = container.querySelector<HTMLAnchorElement>('[data-slot="report-open"]');
    expect(open?.getAttribute("href")).toBe(link.url);
    expect(open?.getAttribute("target")).toBe("_blank");
    expect(open?.getAttribute("rel")).toContain("noopener");
    expect(container).toHaveTextContent("The issue is public on GitHub. Read it before you send.");
  });

  it("the line and both switches change the body; both switches start off", async () => {
    const user = startUser();
    const loadScreen = vi.fn(async () => "❯ hello\n• masked •");
    const { container, getByRole, getByPlaceholderText } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={loadScreen} />,
    );
    const typed = getByRole("switch", { name: "Include what I typed" });
    const screenSwitch = getByRole("switch", { name: "Include the screen" });
    expect(typed).toHaveAttribute("aria-checked", "false");
    expect(screenSwitch).toHaveAttribute("aria-checked", "false");
    expect(loadScreen).not.toHaveBeenCalled();

    await user.type(getByPlaceholderText("Optional"), "replying to claude");
    await user.click(typed);
    expect(preview(container)).toContain("### What happened\n\nreplying to claude");
    expect(preview(container)).toContain("typed: ship it");

    await user.click(screenSwitch);
    await waitFor(() => expect(preview(container)).toContain("### The screen\n\n❯ hello\n• masked •"));
    expect(loadScreen).toHaveBeenCalledTimes(1);
    expect(preview(container)).toBe(reportText(fitLink(reportFields(base({ note: "replying to claude", includeTyped: true, screen: "❯ hello\n• masked •" }))).fields));

    await user.click(screenSwitch);
    expect(preview(container)).not.toContain("### The screen");
  });

  it("hides Include what I typed when no send kept a line, and Include the screen on a pane with no screen", () => {
    const { queryByRole } = render(
      <ReportSheetView context={{ ...CONTEXT, screenable: false }} contextError={null} rows={[row(1)]} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />,
    );
    expect(queryByRole("switch", { name: "Include what I typed" })).toBeNull();
    expect(queryByRole("switch", { name: "Include the screen" })).toBeNull();
  });

  // The GitHub app opens the link with every field empty (#817, #833, #834, #835 arrived with only a title),
  // so the copy is its own step: Copy report first, then step 2 tells the person to paste.
  it("a link that fits: Copy report copies the whole report, step 2 opens the link, and that tap copies nothing more", async () => {
    const user = startUser();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const seen: boolean[] = [];
    const watch = (event: Event): void => {
      seen.push(event.defaultPrevented);
      event.preventDefault(); // jsdom does not navigate; keep the test page where it is
    };
    try {
      const { container } = render(<ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />);
      const link = fitLink(reportFields(base()));
      expect(link.clipboard).toBe(false);
      expect(await pasteHref(container, user)).toBe(link.url);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(reportText(reportFields(base())));
      document.addEventListener("click", watch);
      await user.click(container.querySelector('[data-slot="report-open"]')!);
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([false]);
      expect(open).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("click", watch);
      open.mockRestore();
    }
  });

  it("a link that fits: a copy that fails stays on step 1, and Open on GitHub is there, because the link holds the report", async () => {
    const user = startUser();
    writeText.mockImplementation(async () => Promise.reject(new Error("denied")));
    const { container } = render(<ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />);
    expect(container.querySelector('[data-slot="report-open"]')).toBeNull();
    await user.click(container.querySelector('[data-slot="report-copy"]')!);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-step="check"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="report-preview"]')).not.toBeNull();
    expect(container.querySelector<HTMLAnchorElement>('[data-slot="report-open"]')?.getAttribute("href")).toBe(fitLink(reportFields(base())).url);
  });

  it("says what the link left out, when the screen does not fit", async () => {
    const user = startUser();
    const long = Array.from({ length: 40 }, (_, i) => `row ${String(i)} ${"x".repeat(200)}`).join("\n");
    const { container, getByRole } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={async () => long} />,
    );
    await user.click(getByRole("switch", { name: "Include the screen" }));
    await waitFor(() => expect(container.querySelector('[data-slot="report-cut"]')).toHaveTextContent("The screen was cut to fit the link. Copy report has all of it."));
    const href = await pasteHref(container, user);
    expect(href.length).toBeLessThanOrEqual(6000);
  });

  it("the preview shows the doctor rows in the setup, and the cut line counts the ones the link left out (M71 spec 05)", () => {
    const doctor = Array.from({ length: 30 }, (_, i) => ({ check: `sends-h${String(i)}`, status: "warn" as const, detail: "d".repeat(200), harness: `h${String(i)}` }));
    const context: ReportContext = { ...CONTEXT, doctor: [{ check: "sends-claude", status: "warn", detail: "3 refused (probe_failed 3) · last 7 days", harness: "claude" }] };
    const small = render(<ReportSheetView context={context} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />);
    expect(preview(small.container)).toContain("warn sends-claude: 3 refused (probe_failed 3) · last 7 days");
    expect(small.container.querySelector('[data-slot="report-cut"]')).toBeNull();
    small.unmount();
    const { container } = render(<ReportSheetView context={{ ...CONTEXT, doctor }} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />);
    const cut = fitLink(reportFields(base({ context: { ...CONTEXT, doctor } }))).cut.doctor;
    expect(cut).toBeGreaterThan(1);
    expect(container.querySelector('[data-slot="report-cut"]')).toHaveTextContent(`${String(cut)} doctor rows were left out of the setup to fit the link. Copy report has all of it.`);
  });

  describe("a report too long for the link (M80 spec 02)", () => {
    // The setup block is never cut, so a setup that alone passes the budget cannot go by link.
    const hugeContext: ReportContext = { ...CONTEXT, os: "x".repeat(6000) };
    const huge = (): ReactElement => (
      <ReportSheetView context={hugeContext} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} />
    );

    it("budget: Copy report copies the whole report, then step 2 opens the one-line issue", async () => {
      const user = startUser();
      const { container } = render(huge());
      expect(container.querySelector('[data-slot="report-clipboard"]')).toBeNull();
      const input = base({ context: hugeContext });
      const link = fitLink(reportFields(input));
      expect(link.clipboard).toBe(true);
      expect(preview(container)).toBe(reportText(reportFields(input)));
      expect(await pasteHref(container, user)).toBe(link.url);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(reportText(reportFields(input)));
      expect(String(writeText.mock.calls[0]?.[0])).toContain("collie-sig: send/");
      expect(container.querySelector('[data-slot="report-paste-steps"]')).toHaveTextContent("Paste the report into the text box.");
      expect(container.querySelector('[data-slot="report-paste-steps"]')).not.toHaveTextContent("The GitHub app opens it empty");
    });

    it("budget: a copy that fails stays on step 1, and Open on GitHub is off, with the reason", async () => {
      const user = startUser();
      writeText.mockImplementation(async () => Promise.reject(new Error("denied")));
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      try {
        const { container } = render(huge());
        await user.click(container.querySelector('[data-slot="report-copy"]')!);
        await waitFor(() => expect(container.querySelector('[data-slot="report-clipboard"]')).toHaveTextContent("this browser cannot copy it"));
        expect(container.querySelector('[data-step="paste"]')).toBeNull();
        expect(container.querySelector('[data-slot="report-open"]')).toBeDisabled();
        expect(open).not.toHaveBeenCalled();
      } finally {
        open.mockRestore();
      }
    });

    it("budget: a browser that cannot copy gets the disabled button and the reason, and no Copy report", () => {
      Reflect.deleteProperty(navigator, "clipboard");
      const { container } = render(huge());
      expect(container.querySelector('[data-slot="report-copy"]')).toBeNull();
      expect(container.querySelector('[data-slot="report-open"]')).toBeDisabled();
      expect(container.querySelector('[data-slot="report-clipboard"]')).toHaveTextContent("this browser cannot copy it");
    });
  });

  it("a screen that cannot be read turns the switch back off and says why", async () => {
    const user = startUser();
    const { container, getByRole } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={async () => Promise.reject(new Error("herdr read failed"))} />,
    );
    await user.click(getByRole("switch", { name: "Include the screen" }));
    await waitFor(() => expect(container.querySelector('[data-slot="report-screen-hint"]')).toHaveTextContent("Collie did not answer"));
    expect(getByRole("switch", { name: "Include the screen" })).toHaveAttribute("aria-checked", "false");
  });

  it("Copy report copies the whole report, nothing cut, even when the link had to cut the screen", async () => {
    const user = startUser();
    const long = Array.from({ length: 40 }, (_, i) => `row ${String(i)} ${"x".repeat(200)}`).join("\n");
    const { getByRole, container } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={async () => long} />,
    );
    await user.click(getByRole("switch", { name: "Include the screen" }));
    await waitFor(() => expect(container.querySelector('[data-slot="report-cut"]')).not.toBeNull());
    await user.click(getByRole("button", { name: "Copy report" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reportText(reportFields(base({ screen: long }))));
  });

  it("from Settings it says where a pane's own report lives", () => {
    const { container } = render(<ReportSheetView context={{ ...CONTEXT, harness: null, screenable: false }} contextError={null} rows={[]} episodes={[]} fromSettings loadScreen={vi.fn()} />);
    expect(container).toHaveTextContent("To report one pane, open its menu.");
  });
});

describe("reportedSends", () => {
  it("lists the streak's own sends when the bridge still has them, else the recent ones", () => {
    expect(reportedSends(SENDS, ["sheet-00002"])).toEqual([SENDS[1]]);
    expect(reportedSends(SENDS, ["gone-000001"])).toEqual(SENDS);
    expect(reportedSends(SENDS, undefined)).toEqual(SENDS);
  });
});

describe("ReportSheet", () => {
  it("reads the setup and the pane's sends, asks for the shape of the listed sends' screen, and for no screen until the switch", async () => {
    const asked: string[] = [];
    server.use(
      http.get(/\/api\/report\/context/, ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json(CONTEXT);
      }),
      http.get(/\/api\/send\/receipts/, () => HttpResponse.json({ receipts: SENDS })),
    );
    const { getByText } = render(<ReportSheet target={{ paneId: "w1:p1", requestIds: ["sheet-00001", "sheet-00002"] }} onClose={() => {}} />);
    await waitFor(() => expect(document.body.querySelector('[data-slot="report-preview"]')).toHaveTextContent("id=sheet-00001"));
    const text = document.body.querySelector('[data-slot="report-preview"]')?.textContent ?? "";
    expect(text).not.toContain("id=sheet-00003");
    expect(text).toContain('"mux": "herdr"');
    await waitFor(() => expect(asked).toEqual(["?pane=w1%3Ap1", "?pane=w1%3Ap1&shape=1&request=sheet-00001&request=sheet-00002"]));
    expect(asked.some((query) => query.includes("screen=1"))).toBe(false);
    expect(getByText("Report a problem")).toBeInTheDocument();
  });
});

describe("ReportSheet from the unread-dialog card (amendment 2026-10-28, #554)", () => {
  const DIALOG = { agent: "claude", key: "Escape", verdicts: [{ name: "prompt-select", result: "null" as const }, { name: "menu", result: "found" as const }] };

  it("starts with Include the screen ON, reads the masked screen once, and lists the verdicts and the phone's facts", async () => {
    const asked: string[] = [];
    server.use(
      http.get(/\/api\/report\/context/, ({ request }) => {
        const search = new URL(request.url).search;
        asked.push(search);
        return HttpResponse.json(search.includes("screen=1") ? { ...CONTEXT, screen: "❯ 1. Yes\n  2. No\n  Esc to cancel" } : CONTEXT);
      }),
      http.get(/\/api\/send\/receipts/, () => HttpResponse.json({ receipts: SENDS })),
    );
    const { getByRole } = render(<ReportSheet target={{ paneId: "w1:p1", kind: "unread-dialog", dialog: DIALOG }} onClose={() => {}} />);
    const previewOf = () => document.body.querySelector('[data-slot="report-preview"]')?.textContent ?? "";
    await waitFor(() => expect(previewOf()).toContain("### The screen\n\n❯ 1. Yes\n  2. No\n  Esc to cancel"));
    expect(getByRole("switch", { name: "Include the screen" })).toHaveAttribute("aria-checked", "true");
    // The shape is a pane door's default too: one more read, in any order beside the screen's.
    await waitFor(() => expect([...asked].toSorted()).toEqual(["?pane=w1%3Ap1", "?pane=w1%3Ap1&screen=1", "?pane=w1%3Ap1&shape=1"]));
    const text = previewOf();
    expect(text).toContain("Cannot read a dialog: claude 2.1.291, herdr");
    expect(text).toContain("Collie cannot read this dialog.\n    card key: Escape");
    expect(text).toContain("    prompt-select: null\n    menu: found");
    expect(text).not.toContain("id=sheet-00003");
    expect(text).toContain(`"appBuild": "${BUILD.id}"`);
    expect(text).toContain('"userAgent": ');
    expect(text).toMatch(/"viewport": "\d+x\d+"/u);
    expect(text).toContain('"standalone": "no"');
  });

  it("the person can switch the screen off before anything leaves", async () => {
    const user = startUser();
    const { container, getByRole } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={[]} episodes={[]} fromSettings={false} loadScreen={async () => "a row"} dialog={DIALOG} />,
    );
    await waitFor(() => expect(preview(container)).toContain("### The screen\n\na row"));
    await user.click(getByRole("switch", { name: "Include the screen" }));
    expect(preview(container)).not.toContain("### The screen");
    expect(await pasteHref(container, user)).not.toContain("screen=");
  });
});

// ── The screen's shape (amendment 2026-11-25) ────────────────────────────────

const SILHOUETTE: ReportSilhouette = {
  at: "refusal",
  cols: 12,
  variants: [
    { rows: 3, total: 3, hash: "0123456789abcdef", packed: "PACKEDthree", text: ["╭──────╮", "│ Aaa 0 │", "╰──────╯"] },
    { rows: 2, total: 3, hash: "fedcba9876543210", packed: "PACKEDtwo", text: ["│ Aaa 0 │", "╰──────╯"] },
  ],
  reader: { src: "styled", profile: "claude", status: "verified", range: null, version: null, frame: { top: 0, prompt: 1, bottom: 2 }, placeholder: false, cues: [], strength: "none", sign: null },
};

describe("ReportSheetView: the screen's shape", () => {
  it("starts on from a pane: the blanked rows show readable, and the link carries the packed string", async () => {
    const loadSilhouette = vi.fn(async () => SILHOUETTE);
    const { container, getByText } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} loadSilhouette={loadSilhouette} />,
    );
    await waitFor(() => expect(container.querySelector('[data-slot="report-shape-rows"]')).not.toBeNull());
    expect(loadSilhouette).toHaveBeenCalledTimes(1);
    expect(getByText("The screen's shape: its lines, symbols and colours. Every letter becomes a, and long numbers become 0.")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="report-shape-hint"]')?.textContent).toBe("It goes into the link packed, as one line of code. Its rows are below.");
    expect(container.querySelector('[data-slot="report-shape-rows"]')?.textContent).toBe("╭──────╮\n│ Aaa 0 │\n╰──────╯");
    // The preview holds the packed line as it leaves.
    expect(preview(container)).toContain("PACKEDthree");
    const href = await pasteHref(container, startUser());
    const field = new URL(href).searchParams.get(FIELD_IDS.silhouette) ?? "";
    expect(field.split("\n")).toEqual(["shape1 cols=12 rows=3/3 at=refusal h=0123456789abcdef", expect.stringMatching(/^reader: src=styled profile=claude /u), "PACKEDthree"]);
  });

  it("switched off, the link carries no shape", async () => {
    const user = startUser();
    const { container } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} loadSilhouette={async () => SILHOUETTE} />,
    );
    await waitFor(() => expect(container.querySelector('[data-slot="report-shape-rows"]')).not.toBeNull());
    const toggle = container.querySelector('[aria-labelledby="report-shape"]');
    if (toggle === null) throw new Error("no shape switch");
    await user.click(toggle);
    expect(container.querySelector('[data-slot="report-shape-rows"]')).toBeNull();
    const href = await pasteHref(container, user);
    expect(new URL(href).searchParams.has(FIELD_IDS.silhouette)).toBe(false);
  });

  it("is absent from Settings, which has no pane", () => {
    const loadSilhouette = vi.fn(async () => SILHOUETTE);
    const { container } = render(
      <ReportSheetView context={{ ...CONTEXT, harness: null, screenable: false }} contextError={null} rows={[]} episodes={[]} fromSettings loadScreen={vi.fn()} loadSilhouette={loadSilhouette} />,
    );
    expect(container.querySelector('[aria-labelledby="report-shape"]')).toBeNull();
    expect(loadSilhouette).not.toHaveBeenCalled();
  });

  it("a shape that cannot be read turns the switch off and says why", async () => {
    const user = startUser();
    const { container } = render(
      <ReportSheetView context={CONTEXT} contextError={null} rows={SENDS} episodes={[]} fromSettings={false} loadScreen={vi.fn()} loadSilhouette={async () => Promise.reject(new Error("herdr read failed"))} />,
    );
    await waitFor(() => expect(container.querySelector('[data-slot="report-shape-hint"]')?.textContent).toContain("herdr read failed"));
    const href = await pasteHref(container, user);
    expect(new URL(href).searchParams.has(FIELD_IDS.silhouette)).toBe(false);
  });
});
