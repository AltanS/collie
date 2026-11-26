import { beforeEach, describe, expect, test } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { server } from "@/test/setup";
import { NotifyPrefsControl } from "@/components/notify-prefs-control";
import type { CacheWatchListEntry } from "@/lib/types";

// NotifyPrefsControl fetches the bridge-wide prefs on mount and toggles them optimistically. We drive
// it through MSW: the GET seeds the switches, the POST captures the single-key partial and echoes the
// merged prefs back; a failing POST must leave the switch where it started (revert).
//
// The fourth switch (cache, ADR 0042) and the Watched panes list underneath it get their own
// describe block below, with their own fixture entries and their own list/forget handlers.

/** The bridge-wide notification prefs, exactly as `/api/notifications/prefs` carries them. */
interface Prefs {
  blocked: boolean;
  done: boolean;
  individual: boolean;
  updates: boolean;
  cache: boolean;
  machines: boolean;
  decisions: boolean;
  words: boolean;
}

// The control sends ONE key per toggle, so a patch is a partial of the same contract — which is
// also what the cases assert (`toEqual({ updates: false })`).
let lastPatch: Partial<Prefs> | undefined;
let currentPrefs: Prefs;

beforeEach(() => {
  lastPatch = undefined;
  currentPrefs = { blocked: true, done: false, individual: true, updates: true, cache: false, machines: true, decisions: true, words: true };
  server.use(
    http.get("/api/notifications/prefs", () => HttpResponse.json(currentPrefs)),
    http.post<never, Partial<Prefs>>("/api/notifications/prefs", async ({ request }) => {
      lastPatch = await request.json();
      currentPrefs = { ...currentPrefs, ...lastPatch };
      return HttpResponse.json(currentPrefs);
    }),
  );
});

describe("NotifyPrefsControl", () => {
  test("renders the fetched prefs onto the switches", async () => {
    render(<NotifyPrefsControl />);
    const needs = await screen.findByRole("switch", { name: /needs you/i });
    const finished = await screen.findByRole("switch", { name: /finished/i });
    const updates = await screen.findByRole("switch", { name: /a new collie version/i });
    expect(needs).toBeChecked(); // blocked default on
    expect(finished).not.toBeChecked(); // done default off
    expect(updates).toBeChecked(); // updates default on
  });

  test("toggling A new Collie version POSTs the single-key partial update", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const updates = await screen.findByRole("switch", { name: /a new collie version/i });

    await user.click(updates); // on → off

    await waitFor(() => expect(lastPatch).toEqual({ updates: false }));
    await waitFor(() => expect(updates).not.toBeChecked());
  });

  test("toggling a row POSTs the single-key partial update", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const finished = await screen.findByRole("switch", { name: /finished/i });

    await user.click(finished);

    await waitFor(() => expect(lastPatch).toEqual({ done: true }));
    await waitFor(() => expect(finished).toBeChecked());
  });

  test("the one-notification-per-agent row sits under Finished, on by default, and POSTs {individual: false}", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const individual = await screen.findByRole("switch", { name: /one notification per agent/i });
    const names = screen.getAllByRole("switch").map((s) => s.getAttribute("aria-label"));
    const at = names.indexOf("One notification per agent");
    expect(names.slice(at - 2, at)).toEqual(["Needs you", "Finished"]);
    expect(screen.getByText(/each agent that needs you gets its own notification/i)).toBeInTheDocument();
    await waitFor(() => expect(individual).not.toBeDisabled());
    expect(individual).toBeChecked();

    await user.click(individual);

    await waitFor(() => expect(lastPatch).toEqual({ individual: false }));
    await waitFor(() => expect(individual).not.toBeChecked());
  });

  test("reverts the optimistic toggle when the POST fails", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/notifications/prefs", () => new HttpResponse(null, { status: 500 })),
    );
    render(<NotifyPrefsControl />);
    const needs = await screen.findByRole("switch", { name: /needs you/i });
    expect(needs).toBeChecked();

    await user.click(needs); // optimistic → off, POST 500 → revert to on

    await waitFor(() => expect(needs).toBeChecked());
  });
});

