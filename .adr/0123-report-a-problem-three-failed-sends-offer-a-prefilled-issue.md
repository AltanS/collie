# 0123: Report a problem, three failed sends offer a prefilled issue

- **Status:** Accepted
- **Date:** 2026-10-25
- **Related:** [ADR 0034](./0034-collie-collects-nothing-and-opt-in-is-the-ceiling.md), now a stub
  whose rule [ADR 0129](./0129-an-anonymous-install-count-on-by-default.md) holds: a person may send a
  report as a prefilled GitHub issue that they open and submit themselves. Collie makes no call and
  collects nothing there, so nothing about collection changes.
- **Trail:** `web/src/lib/report/trouble.ts` (the rule) · `web/src/lib/report/store.ts` ·
  `web/src/lib/report/body.ts` (the issue text and the link) · `web/src/components/report-card.tsx` ·
  `web/src/components/report-sheet.tsx` · `web/src/components/report-control.tsx` ·
  `bridge/report.ts` · `GET /api/report/context` in `bridge/server.ts` ·
  `.github/ISSUE_TEMPLATE/from-app.yml` · the playground's "Report a problem" section ·
  [ADR 0034](./0034-collie-collects-nothing-and-opt-in-is-the-ceiling.md) ·
  [ADR 0122](./0122-a-queued-message-is-a-card-until-the-journal-shows-it.md)

## Context

When an agent changes how it draws its screen, Collie's reader can stop finding the input box. The
person at the phone then sees sends fail, one after another, with a reason each time. Until now the
only way to tell us was the bug form, which asks for a `herdr pane read` file made at a desk. Most
people do not do that from a phone, so the reports came late or not at all, and the Send Protocol
already holds most of what a report needs: each send has a request id, an outcome, a reason, the
keys Collie pressed and the gaps between them.

ADR 0034 says Collie collects nothing. That stays true. This ADR adds a way for a person to send a
report themselves, through GitHub's own form, after reading every word of it.

## Decision

### The rule

The phone keeps one streak per pane, in memory. It reads only the receipt's outcome and reason, never
the harness name, so a new harness needs no change here.

- An outcome of `sent`, `effective` or `steered` ends the streak.
- `held`, `cancelled`, `discarded` and `expired` neither count nor end it.
- `refused`, `typed_not_submitted` and `unknown` count when their reason points at Collie:

| counts | why |
| --- | --- |
| `probe_failed`, `not_free`, `unconfirmed`, `stale_surface`, `bound`, `write_failed` | Collie could not read or write the box |
| `mismatch`, `changed`, `modal_cue`, `stale_token`, `submit_failed`, `unreadable` | the text went in and Enter did not follow |
| `crash`, `lost_lock`, `no_evidence` | Collie lost track of its own send |

| does not count | why |
| --- | --- |
| `id_reused`, `busy`, `draft_present`, `reserved_lead`, `pane_gone`, `multiline`, `turn_running`, `steer_unsupported`, `steer_not_allowed` | a guard did its job, or the state is the person's |
| `dialog_open`, `dialog_after_enter` | a dialog is on screen, and the phone shows it already |

The cap's `unconfirmed` (a confirm the person owes) does not count. A `typed_not_submitted` or
`unknown` with no reason counts; a `refused` with no reason does not. Both tables are typed as a
`Record` over `SEND_OUTCOMES` and `SEND_REASONS`, so a new outcome or reason fails `tsc` until
someone decides its row.

A request id counts once, so a retry that gets the stored receipt back is the same send. A counted
failure more than ten minutes after the one before it starts a new streak.

**Three counted failures in a row** float a card above the composer: "Sending failed 3 times. This
may be a bug." It sits in the floating column with the held and draft cards, so it takes no space. It
has Report and a cross. The cross keeps it closed on that pane until the streak ends. The card never
resends, retries or types. The phone also keeps the last 20 offered streaks for 7 days in
`collie:report-episodes:v1` (pane ids, request ids and codes, no text), so a report opened from
Settings can name earlier episodes.

### The sheet

One sheet, three doors: the card, "Report a problem" in the pane menu, and Settings, System. It
shows the exact text of the issue before anything leaves.

