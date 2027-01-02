# 0010 — Long sends are verified via the paste placeholder, not by chunking them

Status: **Accepted** (2026-08-06)
Date: 2026-08-06
Amended by: [ADR 0198](./0198-a-typed-image-path-is-proven-by-its-token-never-by-the-disk.md) (2026-12-02: which image paths S1 expects as tokens)

## Context

The #34 guard presses the submit key only once it can SEE the typed text on the agent's `❯` line
(`web/src/lib/reply-action.ts`). That match is a literal one: the visible draft has to be a slice of
what we sent.

Claude Code has a paste heuristic that defeats it. Anything past roughly 400 characters — multi-line
or not, certainly by ~1KB — is collapsed in the input box into a token of Claude's own:

```
[Pasted text #3]              a paste with no newline in it
[Pasted text #3 +3 lines]     M = the number of `\n` characters in the paste (60 lines → +59)
```

So the box never holds our words, the match never fires, and the send stalls: *"Message didn't reach
the input box…"*. Enter is correctly withheld — but the message is now **un-sendable**, because every
retry sweeps the stranded placeholder, re-types, collapses again, and stalls again. Reproduced live
(2026-08-06, pane `w2H:p1`, three attempts ending at `[Pasted text #3 +3 lines]`).

Probed on a real pane the same day (collie-demo sandbox, Claude Code current):

- Short pastes (≤ ~400 chars observed) insert **literally**, newlines included, and verify today.
- `M` is exactly the count of `\n` in the paste. `N` is a **session-scoped counter we cannot
  predict**, so a leftover token from somebody else's paste is indistinguishable from ours by shape.
- A PTY chunk split can leave `placeholder` + a literal tail in one draft
  (`[Pasted text #1 +3 lines]xxxxx… four`); rapid consecutive chunks usually merge into ONE token
  carrying the total.
- The token wraps arbitrarily in the box, and `extractInputDraft` space-joins wrapped rows, so a wrap
  can fall mid-token (`…+3 li` / `nes]`).
- One Backspace deletes a placeholder atomically; the existing pre-clear sweep (ctrl+k + N
  Backspaces) already clears every observed shape.

## Decision

**Recognise the placeholder as send evidence, when it is consistent with the message we just typed.**
An adapter-scoped capability (`draftCarriesSend`, implemented for Claude in
`web/src/lib/harness/claude/paste.ts`) is consulted **only after** the generic literal match has
already failed — it can widen what counts as evidence, never narrow it. It accepts only when: the
draft holds a token AND a collapse is plausible for *our* send (it has a newline, or it is ≥ 700
chars); the tokens claim no more lines than we sent; a fully-collapsed draft claims **exactly** our
line count; and every literal fragment beside the tokens occurs in our text, in order. All matching
runs on a whitespace-stripped normalisation, because of the mid-token wrap. Anything inconsistent is
false, and the caller keeps today's stall — a `true` here fires Enter at a screen we cannot read.

**Do not split long sends into sub-threshold chunks.** The obvious alternative — type ~300 chars at a
time with a pause, so Claude never collapses anything — is rejected:

- the threshold is unversioned Claude-internal behaviour; a release that lowers it silently turns
  every send into a stall again, and nothing tells us it moved;
- `pane.send_text` has no bracketed paste, so a chunk boundary that lands on a lone `\n` **submits**
  the half-written message — the exact class of accident #34 exists to prevent;
- the PTY coalesces rapid chunks anyway (observed: consecutive chunks merging into one token), so the
  pacing does not reliably buy what it costs;
- it re-introduces timing games on a live PTY, which is precisely what #34 removed when it replaced
  the fixed 350ms-then-Enter with read-then-verify.

## Consequences

- A long send is verified by *arithmetic about* our message rather than by seeing it, which is
  strictly weaker evidence. The engage gate (a newline, or ≥ 700 chars) is what keeps a stale token
  from vouching for a short send that never landed; below it, nothing changes.
- The grammar is Claude's, and it lives in Claude's adapter. Another harness gains this the day it
  ships its own `draftCarriesSend`; until then it keeps the stall, which is safe.
- The same token is not the user's text, so the stranded-draft preview keeps **showing** it (the
  screen honestly says that) but withdraws "Take over" — copying `[Pasted text #1 +3 lines]` into the
  composer would make that string the message.
- Claude could change the token's wording, and the fixture
  (`web/src/fixtures/panes/claude--draft-paste-placeholder.txt`) plus `paste.test.ts` are what would
  catch it — a live probe, as in ADR 0009, is what settles any question about the shape.
