import { apiError, type ApiErrorDetail, type ErrorCode } from "../error-codes.ts";
import type { JsonValue } from "../json.ts";
import { hasHiddenLabelChar } from "../pairing.ts";
import type { SttHostSetup, SttHostStatus, SttHostSwitch, SttHostSwitchReason } from "../types.ts";
import {
  namedSttProvider,
  REMOVED_STT_PROVIDER,
  resolveSttSettings,
  sttSettingsPath,
  writeSttSettingsFile,
  type SttChangeStamp,
  type SttSettings,
  type SttSettingsDocument,
  type SttSettingsFileOps,
} from "./config.ts";
import { sttCapability } from "./http.ts";
import { jsonRecord, jsonStringField } from "./json.ts";
import type { SttProvider } from "./provider.ts";
import { diskSttFileOps, readSttSources, sameSttSources, type SttSources } from "./whistle-http.ts";
import type { WhistleModelStore } from "./whistle-model.ts";
import { WHISTLE_MODEL } from "./whistle-pins.ts";

// ── THE HOST'S SPEECH PROVIDER, SEEN AND CHOSEN FROM SETTINGS (ADR 0097) ─────────────────────
//
//   GET /api/stt/host   read   which provider the host runs, whether it works, who set it, and which
//                              of the two choices Settings may make right now
//   PUT /api/stt/host   write  `{ "provider": "whistle" | "off" }`
//
// Lead-local like every speech route: neither reads `?host=` and neither is in the crew's FORWARDABLE
// list. server.ts does the gating and the audit line; everything the routes decide lives here.
//
// TWO CHOICES, AND ONLY TWO. A write device may move the host between Whistle (when its model is ready)
// and Off. Neither carries a key or runs a command the operator chose. The third choice, Codex, is gone
// (ADR 0192): Collie uses no other program's sign-in, so a PUT naming it is a 400 `stt.codex_removed`.
// An `stt.json` that still names `codex` is off, and a phone may replace it with Whistle or Off, as it
// may replace one that names `whistle`. The app NEVER replaces or removes:
//
//   • a provider set up in a terminal with a key, an endpoint or a command (`openai-compatible`,
//     `local-cli`, or a name this build does not know), because that is the operator's credential and
//     the operator's command, and those stay on the keyboard (ADR 0029);
//   • anything the deployment's environment names, because the environment wins over the file and a
//     phone cannot change it, so a write would only pretend;
//   • an `stt.json` this bridge cannot read, because overwriting it would lose it.
//
// RACES. One switch at a time per bridge (a second PUT is told so).
// Every write re-reads `stt.json` and the environment after its last `await` and compares them with
// what it read first; anything changed is a 409 and nothing is written. The re-read and the write have
// no `await` between them, so a `collie stt setup` in a terminal is never overwritten by a tap that
// began before it. The write goes through `writeSttSettingsFile`, the one writer, with a temporary name
// unique to this write.

/** What a host route answered, and the words for its audit line. Never a path, never a reason's text. */
export interface SttHostRouteResult {
  response: Response;
  attempt: { status: number; outcome: string; provider?: string };
}

/** One switch at a time per bridge. */
export interface SttHostGate {
  busy: boolean;
}

export interface SttHostRouteDeps {
  stateDir: string;
  /** The bridge's environment, which may name a provider the file cannot override. */
  env: Record<string, string | undefined>;
  /** The provider the bridge runs right now: what the phone's microphone gets. */
  stt: () => Promise<SttProvider | null>;
  /** The Whistle model, which must be ready before Whistle may be chosen. */
  store: WhistleModelStore;
  gate: SttHostGate;
  /** How `stt.json` is written and removed. The disk unless a test watches it. */
  files?: SttSettingsFileOps;
  /** The clock for the change stamp. The real one unless a test sets it. */
  now?: () => Date;
  /** The Whistle model's pinned revision, for `setup.model`. {@link WHISTLE_MODEL}'s unless a test pins its own. */
  whistleRevision?: string;
}

// ── WHAT IS CONFIGURED, BY NAME ─────────────────────────────────────────────────────────────────
//
// Settings → Voice names the setup itself ("whistle-stt, model ggml-base.bin", "whisper-large-v3 at
// api.groq.com"), not only its kind. Every paired device can read `GET /api/stt/host`, so this says
// names and never locations or secrets: the BASENAME of a command, never its path; the basename of
// ONE argument that looks like a model file, never the others (an argument may carry a token); a
// service's HOST, never its path, query, userinfo or key. A string with a hidden character (the rule
// pairing applies to labels) is dropped, field by field, and so is one longer than {@link MAX_SETUP_TEXT}.

/** The longest name a setup field carries. A longer one is not a name. */
const MAX_SETUP_TEXT = 64;

/** File extensions a model file has. A `local-cli` argument names a model only with one of these. */
const MODEL_FILE = /\.(?:bin|gguf|ggml|cact|onnx|pt|safetensors|tflite)$/i;

