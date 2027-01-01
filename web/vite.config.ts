import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import {
  channelFor,
  includeAssetsFor,
  manifestFor,
  PRECACHE_MAX_FILE_BYTES,
  precacheIgnoresFor,
  transformIndexIcons,
  type Channel,
  type ChannelEvidence,
} from "./vite-icons";
import { ineffectiveImportError, isForbiddenIneffectiveImport, mainChunkBudgetPlugin } from "./vite-bundle-guard";
import { mathEnginesPlugin } from "./vite.math";
import { glyphSetsPlugin, isGlyphChunkModule } from "./vite-glyphs";

// The bridge (Bun server) serves the built app from `web/dist` and proxies nothing — the
// browser talks to the same origin for both static files and /api. In `vite dev`, proxy the
// bridge so the SPA can hit the real socket-backed API while you iterate on the UI.
const BRIDGE = process.env.COLLIE_DEV_TARGET ?? "http://127.0.0.1:8787";

// Dev-only: extra Host headers to accept besides localhost. Set COLLIE_DEV_HOSTS to a comma-separated
// list (or "*" for any) when viewing the dev server from another device — e.g. a tailnet MagicDNS
// name like "bluefin". Vite blocks unknown Hosts by default (a DNS-rebinding guard). No effect on the
// production bundle: the bridge, not Vite, serves prod.
const devHosts = (process.env.COLLIE_DEV_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim())
  .filter(Boolean);
// `COLLIE_DEV_HOSTS="*"` maps to Vite's `allowedHosts: true`, which turns OFF the dev server's
// DNS-rebinding protection (any Host header is accepted). Dev-server-only — the bridge, not Vite,
// serves prod — but still worth a loud warning: prefer listing explicit hostnames (e.g.
// COLLIE_DEV_HOSTS="bluefin,localhost") so a malicious page can't rebind to your dev server.
const wildcardDevHost = devHosts.includes("*");
if (wildcardDevHost) {
  console.warn(
    '\n\x1b[33m⚠ COLLIE_DEV_HOSTS="*" accepts ANY Host header on the Vite dev server, disabling its\n' +
      "  DNS-rebinding guard. This is DEV-ONLY (prod is served by the bridge), but prefer explicit\n" +
      '  hostnames instead, e.g. COLLIE_DEV_HOSTS="bluefin,localhost".\x1b[0m\n',
  );
}
const allowedHosts = wildcardDevHost ? true : devHosts.length > 0 ? devHosts : undefined;

// `bun run playground` / `bun run design` (COLLIE_PLAYGROUND=1, bound to `COLLIE_DEV_HOST`, default
// 127.0.0.1) reuses this same Vite dev server on its own port
// (5199), but it must never resolve a real Collie instance: no root app, no bridge. This plugin
// only exists under that flag — normal `bun run dev` keeps the proxy above untouched — and it does
// two things: bounce `/` and `/index.html` to `/design.html` (the design reference), and answer every `/api/*` request
// itself (404, before the proxy above ever sees it) so nothing reaches a bridge.
const playgroundOnlyPlugin: Plugin | null =
  process.env.COLLIE_PLAYGROUND === "1"
    ? {
        name: "collie-playground-only",
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === "/" || req.url === "/index.html") {
              res.writeHead(302, { Location: "/design.html" });
              res.end();
              return;
            }
            if (req.url?.startsWith("/api/")) {
              res.writeHead(404, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "playground has no bridge" }));
              return;
            }
            next();
          });
        },
      }
    : null;

// Build stamp. A unique id is baked into the bundle (shown in the UI footer via __BUILD_INFO__) AND
// emitted to dist/build-info.json, which the bridge reads for the `X-Collie-Build` header and
// `/api/config`. Comparing the two tells you instantly whether a browser is running a stale,
// service-worker-cached bundle (caches are per-origin) — see docs/troubleshooting.md. The id mixes
// version + git sha + build time so it changes on every rebuild, even between commits.
// Shared by gitSha() and isReleaseBuild() below.
const git = (cmd: string) =>
  execSync(cmd, { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] })
    .toString()
    .trim();

