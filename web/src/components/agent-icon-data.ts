// Per-agent brand marks for AgentIcon. Each `d` is a 24×24 single-path glyph in the agent's
// official logo, paired with the brand's tile color. Sources (all verified against each project's
// own favicon/site): Claude + Codex(OpenAI) via Simple Icons (CC0); pi via Simple Icons / pi.dev
// favicon (#09090b tile); opencode via opencode.ai's site mark (#080808 tile, theme_color); agy
// (Antigravity, keyed under both "agy" and "antigravity") via the arch of antigravity.google/favicon.svg
// on the white tile of its apple-touch-icon, copied 2026-12-03, no terms stated; omp
// via omp.sh/favicon.svg (#0f0a14 tile, and the one mark whose official paint is a gradient,
// `grad`); grok via grok.com/images/favicon.svg (the slashed circle its app icon also wears;
// grok.com's page header draws a different, animated bot face, which is not the brand mark); muse
// via muse.ai/images/landing/brand/muse-logo.svg, the Muse family's mark on the white tile of
// muse.ai's own app icon. Muse Code itself has none (its page at dev.meta.ai/products/muse-code
// shows only Meta's, its CLI prints only its name), and dev.meta.ai links muse.ai as Muse's site.
// mcode (MiniMax Code) has no vector mark to copy: its TUI welcome banner is block art
// (MiniMax-AI/minimax-code docs/assets/wordmark-light.svg, blue #3DAEFF), and the official logo is a
// gradient the brand book reserves for the logo shown alone, never inside a product (MiniMax Brand
// Book, 2026-09-14, § Logo Colors). So the `d` is the block M of that banner drawn as one 24×24
// silhouette, and #5B50E6 is a flat purple from the product gradient the book lists for product
// branding (#7A27FF → #1BA4FF), flat because the book allows the gradient only on the logo. Nothing
// is copied from an asset file: the letter's shape and the brand's own colours are what is taken.
// To refresh: re-run the fetch in CHANGELOG and replace the `d` strings.

export interface AgentBrand {
  /** Tile background — the agent's official brand color. */
  bg: string;
  /** Mark color, chosen for contrast on `bg`. Ignored when `grad` is set — it is then the colour a
   *  future flattening would take, which for omp is the gradient's mid stop. */
  fg: string;
  /** Stops of the mark's own gradient, top-left → bottom-right, evenly spaced, for a brand whose
   *  official mark IS a gradient (omp, muse, and agy as an approximation). Not a contrast device: flat `#9B4DFF` on omp's tile measures
   *  4.56:1 and would read fine. It is fidelity — flattening ships a mark omp itself never paints.
   *
   *  Two stops minimum, by type: one stop (or none) is a gradient that paints nothing, and a mark
   *  referencing it goes invisible on every surface at once. Absent is how a brand says "flat". */
  grad?: readonly [string, string, ...string[]];
  /**
   * The brand's colour when it has to be painted ON COLLIE'S OWN GROUND rather than on its tile —
   * the actions row's harness segment, which tints itself with this and draws its icons in it.
   *
   * It is a separate field and not `bg`, because a tile colour is chosen to sit under a white mark
   * and half of these are near-black: Codex's #000000 and pi's #09090B are invisible as an icon in
   * the dark theme and unreadable as a tint in the light one. **Absent is a real answer.** Those
   * brands are monochrome by design, so the segment falls back to the app's own muted ground, which
   * is what "this is Codex" looks like when Codex's own colour is black.
   */
  accent?: string;
  /** "fill" for solid silhouettes, "stroke" for outlined marks (opencode). */
  mode: "fill" | "stroke";
  /** 24×24 path data. */
  d: string;
}

