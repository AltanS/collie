import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import type { Surface } from "@/lib/surface/surface";
import type { AgentView } from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { server } from "@/test/msw";
import { AgentChat } from "./agent-chat";

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

const PANES_DIR = join(import.meta.dirname, "..", "fixtures", "panes");
const PERMISSION = readFileSync(join(PANES_DIR, "devin--v30001813-permission-row1--w120.txt"), "utf8");
const CAPTION = "Collie can read this dialog but cannot answer it. Use the Keys pad.";
const SURFACE: Surface = { revision: 5, turn: "idle", modal: "unreadable", composer: "unknown" };

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

beforeEach(() => {
  localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "raw", showToolCalls: true }));
});

function mount() {
  const paneId = fixtureAgents[0]!.paneId;
  server.use(http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.json({ paneId, text: PERMISSION, truncated: false, revision: 5 })));
  const agent: AgentView = { ...fixtureAgents[0]!, agent: "devin", status: "blocked", sendProtocol: true, surface: SURFACE };
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: "/",
          element: withHeaderHost(<AgentChat paneId={paneId} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={PERMISSION} revision={5} onBack={vi.fn()} onSelect={vi.fn()} />),
        },
      ])}
    />,
  );
}

describe("AgentChat: a recognized read-only dialog", () => {
  it("opens the person's Keys pad once, because the card itself has no answer control", async () => {
    mount();
    await screen.findByRole("group", { name: CAPTION });
    await waitFor(() => expect(screen.getByRole("button", { name: "Keys" })).toHaveAttribute("aria-expanded", "true"));
  });
});
