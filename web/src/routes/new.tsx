import { Icon } from "@/components/icons/icon";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router";

import { PickCaption } from "@/components/accounts-meter";
import { AgentIcon } from "@/components/agent-icon";
import { RouteHeader } from "@/components/app-header";
import { useCrew } from "@/components/crew-provider";
import { CommandPicker } from "@/components/new-command-picker";
import { FolderBrowse } from "@/components/new-space-browse";
import { FolderComplete } from "@/components/new-space-complete";
import { FolderSections } from "@/components/new-space-folders";
import { NoPromptsBadge } from "@/components/no-prompts-badge";
import { StatusArea } from "@/components/status-area";
import { Button } from "@/components/ui/button";
import { BottomBar } from "@/components/ui/bottom-bar";
import { BottomSheet } from "@/components/ui/sheet";
import { Collapse } from "@/components/ui/collapse";
import { ListGroup } from "@/components/ui/list-group";
import { Notice } from "@/components/ui/notice";
import { OneOf } from "@/components/ui/one-of";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { BandMain } from "@/components/ui/strip-host";
import { Switch } from "@/components/ui/switch";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { useLocale } from "@/hooks/use-locale";
import { useNav } from "@/hooks/use-nav";
import { useWidthClass } from "@/hooks/use-width-class";
import { withOver } from "@/lib/new-over";
import { useNoPromptsGuard } from "@/hooks/use-no-prompts-guard";
import { useSpaceActions } from "@/hooks/use-spaces";
import { checkRun, clearRecentRuns, planWorktree, removeRecentRun, type StartWhat } from "@/lib/api";
import { accountName, accountsKey, addedOf, useAccounts } from "@/lib/accounts";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { paneBranchName, startFromChoices } from "@/lib/branch-off";
import { useFolders } from "@/lib/folders";
import { writeRefusal } from "@/lib/host-health";
import { HOST_TEXT_CLASSES, hostSlot, isMultiHost, leadHost, paneScope } from "@/lib/hosts";
import { t } from "@/lib/i18n";
import { launchersKey, useLaunchers } from "@/lib/launchers";
import { mutate } from "@/lib/mutate";
import { useRememberedAnswer } from "@/lib/remembered-shape";
import { useMuxCapability } from "@/lib/mux-capability";
import { homePath, newAddPath, readNewAt } from "@/lib/nav";
import {
  NEW_PAGE_DOCS,
  agentChoice,
  agentsInPickOrder,
  MAX_RUN_CHARS,
  commandOptions,
  branchAllowed,
  commandChoice,
  commandKey,
  defaultHost,
  defaultKind,
  folderShown,
  itemOf,
  keyToWhat,
  kindOf,
  kindOfKey,
  machineWord,
  memberHealth,
  offerFor,
  offered,
  optionText,
  pickOfKey,
  readAgain,
  readKind,
  readSharedDraft,
  rememberAgain,
  rememberKind,
  startFingerprint,
  summaryKey,
  takesFolder,
  summaryWhat,
  unavailableText,
  whatFor,
  whatKey,
  whatLabel,
  type CommandPick,
  type LastStart,
  type Kind,
  type Offer,
  type OfferItem,
  type SummaryParts,
  type Unavailable,
} from "@/lib/new-page";
import { useHoldReload } from "@/lib/reload-guard";
import { useRootData } from "@/lib/route-data";
import type { Scope } from "@/lib/scope";
import { setStatus } from "@/lib/status";
import { shortenHome } from "@/lib/shorten-home";
import type { WorktreeBaseChoice, WorktreeFolderChoice, WorktreePlanResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { branchOffName, mintRequestId } from "@/lib/worktree-name";

// THE NEW PAGE (M48 spec 01, card 4.3; a page since 1.19.0, it was a bottom sheet before). One screen
// at `/new`, built like a Settings page: the app header with a back arrow, one scrolling column, and
// Start pinned to the foot. From the top: the machine (a crew only), Again, what to start (Agent or
// Shell, one select each; the Command select also holds the machine's Recent one-off lines and
// "Type a command…", ADR 0095), the folder, the "New worktree" switch, and at the foot one line that
// says what Start will do, then Start.
//
// WHERE IT WAS OPENED FROM RIDES IN THE ADDRESS, so a reload keeps it: `?machine=` is the crew member
// it opens on, `?pane=` is the pane whose folder and branch a worktree starts from (a pane's ⋯ "New
// agent in a worktree"), and `?s=` is that pane's named session. The page reads the pane off the root
// snapshot, so it needs no router state.
//
// The lists come from the chosen machine's bridge (ADR 0091): the web app keeps no list of agent
// names. An item that cannot run there is never hidden; it stays in its select, disabled, with its
// reason in brackets after the name. Every appearance in flow is a Collapse (DESIGN.md §1), because
// the answers arrive after the page opened.
//
// THE BODY IS KEYED BY THE ADDRESS, so a different `?machine=` or `?pane=` starts from its own
// defaults (Again, the pane) and a half-typed field never leaks into the next one.
export function NewRoute() {
  const { search } = useLocation();
  useLocale();
  useHoldReload("new-page", true);
  // On a large screen `/new` is New over the Dashboard (lib/new-over.ts): the address is kept, the page is not drawn.
  const overDashboard = useWidthClass() === "expanded";
  if (overDashboard) {
    const at = readNewAt(search);
    return <Navigate replace to={withOver(homePath({ host: at.machine, session: at.session }), `/new${search}`)} />;
  }
  return <NewPage key={search} search={search} />;
}

/**
 * How the form is framed: `page`, the screen at `/new` (the phone, the tablet, Large-screen layout Off), or
 * `dialog`, drawn over the screen it was called from on a large screen (components/new-over.tsx, ADR 0173).
 * The fields, their words, order and behaviour are the same in both.
 */
export type NewFrame = "page" | "dialog";

export function NewPage({ search, frame = "page", onClose }: { search: string; frame?: NewFrame; onClose?: () => void }) {
  useLocale();
  const nav = useNav();
  const data = useRootData();
  const at = useMemo(() => readNewAt(search), [search]);
  const [sharedDraft, setSharedDraft] = useState<string | undefined>(() => readSharedDraft(search));
  const asked: Scope = { host: at.machine, session: at.session };
  const { start, creatingSpace } = useSpaceActions();
  // ── Which machine ─────────────────────────────────────────────────────────────────────────────
  const { servers, health } = useCrew();
  const multiHost = isMultiHost(servers);
  const lead = leadHost(servers);

  // A pane named in the address, found on the address's own machine: a crew's snapshot holds every
  // machine, and each numbers its panes from `w1:p1`, so a paneId alone could be the lead's pane when
  // a member's was meant (the New tab sheet's More options on a member's heading). Both sides are
  // normalised the way `paneScope` addresses a pane, so the lead's own id and its absence match.
  const addressedHost = paneScope({}, { host: at.machine }, servers).host;
  const named = (paneId: string | undefined) =>
    paneId === undefined
      ? undefined
      : [...data.agents, ...data.shellPanes].find((a) => a.paneId === paneId && paneScope({}, a, servers).host === addressedHost);
  // A pane's own folder and branch, read off the snapshot. A pane that is gone leaves the plain page.
  const paneAgent = named(at.pane);
  const from = paneAgent === undefined ? undefined : { cwd: paneAgent.cwd, branch: paneBranchName(paneAgent) };
  // `?beside=`: the pane whose space this agent starts in, as a new tab there (a large screen's "New agent
  // in this space", a New tab sheet's More options). A pane that is gone leaves the plain page, which
  // starts a new space as it always did.
  const besidePane = from !== undefined ? undefined : named(at.beside);
  // A page opened from a pane stays on that pane's machine: a worktree is made where the pane's folder
  // is (ADR 0126), and a space is on one machine, so a tab in it cannot start on another.
  const [host, setHost] = useState<string | undefined>(() =>
    from !== undefined || besidePane !== undefined ? (asked.host ?? lead) : defaultHost(servers, health, asked.host),
  );
  const chosen = multiHost ? host : undefined;
  const chosenServer = servers.find((s) => s.id === chosen);
  const refusal = chosenServer ? writeRefusal(memberHealth(health, chosenServer)) : undefined;
  const target: Scope = multiHost ? { ...asked, host: chosen === lead ? undefined : chosen } : asked;
  const machineName = multiHost ? chosenServer?.name || chosen : undefined;
  // Again's key: the machine's id on a crew, "" on a solo install.
  const machineKey = chosen ?? "";

  // ── What this machine offers ──────────────────────────────────────────────────────────────────
  const launchers = useLaunchers(target);
  const loaded = launchers.loadedFor === launchersKey(target);
  // A worktree is made on the chosen machine (ADR 0126), so that machine's declaration is the one asked,
  // in the session the page opens into (M55).
  const canWorktree = useMuxCapability("createWorktree", target).capable;
  // Whether the CHOSEN machine has a screen (ADR 0102): one with none starts only its program's starters.
  const chosenGrid = useMuxCapability("paneGrid", target);
  const offer: Offer = offerFor({
    harnesses: loaded ? launchers.harnesses : null,
    items: loaded ? launchers.items : null,
    loaded,
    rows: loaded ? launchers.launchers : [],
    // One-off runs (ADR 0095): only a bridge that reports `adding.run` has them to offer.
    run: loaded ? launchers.adding?.run : undefined,
    recentRuns: loaded ? (launchers.recentRuns ?? null) : null,
    refusal,
    canWorktree,
    screenless: !chosenGrid.capable,
  });
  const home = loaded ? launchers.home : "";
  // Accounts (M101) of the CHOSEN machine: a crew member's accounts are its own. A 404 or a failed read
  // leaves `accounts.body` null, and the page below is exactly as it was.
  const accounts = useAccounts(target);
  const accountsLoaded = accounts.loadedFor === accountsKey(target);
  const { folders, star } = useFolders(target, true);
  const again = useMemo(() => readAgain(machineKey), [machineKey]);
  // Again counts only while the machine still offers what it started, and (for a worktree) can still make one.
  const usable = again !== null && loaded && offered(offer, again.what) ? again : null;
  // CALM LOAD (row 3). The device already holds the record (`readAgain`, localStorage), so the row is
  // drawn open on the FIRST frame from it, before the launcher read ends, and the page below it does not
  // move when the read lands. The read can only CLOSE it (a start the machine no longer offers, a worktree
  // it cannot make), through `Collapse`. Until then the row is drawn but cannot be tapped (`readyToUse`):
  // every check that guards a tap needs the read's offer, and none of them is skipped.
  const readyToUse = loaded;
  // The words for what it started: the page's own label once the offer is in, and before that the label
  // the record kept, so the line does not change when the read lands.
  const againWhat = again === null ? "" : loaded ? whatLabel(again.what, offer, t("newPage.shell")) : again.label;
  const againOffered = again !== null && (loaded ? usable !== null : true) && (again.branch === null || offer.branchBlocked === null);

  // ── The form ──────────────────────────────────────────────────────────────────────────────────
  // Agent or Command is a segment; each half keeps its own pick, so going back and forth loses neither.
  const rememberedKind = useMemo(() => readKind(machineKey), [machineKey]);
  const [kindPick, setKindPick] = useState<Kind | null>(null);
  // `?pick=` is where "Add your own" sends the person back to: the row it just made, chosen. It only
  // stands in for a pick the person has not made on this page.
  const kind = offer.startersOnly ? "agent" : (kindPick ?? kindOfKey(offer, at.pick) ?? defaultKind(offer, loaded, rememberedKind, again));
  const [agentPick, setAgentPick] = useState<string | null>(null);
  const [commandPick, setCommandPick] = useState<CommandPick | null>(null);
  // The line in the "Type a command…" field. Kept when the select moves away and back.
  const [typedLine, setTypedLine] = useState("");
  const agentItem = agentChoice(offer, agentPick ?? at.pick ?? null, usable);
  const command = commandChoice(offer, commandPick ?? keyToWhat(at.pick), usable);
  const what: StartWhat | null = whatFor(kind, agentItem, command, typedLine);
  const chosenItem = what === null ? undefined : itemOf(offer, what);
  // The account pick (M101): only for a built-in agent started by id, and only where that agent has at
  // least one ADDED account on this machine. A hand-written row, a starter and a shell never carry one.
  // The pick is an id; one that is not among this agent's added accounts reads as Default, so a switch of
  // agent or machine needs no reset.
  const [accountPick, setAccountPick] = useState<string | null>(null);
  const addedHere = accountsLoaded && kind === "agent" && !offer.startersOnly && what?.kind === "harness" ? addedOf(accounts.body, what.id) : [];
  const accountsShown = addedHere.length > 0;
  const accountRow = accountsShown ? (addedHere.find((a) => a.id === accountPick) ?? null) : null;
  const accountDefault = accountsShown && what?.kind === "harness" ? accounts.body?.accounts.find((a) => a.harness === what.id && a.kind === "default") : undefined;
  const accountId = accountRow?.id;
  const accountCaptionRow = accountRow ?? accountDefault;
  // CALM LOAD (row 17). The profiles are read after the first paint, so the pick used to open in the
  // middle of the page. This device remembers one flag (lib/remembered-shape.ts): the last read on the
  // front machine showed the pick for the agent the page had chosen. While the read is in flight and
  // the flag is true, the pick's box is held open from the first frame for a built-in agent, an agent by
  // id, which is what could carry profiles; the read then fills the box or closes it. Before the launcher
  // read the agent is not known yet, so the one the address or Again names stands in for it. The flag is
  // written only for the agent the page chose itself, never for one the person moved to on this visit,
  // and only for the front machine: a crew member's profiles are its own, and one flag cannot speak for them.
  const frontMachine = target.host === undefined && target.session === undefined;
  const heldWhat: StartWhat | null = what ?? (loaded ? null : (keyToWhat(agentPick ?? at.pick) ?? again?.what ?? null));
  const couldCarryProfiles = kind === "agent" && !offer.startersOnly && heldWhat?.kind === "harness";
  const accountsRead = accountsLoaded && (accounts.status === "ready" || accounts.status === "unavailable");
  const pickMemory = useRememberedAnswer(
    "new-profile-pick",
    frontMachine && accountsRead && agentPick === null && kind === "agent" && !offer.startersOnly && what?.kind === "harness" ? accountsShown : undefined,
    target.host,
  );
  const accountsReserved = frontMachine && !accountsLoaded && pickMemory === true && couldCarryProfiles;
  // In a space, the folder starts as the space's own pane's: the bridge would take it when none is named.
  const [cwd, setCwd] = useState(() => from?.cwd ?? besidePane?.cwd ?? readAgain(machineKey)?.cwd ?? "");
  // Whether the person changed the Folder field on this visit. A Recent pick fills the folder with the
  // entry's own, but never over a folder the person chose.
  const cwdTouched = useRef(false);
  function editCwd(next: string) {
    cwdTouched.current = true;
    setCwd(next);
  }
  // A tap on a Favourite or Recent folder fills the field and moves on to Start, as the sheet did:
  // the field is done, and on a phone the keyboard goes away. After the render, so Start is enabled.
  const startButton = useRef<HTMLButtonElement>(null);
  // Counted, not keyed on the folder: a tap on the folder already in the field changes no value.
  const [folderTaps, setFolderTaps] = useState(0);
  function pickFolder(next: string) {
    editCwd(next);
    setCompleting(false);
    setFolderTaps((n) => n + 1);
  }
  // The field completes only after the person typed in it on this visit (a folder the page filled in
  // itself asks nothing), and steps aside while Browse is open, whose list already follows the field.
  const [completing, setCompleting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  // What Tab puts in the field on a desktop keyboard: the first completion row's text. An extra; a tap is the way.
  const firstCompletion = useRef<string | null>(null);
  // Whether the suggestion list is open: the combobox's `aria-expanded`.
  const [completionOpen, setCompletionOpen] = useState(false);
  const completionId = useId();
  const noteFirstCompletion = useCallback((text: string | null) => {
    firstCompletion.current = text;
    setCompletionOpen(text !== null);
  }, []);
  function typeCwd(next: string) {
    editCwd(next);
    setCompleting(true);
  }
  function tabCompletes(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = firstCompletion.current;
    if (next === null || next === cwd) return;
    event.preventDefault();
    typeCwd(next);
  }
  useEffect(() => {
    if (folderTaps > 0) startButton.current?.focus({ preventScroll: true });
  }, [folderTaps]);
  const pinned = chosenItem?.cwd;
  // A machine older than 1.19.0 ignores a folder on a row, so it is not offered there.
  const legacy = loaded && !offer.shellById;
  const showWhere = pinned === undefined && !(legacy && what?.kind === "row") && takesFolder(what);

  const [branchOn, setBranchOn] = useState(from !== undefined);
  const [branchName, setBranchName] = useState(() => branchOffName());
  const [basePick, setBasePick] = useState<"default" | "branch" | null>(null);
  const [folderPick, setFolderPick] = useState<WorktreeFolderChoice["kind"] | null>(null);
  const [parentPick, setParentPick] = useState<string | null>(null);
  // The worktree block shows for anything chosen. A command row or a one-off line cannot start in
  // one: the switch is off and disabled there, and its reason line says so. "Type a command…" shows it
  // before the first character, so typing moves nothing.
  // A worktree is a space of its own, so there is none to offer while the agent starts in this one.
  const branchShown = besidePane === undefined && ((what !== null && what.kind !== "starter") || (kind === "shell" && command.kind === "typed"));
  const branchBlocked: Unavailable | null =
    offer.branchBlocked ?? (branchAllowed(offer, what) ? null : { kind: "commandRow" });
  const branchActive = branchShown && branchBlocked === null && branchOn;

  // ── The plan: what the bridge says a branch from this folder would be (ADR 0093) ─────────────
  const [plan, setPlan] = useState<{ key: string; answer: WorktreePlanResponse } | null>(null);
  const remembered = plan?.answer.ok === true ? plan.answer.remembered : undefined;
  const folderKind = folderPick ?? remembered?.folder ?? "default";
  const parent = parentPick ?? remembered?.parent ?? "";
  const planCwd = cwd.trim() === "" ? "~" : cwd.trim();
  const planKey = JSON.stringify([planCwd, branchName.trim(), folderKind === "parent" ? parent.trim() : ""]);
  const targetHost = target.host;
  const targetSession = target.session;
  const planBranch = branchName.trim();
  const planParent = folderKind === "parent" ? parent.trim() : undefined;
  useEffect(() => {
    if (!branchActive) return;
    let live = true;
    // A short wait so a word typed in the field asks once, not once per letter.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const answer = await planWorktree(
            { cwd: planCwd, branch: planBranch, parent: planParent },
            { host: targetHost, session: targetSession },
          );
          if (live) setPlan({ key: planKey, answer });
        } catch {
          // A failed read is no answer: the create checks everything again anyway.
        }
      })();
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [branchActive, planKey, planCwd, planBranch, planParent, targetHost, targetSession]);
  const current = plan !== null && plan.key === planKey ? plan.answer : null;
  const okPlan = current?.ok === true ? current : null;
  const startChoices = okPlan === null ? null : startFromChoices(okPlan.currentBranch, okPlan.defaultBranch);
  const baseShown: "default" | "branch" =
    basePick ?? (from !== undefined || remembered?.base === "current" ? "branch" : "default");
  const base: WorktreeBaseChoice =
    startChoices !== null && baseShown === "branch" ? { kind: "ref", ref: startChoices.paneBranch } : { kind: "default" };
  const baseName =
    startChoices !== null && baseShown === "branch"
      ? startChoices.paneBranch
      : (okPlan?.defaultBranch ?? okPlan?.currentBranch ?? t("newPage.branch.head"));
  const folderChoice: WorktreeFolderChoice =
    folderKind === "parent" ? { kind: "parent", parent: parent.trim() } : { kind: "default" };

  // What stops a branch Start, in the bridge's own words where it gave some.
  let branchProblem: string | null = null;
  let targetPath: string | null = null;
  if (branchActive && current !== null) {
    if (!current.ok) branchProblem = describeApiError(current);
    else if (current.branchValid === false) branchProblem = t("newPage.branch.badName");
    else if (folderKind === "parent" && current.parentTarget !== undefined) {
      if (current.parentTarget.ok) targetPath = current.parentTarget.path;
      else branchProblem = describeApiError(current.parentTarget);
    } else if (folderKind === "default" && current.defaultRefusal !== undefined) {
      // The machine's "Worktree folder" setting broke since it was saved: no folder is promised, and a
      // create would refuse it with these words.
      branchProblem = describeApiError(current.defaultRefusal);
    } else if (folderKind === "default" && current.defaultTarget !== undefined) {
      targetPath = current.defaultTarget.path;
      if (current.defaultTarget.exists) {
        // The same words as the parent folder's refusal, with git's state of the folder when it has one.
        const { reason } = current.defaultTarget;
        const path = shortenHome(current.defaultTarget.path, home);
        branchProblem = describeApiError({
          error: "",
          code: "worktree.target_exists",
          detail: reason === undefined ? { path } : { path, reason },
        });
      }
    }
  }
  if (branchActive && branchName.trim() === "") branchProblem = t("apiError.worktree.branch_required");
  if (branchActive && folderKind === "parent" && parent.trim() === "") branchProblem = t("apiError.worktree.folder_invalid");


  // ── The summary line ──────────────────────────────────────────────────────────────────────────
  const baseWhat = what === null ? "" : summaryWhat(what, offer, t("newPage.shell"));
  const shownWhat = accountRow === null ? baseWhat : t("accounts.new.summaryWhat", { what: baseWhat, account: accountRow.label });
  // The FULL path the bridge will use: a name with no leading / or ~ is a folder under home, and the
  // line says so before Start, so nothing is rewritten silently.
  const folderText = shortenHome(pinned ?? folderShown(cwd, home), home);
  const parts: SummaryParts = { what: shownWhat, folder: folderText };
  if (!takesFolder(what)) parts.noFolder = true;
  if (machineName !== undefined) parts.machine = machineName;
  if (branchActive) parts.branch = { name: branchName.trim(), base: baseName };
  const summary =
    what === null
      ? ""
      : t(`newPage.summary.${summaryKey(parts)}`, {
          what: parts.what,
          folder: parts.folder,
          machine: parts.machine ?? "",
          branch: parts.branch?.name ?? "",
          base: parts.branch?.base ?? "",
        });

  // ── Start ─────────────────────────────────────────────────────────────────────────────────────
  // One request id per ask, kept by a retry of the SAME ask so a lost reply lands on its receipt
  // (ADR 0091); any change to the ask mints a new one.
  const requestId = useRef("");
  const lastAsk = useRef<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "starting" | "unknown">("idle");
  // A typed line is checked (a read) before the first run, so the no-prompts confirm can come first.
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  // Why the last Start was refused, kept with the ask it belongs to: a different ask shows nothing.
  const [startRefusal, setStartRefusal] = useState<{ print: string; message: string } | null>(null);
  const startingRef = useRef(false);
  const fingerprint =
    what === null
      ? ""
      : startFingerprint({
          machine: machineKey,
          what,
          cwd: showWhere ? cwd.trim() : "",
          branch: branchActive ? { name: branchName.trim(), base: JSON.stringify(base), folder: folderChoice } : null,
          account: accountId,
        });
  const retrying = phase === "unknown" && lastAsk.current === fingerprint;
  const blocked = what === null || refusal !== undefined || !loaded || branchProblem !== null;

  /** Start `ask`. On `done` the phone has already moved to the new pane (`useSpaceActions`), so the page just remembers it. */
  async function run(ask: { what: StartWhat; cwd: string; branch: boolean; account?: string }, print: string) {
    if (startingRef.current) return;
    startingRef.current = true;
    if (lastAsk.current !== print) requestId.current = mintRequestId();
    lastAsk.current = print;
    setStartRefusal(null);
    setPhase("starting");
    const sendCwd = ask.cwd === "" ? undefined : ask.cwd;
    const outcome = await start(
      {
        what: ask.what,
        rowHarness: ask.what.kind === "row" && kindOf(ask.what, offer) === "agent" ? itemOf(offer, ask.what)?.harness : undefined,
        account: ask.account,
        cwd: sendCwd,
        requestId: requestId.current,
        legacyShell: legacy,
        beside: besidePane === undefined ? undefined : { paneId: besidePane.paneId, workspaceId: besidePane.workspaceId },
        branch: ask.branch ? { cwd: ask.cwd === "" ? "~" : ask.cwd, name: branchName.trim(), base, folder: folderChoice } : undefined,
        draft: sharedDraft,
      },
      multiHost ? target : undefined,
    );
    startingRef.current = false;
    if (outcome.kind === "done") {
      const last: LastStart = {
        what: ask.what,
        label: whatLabel(ask.what, offer, t("newPage.shell")),
        // A row with a fixed folder remembers none: Again runs it where the operator pinned it.
        cwd: itemOf(offer, ask.what)?.cwd !== undefined || !takesFolder(ask.what) ? null : (sendCwd ?? null),
        branch: ask.branch ? { folder: folderChoice } : null,
        at: Date.now(),
      };
      if (ask.account !== undefined) last.account = ask.account;
      rememberAgain(machineKey, last);
      rememberKind(machineKey, kindOf(ask.what, offer));
      setPhase("idle");
      return;
    }
    if (outcome.kind === "refused" && outcome.message !== "") setStartRefusal({ print, message: outcome.message });
    setPhase(outcome.kind === "unknown" ? "unknown" : "idle");
  }

  // EVERY START GOES THROUGH HERE (ADR 0094): Start, and the Again row. An item that skips permission
  // prompts is confirmed once per device, machine and line before anything is sent; the other launch
  // paths (the dashboard's Launch strip, the switcher's) use the same guard. A one-off line has no row
  // to say whether it skips prompts: a history entry carries the bridge's answer from its first run, and
  // a typed line gets it from `checkRun` (`known`), asked BEFORE the first run (ADR 0095, amendment).
  const { guard, sheet: noPromptsSheet } = useNoPromptsGuard();
  function begin(ask: { what: StartWhat; cwd: string; branch: boolean; account?: string }, print: string, known?: { noPrompts: boolean }) {
    const item = itemOf(offer, ask.what);
    guard({
      item:
        ask.what.kind === "run"
          ? { noPrompts: known?.noPrompts ?? item?.noPrompts ?? false, command: ask.what.line }
          : (item ?? {}),
      // `""` for the lead or a solo install, the member's id otherwise: the same key on every path.
      machine: target.host ?? "",
      folder: shortenHome(item?.cwd ?? folderShown(ask.cwd, home), home),
      go: () => void run(ask, print),
    });
  }

  /** A typed line: ask the machine what it is (a read), then the same guard as every other start. */
  async function checkThenBegin(ask: { what: StartWhat; cwd: string; branch: boolean; account?: string }, print: string) {
    if (ask.what.kind !== "run" || checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    setStartRefusal(null);
    let answer: Awaited<ReturnType<typeof checkRun>>;
    try {
      answer = await checkRun(ask.what.line, target);
    } catch (e) {
      checkingRef.current = false;
      setChecking(false);
      setStartRefusal({ print, message: describeThrownError(e) });
      return;
    }
    checkingRef.current = false;
    setChecking(false);
    if (answer.problem !== undefined) {
      // The refusal a run of this line would get, said in the same place.
      const detail = { problem: answer.problem, max: MAX_RUN_CHARS };
      setStartRefusal({ print, message: describeApiError({ code: "launch.bad_line", detail }) });
      return;
    }
    begin(ask, print, { noPrompts: answer.noPrompts });
  }

  function startNow() {
    if (blocked || what === null || busy) return;
    const ask = { what, cwd: showWhere ? cwd.trim() : "", branch: branchActive, account: accountId };
    if (command.kind === "typed" && kind === "shell") void checkThenBegin(ask, fingerprint);
    else begin(ask, fingerprint);
  }

  /** Again: a plain start runs at once; a worktree start fills the form with a fresh name. */
  function useAgain() {
    if (again === null || busy) return;
    // The account Again started with, while that machine still lists it for that agent (M101).
    const againAccount = againAccountOf(again);
    setAccountPick(againAccount ?? null);
    setKindPick(kindOf(again.what, offer));
    let typedAgain = false;
    if (kindOf(again.what, offer) === "agent") setAgentPick(whatKey(again.what));
    else if (again.what.kind === "run" && !offer.recent.some((r) => r.key === whatKey(again.what) && r.unavailable === null)) {
      // A line the history no longer holds comes back through the field, and is checked like any typed line.
      typedAgain = true;
      setCommandPick({ kind: "typed" });
      setTypedLine(again.what.line);
    } else setCommandPick(again.what);
    setCwd(again.cwd ?? "");
    if (again.branch !== null) {
      setBranchOn(true);
      setBranchName(branchOffName());
      setFolderPick(again.branch.folder.kind);
      if (again.branch.folder.kind === "parent") setParentPick(again.branch.folder.parent);
      return;
    }
    const print = startFingerprint({ machine: machineKey, what: again.what, cwd: again.cwd ?? "", branch: null, account: againAccount });
    const ask = { what: again.what, cwd: again.cwd ?? "", branch: false, account: againAccount };
    if (typedAgain) void checkThenBegin(ask, print);
    else begin(ask, print);
  }

  function againAccountOf(last: { what: StartWhat; account?: string }): string | undefined {
    if (last.account === undefined || last.what.kind !== "harness") return undefined;
    return addedOf(accounts.body, last.what.id).some((a) => a.id === last.account) ? last.account : undefined;
  }

  function chooseKind(next: Kind) {
    setKindPick(next);
    rememberKind(machineKey, next);
  }

  /** A Recent pick: the line starts as it is, and its folder fills the field unless the person set one. */
  function chooseCommand(key: string) {
    setCommandPick(pickOfKey(offer, key));
    const entry = offer.recent.find((r) => r.key === key);
    if (entry !== undefined && !cwdTouched.current) setCwd(entry.runCwd ?? "");
  }

  // The history's two writes (ADR 0095). Silent kind (lib/ack-manifest.ts): a refusal is said on the
  // status line, and the list is read again either way. The pick falls back to Shell at once, since the
  // entry it named is gone.
  const [historyBusy, setHistoryBusy] = useState(false);
  async function editHistory(write: () => ReturnType<typeof removeRecentRun>) {
    if (historyBusy) return;
    setHistoryBusy(true);
    const out = await mutate(write);
    setHistoryBusy(false);
    if (out.ok && !out.value.ok) setStatus(describeApiError(out.value), "error");
    if (out.ok) setCommandPick({ kind: "shell" });
    launchers.reload();
  }
  function removeFromHistory() {
    if (what?.kind !== "run") return;
    const line = what.line;
    void editHistory(() => removeRecentRun(line, target));
  }

  const busy = phase === "starting" || creatingSpace || checking;
  const refusedText = startRefusal !== null && startRefusal.print === fingerprint ? startRefusal.message : null;
  const adds = loaded && launchers.adding?.adds === true && refusal === undefined;
  /** "Add your own": a level below this page, on the machine chosen here and the pane it was opened for. */
  function openAdd(next: Kind) {
    // Adding to the second half adds a command row, so there the word is Command.
    nav.down(newAddPath({ machine: target.host, pane: at.pane, beside: at.beside, session: at.session, text: sharedDraft }, next === "shell" ? "command" : "agent"));
  }
  const backLabel = t("newPage.back");

  // THE FORM'S PARTS, laid out by either frame (`NewFrame`): the page stacks them in one column, the large
  // screen's dialog puts what and the worktree at the left, the folder at the right, the foot under both.
  const whatPart = (
    <>
        <Collapse open={sharedDraft !== undefined}>
          {sharedDraft !== undefined ? (
            <Notice
              tone="neutral"
              variant="box"
              icon={<Icon name="link" className="size-3.5" />}
              onDismiss={() => setSharedDraft(undefined)}
              dismissLabel={t("newPage.shared.clear")}
            >
              <div data-testid="new-page-shared" className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[11px] font-medium text-muted-foreground">{t("newPage.shared.label")}</span>
                <span className="whitespace-pre-wrap break-all font-mono text-xs font-normal text-foreground">{sharedDraft}</span>
              </div>
            </Notice>
          ) : null}
        </Collapse>
        {multiHost && from === undefined && besidePane === undefined && (
          <MachineSelect
            chosen={chosen}
            refusal={refusal}
            onChoose={(id) => {
              setHost(id);
              setKindPick(null);
              setAgentPick(null);
              setCommandPick(null);
            }}
          />
        )}

        <Collapse open={againOffered}>
          {againOffered && again !== null ? (
            <button
              type="button"
              onClick={useAgain}
              disabled={busy || !readyToUse}
              className="flex min-h-14 w-full items-center gap-3 rounded-md border border-border bg-muted px-3 py-2 text-left transition-colors active:bg-muted/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Icon name="reuse-last" className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">
                  {again.branch === null ? t("newPage.again", { what: againWhat }) : t("newPage.againBranch", { what: againWhat })}
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {shortenHome(again.cwd ?? (home || "~"), home)}
                  {machineName !== undefined ? ` · ${machineName}` : ""}
                </span>
              </span>
            </button>
          ) : null}
        </Collapse>

        {/* Agent or Command: one segment, one select. Both halves are always listed in full; what
            cannot run on this machine is disabled in its select, with its reason in brackets. */}
        <div className="flex flex-col gap-2">
          {offer.startersOnly ? null : (
          <Segmented
              label={t("newPage.what")}
              value={kind}
              onChange={chooseKind}
              options={[
                { value: "agent", label: t("newPage.kind.agent") },
                { value: "shell", label: t("newPage.shell") },
              ]}
            />
          )}
          {offer.startersOnly ? (
            // A program's starters are the whole choice on a machine with no screen, so each is a row in
            // sight, not an option behind a select (durable-simple, 2026-10-13). One tap picks it; Start
            // below starts it.
            <StarterRows
              items={offer.agents}
              chosen={agentItem?.key ?? null}
              onChoose={setAgentPick}
              disabled={busy}
            />
          ) : kind === "agent" ? (
            <>
            <Select
              aria-label={t("newPage.kind.agent")}
              value={agentItem?.key ?? ""}
              disabled={offer.agents.length === 0}
              lead={<AgentIcon agent={agentItem?.harness} className="size-4 rounded-sm" />}
              onChange={(event) => setAgentPick(event.target.value)}
            >
              {agentItem === null && <option value="" disabled aria-label={t("newPage.kind.agent")} />}
              {agentsInPickOrder(offer.agents).map((a) => (
                <option key={a.key} value={a.key} disabled={a.unavailable !== null}>
                  {optionText(a, t("newPage.shell"))}
                </option>
              ))}
            </Select>
            <Collapse open={accountsShown || accountsReserved}>
              {accountsReserved ? (
                // The box the pick will fill, with nothing live in it: the same 44px select and the caption's
                // one-line floor (a border, `p-3` and one 16px row), until the read says what to draw.
                <div data-slot="account-pick-reserved" aria-hidden className="flex flex-col gap-2 pt-2">
                  <div className="h-11 rounded-lg border border-border" />
                  <div className="rounded-md border border-border p-3">
                    <div className="h-4" />
                  </div>
                </div>
              ) : accountsShown ? (
                <div data-slot="account-pick" className="flex flex-col gap-2 pt-2">
                  <Select
                    aria-label={t("accounts.new.label")}
                    value={accountRow?.id ?? accountDefault?.id ?? ""}
                    lead={<Icon name="mod-icon-user" className="size-4" aria-hidden />}
                    onChange={(event) => setAccountPick(event.target.value)}
                  >
                    {accountDefault !== undefined && <option value={accountDefault.id}>{accountName(accountDefault)}</option>}
                    {addedHere.map((a) => (
                      <option key={a.id} value={a.id}>
                        {accountName(a)}
                      </option>
                    ))}
                  </Select>
                  {accountCaptionRow !== undefined && <PickCaption row={accountCaptionRow} />}
                </div>
              ) : null}
            </Collapse>
            </>
          ) : (
            <CommandPicker
              options={commandOptions(offer, t("newPage.shell.option"))}
              value={commandKey(command)}
              onChoose={chooseCommand}
              typed={command.kind === "typed" ? { line: typedLine, onLine: setTypedLine, onGo: startNow } : null}
              recent={
                command.kind === "run"
                  ? {
                      busy: historyBusy || busy,
                      onRemove: removeFromHistory,
                      onClear: () => void editHistory(() => clearRecentRuns(target)),
                    }
                  : null
              }
            />
          )}
          {offer.startersOnly ? (
            // A machine that starts only its program's starters has no Command half and no docs link
            // about adding agents to say. If the program offers none yet, one line says so.
            <Collapse open={loaded && offer.agents.length === 0}>
              {loaded && offer.agents.length === 0 ? (
                <p data-slot="new-starters-none" className="text-xs text-muted-foreground">
                  {t("newPage.starters.none")}
                </p>
              ) : null}
            </Collapse>
          ) : (
            <>
          {/* One note and one link under the select, whichever half is on. The two share a box as big
                  as the larger, so the Segmented switch moves nothing (DESIGN.md §2). */}
              <OneOf
                active={kind}
                className="justify-items-start"
                options={[
                  {
                    key: "agent",
                    node: (
                      <DocsNote
                        note={t("newPage.agents.note")}
                        href={NEW_PAGE_DOCS.agent}
                        link={t("newPage.agents.docs")}
                        onAdd={adds ? () => openAdd("agent") : undefined}
                        noPrompts={kind === "agent" && agentItem?.noPrompts === true}
                      >
                        <Collapse open={offer.agentsNote !== null}>
                          {offer.agentsNote !== null ? <Reason reason={offer.agentsNote} /> : null}
                        </Collapse>
                      </DocsNote>
                    ),
                  },
                  {
                    key: "shell",
                    node: (
                      <DocsNote
                        note={t("newPage.commands.note")}
                        href={NEW_PAGE_DOCS.command}
                        link={t("newPage.commands.docs")}
                        onAdd={adds ? () => openAdd("shell") : undefined}
                        noPrompts={kind === "shell" && command.kind !== "typed" && itemOf(offer, command)?.noPrompts === true}
                      />
                    ),
                  },
                ]}
              />
            </>
          )}
        </div>

    </>
  );
  const wherePart = (
    <>
        {showWhere ? (
          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{t("newPage.where")}</span>
              <input
                value={cwd}
                onChange={(e) => typeCwd(e.target.value)}
                onKeyDown={tabCompletes}
                role="combobox"
                aria-expanded={completionOpen}
                aria-controls={completionOpen ? completionId : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                placeholder={t("space.new.dir.placeholder")}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="h-11 rounded-md border border-border bg-background px-3 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
            </label>
            {/* The field's completion: a list attached to the field, the matching folders on the chosen machine, tapped, never keyed. */}
            <FolderComplete value={cwd} active={completing && !browsing} scope={target} onPick={typeCwd} onFirst={noteFirstCompletion} listId={completionId} />
            <FolderSections folders={folders} onUse={pickFolder} onStar={(f, s) => void star(f, s)} />
            {/* Browse (#467): the sub-folders of what the field holds, on the chosen machine. */}
            <FolderBrowse value={cwd} home={home} scope={target} onNavigate={editCwd} onUse={pickFolder} onOpenChange={setBrowsing} />
          </div>
        ) : pinned !== undefined ? (
          <p className="text-xs text-muted-foreground">{t("newPage.where.pinned", { folder: shortenHome(pinned, home) })}</p>
        ) : null}

    </>
  );
  const branchPart = (
    <>
        <Collapse open={branchShown}>
          {branchShown ? (
            <BranchBlock
              on={branchOn && branchBlocked === null}
              blocked={branchBlocked}
              onToggle={setBranchOn}
              name={branchName}
              onName={setBranchName}
              startChoices={startChoices}
              baseShown={baseShown}
              onBase={setBasePick}
              folderKind={folderKind}
              onFolderKind={setFolderPick}
              parent={parent}
              onParent={setParentPick}
              folders={folders}
              onStar={(f, s) => void star(f, s)}
              checking={branchActive && current === null}
              targetPath={targetPath === null ? null : shortenHome(targetPath, home)}
              problem={branchProblem}
            />
          ) : null}
        </Collapse>
    </>
  );
  const summaryPart = (
    <>
        {/* One reserved cell holds the summary and, when a Start was refused, the refusal in its
            place, in the same box, so neither moves anything (DESIGN.md §2). Two summary lines are
            reserved, so a longer sentence moves nothing either. */}
        <OneOf
          active={refusedText === null ? "summary" : "refusal"}
          className="min-h-[42px] justify-items-stretch"
          options={[
            {
              key: "summary",
              node: (
                <p className="line-clamp-2 h-10 text-sm leading-5" data-testid="new-page-summary">
                  {summary}
                </p>
              ),
            },
            {
              key: "refusal",
              node:
                refusedText === null ? null : (
                  <Notice tone="danger" variant="box" announce="alert">
                    <span data-testid="new-page-refusal">{refusedText}</span>
                  </Notice>
                ),
            },
          ]}
        />
        <Collapse open={phase === "unknown"}>
          {phase === "unknown" ? (
            <p role="status" className="text-[11px] leading-tight text-status-blocked">
              {t("newPage.unknown")}
            </p>
          ) : null}
        </Collapse>
    </>
  );
  const startPart = (
    <>
        <Button ref={startButton} onClick={startNow} disabled={blocked || busy} aria-busy={busy || undefined} className="h-11">
          {/* All three words share one reserved box, so the button keeps its width (DESIGN.md §2). */}
          <OneOf
            active={busy ? "starting" : retrying ? "retry" : "start"}
            className="justify-items-center"
            options={[
              { key: "start", node: t("newPage.start") },
              { key: "starting", node: t("newPage.starting") },
              { key: "retry", node: t("newPage.retry") },
            ]}
          />
        </Button>
    </>
  );
  const tailPart = (
    <>
      {/* The status line, for what this page publishes itself (a folder star that failed, a worktree
          whose agent did not start). Every other route with writes mounts one; this one did not, so
          its statuses were published to nothing and showed up on the next screen. Lifted above the
          bottom bar. A refused Start is NOT said here but in the Notice above. */}
      <ToastViewport className="bottom-40">
        <StatusArea />
      </ToastViewport>

      {/* "Start without prompts?", the one question before a launcher that skips permission prompts. */}
      {noPromptsSheet}
    </>
  );
  const title = offer.startersOnly ? t("newPage.starters.title") : besidePane !== undefined ? t("newPage.title.inSpace") : t("home.new.label");

  if (frame === "dialog") {
    return (
      <>
        <BottomSheet open onClose={onClose ?? (() => nav.up(homePath({ host: at.machine, session: at.session })))} title={title} size="form" className="max-w-[880px]">
          {/* At the left, what to start and the worktree it may start in; at the right, the folder. The foot spans
              both: what Start will do, then Start. Each column scrolls on its own, the foot stays in view. */}
          <div data-slot="new-dialog" className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1">
              <div data-slot="new-dialog-what" className="relative flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto overscroll-contain border-r border-rule p-4">
                {whatPart}
                {branchPart}
              </div>
              <div data-slot="new-dialog-where" className="relative flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
                {wherePart}
              </div>
            </div>
            <div data-slot="new-dialog-foot" className="flex shrink-0 items-center gap-4 border-t border-band-rule bg-band-ground px-4 py-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">{summaryPart}</div>
              <div className="flex w-[200px] shrink-0 flex-col [&>button]:w-full">{startPart}</div>
            </div>
          </div>
        </BottomSheet>
        {tailPart}
      </>
    );
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-screen-sm flex-1 flex-col">
      <RouteHeader
        width="column"
        override={
          <>
            <Button
              variant="ghost"
              size="icon"
              // 44px, the tap floor every control in this row shares. size="icon" alone is 36px.
              className="size-11"
              onClick={() => nav.up(homePath({ host: at.machine, session: at.session }))}
              aria-label={backLabel}
            >
              <Icon name="back" className="size-5" />
            </Button>
            <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">
              {title}
            </h1>
          </>
        }
      />
      {/* `relative` for the reason SettingsPage gives: an `sr-only` deep in the page would escape the
          scroller and grow the document's own scrollbar. */}
      <BandMain base={16} className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {whatPart}
        {wherePart}
        {branchPart}
      </BandMain>

      {/* The foot: what Start will do, in one line, then Start. A sibling UNDER the scroller, so it
          stays above the keyboard (the viewport resizes with it) and clear of the home indicator. */}
      <BottomBar className="flex flex-col gap-2 px-4">
        {summaryPart}
        {startPart}
      </BottomBar>

      {tailPart}
    </div>
  );
}

/**
 * The note under the Agent or Command select, then ONE line of small links: how to add one (the docs),
 * "Add your own" when this machine lets a phone add (a page below this one), and the "No prompts"
 * badge when the chosen item skips permission prompts. The badge's cell is always laid out (a
 * `OneOf` with nothing on top when off), so it appearing moves nothing (DESIGN.md §2).
 */
function DocsNote({
  note,
  href,
  link,
  onAdd,
  noPrompts,
  children,
}: {
  note: string;
  href: string;
  link: string;
  onAdd: (() => void) | undefined;
  noPrompts: boolean;
  children?: React.ReactNode;
}) {
  // A text link on its own line owes the same 44px floor as a button (DESIGN.md §6).
  const linkClass =
    "inline-flex min-h-11 items-center text-xs underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <div className="flex flex-col items-start">
      <p className="text-xs leading-snug text-muted-foreground">{note}</p>
      {children}
      <div className="flex flex-wrap items-center gap-x-4">
        <a href={href} target="_blank" rel="noreferrer noopener" className={linkClass}>
          {link}
        </a>
        {onAdd !== undefined && (
          <button type="button" onClick={onAdd} className={linkClass}>
            {t("newPage.add")}
          </button>
        )}
        <OneOf active={noPrompts ? "badge" : null} options={[{ key: "badge", node: <NoPromptsBadge /> }]} />
      </div>
    </div>
  );
}

