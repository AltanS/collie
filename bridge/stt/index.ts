import type { OperatorFileIo } from "../operator-file.ts";
import type { SttSettings } from "./config.ts";
import { createSttSettingsReader } from "./config.ts";
import { createLocalCliSttProvider } from "./local-cli.ts";
import { createOpenAiSttProvider } from "./openai.ts";
import type { SttProvider } from "./provider.ts";
import { createWhistleSttProvider } from "./whistle.ts";

// Where settings become a provider. One switch, over the provider name the settings parsed to —
// a third provider is one arm here plus its own module, and nothing else in the bridge learns that
// there is more than one kind.

/** What a provider may need beyond its settings: today only `whistle`, which reads the state dir. */
export interface SttProviderContext {
  stateDir: string;
}

/** Build the provider the settings name. Total over {@link SttSettings} by construction. */
export function createSttProvider(settings: SttSettings, context: SttProviderContext): SttProvider {
  if (settings.provider === "local-cli") return createLocalCliSttProvider(settings);
  if (settings.provider === "whistle") return createWhistleSttProvider({ stateDir: context.stateDir });
  return createOpenAiSttProvider(settings);
}

/**
 * The bridge's whole view of speech-to-text: ask, every time, for the provider that is configured
 * right now — plus a shutdown handle for a provider that holds something open.
 */
export interface SttGate {
  (): Promise<SttProvider | null>;
  /** Release whatever the current provider holds open. For process shutdown; safe to call twice. */
  close(): void;
}

/**
 * A callable rather than a value because the settings are re-read behind an mtime check — running
 * `collie stt setup` must take effect without a `systemctl restart`, the same posture
 * `commands.toml` has. The provider object is rebuilt only when the settings actually change; an
 * unchanged file costs one `stat` and hands back the instance that is already there.
 *
 * The rule is one provider per distinct settings value, and the outgoing one is CLOSED as the new one
 * is built, so a provider that holds something open is replaced rather than orphaned by a config edit.
 */
export function createSttGate(opts: {
  stateDir: string;
  warn: (message: string) => void;
  env?: Record<string, string | undefined>;
  io?: OperatorFileIo;
  /** The builder, injected ONLY so the tests can watch this cache without spawning a real child. */
  create?: (settings: SttSettings, context: SttProviderContext) => SttProvider;
}): SttGate {
  const readSettings = createSttSettingsReader(opts);
  const build = opts.create ?? createSttProvider;
  let cached: { key: string; provider: SttProvider } | null = null;

  const retire = () => {
    cached?.provider.close?.();
    cached = null;
  };

  const gate = async (): Promise<SttProvider | null> => {
    const settings = await readSettings();
    if (settings === null) {
      retire();
      return null;
    }
    // The settings ARE the identity of a provider: same endpoint, model and credential, same
    // client. Keyed on the serialized settings so a changed model rebuilds and a re-read of an
    // unchanged file does not.
    const key = JSON.stringify(settings);
    if (cached?.key !== key) {
      retire();
      cached = { key, provider: build(settings, { stateDir: opts.stateDir }) };
    }
    return cached.provider;
  };
  gate.close = retire;
  return gate;
}
