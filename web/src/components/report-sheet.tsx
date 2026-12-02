// The Report a problem sheet (ADR 0123). One sheet, four doors: the card after failed sends, the pane
// menu's "Report a problem", Settings, Updates and about, and the unread-dialog card (amendment 2026-10-28). It
// shows every word the issue will hold before anything leaves, and it leaves only by the person's
// taps, in two steps on the same sheet. Step 1, "Check the report": the person reads what will leave and
// taps Copy report. Step 2, "Paste it on GitHub", shown only after a copy that succeeded: three plain
// lines, then Open on GitHub (a plain link into their own browser and their own GitHub login, where
// GitHub's form is the last check). The GitHub app opens the link with an empty text box and none of the
// form's words, so the person is told, before they leave, that the report is on the clipboard and
// that it is theirs to paste. Collie holds no GitHub token, the phone never calls GitHub, and the sheet
// stores nothing.
//
// Step 1, top to bottom: one optional line, two switches that are off each time the sheet opens ("Include what
// I typed", shown only when a listed send kept a line; "Include the screen", shown only when the pane
// has a screen), the screen's shape switch, ON each time the sheet opens from a pane (amendment
// 2026-11-25), with the blanked rows the link carries in a small block, the preview, a note on what the
// link left out to fit, the public warning, then the buttons. The preview is the exact text the link carries (`fitLink`); Copy report copies the whole
// report, nothing cut. A copy that fails, or a browser that cannot copy, keeps the old way on this page:
// Open on GitHub, when the link holds the report. Step 2 is reachable only through a copy of the report as
// it is now: Back, then any change, needs a new copy.
//
// From the unread-dialog card, "Include the screen" starts ON: a reader bug needs the screen, and the
// preview shows the masked rows before anything leaves, so the person still reads them and can switch
// them off. That door also adds the phone's own facts (`readClientFacts`) to the setup block.

import { Icon } from "@/components/icons/icon";
import { useEffect, useRef, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { BottomSheet, TALL_SHEET_CLEARANCE } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useLocale } from "@/hooks/use-locale";
import { getReportContext, getSendReceipts } from "@/lib/api";
import { describeThrownError } from "@/lib/api-error-message";
import { BUILD } from "@/lib/build";
import { canCopyText, copyText } from "@/lib/clipboard";
import { t, tn } from "@/lib/i18n";
import { probeStandalone } from "@/lib/nav-entry";
import { fitLink, hasTyped, ISSUE_URL_MAX, reportFields, reportText, searchLink, silhouetteRowsOf, silhouetteSteps, type ClientFacts, type ReportContext, type ReportInput } from "@/lib/report/body";
import type { ReportSilhouette } from "@/lib/report/context";
import { reportedSends } from "@/lib/report/signal";
import { closeReport, readEpisodes, useReportTarget, type DialogTrouble, type Episode, type ReportTarget } from "@/lib/report/store";
import { getServerBuild } from "@/lib/server-build";
import { setStatus } from "@/lib/status";
import type { SendReceiptRow } from "@/lib/surface/send";
import { cn } from "@/lib/utils";

/** The one mounted sheet, opened through `openReport` (lib/report/store.ts). */
export function ReportSheetHost() {
  const target = useReportTarget();
  return <ReportSheet target={target} onClose={closeReport} />;
}

// The sends a report lists live beside the trouble signal (lib/report/signal.ts), which reads the same ones.
export { reportedSends };

/** What the phone knows about itself, for a report from the unread-dialog card. Read once per open. */
export function readClientFacts(): ClientFacts {
  return {
    appBuild: BUILD.id,
    serverBuild: getServerBuild() ?? null,
    userAgent: navigator.userAgent,
    viewport: `${String(window.innerWidth)}x${String(window.innerHeight)}`,
    standalone: probeStandalone(),
  };
}

