import { readAgentLaunch } from "@/lib/agent-startup";
import { clearAllDrafts, loadDraft } from "@/lib/drafts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";

import { CrewProvider } from "@/components/crew-provider";
import { useRootData } from "@/lib/route-data";
import { ROOT_ROUTE_ID, type HomeData } from "@/lib/loaders";
import { t } from "@/lib/i18n";
import { KIND_KEY } from "@/lib/new-page";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { clearStatus } from "@/lib/status";
import { NO_PROMPTS_KEY, noPromptsConfirmed } from "@/lib/no-prompts";
import type {
  AgentView,
  HarnessInfo,
  LauncherItem,
  LaunchersAdding,
  MuxCapability,
  MuxConfig,
  RecentRun,
  ServerSummary,
  WorktreePlanResponse,
} from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { server } from "@/test/setup";
import { NewRoute } from "./new";

// THE NEW PAGE (M48 spec 01), through the router at `/new`: what the address carries (`?machine=`,
// `?pane=`), the Agent and Command selects with the reasons on what cannot run, the memory of the
// half chosen, the two docs links, Back with and without a history, the start and where it lands, and
// the worktree block. The button that goes there is in routes/home-new-button.test.tsx; the pure rules
// are in lib/new-page.test.ts.

function homeData(servers: ServerSummary[] = [], agents: AgentView[] = []): HomeData {
  return {
    bridge: "connected",
    device: undefined,
    agents,
    shellPanes: [],
    workspaces: [],
    tabs: [],
    sessions: [],
    servers,
    ts: 0,
    scope: {},
    viewAll: false,
    snoozedUntil: null,
    update: undefined,
    error: false,
    authError: false,
  };
}

interface MountOptions {
  /** The entries the memory router starts with; the last is the one on screen. */
  entries?: string[];
  servers?: ServerSummary[];
  agents?: AgentView[];
}

/** The crew context the app's root layout gives every route, fed by the root loader's data. */
function Crew() {
  const data = useRootData();
  return (
    <CrewProvider servers={data.servers} sessions={[]} ts={0} pollMs={1500}>
      <Outlet />
    </CrewProvider>
  );
}

function mount(opts: MountOptions = {}) {
  const data = homeData(opts.servers, opts.agents);
  const router = createMemoryRouter(
    [
      {
        id: ROOT_ROUTE_ID,
        path: "/",
        // A fresh object each run, so a test that changes `data` and revalidates is seen.
        loader: () => ({ ...data }),
        element: withHeaderHost(<Crew />),
        children: [
          { index: true, element: <div data-testid="home" /> },
          { path: "new", element: <NewRoute /> },
          { path: "new/add", element: <div data-testid="add-page" /> },
          { path: "pane/:paneId", element: <div data-testid="pane" /> },
        ],
      },
    ],
    { initialEntries: opts.entries ?? ["/new"] },
  );
  render(<RouterProvider router={router} />);
  return Object.assign(router, { data });
}

const HARNESSES: readonly HarnessInfo[] = [
  { id: "claude", label: "Claude Code", found: true },
  { id: "codex", label: "Codex", found: true },
  { id: "grok", label: "Grok", found: false },
];

/** `null` answers as a bridge before 1.19.0 does: with no `harnesses` at all. */
interface LaunchersBody {
  launchers: Array<{ command: string; label: string; cwd?: string }>;
  home: string;
  harnesses?: readonly HarnessInfo[];
}

function serveLaunchers(harnesses: readonly HarnessInfo[] | null = HARNESSES): void {
  server.use(
    http.get("/api/launchers", () => {
      const body: LaunchersBody = {
        launchers: [
          { command: "htop", label: "htop", cwd: "/home/op/ops" },
          { command: "make watch", label: "watch" },
        ],
        home: "/home/op",
      };
      if (harnesses !== null) body.harnesses = harnesses;
      return HttpResponse.json(body);
    }),
  );
}

/** Serve an `/api/config` whose mux block declares exactly `capabilities`. */
function declares(capabilities: Partial<Record<MuxCapability, boolean>>): void {
  const mux: MuxConfig = { name: "reference", capabilities, unsupportedKeys: [], notes: {} };
  server.use(http.get("/api/config", () => HttpResponse.json({ push: false, vapidPublicKey: "", mux })));
}

/** Serve an `/api/config` whose `createWorktree` answer depends on the `?host=` asked (`lead` for none). */
function declaresByHost(createWorktree: Record<string, boolean>): void {
  server.use(
    http.get("/api/config", ({ request }) => {
      const host = new URL(request.url).searchParams.get("host") ?? "lead";
      const mux: MuxConfig = { name: "reference", capabilities: { createWorktree: createWorktree[host] }, unsupportedKeys: [], notes: {} };
      return HttpResponse.json({ push: false, vapidPublicKey: "", mux });
    }),
  );
}

/** A plan for `~/src/app`, on main, the pane on fix-old; the folder answers follow the query. */
function servePlan(seen: URLSearchParams[] = []): void {
  server.use(
    http.get("/api/worktree/plan", ({ request }) => {
      const q = new URL(request.url).searchParams;
      seen.push(q);
      const branch = q.get("branch") ?? "";
      const parent = q.get("parent");
      const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const plan: WorktreePlanResponse = {
        ok: true,
        repoRoot: "/home/op/src/app",
        defaultBranch: "main",
        currentBranch: "fix-old",
        branchValid: branch !== "a..b",
        defaultTarget: { path: `/home/op/.herdr/worktrees/app/${slug}`, exists: false },
      };
      // A default folder the create would refuse: with git's state of it, or a plain folder without.
      if (branch === "taken") plan.defaultTarget = { path: `/home/op/.herdr/worktrees/app/${slug}`, exists: true, reason: "that folder holds branch y" };
      if (branch === "plain") plan.defaultTarget = { path: `/home/op/.herdr/worktrees/app/${slug}`, exists: true };
      if (parent === "~/.config") plan.parentTarget = { ok: false, error: "hidden", code: "worktree.folder_hidden" };
      else if (parent !== null) plan.parentTarget = { ok: true, path: `/home/op/trees/${slug}` };
      return HttpResponse.json(plan);
    }),
  );
}

function serveLaunch(bodies: unknown[], fail: number[] = []): void {
  server.use(
    http.post("/api/launch", async ({ request }) => {
      bodies.push(await request.json());
      if (fail.includes(bodies.length)) return new HttpResponse("bad gateway", { status: 502 });
      return HttpResponse.json({
        ok: true,
        pane: { paneId: "w9:p1", workspaceId: "w9", workspaceLabel: "new", tabId: "w9:t1", cwd: "/home/op" },
      });
    }),
  );
}

const roster: ServerSummary[] = [
  { id: "lead", name: "lodge", isLead: true, reachable: true, protocol: "ok", lastSeenAt: 0 },
  { id: "mini", name: "workshop", isLead: false, reachable: true, protocol: "ok", lastSeenAt: 0 },
];

/** A pane on the lead, in a repo, on `fix-old`. */
const PANE: AgentView = {
  ...fixtureAgents[0]!,
  paneId: "w1:p1",
  cwd: "/home/op/src/app",
  gitHead: { kind: "branch", name: "fix-old" },
};

const agentSelect = () => screen.findByRole("combobox", { name: "Agent" });
const commandSelect = () => screen.findByRole("combobox", { name: "Command" });
const summary = () => screen.getByTestId("new-page-summary");

afterEach(() => {
  cleanup();
  clearStatus();
  localStorage.clear();
  __resetOperatorCommands();
});

/** The Again row, once the launcher read made it tappable: the row is drawn from the device's own record before that. */
async function againRow(name: RegExp): Promise<HTMLElement> {
  const row = await screen.findByRole("button", { name });
  await waitFor(() => expect(row).toBeEnabled());
  return row;
}

