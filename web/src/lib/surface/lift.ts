// What the existing readers say about a screen, in the Surface's terms (M56 spec 04). Two readings:
//
//  - `liftAsk`: the dialog a typed block lifted, as an `Ask`. The block grammars stay where they are
//    (the per-harness readers under lib/harness); this only maps the block that owns the keyboard
//    through the dialog contract. The unread-dialog card is not a lift: it is the old readers' "I
//    cannot read this" and the fold's own `unreadable` replaces it (ARCHITECTURE.md section 3).
//  - `legacyFree`: the old send verdict the shadow compares against, "the old parser found the input
//    box and no dialog block owns the keyboard" (`composerReady` and agent-chat's `dialogPresent`).
//
// The agent string comes from the multiplexer and is passed through to the registry; this file names
// no harness.

import type { Block, StyledLine } from "../blocks";
import { buildBlocks } from "../harness/index";
import { adapterFor } from "../harness/registry";
import { blockOwnsKeyboard, dialogModelOf, DIALOG_CONTRACT, type DialogKind } from "../harness/dialog-contract";
import { shownRows, type PromptModel } from "../harness/prompt-model";
import { shortHash, type Ask, type AskKind, type AskOption } from "./surface";

/** The blocks the phone would build for this screen: the agent's adapter, or one raw block. */
export function readerBlocks(rows: StyledLine[], agent: string | undefined): Block[] {
  return buildBlocks(rows, { agent });
}

/**
 * The answer the newest closed dialog echoes at the tail of the screen, by the agent's adapter
 * (`HarnessAdapter.answerEcho`): `""` for an echo of no answer, null when the adapter reads none, has
 * no reader, or throws.
 */
export function answerEchoOf(rows: StyledLine[], agent: string | undefined): string | null {
  const read = adapterFor(agent)?.answerEcho;
  if (read === undefined) return null;
  try {
    return read(rows);
  } catch {
    return null;
  }
}

function options(labels: readonly string[]): AskOption[] {
  return labels.map((label, i) => ({ id: String(i + 1), label }));
}

/**
 * A dialog a typed block lifted, before it has an id (M56 spec 08). The bridge's ask book gives it a
 * single-use id bound to `hash`, `region` and the pane generation; this module stays pure.
 */
export interface LiftedDialog {
  readonly kind: AskKind;
  /** The block kind it came from, a row of the dialog contract. */
  readonly blockKind: DialogKind;
  readonly labels: readonly string[];
  /** The contract's freshness signature of the block. */
  readonly signature: string;
  /**
   * The literal text of the dialog block on screen, from its own top edge to the footer: what the
   * ask id is bound to. Never rows above the dialog (a blinking transcript bullet there changed the
   * binding every second). Null when the grammar found no edge: the bridge refuses a tap then.
   */
  readonly region: string | null;
  /** The hash an `Ask` carries: the kind, the option labels in order and the block's text (which
   *  holds the subject or tool and the input shown). Beside a side panel it is `shownHash`. */
  readonly hash: string;
  /** The hash by `shownRows`: the same with a side panel beside the dialog, with none and at another
   *  width. Only a comparison where a panel stood beside one of the two readings may use it. */
  readonly shownHash: string;
  /** A side panel was cut off the screen the dialog was read from (lib/side-panel.ts). */
  readonly besidePanel: boolean;
  /** The block itself, so the bridge can plan the keys of an option and read the pointer back. */
  readonly block: Block;
}

interface Lifted {
  readonly kind: AskKind;
  readonly blockKind: DialogKind;
  readonly labels: readonly string[];
  readonly signature: string;
  readonly region: string | null;
  /** What the hash covers besides the labels: the contract's signature, or the dialog block alone
   *  where the signature reads above the dialog. With no edge the signature stands in; no tap is taken. */
  readonly hashText: string;
}

/**
 * What a prompt's ask binds to and hashes. The dialog block alone (`askRegion`, a countdown inside it
 * held still) where the grammar found its edge AND the rows under the edge hold what the dialog asks
 * about (`bindRegion` set, PromptModel). With an edge but no subject under it (a plan approval paints
 * its plan above the rule), the binding keeps the lookback that holds the subject: a revised dialog
 * with the same rows under the rule is another ask, never the same id. With no edge the region is null
 * and the bridge refuses a tap. A grammar whose signature starts at the dialog binds its region.
 */
function promptBinding(m: PromptModel, region: string, signature: string): Pick<Lifted, "region" | "hashText"> {
  if (m.askRegion === undefined) return { region, hashText: signature };
  if (m.askRegion !== null && m.bindRegion !== undefined) return { region: m.askRegion, hashText: m.askRegion };
  if (m.askRegion === null) return { region: null, hashText: signature };
  return { region: signature, hashText: signature };
}

