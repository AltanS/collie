import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { HOST } from "../bridge/host.ts";
import type { JsonObject } from "../bridge/json.ts";
import { spaceOf, type WalkySpace } from "../bridge/walky/space.ts";
import { walkySocketPath } from "../bridge/walky/socket.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { realFiles } from "./sys.ts";
import { askSocket, cmdWalkyWho, type WalkyDeps } from "./walky.ts";

// `collie walky who` with two Herdr sessions (groups) that each hold a workspace `work` (2026-11-24): on
// the asker's own machine the group counts, so the other session's `work` is outside; on another
// machine the name decides, as before. The bridge is a fixed answer on a real socket. Names are made up.

const POSIX_ONLY = HOST.platform === "win32";
const socketTest = test.skipIf(POSIX_ONLY);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

const work = (memberId: string, group: string | null = null): WalkySpace => spaceOf({ memberId, spaceId: "w1", spaceLabel: "work", spaceNamed: true, group });

const row = (address: string, space: WalkySpace, label: string): JsonObject => {
  const memberId = address.slice(0, address.indexOf("/"));
  return { address, memberId, machine: memberId, harness: "agent-x", label, state: "idle", space: { key: space.key, named: space.named, label: space.label } };
};

/** A bridge that answers `who` with a fixed list: the asker is `desk/w1:p1` in the first group's `work`. */
async function whoBridge(): Promise<string> {
  const stateDir = mkdtempSync(join(tmpdir(), "walky-group-cli-"));
  const path = walkySocketPath(stateDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const own = work("desk");
  const answer = {
    ok: true,
    self: "desk/w1:p1#1aaa",
    ownSpace: { key: own.key, named: own.named, label: own.label },
    targets: [
      row("desk/w1:p1#1aaa", own, "repo#main"),
      row("desk/w1:p2#2aaa", own, "repo#feat"),
      row("desk/w1:p5#5aaa", work("desk", "research"), "repo#main"),
      row("laptop/w1:p8#8aaa", work("laptop", "research"), "repo#main"),
    ],
  };
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.once("data", (chunk: string) => {
      const request = parseJsonObject(chunk) ?? {};
      socket.end(`${JSON.stringify(request.op === "who" ? answer : { ok: false, error: "bad request" })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanups.push(() => {
    server.close();
    rmSync(stateDir, { recursive: true, force: true });
  });
  return stateDir;
}

function deps(stateDir: string): WalkyDeps & { readonly io: ReturnType<typeof capture> } {
  const io = capture();
  return {
    ctx: context({ TMUX: "/tmp/tmux-1/default,123,0", TMUX_PANE: "%1" }, { stateDir }),
    files: realFiles,
    uid: process.getuid?.(),
    platform: "linux",
    readStdin: async () => "",
    stdinIsTty: true,
    ask: (socket, line) => askSocket(socket, line, 2000),
    sockets: () => [walkySocketPath(stateDir)],
    mintId: () => "wt_aaaaaaaaaaa1",
    sleep: async () => undefined,
    io,
  };
}

describe("`who` with a workspace of one name in two groups", () => {
  socketTest("lists the asker's group and the same name on another machine; the other group's pane on this machine is outside", async () => {
    const d = deps(await whoBridge());
    expect(await cmdWalkyWho(d, [])).toBe(EXIT.OK);
    expect(d.io.stdout).toEqual([
      "ADDRESS            MACHINE  HARNESS  SPACE  FOLDER     NAME  TITLE  STATE",
      "desk/w1:p1#1aaa    desk     agent-x  work   repo#main  -     -      idle  (you)",
      "desk/w1:p2#2aaa    desk     agent-x  work   repo#feat  -     -      idle",
      "laptop/w1:p8#8aaa  laptop   agent-x  work   repo#main  -     -      idle",
      "1 pane is outside your space. List every pane: collie walky who --all",
    ]);
  });

  socketTest("`--all` shows the two spaces apart: on this machine the other group's SPACE names its group, on another machine it does not", async () => {
    const d = deps(await whoBridge());
    expect(await cmdWalkyWho(d, ["--all"])).toBe(EXIT.OK);
    const space = (address: string) => d.io.stdout.find((line) => line.startsWith(address))?.split(/ {2,}/u)[3];
    expect(space("desk/w1:p2")).toBe("work");
    expect(space("desk/w1:p5")).toBe("work (in research)");
    expect(space("laptop/w1:p8")).toBe("work");
  });
});