describe("the New page: the route", () => {
  it("is a full page: the app header with a 44px back arrow, a New title, and Start in the bottom bar", async () => {
    serveLaunchers();
    mount();
    expect(await screen.findByRole("heading", { name: "New" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" }).className).toContain("size-11");
    expect(document.querySelectorAll("header")).toHaveLength(1);
    const start = screen.getByRole("button", { name: "Start" });
    expect(start.closest('[data-slot="bottom-bar"]')).not.toBeNull();
    // The bar is under the scroller, not inside it, so it stays above the keyboard.
    expect(document.querySelector("main")?.contains(start)).toBe(false);
  });

  it("lets the machine select go on a solo install", async () => {
    serveLaunchers();
    mount();
    await agentSelect();
    expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();
  });
});

describe("the New page: the address", () => {
  it("?machine= opens a crew on that machine, and the select wears it", async () => {
    serveLaunchers();
    mount({ entries: ["/new?machine=mini"], servers: roster });
    const select = await screen.findByRole("combobox", { name: "Host" });
    expect(select).toHaveValue("mini");
    await waitFor(() => expect(summary()).toHaveTextContent("on workshop"));
  });

  it("no ?machine= opens on the machine the lead shows", async () => {
    serveLaunchers();
    mount({ servers: roster });
    expect(await screen.findByRole("combobox", { name: "Host" })).toHaveValue("lead");
  });

  it("?pane= opens on that pane's folder with the worktree switch on and its branch as the start", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    expect(await screen.findByRole("switch", { name: /New worktree/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("/home/op/src/app");
    expect(screen.getByRole("textbox", { name: "Branch name" })).toHaveDisplayValue(/^worktree\//);
    await screen.findByRole("radio", { name: "This branch" });
    expect(screen.getByRole("radio", { name: "This branch" })).toHaveAttribute("aria-checked", "true");
    await waitFor(() =>
      expect(screen.getByTestId("new-page-target")).toHaveTextContent(/New folder: ~\/\.herdr\/worktrees\/app\/worktree-/),
    );
  });

  it("a pane's page has no machine select: a worktree is the lead's", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE], servers: roster });
    await screen.findByRole("switch", { name: /New worktree/ });
    expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();
  });

  it("a pane that is gone leaves the plain page, with the switch off", async () => {
    serveLaunchers();
    mount({ entries: [`/new?pane=${encodeURIComponent("w9:p9")}`], agents: [PANE] });
    expect(await screen.findByRole("switch", { name: /New worktree/ })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("");
  });
});

describe("the New page: ?beside= (an agent in this space)", () => {
  const beside = `/new?beside=${encodeURIComponent("w1:p1")}`;

  it("starts on that pane's folder, with no worktree block and no machine select, titled for the space", async () => {
    serveLaunchers();
    mount({ entries: [beside], agents: [PANE], servers: roster });
    expect(await screen.findByRole("heading", { name: "New in this space" })).toBeInTheDocument();
    await agentSelect();
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("/home/op/src/app");
    expect(screen.queryByRole("switch", { name: /New worktree/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();
  });

  it("sends the pane as the launch route's paneId, with the request id, and lands on the new pane as a tab", async () => {
    serveLaunchers();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount({ entries: [beside], agents: [PANE] });
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies).toEqual([
      { harness: "claude", cwd: "/home/op/src/app", paneId: "w1:p1", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    ]);
  });

  it("on a crew, finds the pane on the address's own machine, not the lead's pane with the same id", async () => {
    serveLaunchers();
    const onLead: AgentView = { ...PANE, host: "lead", cwd: "/home/op/lead-repo" };
    const onMember: AgentView = { ...PANE, host: "mini", cwd: "/home/op/mini-repo" };
    mount({ entries: [`/new?machine=mini&beside=${encodeURIComponent("w1:p1")}`], agents: [onLead, onMember], servers: roster });
    expect(await screen.findByRole("heading", { name: "New in this space" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("/home/op/mini-repo");
  });

  it("on a crew, the lead's own pane matches an address with no machine", async () => {
    serveLaunchers();
    const onLead: AgentView = { ...PANE, host: "lead", cwd: "/home/op/lead-repo" };
    const onMember: AgentView = { ...PANE, host: "mini", cwd: "/home/op/mini-repo" };
    mount({ entries: [beside], agents: [onMember, onLead], servers: roster });
    expect(await screen.findByRole("heading", { name: "New in this space" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("/home/op/lead-repo");
  });

  it("a pane that is gone leaves the plain page: a new space, no paneId", async () => {
    serveLaunchers();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount({ entries: [`/new?beside=${encodeURIComponent("w9:p9")}`], agents: [PANE] });
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    expect(screen.getByRole("heading", { name: "New" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty("paneId");
  });
});

describe("the New page: Agent and Command", () => {
  it("Agent lists every agent the machine knows; one not installed stays, disabled, with its reason in brackets", async () => {
    serveLaunchers();
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Claude Code",
      "Codex",
      "Grok (not installed)",
    ]);
    expect(within(select).getByRole("option", { name: "Grok (not installed)" })).toBeDisabled();
    expect(within(select).getByRole("option", { name: "Codex" })).toBeEnabled();
    expect(select).toHaveValue("harness:claude");
    expect(summary()).toHaveTextContent("Claude Code in ~");
  });

  it("the Agent select's lead is the chosen agent's own icon", async () => {
    serveLaunchers();
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(select).toHaveValue("harness:claude"));
    expect(select.parentElement?.querySelector("svg")).not.toBeNull();
    await userEvent.selectOptions(select, "Codex");
    expect(select).toHaveValue("harness:codex");
    expect(summary()).toHaveTextContent("Codex in ~");
  });

  it("Shell holds the Command select: Just a shell first, then the machine's rows, and a row with a pinned folder shows that folder", async () => {
    serveLaunchers();
    mount();
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    const select = await commandSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Just a shell", "htop", "watch"]);
    await userEvent.selectOptions(select, "htop");
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    expect(screen.getByText("This command always runs in ~/ops.")).toBeInTheDocument();
    // A command cannot start in a worktree: the switch stays, off and disabled, with the reason.
    await waitFor(() => expect(screen.getByRole("switch", { name: /New worktree/ })).toBeDisabled());
    expect(screen.getByText("a command cannot start in a new worktree")).toBeInTheDocument();
    expect(summary()).toHaveTextContent("htop in ~/ops");
  });

  it("a half stored as 'command' before it was called Shell still opens on Shell", async () => {
    serveLaunchers();
    localStorage.setItem(KIND_KEY, JSON.stringify({ "": "command" }));
    mount();
    expect(await screen.findByRole("radio", { name: "Shell" })).toHaveAttribute("aria-checked", "true");
    expect(await commandSelect()).toBeInTheDocument();
  });

  it("an older Collie: opens on Shell, the Agent select is empty and disabled with a note, and Shell still starts", async () => {
    serveLaunchers(null);
    mount();
    // No agent starts there, so once the answer is in the page opens on Shell.
    await waitFor(() => expect(screen.getByRole("radio", { name: "Shell" })).toHaveAttribute("aria-checked", "true"));
    expect(summary()).toHaveTextContent("Shell in ~");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("radio", { name: "Agent" }));
    const select = await agentSelect();
    expect(select).toBeDisabled();
    expect(within(select).queryAllByRole("option").filter((o) => o.textContent !== "")).toEqual([]);
    // The note under the Agent select, and the worktree block's own reason: the same words, twice.
    expect(screen.getAllByText(/runs an older Collie, which cannot start agents by name/)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("the other machines' reasons ride in the machine select: unreachable stays, disabled", async () => {
    serveLaunchers();
    mount({
      servers: [roster[0]!, { ...roster[1]!, reachable: false, lastSeenAt: 0 }],
    });
    const select = await screen.findByRole("combobox", { name: "Host" });
    expect(within(select).getByRole("option", { name: "workshop (unreachable)" })).toBeDisabled();
    expect(within(select).getByRole("option", { name: "lodge" })).toBeEnabled();
  });

  it("a machine that stops taking writes while chosen says why, in full, under the select, and Start waits", async () => {
    serveLaunchers();
    const router = mount({ entries: ["/new?machine=mini"], servers: roster });
    const select = await screen.findByRole("combobox", { name: "Host" });
    expect(select).toHaveValue("mini");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
    router.data.servers = [roster[0]!, { ...roster[1]!, reachable: false }];
    await router.revalidate();
    expect(await screen.findByText(/workshop is unreachable/)).toBeInTheDocument();
    // jest-dom skips a disabled option in `toHaveValue`; the browser shows it, so read the selection itself.
    if (!(select instanceof HTMLSelectElement)) throw new Error("the machine control is a select");
    expect(select.selectedOptions[0]?.textContent).toBe("workshop (unreachable)");
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("remembers the half chosen, per machine, and opens on it next time", async () => {
    serveLaunchers();
    const first = mount({ servers: roster });
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    expect(JSON.parse(localStorage.getItem(KIND_KEY) ?? "{}")).toEqual({ lead: "shell" });
    first.dispose();
    cleanup();

    // The same machine opens on Shell; another machine has no memory and opens on Agent.
    mount({ servers: roster });
    expect(await screen.findByRole("radio", { name: "Shell" })).toHaveAttribute("aria-checked", "true");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Host" }), "workshop");
    await waitFor(() => expect(screen.getByRole("radio", { name: "Agent" })).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(screen.getByRole("radio", { name: "Shell" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Host" }), "lodge");
    // Back on the first machine, Shell is still what it chose.
    await waitFor(() => expect(screen.getByRole("radio", { name: "Shell" })).toHaveAttribute("aria-checked", "true"));
    expect(JSON.parse(localStorage.getItem(KIND_KEY) ?? "{}")).toEqual({ lead: "shell", mini: "shell" });
  });

  it("a start remembers its half too", async () => {
    serveLaunchers();
    serveLaunch([]);
    mount();
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(KIND_KEY) ?? "{}")).toEqual({ "": "shell" }));
  });
});

describe("the New page: the docs links", () => {
  it("Agent has How to add an agent, Shell has How to add a command, each in a new tab", async () => {
    serveLaunchers();
    mount();
    await agentSelect();
    const agentLink = screen.getByRole("link", { name: "How to add an agent" });
    expect(agentLink).toHaveAttribute("href", "https://colliepwa.dev/docs/configure#your-own-launchers");
    expect(agentLink).toHaveAttribute("target", "_blank");
    expect(agentLink).toHaveAttribute("rel", expect.stringContaining("noopener"));
    // The other half is in the page but inert and hidden, so it is not a link a person can reach.
    expect(screen.queryByRole("link", { name: "How to add a command" })).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Shell" }));
    const commandLink = await screen.findByRole("link", { name: "How to add a command" });
    expect(commandLink).toHaveAttribute("href", "https://colliepwa.dev/docs/configure#your-own-launchers");
    expect(commandLink).toHaveAttribute("target", "_blank");
    expect(screen.queryByRole("link", { name: "How to add an agent" })).toBeNull();
  });
});

describe("the New page: Back", () => {
  it("steps back to the screen it was opened from", async () => {
    serveLaunchers();
    const router = mount({ entries: ["/"] });
    await router.navigate("/new", { state: { from: "/" } });
    await userEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(router.state.historyAction).toBe("POP");
  });

  it("steps back to the pane it was opened from", async () => {
    serveLaunchers();
    servePlan();
    const pane = `/pane/${encodeURIComponent("w1:p1")}`;
    const router = mount({ entries: [pane] });
    await router.navigate(`/new?pane=${encodeURIComponent("w1:p1")}`, { state: { from: pane } });
    await userEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(pane));
  });

  it("with no history behind it, goes to the dashboard", async () => {
    serveLaunchers();
    const router = mount({ entries: ["/new"] });
    await userEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(router.state.location.search).toBe("");
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("with no history behind it, keeps the machine the page was for", async () => {
    serveLaunchers();
    const router = mount({ entries: ["/new?machine=mini"], servers: roster });
    await userEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(router.state.location.search).toBe("?h=mini");
  });
});

describe("the New page: Start", () => {
  it("starts the chosen agent by id, then lands on the new pane in place of the page", async () => {
    serveLaunchers();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount({ entries: ["/"] });
    await router.navigate("/new", { state: { from: "/" } });
    await userEvent.selectOptions(await agentSelect(), "Codex");
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/src/app");
    expect(summary()).toHaveTextContent("Codex in ~/src/app");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(readAgentLaunch(router.state.location.state, "w9:p1")?.harness).toBe("codex");
    expect(bodies).toEqual([{ harness: "codex", cwd: "~/src/app", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    // The page was REPLACED by the pane, so Back from the pane does not land on a used form.
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe("/");
  });

  it("an answer that never came is shown, never re-sent, and Try again sends the SAME request id", async () => {
    serveLaunchers();
    const bodies: Array<{ requestId?: string }> = [];
    serveLaunch(bodies, [1]);
    const router = mount();
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Collie could not confirm the start.");
    expect(bodies).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
  });

  it("the next visit offers Again with the last start, and one tap runs it", async () => {
    serveLaunchers();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await agentSelect(), "Codex");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    await router.navigate("/new");
    await userEvent.click(await againRow(/Again: Codex/));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ harness: "codex" });
    await waitFor(() => expect(readAgentLaunch(router.state.location.state, "w9:p1")?.harness).toBe("codex"));
  });

  it("an older Collie starts Shell through its space create", async () => {
    serveLaunchers(null);
    const created: unknown[] = [];
    server.use(
      http.post("/api/workspace", async ({ request }) => {
        created.push(await request.json());
        return HttpResponse.json({
          ok: true,
          pane: { paneId: "w9:p1", workspaceId: "w9", workspaceLabel: "new", tabId: "w9:t1", cwd: "/home/op" },
        });
      }),
    );
    const router = mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    // The create it always was, plus the request id every create carries (M100 spec 04).
    expect(created).toEqual([{ requestId: expect.any(String) }]);
  });
});

// A REFUSED START ALWAYS SHOWS. The page mounted no status surface, so a refusal published with
// `setStatus` went nowhere (and lingered for the next screen): a typed `projects` started nothing and
// said nothing. A refusal now comes back to the page and is said in a Notice above Start.
describe("the New page: a refused Start", () => {
  /** Every refusal a launch can answer, with the detail its sentence needs. */
  const LAUNCH_REFUSALS = [
    { code: "launch.not_allowlisted", detail: undefined },
    { code: "launch.unknown_harness", detail: { harness: "claude" } },
    { code: "launch.bad_folder", detail: undefined },
    { code: "launch.folder_missing", detail: { folder: "/home/op/projects" } },
    { code: "launch.pane_unknown", detail: undefined },
    { code: "workspace.create_failed", detail: { reason: "herdr is gone" } },
  ] as const;

  it.each(LAUNCH_REFUSALS)("$code is said above Start, and nothing is published to a status line", async ({ code, detail }) => {
    serveLaunchers();
    server.use(
      http.post("/api/launch", () => HttpResponse.json({ ok: false, error: "english", code, detail }, { status: 400 })),
    );
    const router = mount();
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const shown = await screen.findByTestId("new-page-refusal");
    expect(shown).toHaveTextContent(t(`apiError.${code}`, detail));
    expect(shown.closest('[role="alert"]')).not.toBeNull();
    // The page stays, Start is live again, and the status surface holds nothing.
    expect(router.state.location.pathname).toBe("/new");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
    expect(document.querySelector("output")).toBeNull();
  });

  it("a refusal that came as a value (a 200 with ok: false) shows too", async () => {
    serveLaunchers();
    server.use(
      http.post("/api/launch", () =>
        HttpResponse.json({ ok: false, error: "x", code: "launch.folder_missing", detail: { folder: "/home/op/nope" } }),
      ),
    );
    mount();
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByTestId("new-page-refusal")).toHaveTextContent("There is no folder /home/op/nope on this machine.");
  });

  it("a refused worktree start shows its reason too", async () => {
    serveLaunchers();
    servePlan();
    server.use(
      http.post("/api/worktree", () =>
        HttpResponse.json({ ok: false, error: "x", code: "worktree.not_a_repo", detail: { reason: "no repo" } }),
      ),
    );
    const router = mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    await screen.findByRole("textbox", { name: "Branch name" });
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("New folder"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByTestId("new-page-refusal")).toHaveTextContent(t("apiError.worktree.not_a_repo"));
    expect(router.state.location.pathname).toBe("/new");
  });

  it("the refusal is the box the summary stood in, and a changed ask brings the summary back", async () => {
    serveLaunchers();
    server.use(
      http.post("/api/launch", () => HttpResponse.json({ ok: false, error: "x", code: "launch.bad_folder" }, { status: 400 })),
    );
    mount();
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const shown = await screen.findByTestId("new-page-refusal");
    // One cell holds both, so showing the refusal resizes nothing.
    expect(shown.closest("[data-active]")?.parentElement).toBe(summary().parentElement?.parentElement);
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "x");
    await waitFor(() => expect(screen.queryByTestId("new-page-refusal")).toBeNull());
    expect(summary()).toBeVisible();
  });

  it("a name with no leading / or ~ is shown as the full path under home, and sent as typed", async () => {
    serveLaunchers();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await waitFor(async () => expect(await agentSelect()).toHaveValue("harness:claude"));
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "projects");
    expect(summary()).toHaveTextContent("Claude Code in ~/projects");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ harness: "claude", cwd: "projects" });
  });
});

describe("the New page: New worktree", () => {
  it("is titled a worktree, and its line says branch", async () => {
    serveLaunchers();
    mount();
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText("A new branch in its own folder, so this agent does not change the files of another."),
    ).toBeInTheDocument();
    expect(screen.queryByText("On a new branch")).toBeNull();
  });

  it("Other folder shows the checked child of the parent, and Start sends it with the base and the agent", async () => {
    serveLaunchers();
    servePlan();
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/worktree", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          ok: true,
          alreadyOpen: false,
          launcherStarted: true,
          pane: { paneId: "w7:p1", workspaceId: "w7", workspaceLabel: "app", tabId: "w7:t1", cwd: "/home/op/trees/fix-tabs" },
        });
      }),
    );
    const router = mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    const name = await screen.findByRole("textbox", { name: "Branch name" });
    await userEvent.clear(name);
    await userEvent.type(name, "fix-tabs");
    await userEvent.click(screen.getByRole("radio", { name: "Other folder" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Put the branch folder in" }), "~/trees");
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("New folder: ~/trees/fix-tabs"));
    expect(summary()).toHaveTextContent("Claude Code in ~/src/app, new branch fix-tabs from fix-old");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w7%3Ap1"));
    expect(bodies).toEqual([
      {
        cwd: "/home/op/src/app",
        branch: "fix-tabs",
        base: { kind: "ref", ref: "fix-old" },
        folder: { kind: "parent", parent: "~/trees" },
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        harness: "claude",
      },
    ]);
  });

  it("a parent the bridge refuses names its reason, and Start waits", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [{ ...PANE, gitHead: undefined }] });
    await userEvent.click(await screen.findByRole("radio", { name: "Other folder" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Put the branch folder in" }), "~/.config");
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("hidden"));
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("a default folder git lists in another state says which, and Start waits", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    const name = await screen.findByRole("textbox", { name: "Branch name" });
    await userEvent.clear(name);
    await userEvent.type(name, "taken");
    await waitFor(() =>
      expect(screen.getByTestId("new-page-target")).toHaveTextContent(
        "~/.herdr/worktrees/app/taken already exists: that folder holds branch y. Pick another branch name or folder.",
      ),
    );
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("a plain default folder keeps the short sentence", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    const name = await screen.findByRole("textbox", { name: "Branch name" });
    await userEvent.clear(name);
    await userEvent.type(name, "plain");
    await waitFor(() =>
      expect(screen.getByTestId("new-page-target")).toHaveTextContent(
        "~/.herdr/worktrees/app/plain already exists. Pick another branch name or folder.",
      ),
    );
  });

  it("a name git refuses says so, and Start waits", async () => {
    serveLaunchers();
    servePlan();
    mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    const name = await screen.findByRole("textbox", { name: "Branch name" });
    await userEvent.clear(name);
    await userEvent.type(name, "a..b");
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("Git does not accept this branch name."));
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("Shell may start in a worktree", async () => {
    serveLaunchers();
    mount();
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    expect(await screen.findByRole("switch", { name: /New worktree/ })).toHaveAttribute("aria-checked", "false");
  });

  it("with no worktrees on the multiplexer the block stays, the switch is off and disabled, and it says why", async () => {
    serveLaunchers();
    declares({ createWorktree: false });
    mount();
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(await screen.findByText("This machine cannot open a space, or has no git.")).toBeInTheDocument();
  });

  // ADR 0126: a worktree is made on the machine the page addresses, so a member's own declaration decides.
  it("on a member that can make one, the switch is on offer, and the plan and the create go to that member", async () => {
    serveLaunchers();
    declaresByHost({ lead: false, mini: true });
    const plans: URLSearchParams[] = [];
    servePlan(plans);
    const creates: URL[] = [];
    server.use(
      http.post("/api/worktree", ({ request }) => {
        creates.push(new URL(request.url));
        return HttpResponse.json({
          ok: true,
          alreadyOpen: false,
          launcherStarted: true,
          pane: { paneId: "w7:p1", workspaceId: "w7", workspaceLabel: "app", tabId: "w7:t1", cwd: "/home/op/trees/x" },
        });
      }),
    );
    mount({ entries: ["/new?machine=mini"], servers: roster });
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.queryByText(/only on/)).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect(plans.length).toBeGreaterThan(0));
    expect(plans.at(-1)!.get("host")).toBe("mini");
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("New folder"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]!.searchParams.get("host")).toBe("mini");
  });

  it("on a member that cannot make one, the switch is off and disabled, and it says why", async () => {
    serveLaunchers();
    declaresByHost({ lead: true, mini: false });
    mount({ entries: ["/new?machine=mini"], servers: roster });
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(await screen.findByText("This machine cannot open a space, or has no git.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });
});

// ── M48 spec 02: the lists come from the bridge's `items`, and Add your own is a link ───────────

const item = (over: Partial<LauncherItem> & Pick<LauncherItem, "key" | "start" | "group" | "label">): LauncherItem => ({
  source: "builtin",
  noPrompts: false,
  branch: false,
  available: true,
  ...over,
});

const NO_PROMPTS_LINE = "claude --dangerously-skip-permissions";

const ITEMS: LauncherItem[] = [
  item({ key: "harness:claude", start: { harness: "claude" }, group: "agents", label: "Claude Code", harness: "claude", branch: true }),
  item({
    key: "row:claude --model opus",
    start: { command: "claude --model opus" },
    group: "agents",
    label: "Claude, opus",
    harness: "claude",
    command: "claude --model opus",
    source: "added",
    branch: true,
    id: "r1",
    addedBy: "phone",
  }),
  item({
    key: `row:${NO_PROMPTS_LINE}`,
    start: { command: NO_PROMPTS_LINE },
    group: "agents",
    label: "Claude, no prompts",
    harness: "claude",
    command: NO_PROMPTS_LINE,
    source: "added",
    branch: true,
    noPrompts: true,
    id: "r2",
  }),
  item({ key: "harness:grok", start: { harness: "grok" }, group: "agents", label: "Grok", harness: "grok", branch: true, available: false, reason: "not_found" }),
  item({ key: "shell", start: { shell: true }, group: "commands", label: "Shell", branch: true }),
  item({ key: "row:make test", start: { command: "make test" }, group: "commands", label: "make test", command: "make test", source: "operator" }),
  item({
    key: "row:htop --typed",
    start: { command: "htop --typed" },
    group: "commands",
    label: "typed",
    command: "htop --typed",
    source: "added",
    available: false,
    reason: "free_text_off",
  }),
];

const ADDING: LaunchersAdding = { adds: true, freeText: false, file: "/home/op/.config/collie/launchers.toml", count: 2, max: 20, recipes: [], off: [], run: true };

/** A 1.19.0 bridge: the answer carries `items` and `adding`. */
function serveItems(adding: LaunchersAdding | null = ADDING, items: LauncherItem[] = ITEMS): void {
  server.use(
    http.get("/api/launchers", () =>
      HttpResponse.json({
        launchers: [{ command: "make test", label: "make test" }],
        home: "/home/op",
        harnesses: HARNESSES,
        items,
        adding,
      }),
    ),
  );
}

/** The "No prompts" badges that are on screen: the other select's note carries one too, kept inert. */
const liveBadges = () =>
  [...document.querySelectorAll('[data-slot="no-prompts-badge"]')].filter((el) => el.closest('[aria-hidden="true"]') === null);

describe("the New page: the lists are the bridge's items", () => {
  it("Agent holds the agent rows first, then the built-in agents; a No prompts row says so in its text", async () => {
    serveItems();
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(4));
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Claude, opus",
      "Claude, no prompts (No prompts)",
      "Claude Code",
      "Grok (not installed)",
    ]);
  });

  it("The Command select under Shell is Just a shell first, then the rows, and an off row is disabled with its reason", async () => {
    serveItems();
    mount();
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    const select = await commandSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(4));
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Just a shell",
      "make test",
      "typed (typed lines are turned off on this machine)",
      "Type a command…",
    ]);
    expect(within(select).getByRole("option", { name: /^typed/ })).toBeDisabled();
  });

  it("with no items (a bridge before 1.19.0) the lists are today's, and there is no Add your own", async () => {
    serveLaunchers();
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
    expect(screen.queryByRole("button", { name: "Add your own" })).toBeNull();
    expect(liveBadges()).toHaveLength(0);
  });

  it("shows the No prompts badge under the select while a No prompts item is chosen, and reserves its line otherwise", async () => {
    serveItems();
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(4));
    expect(liveBadges()).toHaveLength(0);
    // The line is laid out either way: the badge's cell exists, empty, so nothing moves.
    expect(document.querySelectorAll('[data-slot="no-prompts-badge"]').length).toBeGreaterThan(0);
    await userEvent.selectOptions(select, `Claude, no prompts (No prompts)`);
    expect(liveBadges()).toHaveLength(1);
    expect(liveBadges()[0]).toHaveTextContent("No prompts");
    expect(liveBadges()[0]?.className).toContain("text-status-working");
    await userEvent.selectOptions(select, "Claude Code");
    expect(liveBadges()).toHaveLength(0);
  });

  it("an agent row starts by its line, and the worktree switch is on offer for it", async () => {
    serveItems();
    declares({ createWorktree: true });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await agentSelect(), "Claude, opus");
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.queryByText("a command cannot start in a new worktree")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ command: "claude --model opus" });
  });

  it("an agent row starts in a worktree by its line", async () => {
    serveItems();
    servePlan();
    declares({ createWorktree: true });
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/worktree", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          ok: true,
          alreadyOpen: false,
          launcherStarted: true,
          pane: { paneId: "w7:p1", workspaceId: "w7", workspaceLabel: "app", tabId: "w7:t1", cwd: "/home/op/trees/x" },
        });
      }),
    );
    const router = mount({ entries: [`/new?pane=${encodeURIComponent("w1:p1")}`], agents: [PANE] });
    await userEvent.selectOptions(await agentSelect(), "Claude, opus");
    await screen.findByRole("textbox", { name: "Branch name" });
    await waitFor(() => expect(screen.getByTestId("new-page-target")).toHaveTextContent("New folder"));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w7%3Ap1"));
    expect(bodies[0]).toMatchObject({ command: "claude --model opus", cwd: "/home/op/src/app" });
    expect(bodies[0]).not.toHaveProperty("harness");
    expect(bodies[0]).not.toHaveProperty("shell");
  });

  it("a command row cannot start in a worktree: the switch is off and disabled, and the reason line says so", async () => {
    serveItems();
    declares({ createWorktree: true });
    mount();
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    await userEvent.selectOptions(await commandSelect(), "make test");
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("a command cannot start in a new worktree")).toBeInTheDocument();
    // Back on the shell, the switch works again.
    await userEvent.selectOptions(await commandSelect(), "Just a shell");
    await waitFor(() => expect(screen.getByRole("switch", { name: /New worktree/ })).toBeEnabled());
  });

  it("?pick= opens on that item: an agent row in Agent, a command row under Shell", async () => {
    serveItems();
    mount({ entries: [`/new?pick=${encodeURIComponent("row:claude --model opus")}`] });
    await waitFor(async () => expect(await agentSelect()).toHaveValue("row:claude --model opus"));
    cleanup();
    serveItems();
    mount({ entries: [`/new?pick=${encodeURIComponent("row:make test")}`] });
    await waitFor(async () => expect(await commandSelect()).toHaveValue("row:make test"));
  });
});