describe("NotifyPrefsControl — the fourth switch and the panes it watches", () => {
  const ENTRIES: CacheWatchListEntry[] = [
    { id: "e1", label: "web-worker" },
    { id: "e2", label: "backend", host: "workshop" },
  ];

  beforeEach(() => {
    server.use(
      http.get("/api/notifications/cache-watch/list", () => HttpResponse.json({ entries: ENTRIES })),
      http.post<never, { id: string }>("/api/notifications/cache-watch/forget", async ({ request }) => {
        const { id } = await request.json();
        return HttpResponse.json({ entries: ENTRIES.filter((e) => e.id !== id) });
      }),
    );
  });

  test("renders six switch rows, the cache warning last so its watched panes sit under it", async () => {
    render(<NotifyPrefsControl />);
    expect(await screen.findByRole("switch", { name: /needs you/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /finished/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /one notification per agent/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /a new collie version/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /machine load stays high/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /cache about to go cold/i })).toBeInTheDocument();
    expect(screen.getAllByRole("switch").at(-1)).toHaveAccessibleName(/cache about to go cold/i);
  });

  // ADR 0084: one switch silences every machine alert rule at once. Default on.
  test("the machine alerts switch is on by default and POSTs {machines: false}", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const machines = await screen.findByRole("switch", { name: /machine load stays high/i });
    await waitFor(() => expect(machines).toBeChecked());

    await user.click(machines);

    await waitFor(() => expect(lastPatch).toEqual({ machines: false }));
    await waitFor(() => expect(machines).not.toBeChecked());
  });

  // No ask sends a notification (ADR 0179 addendum): the field `decisions` stays in the prefs, and has no switch.
  test("there is no switch for an ask, and the stored decisions field is not drawn", async () => {
    render(<NotifyPrefsControl />);
    await screen.findByRole("switch", { name: /cache about to go cold/i });
    expect(screen.queryByRole("switch", { name: /an ask marked now/i })).toBeNull();
    expect(screen.getAllByRole("switch")).toHaveLength(7);
  });

  // A needs-you push says what the agent waits on (ADR 0186): on by default, and this switch turns it off.
  test("the words switch is on by default and POSTs {words: false}", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const words = await screen.findByRole("switch", { name: /show what the agent needs/i });
    await waitFor(() => expect(words).toBeChecked());

    await user.click(words);

    await waitFor(() => expect(lastPatch).toEqual({ words: false }));
  });

  test("toggling the fourth switch POSTs {cache: true}", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    const cache = await screen.findByRole("switch", { name: /cache about to go cold/i });
    expect(cache).not.toBeChecked();

    await user.click(cache);

    await waitFor(() => expect(lastPatch).toEqual({ cache: true }));
    await waitFor(() => expect(cache).toBeChecked());
  });

  test("the Watched panes heading renders from the first frame, before the list answers", () => {
    render(<NotifyPrefsControl />);
    // Synchronous: no findBy/waitFor. The heading is part of the card's static shape (ROWS is
    // static too), so it must be there on the very first render, before any fetch resolves.
    expect(screen.getByText("Watched panes")).toBeInTheDocument();
  });

  test("two watched entries render with a remove button each, the peer one showing its host", async () => {
    render(<NotifyPrefsControl />);

    expect(await screen.findByText("web-worker")).toBeInTheDocument();
    expect(screen.getByText("backend")).toBeInTheDocument();
    expect(screen.getByText("workshop")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /stop watching/i })).toHaveLength(2);
  });

  test("tapping remove forgets the entry and its row goes", async () => {
    const user = userEvent.setup();
    render(<NotifyPrefsControl />);
    await screen.findByText("web-worker");

    await user.click(screen.getByRole("button", { name: "Stop watching web-worker" }));

    await waitFor(() => expect(screen.queryByText("web-worker")).not.toBeInTheDocument());
    expect(screen.getByText("backend")).toBeInTheDocument();
  });
});