/** Why an item cannot be used, as a line of its own (the machine's sentence is said beside its select). */
function Reason({ reason }: { reason: Unavailable }) {
  return <p className="text-xs leading-snug text-muted-foreground">{unavailableText(reason)}</p>;
}

/**
 * The machine select, on a crew only. Its lead is the Server icon in the chosen machine's host colour.
 * A machine that takes no writes stays in the list, disabled, with a word for why in brackets; its
 * full sentence is said under the select when it is the one chosen (CREW_PROTOCOL.md §10.2: listed
 * with its reason, never removed).
 */
function MachineSelect({
  chosen,
  refusal,
  onChoose,
}: {
  chosen: string | undefined;
  refusal: string | undefined;
  onChoose: (id: string) => void;
}) {
  const { servers, health } = useCrew();
  const slot = chosen === undefined ? null : hostSlot(servers, chosen);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t("space.new.host.label")}</span>
        <Select
          value={chosen ?? ""}
          lead={<Icon name="machine" className={cn("size-4", slot === null ? "text-muted-foreground" : HOST_TEXT_CLASSES[slot])} />}
          onChange={(event) => onChoose(event.target.value)}
        >
          {servers.map((s) => {
            const word = machineWord(memberHealth(health, s));
            return (
              <option key={s.id} value={s.id} disabled={word !== undefined}>
                {word === undefined ? s.name || s.id : `${s.name || s.id} (${word})`}
              </option>
            );
          })}
        </Select>
      </label>
      <Collapse open={refusal !== undefined}>
        {refusal !== undefined ? <p className="text-xs leading-snug text-muted-foreground">{refusal}</p> : null}
      </Collapse>
    </div>
  );
}

