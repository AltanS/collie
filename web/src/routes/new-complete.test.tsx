import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";

import { CrewProvider } from "@/components/crew-provider";
import { COMPLETE_DEBOUNCE_MS, completedText, completeFragment, completePrefix, FolderComplete, splitMatch } from "@/components/new-space-complete";
import type { FilesAnswer } from "@/lib/api";
import { ROOT_ROUTE_ID, type HomeData } from "@/lib/loaders";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { clearStatus } from "@/lib/status";
import type { FolderCompleteResponse } from "@/lib/types";
import { withHeaderHost } from "@/test/header-host";
import { server } from "@/test/setup";
import { NewRoute } from "./new";

// THE FOLDER FIELD COMPLETES WHILE A PERSON TYPES. The bridge splits the field's text at its last `/`
// and answers the sub-folder names of the part before it that match the part after it
// (bridge/folder-complete.test.ts holds those rules against a real disk); the fake bridge below does
// the same over a small tree. The page's part: no read before a keystroke, a debounced read after
// one, rows in the bridge's order under the field, a tap that sets the folder with a trailing slash
// and keeps the keyboard, Tab as an extra, and no list (and no words) when the machine says nothing.

const HOME = "/home/you";

/** The fake disk: each folder's sub-folders. */
const TREE = new Map<string, readonly string[]>([
  [HOME, ["docs", "work"]],
  [`${HOME}/docs`, []],
  [`${HOME}/work`, ["alpha", "Alpine", "beta-alpha", "gamma"]],
  [`${HOME}/work/alpha`, ["inner", "outer"]],
  [`${HOME}/work/alpha/inner`, []],
]);

/** The bridge's completion for `text`: the folder before the last `/`, matched by the rest. */
function complete(text: string): FolderCompleteResponse {
  const raw = text.trim();
  const at = raw === "~" ? 1 : raw.lastIndexOf("/");
  const folder = at < 0 ? "~" : raw.slice(0, at + 1);
  const fragment = at < 0 ? raw : raw.slice(at + 1).toLowerCase();
  const abs = (folder === "~" || folder === "~/" ? HOME : folder.startsWith("~/") ? `${HOME}/${folder.slice(2)}` : folder).replace(/\/+$/u, "");
  const subs = TREE.get(abs) ?? [];
  const starts = subs.filter((n) => n.toLowerCase().startsWith(fragment));
  const within_ = subs.filter((n) => !n.toLowerCase().startsWith(fragment) && n.toLowerCase().includes(fragment));
  return { folders: [...starts, ...within_], truncated: false };
}

interface FakeBridge {
  asked: string[];
}

function serveBridge(answer: ((text: string) => Response) | null = null, recent: string[] = []): FakeBridge {
  const bridge: FakeBridge = { asked: [] };
  server.use(
    http.get("/api/launchers", () => HttpResponse.json({ launchers: [], home: HOME })),
    http.get("/api/folders", () => HttpResponse.json({ recent, favourites: [], home: HOME })),
    http.get("/api/folders/complete", ({ request }) => {
      const text = new URL(request.url).searchParams.get("path") ?? "";
      bridge.asked.push(text);
      return answer === null ? HttpResponse.json(complete(text)) : answer(text);
    }),
  );
  return bridge;
}

function homeData(): HomeData {
  return {
    bridge: "connected",
    device: undefined,
    agents: [],
    shellPanes: [],
    workspaces: [],
    tabs: [],
    sessions: [],
    servers: [],
    ts: 0,
    scope: {},
    viewAll: false,
    snoozedUntil: null,
    update: undefined,
    error: false,
    authError: false,
  };
}