describe("the New page: the Add your own link", () => {
  it("sits under each select and opens the add page on that half, with the same machine and pane", async () => {
    serveItems();
    const router = mount({ entries: ["/new?machine=mini&s=work"], servers: roster });
    await userEvent.click(await screen.findByRole("button", { name: "Add your own" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/new/add"));
    expect(new URLSearchParams(router.state.location.search).toString()).toBe("kind=agent&machine=mini&s=work");
    await router.navigate(-1);
    await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add your own" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/new/add"));
    expect(new URLSearchParams(router.state.location.search).get("kind")).toBe("command");
  });

  it("is not offered when the machine turned adding off", async () => {
    serveItems({ ...ADDING, adds: false });
    mount();
    await agentSelect();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add your own" })).toBeNull());
  });
});

// ── The No prompts confirm, on this page's start paths ──────────────────────────────────────────

describe("the New page: Start without prompts?", () => {
  const pickNoPrompts = async () => userEvent.selectOptions(await agentSelect(), "Claude, no prompts (No prompts)");

  it("the first start asks, showing the line, the folder and the machine, and sends nothing until Start", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount({ servers: roster });
    await pickNoPrompts();
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/src/app");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const sheet = await screen.findByRole("dialog", { name: "Start without prompts?" });
    expect(within(sheet).getByTestId("no-prompts-command")).toHaveTextContent(NO_PROMPTS_LINE);
    expect(within(sheet).getByText("~/src/app")).toBeInTheDocument();
    expect(within(sheet).getByText("lodge")).toBeInTheDocument();
    expect(within(sheet).getByText("This one will not ask before it acts.")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("Cancel does nothing: no request, nothing remembered, the next start asks again", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await pickNoPrompts();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Start without prompts?" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull());
    expect(bodies).toHaveLength(0);
    expect(localStorage.getItem(NO_PROMPTS_KEY)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("dialog", { name: "Start without prompts?" })).toBeInTheDocument();
  });

  it("Start remembers it and starts; the second start of the same line does not ask", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await pickNoPrompts();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Start without prompts?" })).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ command: NO_PROMPTS_LINE });
    expect(noPromptsConfirmed("", NO_PROMPTS_LINE)).toBe(true);
    await router.navigate("/new");
    await pickNoPrompts();
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull();
  });

  it("the Again row goes through the same confirm", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await pickNoPrompts();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Start without prompts?" })).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    // Forget the confirm (another day, another phone): Again must ask like Start does.
    localStorage.removeItem(NO_PROMPTS_KEY);
    await router.navigate("/new");
    await userEvent.click(await againRow(/Again: Claude, no prompts/));
    const sheet = await screen.findByRole("dialog", { name: "Start without prompts?" });
    expect(bodies).toHaveLength(1);
    await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(bodies).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /Again: Claude, no prompts/ }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Start without prompts?" })).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
  });

  it("is kept per machine: the lead's confirm does not cover a member", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount({ entries: ["/new?machine=mini"], servers: roster });
    const { rememberNoPromptsConfirm } = await import("@/lib/no-prompts");
    rememberNoPromptsConfirm("", NO_PROMPTS_LINE);
    await pickNoPrompts();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const sheet = await screen.findByRole("dialog", { name: "Start without prompts?" });
    expect(within(sheet).getByText("workshop")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("is kept per line: a confirm for one line does not cover another", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    const { rememberNoPromptsConfirm } = await import("@/lib/no-prompts");
    rememberNoPromptsConfirm("", "claude --dangerously-skip-permissions --model opus");
    await pickNoPrompts();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("dialog", { name: "Start without prompts?" })).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("an item that does not skip prompts starts at once", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await agentSelect(), "Claude, opus");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull();
  });
});