function gitSha(): string {
  let sha: string;
  try {
    // A fixed 10, not git's per-repository default (7 to 9 or more): two machines on one commit must
    // stamp one string, or the crew build-skew check reads them as different builds.
    sha = git("git rev-parse --short=10 HEAD") || "nogit";
  } catch {
    return "nogit";
  }
  // Mark a dirty working tree so the footer stamp doesn't silently claim HEAD when the build
  // actually contains uncommitted work — the common case while developing (the bridge serves the
  // rebuilt `dist` straight off disk, so most builds here are pre-commit). Mirrors `git describe
  // --dirty`. The `-dirty` also flows into the build `id`, so a dirty rebuild always reads as a
  // fresh, distinct build to the stale-cache check. Its OWN try/catch: a `git status` failure must
  // keep the good sha (just drop the dirty marker), not discard it back to "nogit".
  let dirty = false;
  try {
    dirty = git("git status --porcelain").length > 0;
  } catch {
    /* keep the sha, just no dirty marker */
  }
  return dirty ? `${sha}-dirty` : sha;
}
// Clean-tree builds off a non-release commit (a preview branch, mid-development main) would
// otherwise stamp a version string identical to the real `vX.Y.Z` release, since `-dirty` only
// fires on an uncommitted tree. `-dev` covers that gap, but "does the version's tag exist and
// point at HEAD" alone is not enough: a checkout can legitimately hold no tags at all and still be
// a release. There are three shapes, and `channelFor` (vite-icons.ts) is the pure decision over
// them:
//
//   1. no git at all (a tarball or packaged build) -> release
//   2. git works, but the checkout holds NO tags at all -> release. This is the shallow, detached
//      checkout `herdr plugin install` leaves (cli/update.ts's header, around line 67): `git init`
//      + `fetch --depth 1` + `checkout --detach`, so it never fetched a tag either way. `collie
//      update` fetches tags properly later (cli/update.ts, ~700-735), but until then an empty tag
//      list here is normal for a genuine release install, not evidence of a dev tree.
//   3. git works and tags exist -> a real dev checkout, so the version's own tag decides: its
//      commit matching HEAD means release, anything else (including a missing tag for this
//      version) means dev. This is the case a dev lane on an untagged `chore(release):` commit
//      used to get wrong, building as release before its tag existed.
//
// Each git call below has its own try/catch, so one failure (e.g. no `.git`) doesn't discard
// evidence another call already gathered.
function gitEvidence(version: string): ChannelEvidence {
  let head: string | null;
  try {
    head = git("git rev-parse HEAD");
  } catch {
    head = null;
  }
  let tagCommit: string | null;
  try {
    tagCommit = git(`git rev-parse -q --verify "refs/tags/v${version}^{commit}"`);
  } catch {
    tagCommit = null;
  }
  let tagCount: number | null;
  try {
    const tags = git("git tag -l")
      .split("\n")
      .filter((line) => line.length > 0);
    tagCount = tags.length;
  } catch {
    tagCount = null;
  }
  return { head, tagCommit, tagCount };
}
// SAFETY: `web/package.json` is this repo's own manifest, sitting next to this config, and
// `scripts/check-version.sh` gates every build on its `version` agreeing with the other two files —
// so the field is both present and a string, or the build never gets here.
const pkgVersion = (
  JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as {
    version: string;
  }
).version;
const buildSha = gitSha();
// channelFor(pkgVersion's evidence) is computed ONCE and drives both the version stamp above and
// the icon/manifest channel below — never call it twice, the two must always agree.
const channel: Channel = channelFor(gitEvidence(pkgVersion));
const releaseBuild = channel === "release";
const stampedVersion = releaseBuild ? pkgVersion : `${pkgVersion}-dev`;
// `COLLIE_BUILD_TIME` (an ISO time) wins over the clock, for a caller that must pin the stamp: the e2e
// fixture builds the app twice and hands each build its own second (web/e2e/fixtures/builds.ts). The
// release job never sets it. Nothing needs two builds to agree: the math engines, which once imported
// the entry chunk that holds this stamp, are bundles of their own (vite.math.ts, ADR 0132).
function stampTime(): string {
  const forced = process.env.COLLIE_BUILD_TIME;
  if (forced !== undefined && forced !== "") {
    if (Number.isNaN(Date.parse(forced))) throw new Error(`COLLIE_BUILD_TIME is not a time: ${forced}`);
    return new Date(forced).toISOString();
  }
  return new Date().toISOString();
}
const buildTime = stampTime();
const BUILD_INFO = {
  version: stampedVersion,
  sha: buildSha,
  time: buildTime,
  id: `${stampedVersion}+${buildSha}.${Math.floor(Date.parse(buildTime) / 1000)}`,
  channel,
};

