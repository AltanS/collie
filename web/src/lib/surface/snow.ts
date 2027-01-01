/**
 * The snow a harness lets fall over a fresh chat, and the hint that turns it off: one-dot braille, `*`
 * and `✻`, each alone or side by side (Claude Code 2.1.354). Read only where the profile says so
 * (`idle.volatile.above.snow`): on another harness the same marks are a spinner or a bullet.
 */
const SNOW = /(?<=^|\s)[\u2801\u2802\u2804\u2808\u2810\u2820\u2840\u2880*✻]+(?=\s|$)|\/snow to turn off/gu;

/** A row above the box with the snow taken off it, so a flake that fell a row is no moved screen. */
export function snowless(row: string): string {
  return row.replace(SNOW, (run) => " ".repeat(run.length)).trimEnd();
}