// A Map, not an object literal: the key is Herdr's agent string, so an object lookup would answer
// for inherited names ("constructor", "toString") with something that is not a brand at all.
export const AGENT_BRANDS = new Map<string, AgentBrand>([
  ["claude", { bg: "#D97757", fg: "#FFFFFF", accent: "#D97757", mode: "fill", d: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" }],
  ["codex", { bg: "#000000", fg: "#FFFFFF", mode: "fill", d: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" }],
  ["pi", { bg: "#09090B", fg: "#FFFFFF", mode: "fill", d: "M0 0v24h6v-6h6v-6H6V6h6v6h6V0Zm18 12v12h6V12Z" }],
  ["opencode", { bg: "#080808", fg: "#FFFFFF", mode: "stroke", d: "M8.75 8.75V2.75H21.25V15.25H15.25M15.25 8.75H2.75V21.25H15.25V8.75Z" }],
  // agy (Antigravity): the arch from antigravity.google/favicon.svg, its one path rescaled to fill the
  // 24×24 width and centred — the same path, not a redrawing. Antigravity paints it with blurred
  // colour blobs, which one linear gradient cannot copy; `grad` is the nearest reading of it along
  // our axis (warm top, blue legs, the blue of the favicon's #3186FF). Keyed under both names.
  [
    "agy",
    {
      bg: "#FFFFFF",
      fg: "#3186FF",
      accent: "#3186FF",
      mode: "fill",
      grad: ["#00B95C", "#FFE432", "#FC413D", "#3186FF", "#3186FF", "#3186FF", "#3186FF"],
      d: "M21.75 22.55C23.09 23.56 25.1 22.89 23.26 21.04C17.73 15.68 18.9 0.95 12.04 0.95C5.17 0.95 6.34 15.68 0.81 21.04C-1.2 23.05 0.98 23.56 2.32 22.55C7.51 19.03 7.18 12.84 12.04 12.84C16.89 12.84 16.56 19.03 21.75 22.55z",
    },
  ],
  [
    "antigravity",
    {
      bg: "#FFFFFF",
      fg: "#3186FF",
      accent: "#3186FF",
      mode: "fill",
      grad: ["#00B95C", "#FFE432", "#FC413D", "#3186FF", "#3186FF", "#3186FF", "#3186FF"],
      d: "M21.75 22.55C23.09 23.56 25.1 22.89 23.26 21.04C17.73 15.68 18.9 0.95 12.04 0.95C5.17 0.95 6.34 15.68 0.81 21.04C-1.2 23.05 0.98 23.56 2.32 22.55C7.51 19.03 7.18 12.84 12.04 12.84C16.89 12.84 16.56 19.03 21.75 22.55z",
    },
  ],
  ["mcode", { bg: "#5B50E6", fg: "#FFFFFF", accent: "#5B50E6", mode: "fill", d: "M3 4h4.5l4.5 7 4.5-7H21v16h-4V9.5l-5 7.5h-1l-5-7.5V20H3V4z" }],
  // dsh-tui (DeepSeek Harness TUI): pixel whale mark from `@deepseek-harness-tui/dsh-tui` 0.20.2
  // `assets/plugin-icon.svg` (see public/glyphs/LICENSE-dsh-tui.txt), rescaled to 24x24, paired with DeepSeek brand blue
  // (`#4D6BFE` from `theme.js`).
  [
    "dsh-tui",
    {
      bg: "#4D6BFE",
      fg: "#FFFFFF",
      accent: "#4D6BFE",
      mode: "fill",
      d: "M1.04 9.91L2.09 9.91L2.09 7.83L4.17 7.83L4.17 6.78L12.52 6.78L12.52 7.83L15.65 7.83L15.65 8.87L17.74 8.87L17.74 6.78L18.78 6.78L18.78 4.7L20.87 4.7L20.87 6.78L21.91 6.78L21.91 4.7L24 4.7L24 10.96L22.96 10.96L22.96 13.04L20.87 13.04L20.87 16.17L18.78 16.17L18.78 18.26L14.61 18.26L14.61 17.22L12.52 17.22L12.52 19.3L6.26 19.3L6.26 18.26L4.17 18.26L4.17 17.22L2.09 17.22L2.09 15.13L1.04 15.13ZM0 5.74H1.04V6.78H0ZM1.04 3.65H2.09V4.7H1.04ZM3.13 4.7H4.17V5.74H3.13Z",
    },
  ],
  // program: the speech bubble of a durable program's own mark (bridge/mux/durable/logo.ts), as one
  // 24×24 silhouette, for the belt section that holds its Steer and Stop. Keyed by what the mark IS,
  // not by the multiplexer's name, which the frontend never spells (scripts/check-mux-names.sh). It is
  // the adapter's mark and not any program's logo, so it carries no brand colour: the section falls
  // back to the app's muted ground, as Codex's and pi's do.
  [
    "program",
    {
      bg: "#767676",
      fg: "#FFFFFF",
      mode: "fill",
      d: "M5 3.5h14A3.5 3.5 0 0 1 22.5 7v8a3.5 3.5 0 0 1-3.5 3.5h-6.5L7 22.5v-4H5A3.5 3.5 0 0 1 1.5 15V7A3.5 3.5 0 0 1 5 3.5zM6.5 9a1 1 0 0 0 0 2h11a1 1 0 0 0 0-2zM6.5 13a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2z",
    },
  ],
  // omp (oh-my-pi): the π from omp.sh/favicon.svg, its 64×64 mark rescaled ×0.6 and centred to fill
  // 24×24 (the tile adds its own padding) — the same path, not a redrawing. Gradient stops are that
  // favicon's, and match the TUI's own welcome mark.
  [
    "omp",
    {
      bg: "#0F0A14",
      fg: "#9B4DFF",
      // The gradient's mid stop, which is omp's mark flattened to one colour on our ground.
      accent: "#9B4DFF",
      mode: "fill",
      grad: ["#ED4ABF", "#9B4DFF", "#5AD8E6"],
      d: "M1.2 0h21.6v4.8h-6v19.2h-4.8V4.8H8.4v13.2H3.6V4.8H1.2z",
    },
  ],
  // Attribution: the grok mark is from grok.com/images/favicon.svg and the muse mark from
  // muse.ai/images/landing/brand/muse-logo.svg, both copied 2026-10-15. Neither source states
  // terms. The marks belong to their owners, and Collie shows them only to name the harness.
  // grok: the favicon's two mark paths, its 400×400 mark box (56..456 of 512) rescaled ×0.06 to
  // fill 24×24 — the same paths, not a redrawing. Monochrome by design, so no accent.
  ["grok", { bg: "#050505", fg: "#FCFCFC", mode: "fill", d: "M9.269 15.406L17.248 9.263C17.639 8.962 18.198 9.079 18.384 9.547C19.365 12.014 18.927 14.978 16.976 17.014C15.024 19.049 12.308 19.496 9.826 18.479L7.115 19.788C11.004 22.56 15.726 21.875 18.677 18.795C21.018 16.354 21.743 13.026 21.065 10.025L21.071 10.032C20.088 5.624 21.313 3.862 23.822 0.258C23.881 0.173 23.941 0.088 24 0L20.699 3.443V3.432L9.267 15.408ZM7.623 16.898C4.831 14.118 5.312 9.814 7.694 7.332C9.455 5.495 12.341 4.746 14.86 5.848L17.565 4.545C17.078 4.178 16.453 3.783 15.736 3.505C12.497 2.114 8.618 2.806 5.984 5.551C3.451 8.193 2.654 12.255 4.022 15.722C5.044 18.312 3.369 20.145 1.681 21.994C1.083 22.65 0.483 23.306 0 24L7.62 16.901Z" }],
  // muse: muse-logo.svg's one path, its 100×100 box rescaled ×0.24 and centred to 24×24 — the same
  // path, not a redrawing. Its gradient runs dark top-left to light bottom-right; the official stops
  // sit at 25/70/100% along a longer axis, evenly spaced here as `grad` requires.
  [
    "muse",
    {
      bg: "#FFFFFF",
      fg: "#0064E0",
      // The gradient's mid stop: the white tile cannot tint Collie's own ground.
      accent: "#0064E0",
      mode: "fill",
      grad: ["#0040DC", "#0064E0", "#0082FB"],
      d: "M5.91 3.869C6.777 3.869 7.396 4.546 7.396 5.607C7.396 6.669 7.225 7.626 6.941 9.659C6.738 11.084 6.389 13.258 6.243 14.162C6.523 13.628 7.178 12.378 7.294 12.144C8.666 9.375 10.096 6.901 10.508 6.246C11.054 5.372 11.535 5.021 12.278 5.021C12.664 5.022 13.124 5.217 13.352 5.477C13.66 5.829 13.725 6.398 13.714 7.019C13.698 7.97 13.574 9.486 13.405 11.177C13.33 11.929 13.185 13.466 13.087 14.496C13.965 12.925 15.591 10.035 16.246 9.025C16.817 8.146 17.392 7.579 18.164 7.579C18.83 7.579 19.651 8.05 19.603 9.302C19.531 11.149 19.264 15.174 19.143 16.979C19.96 15.79 21.033 14.029 21.436 13.367C21.842 12.698 22.26 12.157 22.894 12.139C23.544 12.12 23.979 12.562 23.999 13.244C24.019 13.927 23.612 14.694 23.072 15.565C22.486 16.511 21.831 17.523 21.033 18.468C20.236 19.413 19.502 20.131 18.384 20.131C17.382 20.131 16.677 19.465 16.628 18.246C16.602 17.607 16.723 16.234 16.814 15.16C16.92 13.917 17.048 12.717 17.137 11.923C16.256 13.535 14.402 16.912 13.568 18.23C12.752 19.52 12.355 19.974 11.493 19.975C10.631 19.975 10.253 19.354 10.241 18.42C10.227 17.407 10.988 11.324 11.246 9.297C10.828 10.191 9.801 12.385 9.157 13.69C8.534 14.953 7.489 17.135 6.73 18.393C6.184 19.298 5.57 19.975 4.66 19.975C3.75 19.975 3.236 19.363 3.236 18.379C3.236 17.395 3.521 15.756 3.827 13.723C3.98 12.739 4.155 11.667 4.352 10.53C4.496 9.708 4.746 8.26 4.9 7.371C4.2 8.461 2.941 10.423 2.558 11.014C2.131 11.671 1.749 12.15 1.115 12.15C0.416 12.15 0 11.605 0 10.971C0 10.337 0.322 9.848 0.846 8.988C1.518 7.883 2.726 6.377 3.388 5.586C4.168 4.654 4.947 3.869 5.91 3.869Z",
    },
  ],
]);