By default the report holds the Collie version and release line, the app's build, the operating
system, the multiplexer, the agent and its version from the newest receipt, the reader profile and
its status, and for each failing send its time, outcome, reason, request id, mode, keys, gaps and
detail. The last line is a signature such as `collie-sig: send/probe_failed/claude@2.1.291/herdr`,
which "Already reported?" searches for. It never holds what was typed or the screen.

Two switches add more. Both are off each time the sheet opens.

- **Include what I typed** adds, per send, the line Sent kept for it. The bridge already dropped a
  line that looks like a secret and masked the rest, so this adds no new filter. The switch shows only
  when a listed send kept a line.
- **Include the screen** reads the pane's last 40 rows. The switch shows only when the pane has a
  screen (a program session has none).

**Open on GitHub** is a plain link to `https://github.com/AltanS/collie/issues/new?template=from-app.yml`
with `title` and one parameter per form field id (`what-happened`, `sends`, `setup`, `screen`). It
opens in the person's own browser, where their own login and GitHub's form are the last check.
**Copy report** copies the same text, nothing cut. The form carries the `from-app` label itself,
because a `labels` URL parameter needs triage rights on the repository.

### The one route

`GET /api/report/context?pane=<id>[&screen=1]` is the only new bridge route. It sits behind the
paired-device read gate, answers the setup half without `pane`, 404s a pane the session does not
show, and 400s `screen=1` on a pane with no screen. The screen is the last 40 rows with SGR stripped
and **always** run through the bridge's secret mask, whatever `COLLIE_REDACT` says. The route changes
nothing, stores nothing and writes no audit line. The receipts the sheet lists come from the existing
`GET /api/send/receipts`, which now also returns the profile id and status.

### Settings

Settings, System has "Offer a report when sending fails", on by default and stored per device. It
turns off the card only; the pane menu and Settings still open the sheet.

## Consequences

- A report reaches us from the phone with the codes that explain it, and a duplicate is easy to find
  by its signature.
- Nothing leaves the phone without two taps (Report, then Open on GitHub or Copy report), and what
  leaves is what the sheet showed. Collie holds no GitHub token, and the page's `connect-src 'self'`
  stays as it is: the phone never calls GitHub, it opens a link.
- The sheet's code loads on its first open, so it does not ride the main bundle.

## Known limits

- **A crew member's pane gets no card and no menu row.** The route answers this machine's panes only
  and refuses a member (400). Member panes are the next slice.
- **A durable or program session's composer does not count sends.** Its pane menu still opens the
  sheet, with receipts and no screen.
- **A long report is cut to fit the link.** GitHub answers 414 above about 8 KB, so the link stays
  under 6,000 characters. The sheet cuts screen rows from the top first, then the oldest sends, then
  halves the note, and says what it cut. The signature line is never cut. Copy report keeps it all.
- **The words of the issue are English** in every locale, so a report reads the same to the
  maintainer whatever language the phone uses. The sheet's own words are translated.
- **The form must be on the default branch** before the link prefills it. Until then the link opens
  GitHub's new-issue page without the form.

## ADR 0034

ADR 0034 stands. This adds no outbound call from Collie and no collection: the person opens GitHub's
form in their own browser and submits it, the same channel as the bug form, made easier to fill.
0034 now points here.

## Amendment, 2026-10-28: a fourth door on the unread-dialog card

Issue #554 (@leftos) asked for a way to capture what the phone saw when it shows "Collie cannot read
this dialog" ([ADR 0053](./0053-an-unread-dialog-still-has-a-way-out.md)). The card now has Report a problem, which
opens this sheet with the target `kind: "unread-dialog"`. The sheet above counted three doors (the card
after failed sends, the pane menu, Settings); this is the fourth, and like the pane menu it shows on
this machine's panes only.

