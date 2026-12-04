// The size budget of Collie's own weight. `scripts/check-size-budget.ts` reads this table and fails
// when a measure passes its budget. The binary's total is NOT budgeted: a change of the Bun runtime
// moves it by 15 MB with no change of ours. Only what we ship ON TOP of the runtime is.
//
// To RAISE a budget: change `budget` AND `measured` AND `measuredOn` here, in the commit that grows the
// number, and put the measured reason in that commit's message. A raise is then one visible diff with a
// cause. Never raise a budget to get a red run green without reading which input grew first (the failing
// run prints the ten largest inputs of the measure).
//
// Each measure's `measured` is the value of the day in `measuredOn`; it is information for the reader of
// a later diff, and no check reads it.

export interface SizeBudget {
  /** The most bytes the measure may reach. */
  readonly budget: number;
  /** The value on `measuredOn`. */
  readonly measured: number;
  /** The day `measured` was read, `YYYY-MM-DD`. */
  readonly measuredOn: string;
}

export const SIZE_BUDGET = {
  /** The whole CLI bundle, minified, no compile: the sum of every input's bytes in the output. */
  ownBundle: { budget: 6_900_000, measured: 6_495_877, measuredOn: "2026-12-04" },
  /** The inputs reached ONLY through the lazy import of the terminal screens in `cli/render.ts`. */
  terminalScreens: { budget: 430_000, measured: 387_283, measuredOn: "2026-12-04" },
  /** Every input under `node_modules`, together. */
  packages: { budget: 620_000, measured: 548_335, measuredOn: "2026-12-04" },
  /** Web, from a built `web/dist`: the entry HTML and what it names (scripts, styles, preloads), gzip -9. */
  webFirstLoadGzip: { budget: 1_050_000, measured: 985_296, measuredOn: "2026-12-04" },
  /** Web, from a built `web/dist`: the files the service worker caches up front, raw bytes. */
  serviceWorkerPrecache: { budget: 7_800_000, measured: 7_193_793, measuredOn: "2026-12-04" },
} as const satisfies Readonly<Record<string, SizeBudget>>;

/**
 * Repo paths no bundled input may be. One entry per file, with the reason as a comment. A file that
 * lands in the binary and is on this list fails the guard.
 *
 * Empty today. `web/src/lib/i18n/messages/en.ts` (269 kB) is a known needless input: one importer,
 * `cli/theme-check.ts`, which reads about ten keys. It stays out of this list until it is fixed,
 * because a listed file fails the guard at once.
 */
export const MUST_NOT_BE_IN_THE_BINARY: readonly string[] = [];
