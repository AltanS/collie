#!/usr/bin/env bun
// THE PROOF OF A FILE MENTION (ADR 0208): the recordings a harness's `mention` block stands on.
//
//   bun scripts/mention-proof.ts --socket mention-lab-<name> --pane <target> --trigger @ --partial READ \
//     --out <folder> [--form <text>] [--sentence "please read "] [--pick Tab] [--never ctrl+q] \
//     [--clear-key Backspace] [--clear-count 80] [--settle 1500] [--until list-open]
//
// It types a fixed list of steps into one pane of a SCRATCH tmux server and saves the screen after
// each step, in the capture format of the bridge's own tmux read (`capture-pane -p -e`, SGR only):
//
//   list-open             a sentence, the harness's own list trigger and a partial name, typed as keys
//   picked                after the pick key: what the harness's list wrote into its box (the FORM)
//   ends-on-form          a sentence that ends on --form, written as the Send Protocol writes a send
//                         (one bracketed paste): is the harness's list open? (the END)
//   after-space           the same box after one typed space: is the list gone, the text unchanged?
//   one-paste-with-space  the sentence, the form and one space in ONE paste, as `mention.end: "space"`
//                         makes the Send Protocol write it
//
// Without --form the run stops after `picked`: read the form off that screen, then run again with it.
// The box is cleared with --clear-key between steps and at the end. Beside the screens it writes
// `cursors.json`, the cursor column and row after each step (`tmux display-message`), so a reader can see
// where the next typed character lands without counting cells.
//
// IDLE PANE ONLY: start the harness with an empty box and no turn running. The script does not check.
//
// WHAT IT NEVER DOES. No step presses a submit key: Enter in any spelling (`Enter`, `Return`, `ctrl+m`,
// `ctrl+j`, a modified Enter) and every key --never names (the harness's own submit key) are refused at
// planning, and so is a text with a line break or another control character. With a list open, a submit
// key that ignores the list would start a model turn. The script knows no harness: the trigger, the pick
// key and the clear key are data. It talks to a named tmux socket only (`-L`) whose name starts with
// `mention-lab-`, refuses the server it runs inside, and never attaches a client.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseMuxKey } from "../bridge/mux/keys";
import { TmuxMux } from "../bridge/mux/tmux/adapter";
import { resolveTmuxBinary, SpawnTmuxExec } from "../bridge/mux/tmux/exec";

/** The names of the screens a run saves, in the order the plan takes them. */
export const CAPTURES = ["list-open", "picked", "ends-on-form", "after-space", "one-paste-with-space"] as const;
export type CaptureName = (typeof CAPTURES)[number];

export type ProofStep =
  /** Text typed as keys would type it: a plain paste, which reaches the program as typed bytes. */
  | { readonly kind: "type"; readonly text: string }
  /** Text in one bracketed paste: how the Send Protocol writes a send on a harness that takes one. */
  | { readonly kind: "paste"; readonly text: string }
  | { readonly kind: "keys"; readonly keys: readonly string[] }
  | { readonly kind: "capture"; readonly name: CaptureName };

export interface ProofInput {
  /** The harness's own list trigger, such as `@`. */
  readonly trigger: string;
  /** A partial file name the list should match, such as `READ`. */
  readonly partial: string;
  /** The text before the trigger. */
  readonly sentence: string;
  /** The key that takes the list's highlight into the box. */
  readonly pick: string;
  /** The form the pick wrote, to end a text on; null stops the run after the pick. */
  readonly form: string | null;
  /** The keys that clear the box. */
  readonly clear: readonly string[];
  /** Keys the run must never press, on top of every Enter: the harness's own submit key. */
  readonly never: readonly string[];
  /** The last screen to take; the box is cleared after it. Absent: the whole list. */
  readonly until?: CaptureName | undefined;
}

export class ProofRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProofRefused";
  }
}

/** Whether a key in the contract's spelling is Enter in any form: a modified Enter, `ctrl+m`, `ctrl+j`. */
export function isEnterKey(spelling: string): boolean {
  const parsed = parseMuxKey(spelling);
  if (parsed === null) return false;
  if (parsed.key === "Enter" || parsed.key === "\r" || parsed.key === "\n") return true;
  return parsed.modifiers.includes("ctrl") && /^[mj]$/iu.test(parsed.key);
}

/** The same key in one spelling, so `ctrl+q`, `Ctrl+Q` and `control+q` compare equal. */
function keyId(spelling: string): string {
  const parsed = parseMuxKey(spelling);
  return parsed === null ? spelling : `${parsed.modifiers.join("+")}|${parsed.key.length === 1 ? parsed.key.toLowerCase() : parsed.key}`;
}