function mount() {
  const data = homeData();
  const router = createMemoryRouter(
    [
      {
        id: ROOT_ROUTE_ID,
        path: "/",
        loader: () => ({ ...data }),
        element: withHeaderHost(
          <CrewProvider servers={data.servers} sessions={[]} ts={0} pollMs={1500}>
            <Outlet />
          </CrewProvider>,
        ),
        children: [
          { index: true, element: <div data-testid="home" /> },
          { path: "new", element: <NewRoute /> },
        ],
      },
    ],
    { initialEntries: ["/new"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  clearStatus();
  localStorage.clear();
  __resetOperatorCommands();
});

const dirField = () => screen.findByPlaceholderText("~ (home dir)");
const startButton = () => screen.getByRole("button", { name: "Start" });
const completion = () => document.querySelector<HTMLElement>("[data-slot='folder-complete']");
const rowNames = (el: HTMLElement) =>
  within(el)
    .getAllByRole("option")
    .map((b) => b.getAttribute("aria-label"));

describe("the New page: the Folder field completes", () => {
  it("a typed prefix lists the folders that start with it, then the ones that contain it", async () => {
    const user = userEvent.setup();
    const bridge = serveBridge();
    mount();
    const field = await dirField();
    await waitFor(() => expect(startButton()).toBeEnabled());
    // Nothing is read before a keystroke.
    expect(bridge.asked).toEqual([]);
    expect(completion()).toBeNull();

    await user.type(field, "~/work/al");
    await waitFor(() => expect(completion()).not.toBeNull());
    expect(rowNames(completion()!)).toEqual(["Open alpha", "Open Alpine", "Open beta-alpha"]);
    // Debounced: the typing above read far fewer times than it had keystrokes, and the last read is the field's text.
    expect(bridge.asked.length).toBeLessThan("~/work/al".length);
    expect(bridge.asked.at(-1)).toBe("~/work/al");
    // A row is a folder's own name and a trailing slash, no path, 44px tall at least.
    const alpha = within(completion()!).getByRole("option", { name: "Open alpha" });
    expect(alpha).toHaveTextContent("alpha/");
    expect(alpha).not.toHaveTextContent("~/work");
    expect(alpha.className).toContain("min-h-11");
    // The typed text is never changed by the list.
    expect(field).toHaveValue("~/work/al");

    // Emptied, the field reads nothing and shows nothing.
    const before = bridge.asked.length;
    await user.clear(field);
    await waitFor(() => expect(completion()).toBeNull());
    await new Promise((r) => setTimeout(r, COMPLETE_DEBOUNCE_MS * 2));
    expect(bridge.asked.length).toBe(before);
  });

  it("a tap on a row sets the folder with a trailing slash and lists its children", async () => {
    const user = userEvent.setup();
    serveBridge();
    mount();
    const field = await dirField();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.type(field, "~/work/alp");
    await waitFor(() => expect(completion()).not.toBeNull());
    await user.click(within(completion()!).getByRole("option", { name: "Open alpha" }));
    expect(field).toHaveValue("~/work/alpha/");
    // The keyboard stays: the field keeps the focus through the tap.
    expect(field).toHaveFocus();
    await waitFor(() => expect(rowNames(completion()!)).toEqual(["Open inner", "Open outer"]));
    // A few letters narrow the children; a tap goes one level further.
    await user.type(field, "in");
    await waitFor(() => expect(rowNames(completion()!)).toEqual(["Open inner"]));
    await user.click(within(completion()!).getByRole("option", { name: "Open inner" }));
    expect(field).toHaveValue("~/work/alpha/inner/");
    // A folder with no sub-folders: no list, and no words in its place.
    await waitFor(() => expect(completion()).toBeNull());
  });

  it("the suggestions sit in a list attached to the field, apart from Recent", async () => {
    const user = userEvent.setup();
    serveBridge(null, [`${HOME}/work/alpha`]);
    mount();
    const field = await dirField();
    // The field is a combobox, closed until there is a list.
    expect(field).toHaveAttribute("role", "combobox");
    expect(field).toHaveAttribute("aria-expanded", "false");
    const recent = await screen.findByRole("list", { name: "Recent" });
    expect(within(recent).getByRole("button", { name: /Use ~\/work\/alpha/ })).toBeInTheDocument();

    await user.type(field, "~/work/al");
    await waitFor(() => expect(completion()).not.toBeNull());
    const list = within(completion()!).getByRole("listbox", { name: "Folders" });
    // The field names its list, and says it is open.
    expect(field).toHaveAttribute("aria-expanded", "true");
    expect(field).toHaveAttribute("aria-controls", list.id);
    expect(list.id).not.toBe("");
    // The list is not Recent's: another element, another place, rows that are options with a folder mark.
    expect(recent.contains(list)).toBe(false);
    expect(list.contains(recent)).toBe(false);
    expect(within(recent).queryAllByRole("option")).toEqual([]);
    expect(within(list).queryAllByRole("button")).toEqual([]);
    for (const row of within(list).getAllByRole("option")) expect(row.querySelector("svg")).not.toBeNull();
    // It follows the field in the page (it pushes Recent down, it does not float over it).
    expect(field.compareDocumentPosition(completion()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(completion()!.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Recent keeps its own label and its full-path rows.
    expect(screen.getByText("Recent")).toBeInTheDocument();
    // One surface: a uniform border, no thick left accent.
    expect(completion()!.className).toContain("border-border");
    expect(completion()!.className).not.toMatch(/border-l/u);

    // Emptied: the list closes and the field says so.
    await user.clear(field);
    await waitFor(() => expect(completion()).toBeNull());
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(field).not.toHaveAttribute("aria-controls");
  });

  it("the matching part of a name is in the normal ink", async () => {
    const user = userEvent.setup();
    serveBridge();
    mount();
    const field = await dirField();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.type(field, "~/work/al");
    await waitFor(() => expect(completion()).not.toBeNull());
    const row = (name: string) => within(completion()!).getByRole("option", { name: `Open ${name}` });
    // A name that starts with the fragment: its first letters are the match, the rest is muted.
    const alpha = row("alpha");
    expect(alpha.querySelector("[data-part='match']")).toHaveTextContent(/^al$/u);
    expect(alpha.querySelector("[data-part='match']")!.className).toContain("text-foreground");
    const name = alpha.querySelector("span.font-mono")!;
    expect(name.className).toContain("text-muted-foreground");
    expect(name).toHaveTextContent("alpha/");
    // The match is typed in any case: the name keeps its own letters.
    expect(row("Alpine").querySelector("[data-part='match']")).toHaveTextContent(/^Al$/u);
    // A name that only contains the fragment: the match sits inside it.
    const beta = row("beta-alpha");
    expect(beta.querySelector("[data-part='match']")).toHaveTextContent(/^al$/u);
    expect(beta.querySelector("[data-part='match']")!.previousSibling).toHaveTextContent("beta-");
  });

  it("Tab on a desktop keyboard takes the first row, as an extra", async () => {
    const user = userEvent.setup();
    serveBridge();
    mount();
    const field = await dirField();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.type(field, "~/wo");
    await waitFor(() => expect(completion()).not.toBeNull());
    await user.keyboard("{Tab}");
    expect(field).toHaveValue("~/work/");
    expect(field).toHaveFocus();
  });

  it("a member that does not know the call leaves the field as it is", async () => {
    const user = userEvent.setup();
    // A machine that predates the route answers its plain 404; a device the gate refuses, its 403.
    for (const refusal of [() => new HttpResponse("not found", { status: 404 }), () => new HttpResponse("device not authorised", { status: 403 })]) {
      const bridge = serveBridge(refusal);
      mount();
      const field = await dirField();
      await waitFor(() => expect(startButton()).toBeEnabled());
      const pageText = document.body.textContent;
      await user.type(field, "~/work/al");
      await waitFor(() => expect(bridge.asked.at(-1)).toBe("~/work/al"));
      await new Promise((r) => setTimeout(r, COMPLETE_DEBOUNCE_MS * 2));
      expect(completion()).toBeNull();
      expect(field).toHaveValue("~/work/al");
      // No line says why: the page reads as it did, but for the typed text.
      expect(document.body.textContent).toBe(pageText!.replace("Shell in ~", "Shell in ~/work/al"));
      expect(startButton()).toBeEnabled();
      cleanup();
    }
  });
});

describe("the completion list on its own", () => {
  it("an older answer never replaces a newer one", async () => {
    // The first read answers late, after the second: its names must never reach the screen.
    const pending: Array<{ text: string; resolve: (a: FilesAnswer<FolderCompleteResponse>) => void }> = [];
    const read = (text: string) =>
      new Promise<FilesAnswer<FolderCompleteResponse>>((resolve) => {
        pending.push({ text, resolve });
      });
    const body = (folders: string[]): FilesAnswer<FolderCompleteResponse> => ({ outcome: "body", body: { folders, truncated: false } });
    const onPick = () => {};
    const { rerender } = render(<FolderComplete value="~/a" active scope={undefined} onPick={onPick} read={read} />);
    await waitFor(() => expect(pending).toHaveLength(1));
    rerender(<FolderComplete value="~/ab" active scope={undefined} onPick={onPick} read={read} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!.resolve(body(["abacus"])));
    await waitFor(() => expect(completion()).not.toBeNull());
    await act(async () => pending[0]!.resolve(body(["apple", "avocado"])));
    expect(rowNames(completion()!)).toEqual(["Open abacus"]);
  });

  it("a name is cut at the part the fragment matched", () => {
    expect(splitMatch("alpha", "al")).toEqual({ before: "", match: "al", after: "pha" });
    expect(splitMatch("beta-Alpha", "al")).toEqual({ before: "beta-", match: "Al", after: "pha" });
    expect(splitMatch("alpha", "")).toEqual({ before: "", match: "alpha", after: "" });
    expect(completeFragment("~/work/al")).toBe("al");
    expect(completeFragment("~/work/")).toBe("");
    expect(completeFragment("wo")).toBe("wo");
  });

  it("each row's text is the folder before the last slash, the name and one trailing slash", () => {
    expect(completePrefix("~/work/al")).toBe("~/work/");
    expect(completePrefix("~")).toBe("~/");
    expect(completePrefix("wo")).toBe("~/");
    expect(completePrefix("/srv/")).toBe("/srv/");
    expect(completedText("~/work/", "alpha")).toBe("~/work/alpha/");
    expect(completedText("C:\\Users\\you\\", "work")).toBe("C:\\Users\\you\\work\\");
  });
});
