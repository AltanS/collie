# 0190: The trouble tally names a dialog by its outline and a send by its step

- **Status:** Proposed
- **Date:** 2026-11-29
- **Amends:** [ADR 0129](./0129-an-anonymous-install-count-on-by-default.md) (its Consequences ask a
  new field for its own record) and [ADR 0134](./0134-the-trouble-tally-names-the-dialog-by-a-hash-of-its-key-hint-row.md)
  (its "never taken over the screen" holds for the text: the new hash is over a skeleton with no text).
- **Trail:** The owner's yes to more detail in the trouble tally "if we can pass the security check
  and it's in line with what we're doing already" (2026-11-29), against seven days of rows: 269
  "Cannot read a dialog" rows, 97 Claude and 32 agy of them with no `screen`, and 82 "Send not
  landing" rows with no cause. Files: `web/src/lib/report/outline.ts` (the skeleton and the hash),
  `web/src/lib/report/trouble.ts` (`TROUBLE_STAGES`, `streakStage`), `web/src/lib/report/signal.ts`,
  `web/src/lib/report/once.ts`, `bridge/telemetry.ts` (`parseTroubleSignal`, `noteTrouble`,
  `buildPing`), `scripts/trouble-screens.ts` (the lookup), `telemetry/README.md` (the contract).

## Context

ADR 0134 names a dialog by a hash of its key-hint row, behind a gate that refuses any row that could
hold a person's words. A dialog whose card has no such row counts with no name at all, and on 1.31.x
that was half of the Claude and agy rows. A "Send not landing" row says only the agent and the
multiplexer, although the phone holds the Send Protocol's own reason code for each failed send.

The bar for both fields: nothing a person or an agent wrote may leave the machine, not even as a
hash of it. A 32-bit hash of a short text can be found by trying texts, so the input, not the hash,
has to keep the text out.

## Decision

**`outline`, on a `dialog` row.** 8 lower-case hex characters, FNV-1a 32 over a skeleton of the rows
the card was drawn from (the last 12 non-blank rows, the signature's rows). Each row becomes one class
word from a closed set: `blank`, `rule`, `option`, `check`, `cursor`, `keys`, `text`. Only an
`option`, `check` or `keys` row keeps words, and only those of one fixed list of 22 key names and
dialog verbs (`esc`, `enter`, `tab`, `space`, `ctrl`, `shift`, `yes`, `no`, `allow`, `deny`, `always`,
`cancel`, `select`, `submit`, `continue`, `back`, `skip`, `approve`, `reject`, `trust`, `exit`,
`confirm`), whole words, lower case, in order. A cursor row, a text row and a prompt echo keep no word.
Every other word, number, path and sign is dropped before the hash. A text row after a text, option,
checkbox or cursor row folds into it, and adjacent key-hint rows join, so wrapping and a moved cursor
keep the outline. The first hashed line is `outline/1`, so a change to the rules moves every hash.

**`stage`, on a `send` row.** The reason code of the newest failed send of the streak that offered
the card, when it is one of the reasons that count toward the card (`TROUBLE_STAGES`, derived from the
one table in `trouble.ts`). Any other value is absent, never `other`.

**The wire.** The ping becomes `v: 4`: v3 plus the two optional row fields. The bridge reads `outline`
only on a dialog row in `^[0-9a-f]{8}$`, `stage` only on a send row from the list; anything else is a
400 at the route and a dropped row in the state file. The tally is keyed by both; the caps stay. A row
without them is byte for byte a v3 row. The phone's once-a-day mark keys a dialog by its outline too.
The receiver accepts v4 before a bridge sends it.

## Notice

0129 asks a new field for a visible notice. This change adds no notice and no string to the app: the
Telemetry card already shows the exact next message, and `docs/security.md`, `telemetry/README.md`
and the CHANGELOG name both fields. Whether a soft notice is shown, as for 0134, or the exception of
the v3 amendment is taken again, is the owner's call before the release; until then this record is
Proposed.

## Consequences

- **A count names the dialog's kind even with no key-hint row.** `bun scripts/trouble-screens.ts
  --outline` looks an outline up in the fixtures or a lab's captures. Two dialogs with the same
  row classes and the same listed words share an outline; the screen hash, when present, still tells them apart.
- **The window's top is part of the outline.** The 12 rows can start inside the transcript above a
  dialog, so one dialog can give a few outlines. That costs rows of the tally, never privacy.
- **The listed words are the leak, and they are bounded.** An outline can say that an option row held
  `yes` or `always`. A word added to the list changes what can leave; it needs this record amended.
- **A stage names Collie's step, never the agent's.** It is a code the bridge wrote on a receipt.