// ── One-off commands and their history (ADR 0095) ───────────────────────────────────────────────
//
// Under Shell the Command select gains a "Recent" group (the machine's history) and "Type a command…".
// A typed line is checked (a read) on Start, so the no-prompts confirm can come before its FIRST run;
// a Recent entry carries the answer it was stored with. Every start then goes through the same guard.

const RECENT_RUNS: RecentRun[] = [
  { line: "make deploy", cwd: "/home/op/app", at: 3, noPrompts: false, available: true },
  { line: "codex --yolo", cwd: null, at: 2, noPrompts: true, available: true },
];

interface RunBridge {
  /** The machine's history; remove and clear change it, as the bridge's file does. */
  entries: RecentRun[];
  /** The bodies of `POST /api/launch/recent/remove`. */
  removed: unknown[];
  clears: number;
  /** The lines `POST /api/launch/check` was asked about, in order. */
  checks: string[];
}

/** One history entry as the bridge lists it: unavailable with `run_off` while the switch is off. */
function listed(entry: RecentRun, run: boolean): RecentRun {
  if (run) return entry;
  return { line: entry.line, cwd: entry.cwd, at: entry.at, noPrompts: entry.noPrompts, available: false, reason: "run_off" };
}

/** A 1.19.0 bridge with one-off runs: the history, its two writes, and the line check. */
function serveRuns(over: { run?: boolean; entries?: RecentRun[]; noPrompts?: readonly string[]; problem?: "empty" | "too_long" | "forbidden_character" } = {}): RunBridge {
  const run = over.run ?? true;
  const bridge: RunBridge = { entries: over.entries ?? structuredClone(RECENT_RUNS), removed: [], clears: 0, checks: [] };
  server.use(
    http.get("/api/launchers", () =>
      HttpResponse.json({
        launchers: [{ command: "make test", label: "make test" }],
        home: "/home/op",
        harnesses: HARNESSES,
        items: ITEMS,
        adding: { ...ADDING, run },
        recentRuns: bridge.entries.map((e) => listed(e, run)),
      }),
    ),
    http.post("/api/launch/check", async ({ request }) => {
      // SAFETY: the page posts `{ run }`, the only body this stub is mounted for.
      const body = (await request.json()) as { run: string };
      bridge.checks.push(body.run);
      if (over.problem !== undefined) return HttpResponse.json({ ok: true, noPrompts: false, problem: over.problem });
      return HttpResponse.json({ ok: true, noPrompts: over.noPrompts?.includes(body.run) === true });
    }),
    http.post("/api/launch/recent/remove", async ({ request }) => {
      // SAFETY: the page posts `{ line }`, the only body this stub is mounted for.
      const body = (await request.json()) as { line: string };
      bridge.removed.push(body);
      bridge.entries = bridge.entries.filter((e) => e.line !== body.line);
      return HttpResponse.json({ ok: true, removed: 1 });
    }),
    http.post("/api/launch/recent/clear", () => {
      bridge.clears += 1;
      const removed = bridge.entries.length;
      bridge.entries = [];
      return HttpResponse.json({ ok: true, removed });
    }),
  );
  return bridge;
}