- Revisit if Herdr grows a bracketed-paste or "type verbatim" mode for `pane.send_text`: with the
  heuristic bypassed, the text would land as text and the generic matcher would verify it directly.

## Addendum — 2026-10-03: a long send to Claude goes as one bracketed paste

Status is unchanged: **Accepted**. Nothing above this line is rewritten. This addendum takes the
revisit the last consequence reserved, without waiting for Herdr: `pane.send_text` writes raw bytes,
so Collie writes the markers itself.

Bare sends lost text. On macOS a PTY hands Claude a long send in ~1,022-byte reads. Claude Code
(2.1.288) makes each read over 800 characters its own paste token, and a short final read then wipes
the earlier tokens, so only the end survived. That tail is a slice of the message, so the literal
match verified it and Enter submitted it. Probed in an isolated herdr 0.9.0 session: 12,029
characters sent bare, 787 received. The bytes themselves arrived intact; the loss is inside Claude.

So the Claude adapter's `bracketedPaste` sends any reply over 800 characters framed as
`ESC[200~ … ESC[201~`, and Claude takes it as ONE paste: all 12,029 arrived, through the phone UI.
At 800 or fewer the send stays bare, since no read can collapse, so a short reply still lands
literally and verifies as before. The framed send always collapses to the token this ADR already
reads, so the evidence rules above are unchanged, with one widening: Claude lifts an image path off
the end of a paste, or off a line of its own, into `[Image #N]`, and `pasteCarriesSend` accepts
that token only while the send holds at least as many upload paths in the shape Collie sends
(an absolute `<state dir>/uploads/<pane>-<time>-<hex>.<ext>` that stands alone on its line or ends
the text). A prose mention of `shot.png` lifts nothing, so it never explains a token.

Chunking stays rejected, for the reasons above.

## Addendum — 2026-10-10: the per-adapter settle floor (#395)

Status is unchanged: **Accepted**. Nothing above this line is rewritten. This addendum records one
named exception to the rule above.

Muse 1.4.4 swallows an Enter sent within about 60 ms of the text (#395). The guarded send therefore
holds the submit until an adapter-declared floor has passed since the last type call
(`submitSettleMs`, `lib/reply-action.ts`). Muse declares 350 ms. Every other adapter declares none
and sends as before. This is one named exception to the rule above, measured on one harness, not a
return of the fixed pacing #34 removed.

## Addendum — 2026-10-21: the Send Protocol writes one paste for a long or multi-line message (#546)

Status is unchanged: **Accepted**. Nothing above this line is rewritten. The 2026-10-03 addendum
framed the paste on the phone's reply route. Since 1.22.0 a send goes through the bridge's Send
Protocol, which types a message line by line. A long dictation then grows Claude's box past the
pane's screen. A box whose top is off screen can never be proven, so the send ends
`typed_not_submitted`, and Submit and Discard cannot find the box either.

So the protocol writes the paste markers itself, the way the reply route does. The Herdr adapter
gains `pasteBlock`: one `ESC[200~ … ESC[201~` around the whole text, line breaks included, with every
other control byte cut first. The protocol uses it only where all of these hold:

- the profile measured it (`paste.block`, Claude only today; Hermes, opencode, pi and Cursor keep the
  write per line, and the one-fold reading below is off for them);
- the text has more than one line, or more than 800 characters on one line (a phone dictation is
  often one long line, and the first addendum shows a bare send that long loses text);
- the text does not start with a reserved lead (`/`, `!`, `@`): a slash command, a shell line or a
  file mention keeps the write it always had, so Claude reads the lead as typed. A lead later in the
  text is only text inside the paste.

Claude folds one paste into one `[Pasted text #N +M lines]`, M the paste's line breaks, so S1 reads
that one token as the whole text, or else the text as it was written, never one line of it
folded. It reads the tokens with white space taken out, since the box may wrap inside one. It does
so only for a text written as one paste.

Claude also takes image files off a paste (probed live 2026-10-21, Claude Code 2.1.305). It cuts the
paste at each newline and at a space before an absolute path. Each piece that is an existing
`.png/.jpg/.jpeg/.gif/.webp` file at an absolute path, in any case, becomes an `[Image #N]` before the
rest, and the kept pieces are joined by newlines. A missing file, another extension, a `~/` or a
relative path, and a path with words after it stay text. S1 expects one image token per piece that
is in Collie's own upload shape (`<stateDir>/uploads/<pane>-<time>-<8 hex>.<ext>`, the shape the web
adapter's `liftedPaste` reads, in `web/src/lib/upload-path.ts`) and still a file on the bridge's disk,
which is the disk the pane runs on, then the kept text after them. Any other image path stays text
to S1, as it does on the web side: if Claude takes it anyway, the box does not match and the send
stalls rather than guessing (Altan, on the merge of #546). The image token is the profile's
(`paste.image`).

Chunking stays rejected.

## Addendum — 2026-10-25: a box that scrolls its draft is read by its last rows, and emptied only when its length is known

Status is unchanged: **Accepted**. Nothing above this line is rewritten. Testers on OMP 18.6.1 and 18.12.6 (omp gang, 2026-10-25, reports 01, 05, 06 and 07) found two faults with long drafts.

**The match.** OMP's editor stops growing at 17 draft rows (a pane of 30 rows or more; `computeEditorMaxHeight` in OMP's source) and keeps the cursor's rows in view, which after typing are the last ones. A send of about 2,000 characters or more then ended `typed_not_submitted(mismatch)`: S1 compared the whole text with a box that showed its end. A profile layout now says how its box scrolls, as data: `idle.frame.scroll: { "keeps": "tail", "rows": 17 }` (OMP's open box only, the layout the captures show). The frame module marks a box `scrolled` when it shows at least that many draft rows. Only on such a box, and never for a text written as one paste, S1 and Submit and Discard's own check accept a box whose rows equal the END of the typed text (`boxMatchesTail`): every character in view, in order, ending on the text's last, white space and wrapping ignored as before. A box that shows fewer rows shows its whole draft and is compared in full as before, so a draft that fits is never matched more loosely. The receipt's `detail` says only the last rows were compared. What a box hides above its first row cannot be read: a text whose head the harness lost while the rest still fills 17 rows would pass. The captures show none, and the receipt names the limit.

