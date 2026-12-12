import { Icon } from "@/components/icons/icon";

import { Badge } from "@/components/ui/badge";
import { useWalkyLive, useWalkyLog, useWalkyOpen, useWalkySelf } from "@/components/walky-log";
import { WalkyBodyText } from "@/components/walky-name-chip";
import { WalkyIcon } from "@/components/walky-icon";
import { useLocale } from "@/hooks/use-locale";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { clockTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { remoteMachineOf, signerOf, verifiedWord, walkyKindWord, type WalkyKind, type WalkyRow } from "@/lib/walky";
import { senderNameOf } from "@/lib/walky-names";
import { cn } from "@/lib/utils";

// A walky talky message, drawn as Chat's "Message from <label>" card (M62 spec 05).
//
// ── THE CARD DRAWS THE LOG'S ROW, NEVER THE PRINTED ENVELOPE ──────────────────
// The agent that received the message sees a header line and a body, and an agent can print the
// same two lines itself. So the turn only EARNS this card when the pane's walky list holds its id
// (components/chat-cards.tsx decides), and then the card draws what the log says: its kind, its
// label, its body and its reply link. A forged header that borrows a real id still shows the real
// message, and one with no real id never gets here.
//
// ── THE HEAD NAMES A MACHINE THAT IS NOT THE PANE'S OWN ───────────────────────
// Two sessions can carry one label on two machines, and "Message from walky-live" then reads as a
// message from itself. When an agent's address names another machine than this pane's (`remoteMachineOf`),
// the head says "Message from <label> on <machine>". The footer keeps its "signed by" word.
//
// ── THE HEAD NAMES THE SESSION, NOT ITS ADDRESS (M80 spec 12) ─────────────────
// The sender reads as the name of the live pane that holds its address (`senderNameOf`, which is
// `paneName` underneath), so a renamed session shows its new name on an old message. With no live pane
// the head keeps the log's label. An address in the body that names a live pane reads as that pane's
// name too (walky-name-chip.tsx); here the card is often one button, so the name is quiet text and the
// Messages sheet it opens holds the tappable one. The footer's "in reply to" names the sender and the
// time when the log holds that message, else it prints the id as it did.
//
// ── TWO KINDS, TWO TONES ──────────────────────────────────────────────────────
// `agent` is a peer's words and takes the cool info tone. `operator` is the reader's own side of the
// conversation and takes the working orange the reader's own turns wear (chat-cards.tsx, UserTurn).
// The badge says the kind in words, so colour is never the only carrier.
//
// ── A PROGRAM'S MESSAGE IS ITS OWN CARD (M109 spec 04) ─────────────────────────
// A message from a program with a `send` token (`client`) is never the person's turn and never an agent's:
// the head reads "From a program: <the token's name>" with a neutral program glyph, the badge says
// "program", and the card takes the muted tone of neither side. The name is the log's label, which the
// bridge built from the token's stored name, never the printed header.
//
// ── THE BODY SHOWS ITS FIRST THREE LINES ──────────────────────────────────────
// A brief between agents can run to a thousand characters, and the card sits in the flow of Chat. The
// body takes `line-clamp-3` (display -webkit-box, overflow hidden) and keeps `whitespace-pre-wrap`, so
// the author's line breaks still count as lines under the clamp. A body of one to three lines draws as
// it always did; a longer one is cut at the third line. The cut is paint only: the whole text stays in
// the DOM for a screen reader and for find, and the Messages sheet (walky-sheet.tsx) draws it in full.
// The tap that opens the sheet is the way to the rest, so no "more" control is added.
//
// ── NOTHING MOVES ─────────────────────────────────────────────────────────────
// The footer is always present (a `receipt` is always there), so a later receipt state changes a
// word and not a height. A uniform border and no accent edge (DESIGN.md §2).
//
// ── THE WHOLE CARD IS THE TAP TARGET ──────────────────────────────────────────
// Where the pane has a Messages sheet to open (`useWalkyOpen`), the card is ONE button: a tap anywhere
// on it opens the sheet scrolled to this message, with its Reply in reach. The card is far taller
// than 44px, so the floor is met by its box. It holds no control of its own (the reply link is words),
// which is what lets the root be a button; the same markup is a plain box where there is nowhere to
// go, so a card in History, or on a member's pane, promises nothing. The chevron is in the header only
// when it is a button, and takes the badge's right edge: the badge keeps its place either way.

const TONE = {
  agent: { box: "border-status-info/25 bg-status-info/8", head: "text-status-info" },
  operator: { box: "border-status-working/25 bg-status-working/8", head: "text-status-working" },
  client: { box: "border-border bg-muted/40", head: "text-muted-foreground" },
} satisfies Record<WalkyKind, { box: string; head: string }>;

/** The card's head: a program's name, or "Message from <sender>", with the machine when it is another. */
function headOf(row: WalkyRow, sender: string, machine: string | null): string {
  if (row.kind === "client") return t("walky.card.titleClient", { name: row.from.label });
  return machine === null ? t("walky.card.title", { label: sender }) : t("walky.card.titleRemote", { label: sender, machine });
}

export function WalkyCard({ row }: { row: WalkyRow }) {
  useLocale();
  useTabNameFirst();
  const open = useWalkyOpen();
  const self = useWalkySelf();
  const machine = remoteMachineOf(row, self);
  const live = useWalkyLive();
  const sender = senderNameOf(row, live, self).name;
  const log = useWalkyLog();
  const replied = row.replyTo === null ? undefined : log?.byId.get(row.replyTo);
  const tone = TONE[row.kind];
  const body = (
    <>
      <span className={cn("mb-1 flex items-center gap-1.5 text-[11px] font-semibold", tone.head)}>
        {row.kind === "client" ? <Icon name="command" className="size-3.5 shrink-0" aria-hidden="true" /> : <WalkyIcon className="size-3.5 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 truncate">{headOf(row, sender, machine)}</span>
        <Badge variant="outline" className="ml-auto px-1.5 py-0 text-[10px] font-medium">
          {walkyKindWord(row.kind)}
        </Badge>
        {open !== null && <Icon name="row-go" className="size-3.5 shrink-0" aria-hidden="true" />}
      </span>
      <span className="font-content line-clamp-3 whitespace-pre-wrap break-words text-sm" data-slot="walky-body">
        <WalkyBodyText text={row.body} interactive={open === null} />
      </span>
      <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted-foreground">
        <span className="tabular-nums">{clockTime(row.at)}</span>
        {row.replyTo !== null && (
          <span>
            {replied === undefined
              ? `· ${t("walky.card.replyTo", { id: row.replyTo })}`
              : `· ${t("walky.card.replyToNamed", { name: senderNameOf(replied, live, self).name, time: clockTime(replied.at) })}`}
          </span>
        )}
        <span data-slot="walky-verified">{`· ${verifiedWord(row.receipt, signerOf(row))}`}</span>
      </span>
      {open !== null && <span className="sr-only">{t("walky.card.open", { sheet: t("walky.sheet.title") })}</span>}
    </>
  );
  const common = {
    "data-slot": "walky-card",
    "data-kind": row.kind,
    "data-verified": row.receipt.verified,
    "data-id": row.id,
  };
  if (open === null) {
    return (
      <div {...common} className={cn("rounded-md border px-3 py-2", tone.box)}>
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      {...common}
      onClick={() => open(row.id)}
      className={cn(
        "block min-h-11 w-full rounded-md border px-3 py-2 text-left transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        tone.box,
      )}
    >
      {body}
    </button>
  );
}