/** Switch to Shell and wait for the machine's answer (the Type a command option is in the list). */
async function openShell(typed = true): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole("radio", { name: "Shell" }));
  const select = await commandSelect();
  if (typed) await waitFor(() => expect(within(select).getByRole("option", { name: "Type a command…" })).toBeInTheDocument());
  return select;
}

const commandField = () => screen.findByRole("textbox", { name: "Command to run" });
const noPromptsSheet = () => screen.findByRole("dialog", { name: "Start without prompts?" });

describe("the New page: the Command select with one-off commands", () => {
  it("run on: Just a shell, the rows, the Recent group newest first, and Type a command last", async () => {
    serveRuns();
    mount();
    const select = await openShell();
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Just a shell",
      "make test",
      "typed (typed lines are turned off on this machine)",
      "make deploy",
      "codex --yolo (No prompts)",
      "Type a command…",
    ]);
    const recent = within(select).getByRole("group", { name: "Recent" });
    expect(within(recent).getAllByRole("option")).toHaveLength(2);
  });

  it("a long line is cut in its option and whole when it runs", async () => {
    const long = `${"ab".repeat(30)} --flag`;
    const bridge = serveRuns({ entries: [{ line: long, cwd: null, at: 1, noPrompts: false, available: true }] });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    const select = await openShell();
    const option = within(within(select).getByRole("group", { name: "Recent" })).getByRole("option");
    expect(option.textContent).toBe(`${long.slice(0, 39)}…`);
    await userEvent.selectOptions(select, option);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ run: long });
    expect(bridge.checks).toEqual([]);
  });

  it("run off: the history stays, each entry disabled with its reason, and there is no Type a command", async () => {
    serveRuns({ run: false });
    mount();
    const select = await openShell(false);
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(5));
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Just a shell",
      "make test",
      "typed (typed lines are turned off on this machine)",
      "make deploy (one-off commands are turned off on this machine)",
      "codex --yolo (No prompts) (one-off commands are turned off on this machine)",
    ]);
    expect(within(select).getByRole("option", { name: /^make deploy/ })).toBeDisabled();
    expect(within(select).queryByRole("option", { name: "Type a command…" })).toBeNull();
  });

  it("a bridge that reports no adding.run shows neither the group nor the option", async () => {
    serveItems(null);
    mount();
    const select = await openShell(false);
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
    expect(within(select).queryByRole("group", { name: "Recent" })).toBeNull();
    expect(within(select).queryByRole("option", { name: "Type a command…" })).toBeNull();
  });
});