export interface BranchBlockProps {
  on: boolean;
  /** Why the switch cannot be turned on here, or `null`. */
  blocked: Unavailable | null;
  onToggle: (on: boolean) => void;
  name: string;
  onName: (name: string) => void;
  startChoices: { defaultBranch: string; paneBranch: string } | null;
  baseShown: "default" | "branch";
  onBase: (base: "default" | "branch") => void;
  folderKind: WorktreeFolderChoice["kind"];
  onFolderKind: (kind: WorktreeFolderChoice["kind"]) => void;
  parent: string;
  onParent: (parent: string) => void;
  folders: Parameters<typeof FolderSections>[0]["folders"];
  onStar: (folder: string, starred: boolean) => void;
  checking: boolean;
  /** The resolved absolute folder, shortened for display. */
  targetPath: string | null;
  problem: string | null;
}

/** "New worktree": the switch, then the name, where it starts, and where its folder goes. */
export function BranchBlock(p: BranchBlockProps) {
  const switchId = useId();
  const noteId = useId();
  // The machine's own sentence is said beside the machine select, so it is not said twice here.
  const reason = p.blocked !== null && p.blocked.kind !== "machine" ? p.blocked : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <label htmlFor={switchId} className="flex min-w-0 flex-col">
          <span className="text-sm font-medium">{t("newPage.branch")}</span>
          <span id={noteId} className="text-[11px] leading-tight text-muted-foreground">
            {t("newPage.branch.note")}
          </span>
        </label>
        <Switch
          id={switchId}
          checked={p.on}
          disabled={p.blocked !== null}
          onCheckedChange={p.onToggle}
          aria-describedby={noteId}
        />
      </div>
      <Collapse open={reason !== null}>{reason !== null ? <Reason reason={reason} /> : null}</Collapse>
      <Collapse open={p.on}>
        {p.on ? (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{t("newPage.branch.name")}</span>
              <input
                value={p.name}
                onChange={(e) => p.onName(e.target.value)}
                placeholder={t("worktree.branchPlaceholder")}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="h-11 rounded-md border border-border bg-background px-3 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
            </label>
            <Collapse open={p.startChoices !== null}>
              {p.startChoices !== null ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground">{t("branchOff.startFrom.label")}</span>
                  <Segmented
                    label={t("branchOff.startFrom.label")}
                    value={p.baseShown}
                    onChange={p.onBase}
                    options={[
                      { value: "default", label: p.startChoices.defaultBranch },
                      { value: "branch", label: t("branchOff.startFrom.thisBranch") },
                    ]}
                  />
                  <Collapse open={p.baseShown === "branch"}>
                    {p.baseShown === "branch" ? (
                      <p className="pt-1 text-[11px] leading-tight text-muted-foreground">
                        {t("branchOff.startFrom.note", { branch: p.startChoices.paneBranch })}
                      </p>
                    ) : null}
                  </Collapse>
                </div>
              ) : null}
            </Collapse>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{t("newPage.branch.folder")}</span>
              <Segmented
                label={t("newPage.branch.folder")}
                value={p.folderKind}
                onChange={p.onFolderKind}
                options={[
                  { value: "default", label: t("newPage.branch.folder.default") },
                  { value: "parent", label: t("newPage.branch.folder.other") },
                ]}
              />
            </div>
            <Collapse open={p.folderKind === "parent"}>
              {p.folderKind === "parent" ? (
                <div className="flex flex-col gap-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">{t("newPage.branch.parent")}</span>
                    <input
                      value={p.parent}
                      onChange={(e) => p.onParent(e.target.value)}
                      placeholder="~/src"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className="h-11 rounded-md border border-border bg-background px-3 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    />
                  </label>
                  <FolderSections folders={p.folders} onUse={p.onParent} onStar={p.onStar} />
                </div>
              ) : null}
            </Collapse>
            {/* The resolved absolute folder, always, or the reason there is none (ADR 0093). One
                line whose words swap, so nothing below it moves. */}
            <p
              className={cn(
                "min-h-4 break-all font-mono text-[11px] leading-tight",
                p.problem !== null ? "text-status-blocked" : "text-muted-foreground",
              )}
              data-testid="new-page-target"
            >
              {p.problem ?? (p.targetPath !== null ? t("newPage.branch.target", { path: p.targetPath }) : p.checking ? t("newPage.branch.checking") : "")}
            </p>
          </div>
        ) : null}
      </Collapse>
    </div>
  );
}

/**
 * The starters of a program, one row each, exactly one chosen: a radio group in one `ui/list-group.tsx`.
 * The chosen row carries a check in a reserved slot, so choosing moves nothing (DESIGN.md §2). A starter the
 * program cannot run now is drawn dimmed with its reason, and cannot be chosen.
 */
function StarterRows({
  items,
  chosen,
  onChoose,
  disabled,
}: {
  items: readonly OfferItem[];
  chosen: string | null;
  onChoose: (key: string) => void;
  disabled: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div role="radiogroup" aria-label={t("newPage.starters.label")} data-slot="new-starters">
      <ListGroup>
        {items.map((item) => {
          const on = item.key === chosen;
          const off = disabled || item.unavailable !== null;
          return (
            <button
              key={item.key}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={off}
              onClick={() => onChoose(item.key)}
              className="flex h-11 w-full items-center gap-3 px-3.5 text-left text-sm transition-colors hover:bg-muted/50 active:bg-muted disabled:opacity-50"
            >
              <span className="min-w-0 flex-1 truncate">{optionText(item, t("newPage.shell"))}</span>
              <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
                {on && <Icon name="selected" className="size-4" />}
              </span>
            </button>
          );
        })}
      </ListGroup>
    </div>
  );
}
