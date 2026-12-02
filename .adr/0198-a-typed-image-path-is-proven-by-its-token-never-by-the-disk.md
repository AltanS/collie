# 0198: A typed image path is proven by its token in the box, never by a look at the disk

- **Status:** Accepted
- **Date:** 2026-12-02
- **Amends:** [ADR 0010](./0010-long-sends-are-verified-via-the-paste-placeholder.md): the 2026-10-21
  addendum's rule that an image path outside Collie's uploads stays text to S1.
- **Trail:** pull request #694 (@eseninik, 2026-11-05), which measured Claude Code 2.1.306 and proposed
  that the bridge check the disk for every absolute image path in a message. The owner chose the rule
  below on 2026-12-02 instead. Files: `web/src/lib/upload-path.ts` (`liftPieces`, `liftTakenOnly`,
  `isImagePath`, `everyImage`), `bridge/surface/protocol.ts` (`wholePaste`, `WholePaste.everyImage`,
  `WholePaste.keptAll`, `boxMatches`),
  `web/src/lib/harness/claude/paste.ts` (`liftedPaste`, `liftForms`, `liftedSpelling`,
  `pasteCarriesSend`), and the tests `bridge/surface/protocol.image-paths.test.ts`,
  `web/src/lib/harness/claude/paste.test.ts`.

## Context

Claude Code cuts a pasted message at each newline and at each space before an absolute path. On
2.1.305 and 2.1.306 it attaches each piece that is an existing `.png`, `.jpg`, `.jpeg`, `.gif` or
`.webp` file as `[Image #N]`, in any folder. ADR 0010 let S1 expect a token only for Collie's own
uploads, so a long message that named a screenshot from another folder showed a box S1 did not
expect, and the send ended `typed_not_submitted`, `mismatch`, on every try, Replace included.

#694 also measured that 2.1.306, once it takes an image, drops the blank pieces and the image paths
that are no file from the text it keeps. S1 kept the blank pieces, so a message with paragraphs and
a Collie upload stalled the same way. 2.1.312 attaches a path only when it is the whole paste; a path
among other text stays text, and S1 already takes that literal form.

#694's fix was a `stat` of every absolute image path in the message. That is a new read of a path the
person typed and did not upload, on the disk the pane runs on. Collie reads no such path elsewhere.

## Decision

1. **The bridge asks the disk about no path a person typed.** It checks only Collie's own upload
   paths, which it wrote itself, as before.
2. **One rule says what Claude keeps of a paste:** `liftPieces(text, taken)` in
   `web/src/lib/upload-path.ts`. The image pieces that `taken` names become tokens; once one does, the
   blank pieces and the other image-shaped pieces leave the kept text; with none, the paste stays as
   sent. Beside it, `liftTakenOnly(text, taken)` keeps every piece that was not taken, blank pieces
   and missing image files too: Claude Code 2.1.305 keeps a missing file as text (lab, 2026-10-21),
   and this is the form S1 accepted before #694. The Send Protocol (`wholePaste`), the journal
   matcher (`liftedSpelling`) and the web's `draftCarriesSend` (`pasteCarriesSend`) all read both, so
   the three agree.
3. **S1 proves a whole paste in one of four forms**, each by the exact image token count and the
   exact fold count: Collie's uploads taken, the rest kept as 2.1.306 keeps it; the same uploads taken
   with every other piece kept (`keptAll`, the form before #694, for 2.1.305); every image path of
   the text taken (`everyImage`, new); or none taken (`literal`). A box that holds none of them gets
   no Enter. `keptAll` widens nothing: it gives back the form S1 took before.
4. **The stated limit.** A message with one typed image that exists and one that does not matches no
   form, and stalls as before, with Discard and Replace offered. Collie does not guess which exists.

## Consequences

- The common case, one screenshot path at the end of a long message, is sent on 2.1.305, 2.1.306 and
  2.1.312.
- The new form takes the image count and the fold count from the text alone, so S1 may now accept a
  box where Claude attached a typed path that S1 did not know was a file. The token count and the
  kept text must still match exactly, as for an upload.
- A 1.31 client sees `sent` where it saw `typed_not_submitted`. No route, field, code or capability
  changes; collie-tui needs nothing.
- The blank-piece rule is 2.1.306's measure. 2.1.305 was not measured with blank lines; whether it
  keeps or drops them, a message with paragraphs and an upload is sent there, by `keptAll` or by the
  2.1.306 form. A missing typed path beside an upload is sent on both too.
- A change to the Send Protocol needs the browser leg before a tag.