describe("the New page: Type a command", () => {
  it("shows one text field right under the select, only while the option is chosen", async () => {
    serveRuns();
    mount();
    const select = await openShell();
    expect(screen.queryByRole("textbox", { name: "Command to run" })).toBeNull();
    await userEvent.selectOptions(select, "Type a command…");
    const field = await commandField();
    expect(field).toHaveFocus();
    // Right under the select: the next thing after the select's box.
    expect(select.parentElement?.nextElementSibling?.contains(field)).toBe(true);
    expect(field.className).toContain("font-mono");
    expect(field.className).toContain("h-11");
    expect(field).toHaveAttribute("autocapitalize", "none");
    expect(field).toHaveAttribute("autocorrect", "off");
    expect(field).toHaveAttribute("spellcheck", "false");
    expect(field).toHaveAttribute("enterkeyhint", "go");
    await userEvent.selectOptions(select, "Just a shell");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Command to run" })).toBeNull());
  });

  it("Start waits for a line; the summary says what runs, where, on which machine", async () => {
    serveRuns();
    mount({ servers: roster });
    await userEvent.selectOptions(await openShell(), "Type a command…");
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
    await userEvent.type(await commandField(), "htop");
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/projects");
    expect(summary()).toHaveTextContent("Runs `htop` in ~/projects on lodge");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("the worktree switch is off and disabled for a one-off line, with the command rows' reason, before the first key", async () => {
    serveRuns();
    declares({ createWorktree: true });
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("a command cannot start in a new worktree")).toBeInTheDocument();
    await userEvent.type(await commandField(), "htop");
    expect(screen.getByRole("switch", { name: /New worktree/ })).toBeDisabled();
  });

  it("Start checks the line first, then runs it by request id; Enter in the field does the same", async () => {
    const bridge = serveRuns();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/projects");
    await userEvent.type(await commandField(), "  htop -d 5  {Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bridge.checks).toEqual(["htop -d 5"]);
    expect(bodies).toEqual([{ run: "htop -d 5", cwd: "~/projects", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
  });

  it("a line that skips prompts asks BEFORE its first run, and not the second time", async () => {
    const line = "claude --dangerously-skip-permissions --model opus";
    const bridge = serveRuns({ entries: [], noPrompts: [line] });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), line);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const sheet = await noPromptsSheet();
    expect(within(sheet).getByTestId("no-prompts-command")).toHaveTextContent(line);
    expect(bridge.checks).toEqual([line]);
    // Nothing ran while the question was open.
    expect(bodies).toHaveLength(0);
    await userEvent.click(within(sheet).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ run: line });
    expect(noPromptsConfirmed("", line)).toBe(true);
    // The second time the line is checked again (a read) but this device already said yes.
    await router.navigate("/new");
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), line);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bridge.checks).toEqual([line, line]);
    expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull();
  });

  it("Cancel on that question runs nothing and remembers nothing", async () => {
    const line = "codex --yolo";
    serveRuns({ entries: [], noPrompts: [line] });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), line);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(within(await noPromptsSheet()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull());
    expect(bodies).toHaveLength(0);
    expect(localStorage.getItem(NO_PROMPTS_KEY)).toBeNull();
    // Start is live again.
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("a plain line starts without the question", async () => {
    serveRuns({ entries: [] });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "make test");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.queryByRole("dialog", { name: "Start without prompts?" })).toBeNull();
  });

  it("the check's problem is the refusal a run would get, said in the same place, and nothing runs", async () => {
    serveRuns({ problem: "forbidden_character" });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "ls");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const shown = await screen.findByTestId("new-page-refusal");
    expect(shown).toHaveTextContent(t("apiError.launch.bad_line", { problem: "forbidden_character", max: 200 }));
    expect(shown.closest('[role="alert"]')).not.toBeNull();
    expect(bodies).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/new");
    // A changed line brings the summary back.
    await userEvent.type(await commandField(), "x");
    await waitFor(() => expect(screen.queryByTestId("new-page-refusal")).toBeNull());
  });

  it("a check that fails to answer is said too, and Start stays live", async () => {
    serveRuns();
    server.use(http.post("/api/launch/check", () => new HttpResponse("bad gateway", { status: 502 })));
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "ls");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByTestId("new-page-refusal")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("a retry keeps the request id; a changed line or folder mints a new one", async () => {
    serveRuns({ entries: [] });
    const bodies: Array<{ requestId?: string; run?: string }> = [];
    serveLaunch(bodies, [1]);
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "htop");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Collie could not confirm the start.");
    expect(bodies).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
  });

  it("a changed line is a new ask: Try again turns back into Start, and the new request id differs", async () => {
    serveRuns({ entries: [] });
    const bodies: Array<{ requestId?: string; run?: string }> = [];
    server.use(
      http.post("/api/launch", async ({ request }) => {
        // SAFETY: the page posts `{ run, requestId }`, the only body this stub is mounted for.
        bodies.push((await request.json()) as { requestId?: string; run?: string });
        return new HttpResponse("bad gateway", { status: 502 });
      }),
    );
    mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "htop");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.type(await commandField(), " -d 5");
    expect(await screen.findByRole("button", { name: "Start" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.run).toBe("htop -d 5");
    expect(bodies[1]?.requestId).not.toBe(bodies[0]?.requestId);
    // The folder is part of the ask too.
    await screen.findByRole("button", { name: "Try again" });
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/x");
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]?.requestId).not.toBe(bodies[1]?.requestId);
  });
});