- **The trouble is the screen, not a send.** The title reads `Cannot read a dialog: <harness>
  <version>, <mux>`. The trouble field holds the card's reason line, the key it offers, and what
  each of the adapter's dialog detectors answered on that screen: `found`, `null` or
  `threw: <message>`. Each adapter names its own detectors (`HarnessAdapter.dialogDetectors`), and
  the unread-dialog pass runs them on the screen it gives a card and keeps the answers on the card's
  model (`UnreadDialogModel.verdicts`). Shared code holds no harness name. The signature is
  `collie-sig: dialog/unread/<harness>@<version>/<mux>`.
- **"Include the screen" starts on for this door.** A reader bug needs the screen. The screen is the
  one the route above answers, always masked, and the preview shows it in full before anything
  leaves; the person can switch it off. The rows the phone itself parsed are not added: they did not
  pass the bridge's mask, and the phone has no copy of it.
- **The setup adds what only the phone knows:** the app's build id, the bridge's build id as the
  phone last saw it, the user agent, the viewport and whether the app runs installed. Reports about
  sends keep their setup as before.
- **Phone only.** No new disk write, no new route, no new verb: the issue's proposed report folder
  under the state directory, a `collie reports` verb and a per-harness verdict probe on the bridge are
  not taken. The existing read-gated `GET /api/report/context` is the one read.
- The issue form's second field is now labelled "What went wrong", since it holds either the sends or
  the dialog. Its id `sends` stays, so the prefill and older links still fill it.

## Amendment, 2026-10-29: the setup block carries the doctor's send rows

M71 spec 05. A maintainer reading an issue about failed sends needed `collie doctor --json` from the
reporter to see why. The setup block now carries those facts itself.

- **What it carries.** The doctor's `sends-<harness>`, `holds-<harness>` and `screen-<harness>` rows,
  one line each, `<status> <check>: <detail>`, under a `doctor` key, in the doctor's order. From a
  pane, every such row for the pane's harness (a bare shell is the doctor's `-`). From Settings, with
  no pane, every such row that says more than "nothing here" (a harness with no sends, no hold open,
  no stale screen is left out). The row that says no hold is open is never carried.
- **Where it comes from.** The one route above, `GET /api/report/context`, answers an optional
  `doctor` array of `{ check, status, detail, harness }`. The bridge builds it with the same function
  `collie doctor` calls (`cli/send-findings.ts`), over its own state dir, when the route is called and
  never on a poll. It reads files only and spawns no `collie doctor`, which would probe the network
  and the crew. A bridge with the Send Protocol off, or a read that throws, leaves the field out and
  answers as before. An older phone ignores the field.
- **What it never carries.** No text, no held text and no typed line: the held files keep the text
  in plain form, and the rows name a hold by its age, cause and request id only. No remedy, because a
  remedy is advice for the person at the machine. The `collie doctor --json` array keeps its shape.
- **The person reads them.** The rows sit in the preview like every other line of the setup, before
  anything leaves. No new route, form field or collection.
- **The link's length.** `fitLink` cuts these rows after the screen and before the oldest sends:
  `screen-*` rows first, then `holds-*`, then `sends-*`. The sheet says how many it left out, and
  Copy report keeps all of them.

## Amendment, 2026-11-25: the send line names the menu sign

A send refused `menu_open` keeps which sign of the generic menu sign fired and on which screen row
(`menuSign: { kind, row }`, M102 spec 12). The send line now prints it as `sign=<kind>@<row>`, after
`saw=`, by kind and row number only, never a character of the screen, and a kind the app does not
know prints nothing. The link's length rule and its cutting order are unchanged.

## Amendment, 2026-11-25: the screen's shape, on by default

The owner decided this on 2026-11-25. The rule above, "It never holds what was typed or the screen",
changes: **a report from a pane holds the shape of the screen by default**. It never holds what was
typed, and it holds the words of the screen only when "Include the screen" is on.

- **What the shape is.** The pane's last 40 rows with every letter of any script made `a` or `A` (the
  wide `ａ` / `Ａ` for a two-column letter), every digit made `0` (`０` when wide) unless it is the one
  ASCII digit of its token and no other one-digit token stands beside it with only white space between
  (so the `1.` of a menu and the `2` of `v2` stay, and `10.0.0.5`, `12:34`, `30 12 34 56` and `4 9 3`
  become zeros; a token is a run with no white space, box glyph, quote or bracket, and the rule holds on
  the input's tokens and on the output's), and each path, URL, e-mail address and long token that mixes
  letters and digits filled with `a` to its width. The secret mask (`redactText`) runs first. Box drawing, glyphs,
  punctuation, emoji, spacing, the row count and the colour and weight of every run stay. Each
  character keeps its display width, so every glyph keeps its column.
