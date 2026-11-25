// THE STATUS RECORD — what a program in a pane said about itself with OSC 7501 (the Program Status
// Protocol), as one shape every adapter fills and every client reads (`MuxPane.programStatus`).
//
// Its words are the program's, not Collie's. Collie's verdict stays where it was: `status` and
// `blockedBy` on the pane. The record only rides beside them, so a client can read the reason of an
// error or the kind of a question without asking which multiplexer the pane is on.
//
// Only an adapter that reads the protocol fills it (herdr-core and rex today). Every other adapter leaves
// it absent, and no adapter reads a screen to make one.
//
// `msg` and `title` are free text a program wrote, so this file cleans them with the one title
// normalizer (session-title.ts) and caps them. They go only into the snapshot (masked under
// COLLIE_REDACT like a terminal title, bridge/answer-mask.ts) and the crew body: never into a console
// line, the event bus, a receipt, the audit log, a trouble row, the install ping or a push payload.

import { normalizeText, TITLE_MAX } from "../session-title.ts";

/** The five states of the protocol. `clear` is no state: it removes the record. */
export const PROGRAM_STATES = ["idle", "working", "done", "blocked", "error"] as const;
export type ProgramState = (typeof PROGRAM_STATES)[number];

/** Why a program is blocked, when it said: the protocol's three kinds. */
export const PROGRAM_KINDS = ["permission", "question", "auth"] as const;
export type ProgramKind = (typeof PROGRAM_KINDS)[number];

/** The root OSC 7501 record a program sent about itself, cleaned. The program's words, not Collie's. */
export interface ProgramStatus {
  readonly state: ProgramState;
  /** Only with `blocked`, and only when the program said. */
  readonly kind?: ProgramKind;
  /** Free text, one line, at most {@link PROGRAM_MSG_MAX} graphemes. For `error` it is the reason. */
  readonly msg?: string;
  /** How far, 0 to 100, in steps of {@link PROGRESS_STEP}. */
  readonly progress?: number;
  /** The program's own name for itself (`claude-code`, `codex`), printable ASCII. */
  readonly app?: string;
  /** Free text, one line, at most `TITLE_MAX` graphemes. */
  readonly title?: string;
}

/** The record while {@link cleanProgramStatus} fills it. */
type MutableProgramStatus = { -readonly [K in keyof ProgramStatus]: ProgramStatus[K] };

/** The longest `msg` a record keeps, in graphemes. */
export const PROGRAM_MSG_MAX = 200;
/** The longest `app` a record keeps (the cap rex's adapter puts on an app). */
export const PROGRAM_APP_MAX = 64;
/** `progress` is rounded to this step, so a program that ticks by one percent moves the record ten times, not a hundred. */
export const PROGRESS_STEP = 10;
/** A raw `msg` or `title` longer than this (UTF-16 units) is not read at all: no cleaning runs on it. */
export const PROGRAM_RAW_TEXT_MAX = 8192;
/** An app is one word of printable ASCII: no blank, no control, no bidi character. */
const PRINTABLE_APP_NAME = /^[\x21-\x7e]+$/u;

/**
 * A record as a boundary parser read it off the wire, every field as the wire had it and before any rule:
 * herdr-core's `terminal.list` (herdr-core/client.ts), rex's `block call program_status` (rex/protocol.ts),
 * or a crew member's pane (crew/merge.ts). Those readers own the `typeof`; this file owns the rule.
 */
export interface RawProgramStatus {
  readonly state: string;
  readonly kind?: string;
  readonly msg?: string;
  readonly progress?: number;
  readonly app?: string;
  readonly title?: string;
}

function isState(value: string): value is ProgramState {
  return PROGRAM_STATES.some((state) => state === value);
}

function isKind(value: string): value is ProgramKind {
  return PROGRAM_KINDS.some((kind) => kind === value);
}

function text(value: string | undefined, max: number): string | undefined {
  if (value === undefined || value.length > PROGRAM_RAW_TEXT_MAX) return undefined;
  return normalizeText(value, max);
}

function appWord(value: string | undefined): string | undefined {
  const word = value?.trim() ?? "";
  if (word === "" || word.length > PROGRAM_APP_MAX || !PRINTABLE_APP_NAME.test(word)) return undefined;
  return word;
}

function progressStep(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped / PROGRESS_STEP) * PROGRESS_STEP;
}

/**
 * One record as a pane carries it. An unknown `state` gives no record (`clear` included: it removes the
 * record). A field out of its shape is left out, as is an empty one; a `kind` rides only on `blocked`. Pure.
 */
export function cleanProgramStatus(raw: RawProgramStatus): ProgramStatus | undefined {
  const { state, kind } = raw;
  if (!isState(state)) return undefined;
  const record: MutableProgramStatus = { state };
  if (state === "blocked" && kind !== undefined && isKind(kind)) record.kind = kind;
  const msg = text(raw.msg, PROGRAM_MSG_MAX);
  if (msg !== undefined) record.msg = msg;
  const progress = progressStep(raw.progress);
  if (progress !== undefined) record.progress = progress;
  const app = appWord(raw.app);
  if (app !== undefined) record.app = app;
  const title = text(raw.title, TITLE_MAX);
  if (title !== undefined) record.title = title;
  return record;
}