/** A text the plan may write: no line break (U+2028 and U+2029 included) and no other control character. */
function writable(text: string, what: string): string {
  if (/[\p{Cc}\u2028\u2029]/u.test(text)) throw new ProofRefused(`${what} holds a line break or another control character`);
  return text;
}

/**
 * The steps of one proof run, as data. Refuses (throws {@link ProofRefused}) a plan that would press
 * Enter or a key of `never`, a key that is no key, and a text with a control character.
 */
export function planProof(input: ProofInput): ProofStep[] {
  if (input.trigger.length === 0) throw new ProofRefused("--trigger is empty: the run needs the sign that opens the harness's list");
  const never = new Set(input.never.map(keyId));
  for (const key of [input.pick, ...input.clear]) {
    if (parseMuxKey(key) === null) throw new ProofRefused(`${JSON.stringify(key)} is not a key`);
    if (isEnterKey(key) || never.has(keyId(key))) throw new ProofRefused(`${key} may submit the box, and the run never presses a submit key`);
  }
  const clear: ProofStep = { kind: "keys", keys: input.clear };
  const typed = writable(`${input.sentence}${input.trigger}${input.partial}`, "the typed text");
  const steps: ProofStep[] = [clear, { kind: "type", text: typed }, { kind: "capture", name: "list-open" }, { kind: "keys", keys: [input.pick] }, { kind: "capture", name: "picked" }];
  if (input.form !== null) {
    const ending = writable(`${input.sentence}${input.form}`, "the text that ends on the form");
    if (input.form.length === 0 || /\s$/u.test(input.form)) throw new ProofRefused("--form must be the written form itself, with no space after it");
    steps.push(
      clear,
      { kind: "paste", text: ending },
      { kind: "capture", name: "ends-on-form" },
      { kind: "type", text: " " },
      { kind: "capture", name: "after-space" },
      clear,
      { kind: "paste", text: `${ending} ` },
      { kind: "capture", name: "one-paste-with-space" },
    );
  }
  const stop = input.until === undefined ? -1 : steps.findIndex((step) => step.kind === "capture" && step.name === input.until);
  if (input.until !== undefined && stop < 0) throw new ProofRefused(`--until ${input.until} names no screen of this run (no --form?)`);
  return [...(stop < 0 ? steps : steps.slice(0, stop + 1)), clear];
}

/** The hands of a run on one pane. The real one is tmux; a test passes a fake. */
export interface ProofPane {
  type(text: string): Promise<void>;
  paste(text: string): Promise<void>;
  keys(keys: readonly string[]): Promise<void>;
  /** The screen, in the capture format. */
  read(): Promise<string>;
  /** Where the cursor stands, `x,y`: whether the pick left a space after the form. */
  cursor(): Promise<string>;
  sleep(ms: number): Promise<void>;
}

/** Run a plan: each write, then `settleMs`, and each capture handed to `save` with the cursor. */
export async function runProof(steps: readonly ProofStep[], pane: ProofPane, settleMs: number, save: (name: CaptureName, screen: string, cursor: string) => void): Promise<void> {
  for (const step of steps) {
    switch (step.kind) {
      case "type":
        await pane.type(step.text);
        break;
      case "paste":
        await pane.paste(step.text);
        break;
      case "keys":
        await pane.keys(step.keys);
        break;
      case "capture":
        save(step.name, await pane.read(), await pane.cursor());
        continue;
    }
    await pane.sleep(settleMs);
  }
}

/** Every socket a run may talk to starts with this: a scratch server made for the proof, never one in use. */
export const SOCKET_PREFIX = "mention-lab-";

/**
 * The tmux socket name a run may talk to: a name (`-L`) that starts with {@link SOCKET_PREFIX}, never a path,
 * and never the server the caller runs inside (`$TMUX` names its socket path first).
 */
export function checkSocket(name: string | undefined, insideTmux: string | undefined): string {
  const socket = (name ?? "").trim();
  if (socket.length === 0) throw new ProofRefused(`--socket is required: start the harness in a scratch tmux server (\`tmux -L ${SOCKET_PREFIX}<name> -f /dev/null new-session -d ...\`)`);
  if (socket.includes("/")) throw new ProofRefused("--socket takes a socket name (tmux -L), not a path");
  if (!socket.startsWith(SOCKET_PREFIX) || socket.length === SOCKET_PREFIX.length) throw new ProofRefused(`--socket must start with ${SOCKET_PREFIX} and name a scratch server`);
  const inside = (insideTmux ?? "").split(",")[0] ?? "";
  if (inside.length > 0 && inside.slice(inside.lastIndexOf("/") + 1) === socket) throw new ProofRefused(`--socket ${socket} is the tmux server this shell runs inside`);
  return socket;
}

