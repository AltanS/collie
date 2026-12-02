// The path Collie's upload route hands back, and where a harness cuts a paste around it.
//
// One rule, read in three places: the web adapter's `liftedPaste` (which pieces of a send Claude
// takes off as images, and so its `draftCarriesSend`), the journal's `liftedSpelling` (the same
// question for a queued message) and the bridge's Send Protocol `wholePaste` (the same question for a
// text written as one paste). All three must cut and keep the same pieces, so the cut and the kept
// text ({@link liftPieces}, and the older form {@link liftTakenOnly}) live here, in a module with no
// imports, and none keeps a copy.

/**
 * The shape of the path Collie's upload route hands back (`bridge/server.ts`): an absolute
 * `<stateDir>/uploads/<pane>-<base36 time>-<8 hex>.<ext>`, with a POSIX or a Windows root. The
 * composer swaps a chip's marker for that path where the marker stood (`composeLine`). A person may
 * still type another image path ({@link isImagePath}). A name merely ending `.png` in a sentence is
 * not this shape.
 */
const UPLOAD_PATH_TAIL = String.raw`[\\/]uploads[\\/][A-Za-z0-9_-]+-[0-9a-z]+-[0-9a-f]{8}\.(?:png|jpe?g|gif|webp)`;
const UPLOAD_ROOT = String.raw`(?:/|[A-Za-z]:[\\/])`;
/** A whole piece of a paste that is one upload path; the directories may hold spaces (a Windows
 *  profile name). */
const UPLOAD_PIECE = new RegExp(`^${UPLOAD_ROOT}.*${UPLOAD_PATH_TAIL}$`, "i");
/** A whole piece of a paste that names an image by an absolute path and its extension, in any folder:
 *  the pieces Claude Code takes as images when the file exists (lab, 2.1.305 and 2.1.306). */
const IMAGE_PIECE = new RegExp(`^${UPLOAD_ROOT}.*\\.(?:png|jpe?g|gif|webp)$`, "i");
/** Where the harness cuts a paste into pieces: at each newline, and at a space that comes right
 *  before an absolute path. */
const PIECE_CUT = new RegExp(`\\r?\\n| (?=${UPLOAD_ROOT})`);

/** The pieces a harness cuts a paste into: at each newline, and at a space before an absolute path. */
export function pastePieces(text: string): string[] {
  return text.split(PIECE_CUT);
}

/** Whether one piece of a paste, trimmed, is a path in Collie's own upload shape. */
export function isUploadImagePath(piece: string): boolean {
  return UPLOAD_PIECE.test(piece.trim());
}

/** Whether one piece of a paste, trimmed, is an absolute path with an image extension, in any folder. */
export function isImagePath(piece: string): boolean {
  return IMAGE_PIECE.test(piece.trim());
}

/** What a harness keeps of a paste once it took image pieces off it: how many, and the text left. */
export interface LiftedPieces {
  readonly images: number;
  readonly text: string;
}

/**
 * What Claude Code keeps of a paste when it takes the image pieces that `taken` names: each piece
 * ({@link pastePieces}) that is an image path ({@link isImagePath}) and that `taken` accepts, trimmed,
 * becomes one image token. Once at least one is taken, the blank pieces and every other image-shaped
 * piece leave the kept text too, and the rest is joined by newlines (lab, Claude Code 2.1.306,
 * 2026-11-05, pull request #694: `<2 lines>\n\n<2 lines>\n\n/shot.png` folds to `+3 lines`, and
 * `<4 lines> /missing.png /shot.png` to `+3 lines`). With none taken the paste stays as sent.
 *
 * `taken` says which image pieces this caller counts on: Collie's own uploads
 * ({@link isUploadImagePath}, the bridge adds that the file is still there), or {@link everyImage},
 * every image-shaped piece. No caller asks the disk about a path a person typed (ADR 0010, the
 * 2026-12-02 addendum).
 */
export function liftPieces(text: string, taken: (piece: string) => boolean): LiftedPieces {
  const pieces = pastePieces(text);
  const images = pieces.filter((piece) => isImagePath(piece) && taken(piece.trim())).length;
  if (images === 0) return { images, text };
  return { images, text: pieces.filter((piece) => !isImagePath(piece) && piece.trim().length > 0).join("\n") };
}

/**
 * The other form a paste may keep once the pieces that `taken` names are taken: only those pieces
 * leave it, and every other piece stays, the blank pieces and the image-shaped pieces that were not
 * taken too, joined by newlines. Claude Code 2.1.305 keeps a missing file as text (lab, 2026-10-21,
 * `paste.imageNote` in `claude.json`), and this is the form the Send Protocol accepted before pull
 * request #694; whether 2.1.305 also keeps the blank pieces beside an image is not measured, so the
 * callers try this form beside {@link liftPieces}'s, never in its place. With none taken the paste
 * stays as sent, as there.
 */
export function liftTakenOnly(text: string, taken: (piece: string) => boolean): LiftedPieces {
  const pieces = pastePieces(text);
  const kept = pieces.filter((piece) => !(isImagePath(piece) && taken(piece.trim())));
  const images = pieces.length - kept.length;
  return images === 0 ? { images, text } : { images, text: kept.join("\n") };
}

/** {@link liftPieces}'s `taken` for the form where every image-shaped piece became an image token. */
export function everyImage(): boolean {
  return true;
}