- **Where it is made.** In the bridge, by one function (`blankRow` in `bridge/report-shape.ts`).
  Unblanked rows never leave the bridge for this feature: the phone gets the blanked rows and the
  packed form, checks both (`readVariant` in `web/src/lib/report/shape-format.ts`), and never blanks
  or unpacks. A property test runs it over generated text of every script and over every stored
  fixture screen.
- **Which screen.** When a send ends `refused`, `typed_not_submitted` or `unknown`, the Send Protocol
  keeps the blanked shape of its last read in a ring of 8 for the whole bridge, in memory only, never
  on disk, dropped with its pane or a new generation of it. The report asks for it by the request ids
  it lists (`GET /api/report/context?pane=<id>&shape=1&request=<id>`, the same gate as `screen=1`),
  and falls back to the screen now. The field's header says `at=refusal` or `at=report`.
- **What it carries beside the rows.** A `reader:` line of codes and row numbers only: the read source
  (`styled`, `unstyled`, `partial`), the profile, its status and range, the pane's version, the frame
  rows, the placeholder, the cue kinds by row, the cue strength and the menu sign by row. The phone
  prints each word against a closed list or a short pattern. The send line gains the receipt facts that
  hold no text: `cap=`, `draftSeen`, `textAlreadyTyped`, `late=`. Never the rows hash, the text length
  or a binary path.
- **How it travels.** In a new form field `shape`: a header (`shape1 cols=… rows=…/… at=… h=…`), the
  `reader:` line and the body as JSON, raw deflate, base64url; the hash is the first 16 hex of SHA-256
  over the body. The bridge packs it at 40, 30, 20 and 10 rows. The sheet shows the blanked rows
  readable, says that they travel packed, and the preview shows the packed line as it leaves.
- **The link's length.** `fitLink` cuts the shape after the screen and the doctor rows and before the
  sends: a smaller size each time (rows leave from the top, so the rows near the box stay), then the
  `reader:` line alone. `ISSUE_URL_MAX` and the rest of the order are unchanged.
- **The switch.** "The screen's shape: its lines, symbols and colours. Every letter becomes a, and long
  numbers become 0." It starts on from every pane door (the card, the pane menu, the unread-dialog
  card) and is absent from Settings, which has no pane. The two other switches start as before.
- **What the shape can still reveal.** The layout of the screen (which program draws it, its boxes and
  menus), the width of every word and so the length of a short line a reader may guess, the case of
  letters, a digit that stands alone in its token (a menu number, a version's last part), that a path, a URL or an address stood at a place and how long
  it was, the person's colour theme, and the emoji and glyphs on the screen. The person's draft in the
  box is blanked like every row, and its width stays. A sign-in field's rows are left blank. The person
  reads the rows in the sheet before anything leaves.
- **The decoder.** `bun scripts/report-shape.ts <file or ->` prints the rows with their styles as a
  fixture skeleton. It refuses a bad header or hash, a body over 64 KB unpacked, an escape, a letter
  other than `a`, `A`, `ａ`, `Ａ`, and a digit other than zero that is not alone in its token or stands
  beside another one-digit token. It parses JSON and
  runs nothing from the input.
- **The digit rule, sharpened the same day** (the lead's security read). A first build kept every run
  of one or two digits, so an address such as `10.0.0.5`, a date, a time, a port and a phone number
  written in pairs left the machine whole. Now only a lone digit stays, as above. `4s` beside `5h`
  becomes `0a 0a`; a spinner's count beside another one-digit token is zeros too.
- **Also, the same day:** a `code_rejected` send's report prints the fixed sentence "The agent did not
  take the code." in place of the bridge's detail, which is the agent's own error row off the screen.
  The phone's refusal notice still shows that row.