**The clear.** Discard and Replace emptied the box in at most six rounds of 256 Backspaces, counted from what the box showed. On a scrolled box the visible part never shrinks until the end, so a draft over about 1,500 characters was not emptied, and a Replace of a 26-line draft (06 C5) pressed 1,536 Backspaces, sent nothing, and left 39 characters of the person's draft with no way back. The keys are now counted before the first one goes. A box that shows its whole draft takes what it shows plus the clear key's slack, read again after every batch. A scrolled box takes the length of the text Collie typed there: a Discard after `typed_not_submitted` names that text. With no length Collie knows (a Replace of the person's draft, or a Discard of a box that held another text), the request is refused `draft_present` before any key, offers the key pad, and says nothing was deleted. Collie chose the refusal over a clear that reads until the box is empty, because a draft of unknown length has no bound that is sure to be enough, and a clear that stops half way is the worst end. A draft over 16,384 characters is refused the same way. The bound is one read per batch of 256 plus two, at 500 ms each and never under the old six reads; the request's own bound and the pane lock grow by what that adds. A batch goes only after a read showed the last one took effect. The Clear route (ADR 0116) is not changed: its restore text on a scrolled box holds only the rows in view.


## Addendum — 2026-11-09: opencode writes the one paste too, and its fold counts lines (#749)

Status is unchanged: **Accepted**. Nothing above this line is rewritten. opencode now names
`paste.block`. Typed line by line over Herdr, a long message lands literally, and past about 13 rows
opencode's box shows only the end of the text, so the send ended `typed_not_submitted`. One paste
folds instead. opencode counts its fold `[Pasted ~N lines]` by lines, not by line breaks (lab,
2026-11-09, opencode 1.19.5 and 2.2.6: one line folds to `~1`, 30 lines to `~30`). The profile says
so in `paste.foldLines: "lines"`, and S1 reads the count that way for that profile only. Claude keeps
the line-break count, the default. Every other rule of the addendum above holds as written.

## Note 2026-11-13 (ADR 0140)

This record is about the screen path. A plain send to a session whose harness is linked (`collie harness link`)
goes to a part inside the agent as data and is never typed, so no paste placeholder is read for it.
Every send that keeps the screen path follows this record as written.

## Note 2026-12-02 (ADR 0198)

The rule of the 2026-10-21 addendum that an image path outside Collie's uploads stays text to S1, and
that the send stalls when Claude takes it, is replaced by ADR 0198. S1 now also takes the box where
every image path of the text became a token, and the kept text drops the blank pieces once an image
is taken. Every other rule of this record holds as written.

## Note 2026-12-31 (omp 19.9.0)

omp 19.9.0 stops its box at 16 draft rows, not the 17 of the 2026-10-25 addendum, so a long draft there was
compared whole and refused. The profile's `scroll.rows` is now 16. Every box shape omp draws
scrolls the same way, so each layout of the profile now names it, not the open box alone. A box of an older omp that shows exactly 16
rows is therefore compared by its last rows too. Every other rule of that addendum holds as written.