function lifted(block: Block): Lifted | null {
  switch (block.kind) {
    case "prompt-select": {
      const m = dialogModelOf(block, "prompt-select")!;
      const c = DIALOG_CONTRACT["prompt-select"];
      return {
        kind: m.family === "select" ? "question" : "permission",
        blockKind: "prompt-select",
        labels: m.options.map((o) => o.label),
        signature: c.signature(m),
        ...promptBinding(m, c.region(m), c.signature(m)),
      };
    }
    case "wizard": {
      const m = dialogModelOf(block, "wizard")!;
      const labels = m.phase === "question" ? m.options.map((o) => o.label) : m.answers.map((a) => a.answer);
      return { kind: "question", blockKind: "wizard", labels, signature: DIALOG_CONTRACT.wizard.signature(m), region: DIALOG_CONTRACT.wizard.region(m), hashText: DIALOG_CONTRACT.wizard.signature(m) };
    }
    case "preview-select": {
      const m = dialogModelOf(block, "preview-select")!;
      const c = DIALOG_CONTRACT["preview-select"];
      return { kind: "question", blockKind: "preview-select", labels: m.options.map((o) => o.label), signature: c.signature(m), region: c.region(m), hashText: c.signature(m) };
    }
    case "multi-select": {
      const m = dialogModelOf(block, "multi-select")!;
      const c = DIALOG_CONTRACT["multi-select"];
      const labels = m.phase === "checkbox" ? m.options.map((o) => o.label) : [];
      return { kind: "question", blockKind: "multi-select", labels, signature: c.signature(m), region: c.region(m), hashText: c.signature(m) };
    }
    case "menu": {
      const m = dialogModelOf(block, "menu")!;
      return { kind: "menu", blockKind: "menu", labels: m.actions.map((a) => a.label), signature: DIALOG_CONTRACT.menu.signature(m), region: DIALOG_CONTRACT.menu.region(m), hashText: DIALOG_CONTRACT.menu.signature(m) };
    }
    default:
      return null;
  }
}

/**
 * THE HASH IS TAKEN OVER THE ROWS THE PHONE SHOWS. A bridge masks secrets in a pane's text before a phone
 * reads it (bridge/redact.ts, on by default), and a menu card's tap carries the hash of the dialog the
 * phone lifted from those masked rows (lib/dialog-ask.ts `cardHashesOf`). A hash the bridge took over the
 * unmasked rows never matched it on a dialog that showed a secret (`PGPASSWORD=…` in a tool call, live
 * 2026-12-09), and every tap was refused as a changed dialog. So a bridge that masks reads the labels and
 * the bound text through the same mask before it hashes them (`hashDialogsAs`, set once at its start).
 * The mask keeps the length and is a fixed point on its own output, so the phone, which holds the masked
 * rows already, hashes them as they are. The binding itself (region, styled rows) stays the screen's own.
 */
let hashView: (text: string) => string = (text) => text;

/** Read every dialog's labels and bound text through `view` before it is hashed; null restores the text as it is. */
export function hashDialogsAs(view: ((text: string) => string) | null): void {
  hashView = view ?? ((text) => text);
}

/** The first dialog a block that owns the keyboard lifted, or null. The unread-dialog card is not one. */
export function liftDialog(blocks: readonly Block[]): LiftedDialog | null {
  for (const block of blocks) {
    if (!blockOwnsKeyboard(block)) continue;
    const found = lifted(block);
    if (found === null) continue;
    const text = hashView(found.hashText);
    const hashOf = (rows: string): string => shortHash([found.kind, ...found.labels.map(hashView), rows].join("\n"));
    const shownHash = hashOf(shownRows(text));
    const besidePanel = dialogModelOf(block, found.blockKind)?.besidePanel === true;
    return { ...found, hash: besidePanel ? shownHash : hashOf(text), shownHash, besidePanel, block };
  }
  return null;
}

/** The ask of a lifted dialog under a given id: the options are its labels in order, ids from 1, and
 *  `edge: "missing"` when the dialog has no region. */
export function askOfLift(dialog: LiftedDialog, id: string): Ask {
  const ask: Ask = { id, kind: dialog.kind, options: options(dialog.labels), channel: "keys", hash: dialog.hash };
  // No edge, no answer (the bridge's gate, ADR 0183): the ask says so before any tap, so the phone offers none.
  return dialog.region === null ? { ...ask, edge: "missing" } : ask;
}

/**
 * The ask a typed block lifted, or null, with an id from its content alone. The bridge's ask book
 * replaces the id with a single-use one bound to the pane generation (M56 spec 08); this id only
 * names the ask where no book runs (shadow mode with the Send Protocol off, the corpus script).
 * `revision` is kept for the callers and not used: Herdr reads every pane at revision 0.
 */
export function liftAsk(blocks: readonly Block[], revision: number): Ask | null {
  void revision;
  const dialog = liftDialog(blocks);
  return dialog === null ? null : askOfLift(dialog, `ask-${dialog.hash.slice(0, 8)}`);
}

/**
 * The old verdict: the agent's adapter found its input box (`composerReady` answered true) and no
 * block owns the keyboard. An agent with no adapter, or an adapter that cannot tell, is not free.
 */
export function legacyFree(rows: StyledLine[], blocks: readonly Block[], agent: string | undefined): boolean {
  const adapter = adapterFor(agent);
  if (adapter?.composerReady === undefined) return false;
  let ready: boolean;
  try {
    ready = adapter.composerReady(rows);
  } catch {
    return false;
  }
  return ready && !blocks.some(blockOwnsKeyboard);
}
