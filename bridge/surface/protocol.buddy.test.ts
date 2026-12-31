import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rig, still, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const BUDDY = readFileSync(join(import.meta.dir, "..", "..", "web", "src", "fixtures", "buddy", "claude--v21358-buddy-beside-box.txt"), "utf8");

describe("a buddy beside the box", () => {
  test("the Claude buddy capture reads its input box: the read is no `no-match`", async () => {
    const pane = still(BUDDY);
    const { protocol } = rig({ pane, harness: "claude", version: "2.1.358" });
    const prepared = await protocol.handle({ id: "buddy-prepare-1", text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(prepared.surface?.reason).not.toBe("no-match");
    expect(prepared.surface?.composer).not.toBe("unknown");
    expect(pane.calls).toEqual([]);
  });
});