/** A numeric argument: a whole number from `min` up, written in digits only; anything else is refused. */
export function wholeArg(raw: string, flag: string, min: number): number {
  if (!/^\d{1,6}$/u.test(raw) || Number(raw) < min) throw new ProofRefused(`--${flag} takes a whole number from ${String(min)}, not ${JSON.stringify(raw)}`);
  return Number(raw);
}

/** The usage line, printed on --help and when a required argument is missing. */
export const USAGE = `usage (idle pane only: an empty box, no turn running): bun scripts/mention-proof.ts --socket ${SOCKET_PREFIX}<name> --pane <target> --trigger @ --partial READ --out <folder> [--form <text>] [--sentence "please read "] [--pick Tab] [--never <submit key>] [--clear-key Backspace] [--clear-count 80] [--settle 1500] [--until <screen>]`;

/** A write the multiplexer refused ends the run: the screens after it would prove nothing. */
function sure(what: string, ack: { readonly ok: boolean; readonly detail?: string }): void {
  if (!ack.ok) throw new Error(`${what} failed: ${ack.detail ?? "no detail"}`);
}

/** The one pane of a scratch tmux server, through Collie's own tmux adapter: the bridge's writes and reads. */
function tmuxPane(socket: string, target: string): ProofPane {
  const binary = resolveTmuxBinary("");
  const server = ["-f", "/dev/null", "-L", socket];
  const mux = new TmuxMux(new SpawnTmuxExec(binary, server, 5000));
  return {
    type: async (text) => sure("type", await mux.typeText(target, text)),
    paste: async (text) => sure("paste", await mux.pasteText(target, text)),
    keys: async (keys) => sure("keys", await mux.writeKeys(target, keys)),
    read: async () => {
      const grid = await mux.readGrid(target, { scope: "viewport", lines: 500, styling: "preserve" });
      if (!grid.ok) throw new Error(`read failed: ${grid.detail}`);
      return grid.value.text;
    },
    cursor: async () => {
      if (binary === null) throw new Error("no tmux binary found");
      const run = Bun.spawnSync([binary, ...server, "display-message", "-p", "-t", target, "#{cursor_x},#{cursor_y}"], { stdin: "ignore" });
      if (run.exitCode !== 0) throw new Error(`cursor read failed: ${run.stderr.toString().trim()}`);
      return run.stdout.toString().trim();
    },
    sleep: (ms) => Bun.sleep(ms),
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      socket: { type: "string" },
      pane: { type: "string" },
      trigger: { type: "string" },
      partial: { type: "string" },
      out: { type: "string" },
      form: { type: "string" },
      sentence: { type: "string", default: "please read " },
      pick: { type: "string", default: "Tab" },
      never: { type: "string", multiple: true, default: [] },
      "clear-key": { type: "string", default: "Backspace" },
      "clear-count": { type: "string", default: "80" },
      settle: { type: "string", default: "1500" },
      until: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const until = CAPTURES.find((name) => name === values.until);
  if (values.until !== undefined && until === undefined) throw new ProofRefused(`--until takes one of ${CAPTURES.join(", ")}`);
  if (values.pane === undefined || values.out === undefined || values.trigger === undefined || values.partial === undefined) {
    throw new ProofRefused(`--pane, --trigger, --partial and --out are required\n${USAGE}`);
  }
  const socket = checkSocket(values.socket, process.env.TMUX);
  const steps = planProof({
    trigger: values.trigger,
    partial: values.partial,
    sentence: values.sentence,
    pick: values.pick,
    form: values.form ?? null,
    clear: Array.from({ length: wholeArg(values["clear-count"], "clear-count", 1) }, () => values["clear-key"]),
    never: values.never,
    until,
  });
  const out = values.out;
  mkdirSync(out, { recursive: true });
  const pane = tmuxPane(socket, values.pane);
  const cursors: Record<string, string> = {};
  await runProof(steps, pane, wholeArg(values.settle, "settle", 0), (name, screen, cursor) => {
    writeFileSync(join(out, `${name}.txt`), screen);
    cursors[name] = cursor;
    console.log(`saved ${name}.txt, cursor ${cursor}`);
  });
  writeFileSync(join(out, "cursors.json"), `${JSON.stringify(cursors, null, 2)}\n`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    // A refusal is the run's own sentence; anything else is a tmux or file error, said as it came.
    console.error(`mention-proof: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