// Emit dist/build-info.json so the bridge can read the current build id. Kept out of the SW precache
// (not in workbox globPatterns) so the server always reads it fresh from disk after a rebuild.
const buildInfoPlugin: Plugin = {
  name: "collie-build-info",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "build-info.json",
      source: JSON.stringify(BUILD_INFO, null, 2),
    });
  },
};

// A release build must ship index.html byte-for-byte unchanged, so this only rewrites the four
// icon <link> hrefs, and only for index.html — never the dev pages (design.html, playground.html),
// which carry their own -playground links statically instead (see design.html itself). vite-icons.ts's
// transformIndexIcons is a no-op on the release channel, so the `if` here is belt-and-braces: it
// also means the hook never even inspects a file that isn't index.html.
const channelIconsPlugin: Plugin = {
  name: "collie-channel-icons",
  transformIndexHtml: {
    order: "pre",
    handler(html, ctx) {
      if (!ctx.filename.endsWith("/index.html")) return html;
      return transformIndexIcons(html, channel);
    },
  },
};

const channelManifest = manifestFor(channel);

// The speech worker's entry, the one worker built under `stt/` (the `worker` block below).
const STT_WORKER_ENTRY = resolve(import.meta.dirname, "src/stt/worker.ts");

// The theme marks (components/brand-mark.tsx). Each is a dynamic import and goes under `marks/`,
// out of the precache like the math engines: the Collie mark is the default, and a device that never picks
// another never downloads a byte of the others. Any `<id>-mark.tsx` but the Collie one and the host, so a new mark
// needs no change here. src/sw.ts caches the chosen one on first use.
const MARK_MODULE = /[\\/]src[\\/]components[\\/](?!(?:collie|brand)-mark\.tsx)[a-z][a-z-]*-mark\.tsx$/;

/** The folder an output chunk goes in: `marks`, `glyphs`, or the app's own `assets`. */
function chunkFolder(ids: readonly string[]): string {
  if (ids.length > 0 && ids.every((id) => MARK_MODULE.test(id))) return "marks";
  // The glyph sets (ADR 0137, vite-glyphs.ts): one chunk each, out of the precache like the marks.
  if (ids.length > 0 && ids.every(isGlyphChunkModule)) return "glyphs";
  return "assets";
}

