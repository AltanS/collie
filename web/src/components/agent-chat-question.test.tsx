import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { server } from "@/test/setup";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import type { Ask } from "@/lib/types";
import { AgentChat } from "./agent-chat";

// A question the agent's plugin handed over as data, over the same dialog on the screen: one card, never
// two, and the answer goes by id with no key sent.

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const PANE = { ...fixtureAgents[0]!, agent: "claude" };
const TEXT = readFileSync(join(import.meta.dirname, "..", "fixtures", "panes", "claude--v2283-wizard-two-line-question.txt"), "utf8");

const QUESTION: Ask = {
  id: "quest-1",
  kind: "questions",
  toolCallId: "quest-1",
  revision: 1,
  title: "Fruit, Colors",
  itemId: "",
  options: [],
  fields: [
    { id: "q1", label: "Which fruit?", kind: "choice", required: true, own: true, maxLength: 2000, options: [{ id: "q1.o1", label: "Apple" }, { id: "q1.o2", label: "Banana" }] },
    { id: "q2", label: "Which colors?", kind: "choice", required: true, own: true, multiple: true, maxLength: 2000, options: [{ id: "q2.o1", label: "Teal" }, { id: "q2.o2", label: "Pink" }] },
  ],
};

interface Posted {
  readonly answers: unknown[];
  readonly keys: unknown[];
}

function mount(question: Ask | undefined): Posted {
  localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" }));
  const posted: Posted = { answers: [], keys: [] };
  const agent = question === undefined ? PANE : { ...PANE, question };
  server.use(
    http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId: PANE.paneId, text: TEXT, truncated: false, revision: 1 })),
    http.post(/\/api\/pane\/[^/]+\/keys$/, async ({ request }) => {
      posted.keys.push(await request.json());
      return HttpResponse.json({ ok: true });
    }),
    http.post(/\/api\/pane\/[^/]+\/answer$/, async ({ request }) => {
      posted.answers.push(await request.json());
      return HttpResponse.json({ outcome: "taken" });
    }),
  );
  const element = withHeaderHost(
    <AgentChat paneId={PANE.paneId} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={TEXT} revision={1} onBack={vi.fn()} onSelect={vi.fn()} />,
  );
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element }])} />);
  return posted;
}

const dock = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-slot="question-dock"]');

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

describe("AgentChat: a question by data", () => {
  it("stands in place of the screen's card for the same dialog, and answers by id with no key", async () => {
    const user = userEvent.setup();
    const posted = mount(QUESTION);
    await waitFor(() => expect(dock()).not.toBeNull());
    // One card: each choice is a button once on the whole page, so the screen's wizard is not beside it.
    expect(screen.getAllByRole("button", { name: /Apple/ })).toHaveLength(1);
    const card = within(dock()!);
    await user.click(card.getByRole("button", { name: /Banana/ }));
    await user.click(card.getByRole("button", { name: /Teal/ }));
    await user.click(card.getByRole("button", { name: /Pink/ }));
    await user.click(card.getByRole("button", { name: /^Send/ }));
    await waitFor(() => expect(posted.answers).toHaveLength(1));
    expect(posted.answers[0]).toMatchObject({ askId: "quest-1", revision: 1, values: { q1: "q1.o2", q2: ["q2.o1", "q2.o2"] } });
    expect(posted.keys).toEqual([]);
  });

  it("with no question by data the screen's card stays as it was", async () => {
    mount(undefined);
    expect(await screen.findByRole("button", { name: /Apple/ })).toBeInTheDocument();
    expect(dock()).toBeNull();
  });
});