/** A model name a speech service takes (`whisper-large-v3`, `openai/whisper-1`). */
const SAFE_MODEL = /^[A-Za-z0-9._:/-]+$/;

/** A model file's name, or a command's: one path segment, so no separator of either kind. */
const SAFE_FILE_NAME = /^[^/\\]+$/;

/** The text when it is a name the phone may show, else undefined. */
function shown(text: string, pattern: RegExp): string | undefined {
  if (text === "" || text.length > MAX_SETUP_TEXT || hasHiddenLabelChar(text) || !pattern.test(text)) return undefined;
  return text;
}

/** The last segment of a path, on either kind of separator, so `C:\\x\\whisper.exe` reads `whisper.exe` here too. */
function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** The basename of the first argument that names a model file (`-m /m/ggml-base.bin`, `--model=/m/x.gguf`). */
function modelArg(args: readonly string[]): string | undefined {
  for (const arg of args) {
    // A flag's own value (`--model=…`) is the part after its `=`; a path's name is its last segment.
    const name = baseName(arg.slice(arg.indexOf("=") + 1));
    if (MODEL_FILE.test(name)) return shown(name, SAFE_FILE_NAME);
  }
  return undefined;
}

/** A service's host (`api.groq.com`, `127.0.0.1:8080`), never its path, query or userinfo. */
function endpointHost(baseUrl: string): string | undefined {
  try {
    return shown(new URL(baseUrl).host, /^[A-Za-z0-9.:[\]-]+$/);
  } catch {
    return undefined;
  }
}

/**
 * What the resolved settings name, for `setup` in `GET /api/stt/host`, or undefined when they name
 * nothing a phone may show. `whistleRevision` is the pinned model's revision; its first seven
 * characters are the version Settings shows elsewhere.
 */
export function sttHostSetup(settings: SttSettings | null, whistleRevision: string): SttHostSetup | undefined {
  if (settings === null) return undefined;
  const setup: SttHostSetup = {};
  const put = (field: keyof SttHostSetup, value: string | undefined): void => {
    if (value !== undefined) setup[field] = value;
  };
  switch (settings.provider) {
    case "local-cli":
      put("command", shown(baseName(settings.command), SAFE_FILE_NAME));
      put("model", modelArg(settings.args));
      break;
    case "openai-compatible":
      put("model", shown(settings.model, SAFE_MODEL));
      put("endpoint", endpointHost(settings.baseUrl));
      break;
    case "whistle":
      put("model", shown(whistleRevision.slice(0, 7), SAFE_FILE_NAME));
      break;
  }
  return Object.keys(setup).length === 0 ? undefined : setup;
}

/** Who names the provider: the environment wins over the file, as it does in the resolve. */
function configuredBy(sources: SttSources): SttHostStatus["configuredBy"] {
  if (namedSttProvider({}, sources.env) !== undefined) return "env";
  if (sources.unreadable || namedSttProvider(sources.file, {}) !== undefined) return "file";
  return "none";
}

/**
 * The providers a phone may replace or remove. Every other one is the operator's, set in a terminal. The
 * removed `codex` is one: it held no key and no command, and it no longer runs, so Whistle or Off replace it.
 */
const SWITCHABLE_PROVIDERS = new Set(["whistle", REMOVED_STT_PROVIDER]);

/** Why no choice at all may be made from Settings, or null when the two are open to their own checks. */
function lockReason(sources: SttSources): SttHostSwitchReason | null {
  if (namedSttProvider({}, sources.env) !== undefined) return "env";
  if (sources.unreadable) return "unreadable";
  const named = namedSttProvider(sources.file, {});
  if (named !== undefined && !SWITCHABLE_PROVIDERS.has(named)) return "terminal";
  return null;
}

const closed = (reason: SttHostSwitchReason): SttHostSwitch => ({ ok: false, reason });
const OPEN: SttHostSwitch = { ok: true };

/** The whole status. */
export async function sttHostStatus(deps: SttHostRouteDeps): Promise<SttHostStatus> {
  const sources = readSttSources(deps.stateDir, deps.env);
  const warnings: string[] = [];
  const resolved = sources.unreadable ? null : resolveSttSettings(sources.file, sources.env, (m) => warnings.push(m));
  const capability = await sttCapability(await deps.stt());
  // The name the settings give, or, for an unreadable file, the provider the bridge still runs (it
  // keeps the last good settings).
  const named = sources.unreadable ? capability?.provider : namedSttProvider(sources.file, sources.env);
  const provider = named ?? capability?.provider ?? "none";

  const status: SttHostStatus = {
    provider,
    available: capability?.available ?? false,
    configuredBy: configuredBy(sources),
    switchable: { whistle: OPEN, off: OPEN },
  };
  // Assigned, never spread in as `undefined`: an available provider carries no `reason` key.
  const reason = capability?.reason ?? (provider !== "none" && capability === null ? warnings[0] : undefined);
  if (reason !== undefined) status.reason = reason;
  const setup = sttHostSetup(resolved, deps.whistleRevision ?? WHISTLE_MODEL.revision);
  if (setup !== undefined) status.setup = setup;
  // Who changed it from the app. Not when the environment names the provider: the stamp is about the
  // file, and the file is not what runs then.
  if (sources.stamp !== null && namedSttProvider({}, sources.env) === undefined) {
    status.changedBy = sources.stamp.changedBy;
    status.changedAt = sources.stamp.changedAt;
  }

  const lock = lockReason(sources);
  if (lock !== null) {
    status.switchable = { whistle: closed(lock), off: closed(lock) };
    return status;
  }
  const model = await deps.store.status();
  status.switchable = {
    whistle: model.state === "ready" && model.sha256 !== undefined ? OPEN : closed("not-ready"),
    off: OPEN,
  };
  return status;
}