/** Loads what the sheet needs for a target, then draws the view. */
export function ReportSheet({ target, onClose }: { target: ReportTarget | null; onClose: () => void }) {
  const [context, setContext] = useState<ReportContext | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [rows, setRows] = useState<readonly SendReceiptRow[] | null>(null);
  const [episodes, setEpisodes] = useState<readonly Episode[]>([]);
  const paneId = target?.paneId;
  const scope = target?.scope;

  useEffect(() => {
    if (target === null) return;
    let live = true;
    setContext(null);
    setContextError(null);
    setRows(null);
    setEpisodes(target.paneId === undefined ? readEpisodes() : []);
    void (async () => {
      try {
        const got = await getReportContext(target.paneId ?? null, false, target.scope);
        if (live) setContext(got);
      } catch (error) {
        if (live) setContextError(describeThrownError(error));
      }
    })();
    void (async () => {
      if (target.paneId === undefined) {
        if (live) setRows([]);
        return;
      }
      try {
        const got = await getSendReceipts(target.paneId, target.scope);
        if (live) setRows(reportedSends(got, target.requestIds));
      } catch {
        // No list from this bridge (an older build, the protocol off): the report names the setup only.
        if (live) setRows([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [target]);

  const loadScreen = async (): Promise<string> => {
    if (paneId === undefined) return "";
    const got = await getReportContext(paneId, true, scope);
    return got.screen ?? "";
  };

  // The screen's shape, blanked by the bridge: the screen Collie judged at the refusal of a listed send
  // when the bridge kept it, else the screen now.
  const requestIds = target?.requestIds;
  const loadSilhouette = async (): Promise<ReportSilhouette | null> => {
    if (paneId === undefined) return null;
    const got = await getReportContext(paneId, false, scope, { requestIds: requestIds ?? [] });
    return got.silhouette ?? null;
  };

  return (
    <BottomSheet open={target !== null} onClose={onClose} title={t("report.sheet.title")} className={TALL_SHEET_CLEARANCE}>
      {target !== null && (
        <ReportSheetView
          // A new target starts a new report: the line and both switches go back to how they start.
          key={`${target.kind ?? "send"}|${target.paneId ?? ""}|${(target.requestIds ?? []).join(",")}`}
          context={context}
          contextError={contextError}
          rows={rows}
          episodes={episodes}
          fromSettings={target.paneId === undefined}
          loadScreen={loadScreen}
          loadSilhouette={loadSilhouette}
          dialog={target.kind === "unread-dialog" ? target.dialog : undefined}
          onClose={onClose}
        />
      )}
    </BottomSheet>
  );
}

interface ReportSheetViewProps {
  context: ReportContext | null;
  contextError: string | null;
  /** The sends to list, newest first; null while they load. */
  rows: readonly SendReceiptRow[] | null;
  episodes: readonly Episode[];
  fromSettings: boolean;
  /** The pane's masked screen, read when "Include the screen" turns on. */
  loadScreen: () => Promise<string>;
  /** The screen's shape, blanked by the bridge. Its switch starts on from a pane. Absent: no shape switch. */
  loadSilhouette?: (() => Promise<ReportSilhouette | null>) | undefined;
  /** From the unread-dialog card: what its reader said. The screen switch then starts on. */
  dialog?: DialogTrouble | undefined;
  /** Done on step 2 closes the sheet. */
  onClose?: (() => void) | undefined;
  /** The states playground only: open on step 2, as after a copy that succeeded. */
  startOnPaste?: boolean | undefined;
}

const SWITCH_ROW = "flex items-center justify-between gap-4 py-1";

/** The sheet's body with every input handed in, so a test or a playground card needs no fetch. */
export function ReportSheetView({ context, contextError, rows, episodes, fromSettings, loadScreen, loadSilhouette, dialog, onClose, startOnPaste }: ReportSheetViewProps) {
  useLocale();
  const [note, setNote] = useState("");
  const [includeTyped, setIncludeTyped] = useState(false);
  const [includeScreen, setIncludeScreen] = useState(dialog !== undefined);
  // Read once per open: the facts of the moment the person tapped Report a problem.
  const [client] = useState(() => (dialog === undefined ? undefined : readClientFacts()));
  const [screen, setScreen] = useState<string | null>(null);
  const [screenState, setScreenState] = useState<"idle" | "loading" | "failed">("idle");
  const [screenError, setScreenError] = useState("");
  // The screen's shape starts on from a pane (amendment 2026-11-25); Settings has no pane and no shape.
  const [includeSilhouette, setIncludeSilhouette] = useState(!fromSettings);
  const [silhouette, setSilhouette] = useState<ReportSilhouette | null>(null);
  const [silhouetteState, setSilhouetteState] = useState<"idle" | "loading" | "failed">("idle");
  const [silhouetteError, setSilhouetteError] = useState("");

  const sends = rows ?? [];
  const input: ReportInput = {
    context,
    sends,
    episodes,
    note,
    includeTyped: includeTyped && hasTyped(sends),
    screen: includeScreen ? screen : null,
    silhouette: includeSilhouette ? silhouette : null,
    app: BUILD.version,
    dialog,
    client,
  };
  // Cheap enough per render: ten sends and forty rows at most.
  const full = reportFields(input);
  const link = fitLink(full, ISSUE_URL_MAX, silhouetteSteps(input));
  // The blanked rows the link carries, readable: the size the link kept.
  const silhouetteRows = silhouetteRowsOf(link.fields.silhouette);
  const shownSilhouette = silhouette?.variants.find((variant) => variant.rows === silhouetteRows) ?? null;
  // When the link could not hold the report, the issue opens with one line and the whole report goes to the clipboard.
  const reportBody = reportText(full);
  const preview = link.clipboard ? reportBody : reportText(link.fields);
  // Step 2 shows while the report on the clipboard is the report as it is now. Back clears it, and so does
  // any change on step 1 (a late read of the sends or the screen too), so a copy is always a current one.
  const [copied, setCopied] = useState<string | null>(startOnPaste === true ? reportBody : null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  // Step 1's height, kept as step 2's floor, so the sheet does not drop when the preview goes away.
  const [stepHeight, setStepHeight] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const onPaste = copied === reportBody;
  // No way to copy here, or a copy that failed: the old way on step 1, the link alone when it holds the report.
  const noCopy = !canCopyText() || copyFailed;

  async function turnScreen(on: boolean): Promise<void> {
    setIncludeScreen(on);
    if (!on || screen !== null) return;
    setScreenState("loading");
    try {
      setScreen(await loadScreen());
      setScreenState("idle");
    } catch (error) {
      setScreenError(describeThrownError(error));
      setScreenState("failed");
      setIncludeScreen(false);
    }
  }

  // From the unread-dialog card the switch starts on, so the screen loads as soon as the bridge says
  // the pane has one. Runs once: a later tap on the switch goes through `turnScreen` itself.
  const screenable = context?.screenable === true;
  // The shape switch starts on from a pane, so the shape loads as soon as the bridge says the pane has a
  // screen. A failed read turns the switch off and says why in its line.
  const canSilhouette = loadSilhouette !== undefined && !fromSettings;
  useEffect(() => {
    if (!canSilhouette || !screenable || silhouette !== null || loadSilhouette === undefined) return;
    let live = true;
    setSilhouetteState("loading");
    void (async () => {
      try {
        const got = await loadSilhouette();
        if (!live) return;
        setSilhouette(got);
        setSilhouetteState("idle");
      } catch (error) {
        if (!live) return;
        setSilhouetteError(describeThrownError(error));
        setSilhouetteState("failed");
        setIncludeSilhouette(false);
      }
    })();
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [canSilhouette, screenable]);

  const startsOn = dialog !== undefined;
  useEffect(() => {
    if (startsOn && screenable) void turnScreen(true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [startsOn, screenable]);

  // Called straight from the tap, so the legacy copy path still runs inside the gesture.
  async function copyReport(): Promise<void> {
    const text = reportBody;
    const height = root.current?.offsetHeight ?? 0;
    try {
      await copyText(text);
    } catch {
      setCopyFailed(true);
      setStatus(t("copyable.failed"), "error");
      return;
    }
    setCopyFailed(false);
    if (!onPaste && height > 0) setStepHeight(height);
    setCopied(text);
    setStatus(t("report.sheet.copied"), "success");
  }

  function back(): void {
    setCopied(null);
    setOpened(false);
  }

  if (onPaste) {
    return (
      <div
        ref={root}
        data-slot="report-sheet"
        data-step="paste"
        role="group"
        aria-label={t("report.sheet.pagePaste")}
        className="flex flex-col gap-3"
        style={stepHeight === null ? undefined : { minHeight: `min(${String(stepHeight)}px, 60dvh)` }}
      >
        <p className="text-xs text-muted-foreground">{t("report.sheet.step2")}</p>
        <p data-slot="report-clipboard-done" className="flex items-center gap-2 text-sm font-medium">
          <Icon name="copied" className="size-4 shrink-0 text-status-done" aria-hidden="true" />
          {t("report.sheet.onClipboard")}
        </p>
        <ol data-slot="report-paste-steps" className="flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-snug">
          <li>{t("report.sheet.pasteOpen")}</li>
          <li>{link.clipboard ? t("report.sheet.pasteBox") : t("report.sheet.pasteEmpty")}</li>
          <li>{t("report.sheet.pasteSubmit")}</li>
        </ol>

        <Notice tone="caution" variant="box">
          {t("report.sheet.public")}
        </Notice>

        <div className="mt-auto flex flex-col gap-2">
          {opened && (
            <Button type="button" className="h-11" data-slot="report-done" onClick={onClose}>
              {t("report.sheet.done")}
            </Button>
          )}
          <a
            data-slot="report-open"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpened(true)}
            className={cn(buttonVariants({ variant: opened ? "outline" : "default" }), "h-11")}
          >
            <Icon name="open-external" className="size-4" />
            {t("report.sheet.open")}
          </a>
          <Button type="button" variant="outline" className="h-11" data-slot="report-copy" onClick={() => void copyReport()}>
            {t("report.sheet.copyAgain")}
          </Button>
          <Button type="button" variant="ghost" className="h-11" data-slot="report-back" onClick={back}>
            {t("report.sheet.back")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div ref={root} data-slot="report-sheet" data-step="check" role="group" aria-label={t("report.sheet.pageCheck")} className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">{t("report.sheet.step1")}</p>
      {fromSettings && <p className="text-xs leading-snug text-muted-foreground">{t("report.sheet.fromSettings")}</p>}
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t("report.sheet.note")}</span>
        <input
          data-slot="report-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("report.sheet.notePlaceholder")}
          maxLength={300}
          className="h-11 rounded-lg border border-border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
      </label>

      {hasTyped(sends) && (
        <div className={SWITCH_ROW}>
          <div className="min-w-0">
            <div id="report-typed" className="text-sm font-medium">{t("report.sheet.typed")}</div>
            <p className="text-xs leading-snug text-muted-foreground">{t("report.sheet.typedHint")}</p>
          </div>
          <Switch checked={includeTyped} onCheckedChange={setIncludeTyped} aria-labelledby="report-typed" />
        </div>
      )}
      {context?.screenable === true && (
        <div className={SWITCH_ROW}>
          <div className="min-w-0">
            <div id="report-screen" className="text-sm font-medium">{t("report.sheet.screen")}</div>
            {/* One line slot whose words change with the state, never a line that comes and goes. */}
            <p data-slot="report-screen-hint" className="text-xs leading-snug text-muted-foreground">
              {screenState === "loading"
                ? t("report.sheet.screenLoading")
                : screenState === "failed"
                  ? t("report.sheet.failed", { error: screenError })
                  : t("report.sheet.screenHint")}
            </p>
          </div>
          <Switch checked={includeScreen} onCheckedChange={(on) => void turnScreen(on)} disabled={screenState === "loading"} aria-labelledby="report-screen" />
        </div>
      )}

      {canSilhouette && context?.screenable === true && (
        <div className="flex flex-col gap-1">
          <div className={SWITCH_ROW}>
            <div className="min-w-0">
              <div id="report-shape" className="text-sm font-medium">{t("report.sheet.shape")}</div>
              {/* One line slot whose words change with the state, as the screen switch's does. */}
              <p data-slot="report-shape-hint" className="text-xs leading-snug text-muted-foreground">
                {silhouetteState === "loading"
                  ? t("report.sheet.screenLoading")
                  : silhouetteState === "failed"
                    ? t("report.sheet.failed", { error: silhouetteError })
                    : t("report.sheet.shapePacked")}
              </p>
            </div>
            <Switch checked={includeSilhouette} onCheckedChange={setIncludeSilhouette} disabled={silhouetteState === "loading"} aria-labelledby="report-shape" />
          </div>
          {includeSilhouette && shownSilhouette !== null && (
            <pre
              data-slot="report-shape-rows"
              className="max-h-[24dvh] overflow-auto overscroll-contain whitespace-pre rounded-sm border border-border bg-muted/40 p-2 font-mono text-[10px] leading-tight"
            >
              {shownSilhouette.text.join("\n")}
            </pre>
          )}
        </div>
      )}

      <section className="flex flex-col gap-1" aria-label={t("report.sheet.preview")}>
        <span className="text-xs font-medium text-muted-foreground">{t("report.sheet.preview")}</span>
        {rows === null && <p className="text-xs text-muted-foreground">{t("report.sheet.loading")}</p>}
        {contextError !== null && <p className="text-xs text-muted-foreground">{t("report.sheet.failed", { error: contextError })}</p>}
        <pre
          data-slot="report-preview"
          className="max-h-[40dvh] overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-sm border border-border bg-muted/40 p-2 font-mono text-[11px] leading-snug"
        >
          {preview}
        </pre>
        {link.clipboard && noCopy && (
          <p data-slot="report-clipboard" className="text-xs text-muted-foreground">
            {t("report.sheet.tooLongNoCopy")}
          </p>
        )}
        {!link.clipboard && (link.cut.screen !== "none" || link.cut.silhouette !== "none") && <p data-slot="report-cut" className="text-xs text-muted-foreground">{t("report.sheet.cutScreen")}</p>}
        {!link.clipboard && link.cut.doctor > 0 && <p data-slot="report-cut" className="text-xs text-muted-foreground">{tn("report.sheet.cutDoctor", link.cut.doctor)}</p>}
        {!link.clipboard && link.cut.sends > 0 && <p data-slot="report-cut" className="text-xs text-muted-foreground">{tn("report.sheet.cutSends", link.cut.sends)}</p>}
        {!link.clipboard && link.cut.note && <p data-slot="report-cut" className="text-xs text-muted-foreground">{t("report.sheet.cutNote")}</p>}
      </section>

      <Notice tone="caution" variant="box">
        {t("report.sheet.public")}
      </Notice>

      <div className="flex flex-col gap-2">
        {canCopyText() && (
          <Button type="button" className="h-11" data-slot="report-copy" onClick={() => void copyReport()}>
            <Icon name="copy" className="size-4" />
            {t("report.sheet.copy")}
          </Button>
        )}
        {noCopy && !link.clipboard && (
          <a
            data-slot="report-open"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants({ variant: canCopyText() ? "outline" : "default" }), "h-11")}
          >
            <Icon name="open-external" className="size-4" />
            {t("report.sheet.open")}
          </a>
        )}
        {noCopy && link.clipboard && (
          <Button type="button" className="h-11" data-slot="report-open" disabled>
            <Icon name="open-external" className="size-4" />
            {t("report.sheet.open")}
          </Button>
        )}
        <a
          data-slot="report-search"
          href={searchLink(input)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center justify-center gap-1.5 text-xs text-muted-foreground underline underline-offset-2"
        >
          <Icon name="search" className="size-3.5" />
          {t("report.sheet.search")}
        </a>
      </div>
    </div>
  );
}