// THE BUILD TAKES REACT ROUTER'S PRODUCTION FILES. Its package exports map names only
// `dist/development/` for every condition, so a plain import bundles the development build. The
// production twin beside it differs by one flag, `ENABLE_DEV_WARNINGS = false`, which lets the minifier
// drop the console warnings the development build carries. Build only: `vite dev` keeps the warnings.
// Found through the package's own `package.json` export, so a hoisted install resolves it too.
//
// Resolved in `buildStart`, never at module load: loading this file must not need `node_modules`. A real
// build always has them (cli/build.ts installs both trees first), but `cli/build.test.ts` loads the config
// from a scratch checkout with stub packages only, to read the build identity it stamps.
let reactRouterProduction: string | null = null;
function resolveReactRouterProduction(): string {
  try {
    const manifest = createRequire(import.meta.url).resolve("react-router/package.json");
    return resolve(dirname(manifest), "dist/production/index.mjs");
  } catch (error) {
    throw new Error(
      "The web build needs react-router installed: run `bun install` in web/ first. " +
        `(${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}
const reactRouterProductionPlugin: Plugin = {
  name: "collie-react-router-production",
  apply: "build",
  enforce: "pre",
  buildStart() {
    reactRouterProduction = resolveReactRouterProduction();
  },
  resolveId(source) {
    return source === "react-router" ? reactRouterProduction : null;
  },
};

// ADR 0052: ONE BUILD SERVES ANY MOUNT. The shell (index.html) is built ROOT-ABSOLUTE, every
// reference `/…`, and the bridge resolves it to the mount it was started with when it serves the
// file (bridge/server.ts, `mountIndexHtml`); at the root it is served as it lies on disk. Inside the
// bundle nothing may name the root: a chunk reaches its siblings and its assets from
// `import.meta.url`, a stylesheet from its own address, so the same files work under any path.
// `renderBuiltUrl` is how Vite is told that split: the HTML host keeps the base, every other host
// gets a relative URL.
//
// The guard on the shell's half of that contract. One reference that is not root-absolute — a
// bare `assets/x.js`, a `./` — would mount at the root and break under a path, at runtime, on
// someone else's machine; so a build whose index.html carries one fails HERE. External and inline
// values are not references to this build.
const mountReadyShellPlugin: Plugin = {
  name: "collie-mount-ready-shell",
  apply: "build",
  // Read back from disk once everything is written: the HTML transform hooks still see Vite's
  // public-asset placeholders in the inline style, which are resolved after them.
  writeBundle(options) {
    const dir = options.dir ?? resolve(import.meta.dirname, "dist");
    const html = readFileSync(resolve(dir, "index.html"), "utf8");
    const refs = [...html.matchAll(/(?:href|src)="([^"]*)"|url\(["']?([^"')]*)["']?\)/g)].map(
      (m) => m[1] ?? m[2] ?? "",
    );
    const foreign = refs.filter(
      (ref) => ref !== "" && !/^\/(?!\/)/.test(ref) && !ref.startsWith("#") && !/^(?:https?:|data:|mailto:)/.test(ref),
    );
    if (foreign.length > 0) {
      throw new Error(
        `index.html carries ${String(foreign.length)} reference(s) that are not root-absolute, so the bridge could` +
          ` not mount it under a path: ${foreign.join(", ")}`,
      );
    }
  },
};

export default defineConfig({
  // The shell is root-absolute and the bridge mounts it (ADR 0052, above).
  base: "/",
  experimental: {
    renderBuiltUrl(_filename, { hostType }) {
      return hostType === "html" ? undefined : { relative: true };
    },
  },
  define: { __BUILD_INFO__: JSON.stringify(BUILD_INFO) },
  plugins: [
    reactRouterProductionPlugin,
    react(),
    glyphSetsPlugin(import.meta.dirname),
    tailwindcss(),
    mathEnginesPlugin(),
    buildInfoPlugin,
    channelIconsPlugin,
    mainChunkBudgetPlugin,
    VitePWA({
      // Build the manifest + service worker. We use `injectManifest` (not the default generateSW)
      // because we hand-write the SW in `src/sw.ts` to add `push` + `notificationclick` handlers a
      // generated SW can't give us — without a `push` listener the browser shows a generic "site
      // updated in the background" instead of the agent's notification. The SW still precaches the
      // app shell + SPA-falls-back navigations (see src/sw.ts); it compiles to dist/sw.js.
      // Registration is done manually in main.tsx via the `virtual:pwa-register` module (a bundled,
      // same-origin script) so we never inject an inline <script>, which the strict CSP blocks.
      injectRegister: false,
      // `crossorigin="use-credentials"` on the manifest <link>: browsers fetch a manifest without
      // cookies by default, so behind Cloudflare Access the request never reaches Collie and the app
      // cannot install (#341, ADR 0081). Same-origin everywhere else, so no other door notices.
      useCredentials: true,
      registerType: "autoUpdate",
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts", // source; compiled to dist/sw.js (the bridge sets Service-Worker-Allowed: /)
      includeAssets: includeAssetsFor(channel),
      manifest: {
        name: channelManifest.name,
        short_name: channelManifest.short_name,
        description: "Monitor and reply to your terminal AI agents from your phone",
        // Relative, so the installed app's start page and scope are the mount the manifest was
        // served from (ADR 0052). No `id`: a manifest id is resolved against the ORIGIN, so a
        // relative one would name the root for every mount; left out it defaults to the processed
        // `start_url`, which for a root install is `https://host/`, the identity every phone
        // already holds. Do not add an `id` or a query to `start_url`: either mints a new app and
        // orphans every home-screen icon.
        start_url: "./",
        scope: "./",
        // Android Web Share Target: registers the installed PWA in the system Share Sheet.
        // Relative so a mount under `/collie/` stays inside its mount (ADR 0052), matching
        // `start_url` and `scope`. GET opens `/new` with `title`, `text` and `url`, where the user
        // picks the agent and folder before starting a session; the shared text is seeded into that
        // new pane's composer draft and never auto-sent.
        share_target: {
          action: "./new",
          method: "GET",
          params: {
            title: "title",
            text: "text",
            url: "url",
          },
        },
        display: "standalone",
        // Not locked to portrait: the manifest was the only thing stopping an installed Collie from
        // rotating on a tablet. Every route lays out as a centred column rather than a fluid sheet —
        // 640px on the dashboard, space, Settings, Crew and Updates, 768px on the pane and history
        // screens above that breakpoint — so a wide viewport gets a real layout and not a stretched
        // phone. `"any"` defers to the device instead of overriding it, so a tablet held in
        // landscape with rotation lock on still stays portrait.
        orientation: "any",
        background_color: "#0a0a0a",
        theme_color: "#0a0a0a",
        // The 192/512 are safe-zone-padded, so they serve as both the regular ("any") install
        // icon and the Android adaptive ("maskable") icon, and they paint their own paper —
        // an app icon that lets the home screen through is a bug. (favicon.svg is intentionally
        // NOT a manifest icon: it is a different drawing — the head alone, on no background,
        // legible at 16px — so declaring it sizes:"any" would let an installer pick the wrong
        // artwork for the install icon.)
        //
        // THE TILES ARE THE DARK POLARITY BECAUSE THE MANIFEST IS DARK. Android paints the
        // install splash as this icon centred on `background_color`, and a manifest colour is a
        // single value — it cannot follow the OS the way index.html's paired `theme-color` metas
        // and index.css's `light-dark()` do. `background_color` and `theme_color` were already
        // both #0a0a0a, so the light tile that shipped first put a near-white square on black:
        // the one combination that is wrong under EVERY theme. Making the tile dark makes all
        // three manifest values agree, and it is the choice that costs least — flipping
        // `background_color` to the light paper instead would leave `theme_color` dark, i.e. a
        // light splash under dark system bars, and it would still be one fixed polarity.
        // The tile's own paper is #0f1113 against a #0a0a0a splash: a hair lighter, invisible in
        // practice, and `background_color` is left alone so the installed chrome keeps one value.
        // If these are ever re-copied, take the `collie-tile-dark-*` files, not the light ones.
        //
        // A dev build (channel !== "release") swaps this pair for the `-dev` tiles instead
        // (vite-icons.ts's manifestFor): the same mark and safe-zone padding on an orange ground,
        // so a dev install is unmistakable next to a release install on the same home screen.
        // The dark-tile argument above is about the release set; a dev splash shows an orange
        // tile on the dark `background_color`, which is the point of the channel.
        // vite-icons.ts spells the tile srcs root-absolute; the manifest is relative (above).
        icons: channelManifest.icons.map((icon) => ({
          src: `./${icon.src.replace(/^\/+/, "")}`,
          sizes: icon.sizes,
          type: icon.type,
          purpose: icon.purpose,
        })),
      },
      injectManifest: {
        // Files baked into the precache manifest (injected at src/sw.ts's `self.__WB_MANIFEST`).
        // The SPA navigation fallback + /api denylist now live in src/sw.ts (a NavigationRoute):
        // injectManifest hands routing to the custom SW rather than generating it here.
        // The bundled Nerd Font faces are deliberately excluded: they total ~1.1 MB and
        // `unicode-range` already makes them lazy (index.css), so precaching them would charge
        // every install for glyphs most herds never paint. src/sw.ts caches them on first use.
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webmanifest}"],
        // The main chunk must stay in the precache (M46 offline reading), and Workbox refuses to
        // build past its 2 MiB default. ADR 0169 holds the size
        // history and what to do before raising it again.
        maximumFileSizeToCacheInBytes: PRECACHE_MAX_FILE_BYTES,
        // A release build's precache must not carry the dev channel's icons, and neither build
        // may carry the playground's — see vite-icons.ts's precacheIgnoresFor. Without this, a
        // release SW precached the dev AND playground icon sets too, every byte of it competing
        // with the app's own polls on a slow link (2026-09-12 proxy log on a phone).
        // The vendored speech engine (public/stt/, ADR 0096) stays out of the precache for the
        // reason the Nerd Font faces do: its glue is a .js file the glob would otherwise take, and
        // nobody who never taps Whistle should pay for it on install. It loads on first use.
        // The math engines (`math/`, their own build, vite.math.ts) stay out for the same reason:
        // they are a device's opt-in, and Off is the default.
        // The theme marks (`marks/`) stay out too: Collie is the default mark. So do the glyph
        // sets (`glyphs/`): lucide is in the entry bundle and draws until a set arrives.
        globIgnores: [...precacheIgnoresFor(channel), "stt/**", "math/**", "marks/**", "glyphs/**"],
      },
      // Over plain HTTP (insecure context) the SW can't register; in dev we don't want it anyway.
      devOptions: { enabled: false },
    }),
    playgroundOnlyPlugin,
    mountReadyShellPlugin,
  ],
  resolve: {
    alias: { "@": resolve(import.meta.dirname, "src") },
  },
  // THE SPEECH WORKER IS A CLASSIC SCRIPT UNDER `stt/` (ADR 0096 Decision 8). Classic, an IIFE,
  // because it loads the vendored glue with `importScripts`. Under `stt/`, because the bridge gives
  // every `.js` there the one policy that allows wasm, and a worker loaded from a URL runs under its
  // own response's policy. Only that one entry goes there: any other worker keeps Vite's default
  // name under `assets/`, so it never gets the wasm grant by accident. lib/stt-engine.ts makes it
  // with `new Worker(new URL(...), { type: "classic" })`, which Vite rewrites to this file's real,
  // relative, same-origin URL, never a `blob:` (a blob worker inherits the document's policy).
  worker: {
    format: "iife",
    rolldownOptions: {
      output: {
        entryFileNames: (chunk) =>
          chunk.facadeModuleId === STT_WORKER_ENTRY ? "stt/[name]-[hash].js" : "assets/[name]-[hash].js",
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // A couple of small chunks beat one big one on a phone over the tailnet.
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      // A lazy module that a static import pulled back into another chunk fails the build, except the
      // listed ones (vite-bundle-guard.ts, ADR 0169). Every other log goes on as before.
      onLog(level, log, handler) {
        if (isForbiddenIneffectiveImport(log)) throw new Error(ineffectiveImportError(log));
        handler(level, log);
      },
      output: {
        codeSplitting: {
          groups: [{ name: "router", test: /node_modules\/(?:react-router|@remix-run)\// }],
        },
        // NOTHING OF THE MATH ENGINES IS IN THIS BUILD. They are bundles of their own under `math/`,
        // built after this one by mathEnginesPlugin (vite.math.ts), and the app loads them by URL
        // (lib/math/engine.ts), so no chunk here imports one and none of them imports a chunk here.
        // The theme marks and the glyph sets go in folders of their own (chunkFolder above).
        chunkFileNames: (chunk) => `${chunkFolder(chunk.moduleIds)}/[name]-[hash].js`,
      },
    },
  },
  server: {
    port: 5173,
    allowedHosts,
    proxy: {
      "/api": {
        target: BRIDGE,
        changeOrigin: true,
        // The bridge trusts only its own origin (bridge/server.ts § checkAccess), and `changeOrigin`
        // rewrites Host to the bridge while the browser's Origin stays the dev server's. A request the
        // browser made from THIS dev server's own page is same-origin here, so it is forwarded as
        // the bridge's own origin. Any other Origin (a page from some other localhost port) goes
        // through as it came and is refused.
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq, req) => {
            const origin = req.headers.origin;
            if (origin !== undefined && req.headers.host !== undefined && origin === `http://${req.headers.host}`) {
              proxyReq.setHeader("origin", new URL(BRIDGE).origin);
            }
          });
        },
      },
    },
  },
});
