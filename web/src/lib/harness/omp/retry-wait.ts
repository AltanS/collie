import type { StyledLine } from "../../blocks";
import { OMP_GLYPH_PRESETS } from "./keycaps";
import { lineText } from "./markers";

// omp 19.9.0 waits between two attempts of a failed request, and prints the wait over its working row:
//
//    ◠ 429 · retry 3/5 in 1m54s
//
//     ⎋ Working…                                        Garden planner
//
// (`omp--v19-9-0-retry-wait--w88.txt`.) Its log has no row for it, so the screen is the only place that says so. The
// row counts only where omp prints it: painted, and with nothing but blanks between it and the working row.
const RETRY_ROW = /^ \S (?:\S.* · )?retry \d+\/\d+ in \d+[dhms](?: ?\d+[dhms])*$/u;
/** The working row, the statusline and the composer's last row, plus two rows an extension may add as a footer. */
const TAIL_ROWS = 5;

/** omp waits to retry a failed request. The caller has checked that the composer is on screen. */
export function retryRowOnScreen(lines: StyledLine[]): boolean {
  const shown = lines.filter((line) => lineText(line).trim() !== "");
  const working = shown.findLastIndex((line) =>
    OMP_GLYPH_PRESETS.some((preset) => lineText(line).trimStart().startsWith(`${preset.escape} `)),
  );
  const row = shown[working - 1];
  if (row === undefined || shown.length - working > TAIL_ROWS || !RETRY_ROW.test(lineText(row).trimEnd())) return false;
  return row.segments.every((segment) => segment.text.trim() === "" || segment.fg !== undefined);
}
