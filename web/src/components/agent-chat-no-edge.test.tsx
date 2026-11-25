import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { parseAnsi } from "@/lib/ansi";
import { splitLines } from "@/lib/blocks";
import { t } from "@/lib/i18n";
import { useStatus } from "@/lib/status";
import { askOfLift, liftDialog, readerBlocks } from "@/lib/surface/lift";
import type { Ask } from "@/lib/surface/surface";
import type { AgentView } from "@/lib/types";
import { server } from "@/test/setup";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// A permission dialog taller than the screen (field report 2026-11-25). Its top edge is off the
// screen, so the bridge marks the ask `edge: "missing"` and refuses every answer to it. The card then
// offers no option: it says to use the keys, over the dialog's own rows, and the Keys pad opens once.
// The rows are synthetic with neutral text.

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const PANE_ID = fixtureAgents[0]!.paneId;
const COMMAND = Array.from({ length: 12 }, (_, i) => ` │ echo "sample line ${String(i)}"`);
const tall = (marker: string) =>
  [
    ...COMMAND,
    "╌".repeat(56),
    " │ The shell may read this command differently",
    " │ than it was parsed.",
    "",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No",
    ` ↑ ${marker} more lines`,
    " Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents",
  ].join("\n");
const TALL = tall("20");

function askFor(text: string): Ask {
  const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(text)), "claude"));
  if (dialog === null) throw new Error("the rows lift no dialog");
  return askOfLift(dialog, "ask-3c3c3c3c3c3c3c");
}

function StatusLine() {
  const status = useStatus();
  return <div data-testid="status">{status?.text ?? ""}</div>;
}

function mount(start: string) {
  const answers: string[] = [];
  let push: (text: string) => void = () => {
    throw new Error("chat not mounted");
  };
  let showing = start;
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE_ID, text: showing, truncated: false, revision: 5 })),
    http.post(/\/api\/ask\/[^/]+$/, ({ request }) => {
      answers.push(new URL(request.url).pathname);
      return HttpResponse.json({ receipt: { askId: "ask-3c3c3c3c3c3c3c", outcome: "refused", reason: "no_plan", keys: [] }, detail: "not expected" });
    }),
  );
  function Harness() {
    const [text, setText] = useState(start);
    push = (next) => {
      showing = next;
      setText(next);
    };
    const agent: AgentView = { ...fixtureAgents[0]!, sendProtocol: true, surface: { revision: 0, turn: "idle", modal: { ask: askFor(text) }, composer: "unknown" } };
    return (
      <>
        <StatusLine />
        <AgentChat paneId={PANE_ID} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={text} revision={5} onBack={vi.fn()} onSelect={vi.fn()} />
      </>
    );
  }
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<Harness />) }])} />);
  return { answers, push: (text: string) => act(() => push(text)) };
}

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AgentChat: a dialog with no top edge", () => {
  it("the ask of the rows carries the mark", () => {
    expect(askFor(TALL).edge).toBe("missing");
  });

  it("the card of a no-edge dialog has no option buttons and shows the keys sentence", async () => {
    const m = mount(TALL);
    const card = await screen.findByRole("group", { name: t("prompt.noEdge") });
    expect(within(card).getByText(t("prompt.noEdge"))).toBeInTheDocument();
    // The dialog's own rows, its question among them.
    expect(within(card).getAllByText(/Do you want to proceed\?/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /^1\.?\s*Yes$|^Yes$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^2\.?\s*No$|^No$/ })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Send anyway" })).toBeNull();
    // No tap to refuse, so no answer goes out and the header says nothing.
    expect(m.answers).toEqual([]);
    expect(screen.getByTestId("status")).toHaveTextContent("");
  });

  it("the Keys panel opens once for it", async () => {
    const user = userEvent.setup();
    const m = mount(TALL);
    const keys = screen.getByRole("button", { name: "Keys" });
    await waitFor(() => expect(keys).toHaveAttribute("aria-expanded", "true"));
    await user.click(keys);
    await waitFor(() => expect(keys).toHaveAttribute("aria-expanded", "false"));
    // The same dialog drawn again does not open it a second time.
    m.push(`${TALL}\n`);
    m.push(TALL);
    expect(keys).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByRole("group", { name: t("prompt.noEdge") })).toBeInTheDocument();
  });
});
