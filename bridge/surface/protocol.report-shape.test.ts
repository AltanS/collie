// The Send Protocol keeps the blanked shape of a refused send's last read (ADR 0123, amendment
// 2026-11-25): a report of that send carries the screen Collie judged. The ring holds blanked rows only.

import { describe, expect, test } from "bun:test";

import { silhouetteTextProblem } from "../../web/src/lib/report/shape-format.ts";
import { SilhouetteRing } from "../report-shape.ts";
import { DIALOG, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

describe("the shape of a refused send", () => {
  test("a refused send leaves the blanked shape of its last read, with the reader's codes, and no word of the screen", async () => {
    const silhouettes = new SilhouetteRing();
    const { pane, send, protocol } = rig({ silhouettes });
    pane.transcript = ["> a marker question about capybaramarker", "An answer about capybaramarker"];
    pane.dialog = DIALOG;
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "refused" });
    const requestId = answer.receipt?.requestId ?? "";
    const kept = protocol.reportSilhouette("main", "%1", [requestId]);
    expect(kept?.at).toBe("refusal");
    expect(JSON.stringify(kept).toLowerCase()).not.toContain("capybara");
    expect(JSON.stringify(kept)).not.toContain("proceed");
    const rows = kept?.variants[0]?.text ?? [];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(silhouetteTextProblem(row)).toBeNull();
    expect(kept?.reader.profile).toBe("claude");
    expect(kept?.reader.cues.length).toBeGreaterThan(0);
  });

  test("a send that went through leaves nothing", async () => {
    const silhouettes = new SilhouetteRing();
    const { send } = rig({ silhouettes });
    expect((await send("please fix the failing test")).receipt).toMatchObject({ outcome: "sent" });
    expect(silhouettes.size).toBe(0);
  });

  test("a new generation of the pane drops the capture", async () => {
    const silhouettes = new SilhouetteRing();
    let generation = "gen-1";
    const { pane, send, protocol } = rig({ silhouettes, generation: () => generation });
    pane.dialog = DIALOG;
    const answer = await send("hello there");
    generation = "gen-2";
    expect(protocol.reportSilhouette("main", "%1", [answer.receipt?.requestId ?? ""])).toBeNull();
    expect(silhouettes.size).toBe(0);
  });

  test("the screen now, read with the pane's profile, says report", async () => {
    const { pane, protocol } = rig();
    pane.dialog = DIALOG;
    const now = await protocol.silhouetteNow("%1", "claude");
    expect(now?.at).toBe("report");
    // The fake pane draws no colour, and the account says so.
    expect(now?.reader.src).toBe("unstyled");
    for (const row of now?.variants[0]?.text ?? []) expect(silhouetteTextProblem(row)).toBeNull();
  });
});
