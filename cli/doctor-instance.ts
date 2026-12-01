import { readTypedInstance } from "../bridge/instance-name.ts";
import { DEFAULT_INSTANCE, listInstancesOnDisk } from "./context.ts";
import type { Environment, InstanceNames } from "./context.ts";

// `collie doctor --instance <name>` (M71 spec 04). Doctor alone takes the flag: every other verb
// builds its own context, `config init --instance` is already a bare switch and `_exec-bridge
// --instance` is a pidfile marker on the bridge's command line, so no shared place exists. The flag
// is read-only here because doctor is; a write verb aimed at the wrong lane is the dangerous case.

/** What the flag turned into: the lane and the args doctor's own grammar still has to read, or the refusal. */
export type DoctorInstanceChoice =
  | { readonly ok: true; readonly instance: string | undefined; readonly rest: readonly string[] }
  | {
      readonly ok: false;
      readonly message: string;
      /** The instance a refused short word names (`next` → `collie-next`), when it is on this machine. */
      readonly fullName?: string;
    };

/**
 * Take `--instance <name>` or `--instance=<name>` out of `args`, and check the name against this
 * machine's instances BEFORE any context is built, so a typo stops with the list and not with a
 * report about the wrong lane. The last flag wins. Every other arg passes through in order.
 *
 * `known` is the instance list, by full name ({@link listInstancesOnDisk} in production, a fake in the
 * tests), for the name asked: only a lookup of `collie` may ask Herdr for the first instance's folder,
 * and the list's `firstNote` says when the first instance is not in it. The flag is TYPED, so it takes the full name only (ADR 0194): a short word,
 * `default` and an empty value are refused, and the refusal names the full name when that instance is
 * here, and the instances this machine has.
 */
export function chooseDoctorInstance(args: readonly string[], known: (asked?: string) => InstanceNames): DoctorInstanceChoice {
  const rest: string[] = [];
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg.startsWith("--instance=")) {
      name = arg.slice("--instance=".length);
      continue;
    }
    if (arg !== "--instance") {
      rest.push(arg);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith("-")) {
      return { ok: false, message: `error: --instance needs a name. An instance is named collie, or collie- and a word, for example collie-work. Instances here: ${listText(known())}` };
    }
    name = value;
    i++;
  }
  if (name === undefined) return { ok: true, instance: undefined, rest };
  const found = known(name.trim());
  const reading = readTypedInstance(name, (candidate) => found.includes(candidate));
  if (!reading.ok) {
    const full = `${DEFAULT_INSTANCE}-${name.trim()}`;
    const refusal = { ok: false as const, message: `error: ${reading.message} Instances here: ${listText(found)}` };
    return found.includes(full) ? { ...refusal, fullName: full } : refusal;
  }
  if (!found.includes(reading.name)) {
    return { ok: false, message: `error: no instance "${name}" here. Instances here: ${listText(found)}` };
  }
  return { ok: true, instance: reading.name, rest };
}

/** {@link chooseDoctorInstance} over this machine's real config root. */
export function chooseDoctorInstanceHere(args: readonly string[], env: Environment): DoctorInstanceChoice {
  return chooseDoctorInstance(args, (asked) => listInstancesOnDisk(env, asked));
}

/** The list for a refusal, ending in its full stop, and the sentence on the first instance when it is missing. */
const listText = (names: InstanceNames): string => `${names.length === 0 ? "none" : names.join(", ")}.${names.firstNote === undefined ? "" : ` ${names.firstNote}`}`;