describe("the New page: a Recent entry", () => {
  it("starts with its own line and fills the folder with its cwd; no check is asked", async () => {
    const bridge = serveRuns();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    const select = await openShell();
    await userEvent.selectOptions(select, "make deploy");
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("/home/op/app");
    expect(summary()).toHaveTextContent("Runs `make deploy` in ~/app");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies).toEqual([{ run: "make deploy", cwd: "/home/op/app", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    expect(bridge.checks).toEqual([]);
  });

  it("an entry that ran in home sends no folder, and clears the field", async () => {
    serveRuns({ entries: [{ line: "make deploy", cwd: "/home/op/app", at: 3, noPrompts: false, available: true }, { line: "uptime", cwd: null, at: 2, noPrompts: false, available: true }] });
    const bodies: Array<{ cwd?: string }> = [];
    serveLaunch(bodies);
    mount();
    const select = await openShell();
    await userEvent.selectOptions(select, "make deploy");
    await userEvent.selectOptions(select, "uptime");
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty("cwd");
  });

  it("never overwrites a folder the person changed on this visit", async () => {
    serveRuns();
    mount();
    const select = await openShell();
    await userEvent.type(screen.getByRole("combobox", { name: "Folder" }), "~/mine");
    await userEvent.selectOptions(select, "make deploy");
    expect(screen.getByRole("combobox", { name: "Folder" })).toHaveValue("~/mine");
  });

  it("its stored no-prompts answer goes through the guard, with no check", async () => {
    const bridge = serveRuns();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    mount();
    await userEvent.selectOptions(await openShell(), "codex --yolo (No prompts)");
    // The badge under the select, as for a row.
    expect(liveBadges()).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const sheet = await noPromptsSheet();
    expect(within(sheet).getByTestId("no-prompts-command")).toHaveTextContent("codex --yolo");
    expect(bodies).toHaveLength(0);
    expect(bridge.checks).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it("the worktree switch is off and disabled for a Recent entry too", async () => {
    serveRuns();
    declares({ createWorktree: true });
    mount();
    await userEvent.selectOptions(await openShell(), "make deploy");
    const toggle = await screen.findByRole("switch", { name: /New worktree/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(screen.getByText("a command cannot start in a new worktree")).toBeInTheDocument();
  });

  it("Remove from history shows under the select only for an entry, removes that line, and falls back to Just a shell", async () => {
    const bridge = serveRuns();
    mount();
    const select = await openShell();
    expect(screen.queryByRole("button", { name: "Remove from history" })).toBeNull();
    await userEvent.selectOptions(select, "make deploy");
    const remove = await screen.findByRole("button", { name: "Remove from history" });
    expect(remove.className).toContain("min-h-11");
    await userEvent.click(remove);
    await waitFor(() => expect(bridge.removed).toEqual([{ line: "make deploy" }]));
    await waitFor(() => expect(within(select).queryByRole("option", { name: "make deploy" })).toBeNull());
    expect(select).toHaveValue("shell");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove from history" })).toBeNull());
    // The other line is still there.
    expect(within(select).getByRole("option", { name: "codex --yolo (No prompts)" })).toBeInTheDocument();
  });

  it("a refused remove says why on the status line and reads the history again", async () => {
    serveRuns();
    server.use(
      http.post("/api/launch/recent/remove", () =>
        HttpResponse.json({ ok: false, error: "x", code: "launch.recent_unknown" }, { status: 404 }),
      ),
    );
    mount();
    await userEvent.selectOptions(await openShell(), "make deploy");
    await userEvent.click(await screen.findByRole("button", { name: "Remove from history" }));
    expect(await screen.findByText("That command is no longer in this machine's history.")).toBeInTheDocument();
  });

  it("Clear history asks first, in a sheet; Cancel clears nothing, Clear history empties the list", async () => {
    const bridge = serveRuns();
    mount();
    const select = await openShell();
    await userEvent.selectOptions(select, "make deploy");
    await userEvent.click(await screen.findByRole("button", { name: "Clear history" }));
    const sheet = await screen.findByRole("dialog", { name: "Clear the history?" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Clear the history?" })).toBeNull());
    expect(bridge.clears).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Clear the history?" })).getByRole("button", { name: "Clear history" }));
    await waitFor(() => expect(bridge.clears).toBe(1));
    await waitFor(() => expect(within(select).queryByRole("group", { name: "Recent" })).toBeNull());
    expect(select).toHaveValue("shell");
    // Type a command stays.
    expect(within(select).getByRole("option", { name: "Type a command…" })).toBeInTheDocument();
  });

  it("history writes go to the chosen machine", async () => {
    serveRuns();
    const seen: string[] = [];
    server.use(
      http.post("/api/launch/recent/remove", ({ request }) => {
        seen.push(new URL(request.url).search);
        return HttpResponse.json({ ok: true, removed: 1 });
      }),
    );
    mount({ entries: ["/new?machine=mini"], servers: roster });
    await userEvent.selectOptions(await openShell(), "make deploy");
    await userEvent.click(await screen.findByRole("button", { name: "Remove from history" }));
    await waitFor(() => expect(seen).toEqual(["?host=mini"]));
  });
});

describe("the New page: Again repeats a one-off run", () => {
  it("a line the history holds: one tap runs it again, with its folder, and no check", async () => {
    const bridge = serveRuns();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "make deploy");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    await router.navigate("/new");
    await userEvent.click(await againRow(/Again: make deploy/));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ run: "make deploy", cwd: "/home/op/app" });
    expect(bridge.checks).toEqual([]);
  });

  it("a line the history no longer holds comes back through the check", async () => {
    const bridge = serveRuns({ entries: [] });
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "htop");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    await router.navigate("/new");
    await userEvent.click(await againRow(/Again: htop/));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bridge.checks).toEqual(["htop", "htop"]);
    expect(bodies[1]).toMatchObject({ run: "htop" });
  });

  it("goes through the no-prompts guard like Start does", async () => {
    serveRuns();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "codex --yolo (No prompts)");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(within(await noPromptsSheet()).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    // Another day, another phone: Again must ask.
    localStorage.removeItem(NO_PROMPTS_KEY);
    await router.navigate("/new");
    await userEvent.click(await againRow(/Again: codex --yolo/));
    const sheet = await noPromptsSheet();
    expect(bodies).toHaveLength(1);
    await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(bodies).toHaveLength(1);
  });

  it("is not offered once the machine turned one-off runs off", async () => {
    serveRuns();
    serveLaunch([]);
    const router = mount();
    await userEvent.selectOptions(await openShell(), "make deploy");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    cleanup();
    serveRuns({ run: false });
    mount();
    await openShell(false);
    // The record paints the row on the first frame; the read that finds runs off closes it, through Collapse.
    await waitFor(() => expect(screen.queryByRole("button", { name: /Again:/ })).toBeNull());
  });
});

describe("the New page: a refused one-off run", () => {
  const RUN_REFUSALS = [
    { code: "launch.run_off", detail: undefined },
    { code: "launch.no_device", detail: undefined },
    { code: "launch.bad_line", detail: { problem: "too_long", max: 200 } },
    { code: "launch.folder_missing", detail: { folder: "/home/op/nope" } },
    { code: "launch.run_no_branch", detail: undefined },
    { code: "launch.recent_unknown", detail: undefined },
  ] as const;

  it.each(RUN_REFUSALS)("$code is said above Start, in the same box as any refusal", async ({ code, detail }) => {
    serveRuns({ entries: [] });
    server.use(http.post("/api/launch", () => HttpResponse.json({ ok: false, error: "english", code, detail }, { status: 403 })));
    const router = mount();
    await userEvent.selectOptions(await openShell(), "Type a command…");
    await userEvent.type(await commandField(), "htop");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const shown = await screen.findByTestId("new-page-refusal");
    expect(shown).toHaveTextContent(t(`apiError.${code}`, detail));
    expect(shown.closest('[role="alert"]')).not.toBeNull();
    expect(router.state.location.pathname).toBe("/new");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });
});

// A DURABLE PROGRAM'S STARTERS (ADR 0102). A machine whose program offers starters starts those and
// nothing else: no Shell, no built-in agent, no Folder field, and the start posts the starter's id.
describe("the New page: a durable program's starters", () => {
  const STARTER: LauncherItem = {
    key: "starter:review",
    start: { starter: "review" },
    group: "agents",
    label: "Code review",
    source: "program",
    takesPrompt: false,
    noPrompts: false,
    branch: false,
    available: true,
  };
  const BUILT_IN: LauncherItem = {
    key: "harness:claude",
    start: { harness: "claude" },
    group: "agents",
    label: "Claude Code",
    source: "builtin",
    harness: "claude",
    noPrompts: false,
    branch: true,
    available: true,
  };
  const SHELL: LauncherItem = {
    key: "shell",
    start: { shell: true },
    group: "commands",
    label: "Shell",
    source: "builtin",
    noPrompts: false,
    branch: true,
    available: true,
  };

  function serveStarterItems(items: LauncherItem[]): void {
    server.use(
      http.get("/api/launchers", () =>
        HttpResponse.json({ launchers: [], home: "/home/op", harnesses: HARNESSES, items }),
      ),
    );
  }

  it("a starter hides the Folder field and the worktree block, and the summary names no folder", async () => {
    serveStarterItems([STARTER]);
    mount();
    await waitFor(() => expect(summary()).toHaveTextContent("Code review"));
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /New worktree/ })).toBeNull();
    expect(summary()).not.toHaveTextContent(/ in /);
  });

  it("starts by the starter's id with a request id, and sends no folder", async () => {
    serveStarterItems([STARTER]);
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ starter: "review" });
    expect(bodies[0]).not.toHaveProperty("cwd");
    expect(bodies[0]).not.toHaveProperty("harness");
    expect(bodies[0]).not.toHaveProperty("shell");
    expect(bodies[0]).toMatchObject({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
  });

  it("a durable peer lists only the starters, as rows in sight, not the built-in agents or the Shell", async () => {
    serveStarterItems([BUILT_IN, SHELL, STARTER]);
    mount();
    const rows = await screen.findByRole("radiogroup", { name: "Starters" });
    await waitFor(() => expect(within(rows).getAllByRole("radio").map((o) => o.textContent)).toEqual(["Code review"]));
    // The first starter is chosen, so one tap on Start starts it.
    expect(within(rows).getByRole("radio", { name: "Code review" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("heading", { name: "New conversation" })).toBeInTheDocument();
    // No select, and no Agent or Command switch to move to the half that cannot start here.
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Shell" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Command" })).toBeNull();
  });

  it("a peer without a screen lists nothing else even when the program offers no starter yet", async () => {
    declares({ paneGrid: false });
    serveStarterItems([BUILT_IN, SHELL]);
    mount();
    expect(await screen.findByText("This machine's durable agent offers no starters yet.")).toBeInTheDocument();
    // Neither Claude Code nor the Shell is offered.
    expect(screen.queryByRole("radiogroup", { name: "Starters" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Claude Code" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("an ordinary machine keeps the Folder field, the Shell and the built-in agents", async () => {
    serveStarterItems([BUILT_IN, SHELL]);
    mount();
    const select = await agentSelect();
    await waitFor(() => expect(within(select).getAllByRole("option").map((o) => o.textContent)).toContain("Claude Code"));
    expect(screen.getByRole("combobox", { name: "Folder" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Shell" })).toBeInTheDocument();
  });
});

// ── Web Share Target ────────────────────────────────────────────────────────────────────────────

describe("the New page: Web Share Target", () => {
  beforeEach(() => {
    clearAllDrafts();
  });

  afterEach(() => {
    clearAllDrafts();
  });

  it("shows shared title and url and seeds the new pane draft on Start", async () => {
    serveItems();
    const bodies: unknown[] = [];
    serveLaunch(bodies);
    const router = mount({
      entries: ["/new?title=lusor-ai%2Fphone-cli&url=https%3A%2F%2Fgithub.com%2Flusor-ai%2Fphone-cli"],
    });
    const shared = await screen.findByTestId("new-page-shared");
    expect(shared).toHaveTextContent("lusor-ai/phone-cli");
    expect(shared).toHaveTextContent("https://github.com/lusor-ai/phone-cli");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(bodies).toHaveLength(1);
    expect(loadDraft(undefined, "w9:p1")).toBe("lusor-ai/phone-cli\nhttps://github.com/lusor-ai/phone-cli");
  });

  it("clears the shared draft when dismissed before Start", async () => {
    serveItems();
    serveLaunch([]);
    const router = mount({
      entries: ["/new?title=Repo&url=https%3A%2F%2Fgithub.com%2Fa%2Fb"],
    });
    expect(await screen.findByTestId("new-page-shared")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove shared text" }));
    await waitFor(() => expect(screen.queryByTestId("new-page-shared")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Start" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pane/w9%3Ap1"));
    expect(loadDraft(undefined, "w9:p1")).toBeNull();
  });

  it("hands the shared text to Add your own, and nothing once it was dismissed", async () => {
    serveItems();
    const router = mount({ entries: ["/new?title=Repo&url=https%3A%2F%2Fgithub.com%2Fa%2Fb"] });
    await userEvent.click(await screen.findByRole("button", { name: "Add your own" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/new/add"));
    expect(new URLSearchParams(router.state.location.search).get("text")).toBe("Repo\nhttps://github.com/a/b");
    await router.navigate(-1);
    await userEvent.click(await screen.findByRole("button", { name: "Remove shared text" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add your own" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/new/add"));
    expect(new URLSearchParams(router.state.location.search).has("text")).toBe(false);
  });

  it("renders no shared card when opened normally", async () => {
    serveItems();
    mount();
    await agentSelect();
    expect(screen.queryByTestId("new-page-shared")).toBeNull();
  });
});
