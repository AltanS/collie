import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lineText } from "../../blocks";
import { rowsOf, readScreen } from "../../../test/surface-corpus";
import { readerBlocks } from "../../surface/lift";
import { findInputFrame } from "../../surface/frame";
import { requireProfile } from "../../surface/profile";
import { isFree } from "../../surface/surface";
import { agyAdapter } from "./index";

// agy 1.5.26 under its box, cut from two live panes on 2026-12-09 (w130; the transcript above the box,
// the names in the rail and the task commands replaced by neutral text): the rail lists a swarm
// (`  ● Swarm(…)  … · alt+s board · alt+x dismiss`), background tasks (`  ● [hh:mm:ss] … running`) and,
// under the rows it shows, `  ↓ 1 more`. Before, the swarm row and `↓ 1 more` broke the box, and the
// phone showed the unread card over an idle pane.

const IDLE = requireProfile("agy").idle;
const LOCAL = join(import.meta.dirname, "fixtures");
const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const SWARM = "agy--v1526-rail-swarm-idle--w130.txt";
const rawOf = (name: string) => readFileSync(join(existsSync(join(LOCAL, name)) ? LOCAL : PANES, name), "utf8");
const rowsOfFixture = (name: string) => rowsOf(rawOf(name));
const surfaceOf = (name: string) => readScreen(rowsOfFixture(name), "agy", IDLE).surface;
/** The blocks the phone builds, the unread-dialog card included. */
const cardsOf = (name: string) => readerBlocks(rowsOfFixture(name), "agy").map((block) => block.kind);

describe("agy 1.5.26: every rail row under the box", () => {
  it("a swarm row, two task rows and `↓ 1 more`: an idle, empty box, no unread card", () => {
    const name = SWARM;
    expect(surfaceOf(name)).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(isFree(surfaceOf(name))).toBe(true);
    expect(agyAdapter.composerReady!(rowsOfFixture(name))).toBe(true);
    expect(cardsOf(name)).toEqual(["raw"]);
  });

  it("three task rows (the earlier shape) still read the same", () => {
    const name = "agy--v1526-rail-tasks-idle--w130.txt";
    expect(isFree(surfaceOf(name))).toBe(true);
    expect(cardsOf(name)).toEqual(["raw"]);
  });

  it("the box's own rule and the closing rule hold the rail: the frame ends on the closing rule", () => {
    const rows = rowsOfFixture(SWARM);
    const frame = findInputFrame(rows, IDLE)!;
    expect(lineText(rows[frame.bottom]!).trimEnd()).toMatch(/^─+$/u);
    expect(lineText(rows[frame.bottom - 1]!).trimEnd()).toBe("  ↓ 1 more");
  });

  it("a row of another shape in the rail still refuses the box", () => {
    const raw = rawOf(SWARM).replace("  ↓ 1 more", "  and one more thing");
    const rows = rowsOf(raw);
    expect(isFree(readScreen(rows, "agy", IDLE).surface)).toBe(false);
    expect(agyAdapter.composerReady!(rows)).toBe(false);
  });

  it("a dialog over the rail (its question at column 0) is still no box", () => {
    expect(isFree(surfaceOf("agy--v1412-subagent-band-permission.txt"))).toBe(false);
  });
});