function json(body: SttHostStatus): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function refuse(status: number, code: ErrorCode, provider: string, detail?: ApiErrorDetail): SttHostRouteResult {
  return {
    response: new Response(JSON.stringify(apiError(code, detail)), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
    attempt: { status, outcome: code, provider },
  };
}

/** `GET /api/stt/host`. */
export async function sttHostGet(deps: SttHostRouteDeps): Promise<Response> {
  return json(await sttHostStatus(deps));
}

/** The choices `PUT /api/stt/host` takes. */
export type SttHostChoice = "whistle" | "off";

/**
 * The body of `PUT /api/stt/host`: a choice, the removed provider (an app from before ADR 0192 can still
 * ask for it, and is told so by name), or null when it is neither. Any other field is ignored.
 */
export function parseSttHostRequest(raw: JsonValue | undefined): { provider: SttHostChoice | typeof REMOVED_STT_PROVIDER } | null {
  const body = jsonRecord(raw);
  if (body === null) return null;
  const provider = jsonStringField(body.provider);
  if (provider !== "whistle" && provider !== "off" && provider !== REMOVED_STT_PROVIDER) return null;
  return { provider };
}

/**
 * `PUT /api/stt/host`. `body` is the parsed request body. `changedBy` is the label of the paired device
 * that sent it, or null (no pairing on this bridge, or a request it could not name): a change made
 * with a label is written with it and the time, which `GET` reports back as "Last changed by".
 */
export async function sttHostPut(
  deps: SttHostRouteDeps,
  body: JsonValue | undefined,
  changedBy: string | null = null,
): Promise<SttHostRouteResult> {
  const request = parseSttHostRequest(body);
  if (request === null) {
    return { response: new Response("bad body", { status: 400 }), attempt: { status: 400, outcome: "invalid" } };
  }
  // Before anything else, and before the gate: the removed provider runs nothing and writes nothing.
  if (request.provider === REMOVED_STT_PROVIDER) return refuse(400, "stt.codex_removed", REMOVED_STT_PROVIDER);
  const choice = request.provider;
  if (deps.gate.busy) return refuse(409, "stt.host_busy", choice);
  deps.gate.busy = true;
  try {
    return await switchProvider(deps, choice, changedBy);
  } finally {
    deps.gate.busy = false;
  }
}

async function switchProvider(deps: SttHostRouteDeps, choice: SttHostChoice, changedBy: string | null): Promise<SttHostRouteResult> {
  const files = deps.files ?? diskSttFileOps;
  const before = readSttSources(deps.stateDir, deps.env);
  if (lockReason(before) !== null) return refuse(409, "stt.host_provider_locked", choice);
  const current = namedSttProvider(before.file, {});
  const done = async (outcome: string): Promise<SttHostRouteResult> => ({
    response: json(await sttHostStatus(deps)),
    attempt: { status: 200, outcome, provider: choice },
  });

  const stamp = (): SttChangeStamp | null =>
    changedBy === null ? null : { changedBy, changedAt: (deps.now?.() ?? new Date()).toISOString() };

  if (choice === "off") {
    // No await since `before` was read: the file removed is the file that was judged.
    if (current === undefined) return done("unchanged");
    // A named device leaves a file holding only who turned it off and when, which every reader takes
    // for "nothing configured" (`coerceSttFile` drops both fields). Without one, the file goes.
    const by = stamp();
    if (by === null) files.remove(sttSettingsPath(deps.stateDir));
    else writeSttSettingsFile(deps.stateDir, by, files);
    return done("ok");
  }

  if ((await deps.store.ready()) === null) return refuse(409, "stt.whistle_not_ready", choice);
  const document: SttSettingsDocument = { provider: "whistle" };

  // The last await is behind us. Read again and refuse when anything changed; then write, with no
  // await in between.
  if (!sameSttSources(before, readSttSources(deps.stateDir, deps.env))) return refuse(409, "stt.host_changed", choice);
  if (current === "whistle") return done("unchanged");
  const by = stamp();
  writeSttSettingsFile(deps.stateDir, by === null ? document : { ...document, ...by }, files);
  return done("ok");
}
