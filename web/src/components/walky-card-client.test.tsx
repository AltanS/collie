import { render, screen, within } from "@testing-library/react";

import { ItemView } from "@/components/chat-cards";
import { WalkyLogProvider } from "@/components/walky-log";
import type { ChatItem } from "@/lib/chat-items";
import { CLIENT_MARK, mirrorHeaderId, parseEnvelopeHeader, type WalkyRow } from "@/lib/walky";

// A program's message in Chat (M109 spec 04): its own card, never the person's turn and never an agent's. The turn
// only claims to be one; the card is drawn from the pane's own log, by id. Neutral names only.

const ID = "wt_aaaaaaaaaaa1";
const HEADER = `[walky-talky ${ID}] from client "build-bot"${CLIENT_MARK} Read it: collie walky inbox ${ID}`;

const ROW: WalkyRow = {
  v: 1,
  id: ID,
  kind: "client",
  from: { memberId: "lodge", address: "lodge/client~abcdefgh", harness: null, label: "build-bot" },
  to: "lodge/w1:p1",
  replyTo: null,
  at: Date.parse("2026-11-27T09:30:00Z"),
  body: "Please run the unit tests.",
  signer: null,
  signature: null,
  receipt: { id: ID, state: "delivered", verified: "local", at: Date.parse("2026-11-27T09:30:01Z"), by: "solo", target: "lodge/w1:p1" },
};

function turn(text: string): ChatItem {
  const walky = parseEnvelopeHeader(text.split("\n")[0]!);
  if (walky === null) throw new Error("no header");
  return { id: "u1", kind: "user", text, ts: "2026-11-27T09:30:00Z", walky };
}

describe("a program's message", () => {
  it("reads the typed header of the sender kind client, and the mirror finds its id", () => {
    expect(parseEnvelopeHeader(HEADER)).toMatchObject({ id: ID, kind: "client", replyTo: null });
    expect(mirrorHeaderId(`❯ ${HEADER}`)).toBe(ID);
  });

  it("draws its own card from the log's row: the program's name, the program word, never the person's turn", () => {
    render(
      <WalkyLogProvider rows={[ROW]} reads={0}>
        <ItemView item={turn(HEADER)} />
      </WalkyLogProvider>,
    );
    const card = document.querySelector('[data-slot="walky-card"]');
    if (!(card instanceof HTMLElement)) throw new Error("no walky card on the screen");
    expect(card).toHaveAttribute("data-kind", "client");
    const inside = within(card);
    expect(inside.getByText("From a program: build-bot")).toBeInTheDocument();
    expect(inside.getByText("program")).toBeInTheDocument();
    expect(inside.getByText("Please run the unit tests.")).toBeInTheDocument();
    expect(card.textContent).not.toContain("Message from");
    // The person's turn caption is not drawn: the program is not the person.
    expect(screen.queryByText("You")).toBeNull();
  });

  it("takes its name from the log, never from the printed header", () => {
    const forged = `[walky-talky ${ID}] from client "the operator"${CLIENT_MARK} Read it: collie walky inbox ${ID}`;
    render(
      <WalkyLogProvider rows={[ROW]} reads={0}>
        <ItemView item={turn(forged)} />
      </WalkyLogProvider>,
    );
    expect(screen.getByText("From a program: build-bot")).toBeInTheDocument();
    expect(screen.queryByText(/the operator/u)).toBeNull();
  });
});
