import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { completeFolders, MAX_COMPLETE_FOLDERS, NO_COMPLETION, splitCompleteText, type FolderBrowseContext } from "./folder-browse.ts";
import { apiPathFor, crewRouteFor, forwardAuditAction, forwardKind, forwardToPeer, textAnswerOf, type ForwardTransport } from "./crew/forward.ts";
import type { PeerState } from "./crew/registry.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";
import { type FolderRouteCaller, serveFolderRoute } from "./server.ts";
import type { SessionRuntime } from "./sessions.ts";
import type { FolderCompleteResponse } from "./types.ts";

// The New page's Folder field completes while a person types (`GET /api/folders/complete`). It is the
// folder browser's bound (bridge/folder-browse.test.ts) for ONE folder: the text before the last `/` is
// the folder, the text after it the fragment, and every refusal is the empty answer. This file runs it
// against a real home on disk.

let base: string;
let home: string;
let ctx: FolderBrowseContext;

beforeAll(() => {
  // realpath: macOS's tmpdir is itself a link, and home's real path is what containment compares.
  base = realpathSync(mkdtempSync(join(tmpdir(), "collie-complete-")));
  home = join(base, "home");
  const outside = join(base, "outside");
  mkdirSync(join(outside, "elsewhere"), { recursive: true });
  for (const dir of [
    "work/alpha",
    "work/Alpine",
    "work/beta-alpha",
    "work/gamma",
    "work/alpha/inner",
    "work/.hidden-alpha",
    "docs",
    ".config/collie/rows",
    ".config/tool",
    ".local/state/collie/inner",
    ".local/state/other",
    "many",
  ]) {
    mkdirSync(join(home, dir), { recursive: true });
  }
  writeFileSync(join(home, "work/alpha-notes.txt"), "a file, not a folder");
  writeFileSync(join(home, "work/alpha.md"), "a file, not a folder");
  for (let i = 0; i < MAX_COMPLETE_FOLDERS + 5; i++) mkdirSync(join(home, "many", `m${String(i).padStart(2, "0")}`));
  symlinkSync(join(home, "work"), join(home, "linked-work"), "junction");
  symlinkSync(outside, join(home, "out"), "junction");
  symlinkSync(join(home, ".local/state/collie"), join(home, "work/alpha-state"), "junction");
  symlinkSync(join(home, "loop-b"), join(home, "loop-a"), "junction");
  symlinkSync(join(home, "loop-a"), join(home, "loop-b"), "junction");
  ctx = { home, privateFolders: [join(home, ".local/state/collie"), join(home, ".config/collie")] };
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

// SAFETY: the folder routes only test `rt instanceof Response` and never read a member of the runtime.
const localRuntime = { name: "default" } as SessionRuntime;

function caller(opts: { denyAt?: "read" | "device-read" | "write"; resolve?: Response } = {}) {
  const asked: string[] = [];
  const c: FolderRouteCaller = {
    gate: (level) => {
      asked.push(`gate:${level}`);
      // The device half: a device that may not write (start an agent) is refused at `device-read` too.
      const refused = opts.denyAt === level || (opts.denyAt === "write" && level === "device-read");
      return refused ? new Response("device not authorised", { status: 403 }) : null;
    },
    resolve: () => {
      asked.push("resolve");
      return Promise.resolve(opts.resolve ?? localRuntime);
    },
  };
  return { c, asked };
}

function completeReq(text?: string): Request {
  const q = text === undefined ? "" : `?${new URLSearchParams({ path: text }).toString()}`;
  return new Request(`http://localhost/api/folders/complete${q}`);
}

async function complete(text: string | undefined, c = caller().c): Promise<Response> {
  const res = await serveFolderRoute(completeReq(text), "/api/folders/complete", c, undefined, ctx);
  expect(res).not.toBeNull();
  return res!;
}

async function names(text: string | undefined): Promise<string[]> {
  const res = await complete(text);
  expect(res.status).toBe(200);
  // SAFETY: a 200 from the completion route is `completeFolders`' answer, typed `FolderCompleteResponse`.
  const body = (await res.json()) as FolderCompleteResponse;
  expect(Object.keys(body).toSorted()).toEqual(["folders", "truncated"]);
  for (const f of body.folders) expect(f).toBeString();
  return body.folders;
}

async function empty(text: string | undefined): Promise<void> {
  const res = await complete(text);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(NO_COMPLETION);
}

describe("the field's text, split at its last separator", () => {
  test("the folder is the text before the last `/`, the fragment the text after it", () => {
    expect(splitCompleteText("~/work/al")).toEqual({ folder: "~/work/", fragment: "al" });
    expect(splitCompleteText("~/work/")).toEqual({ folder: "~/work/", fragment: "" });
    expect(splitCompleteText("~/work")).toEqual({ folder: "~/", fragment: "work" });
    expect(splitCompleteText("~")).toEqual({ folder: "~", fragment: "" });
    expect(splitCompleteText("wo")).toEqual({ folder: "", fragment: "wo" });
    expect(splitCompleteText("  ~/work/al ")).toEqual({ folder: "~/work/", fragment: "al" });
  });
});

describe("completion under the bridge's home", () => {
  test("a typed prefix lists the folders that start with it, then the ones that contain it", async () => {
    // Case-insensitive; a name that starts with the fragment comes first, then one that contains it.
    expect(await names("~/work/al")).toEqual(["alpha", "Alpine", "beta-alpha"]);
    expect(await names("~/work/ALP")).toEqual(["alpha", "Alpine", "beta-alpha"]);
    expect(await names("~/work/pha")).toEqual(["alpha", "beta-alpha"]);
    // The same folder by the home's real path, and a text with no `/` under home.
    expect(await names(`${home}/work/al`)).toEqual(["alpha", "Alpine", "beta-alpha"]);
    expect(await names("wo")).toEqual(["work", "linked-work"]);
    // A trailing slash, and `~` or `~/`, list every sub-folder.
    expect(await names("~/work/alpha/")).toEqual(["inner"]);
    expect(await names("~")).toEqual(await names("~/"));
    // `out` leads out of home and the two loop links resolve nowhere: none of them is listed.
    expect(await names("~/")).toEqual(["docs", "linked-work", "many", "work"]);
  });

  test("dot folders show only for a dot fragment", async () => {
    expect(await names("~/work/")).not.toContain(".hidden-alpha");
    expect(await names("~/work/hid")).toEqual([]);
    expect(await names("~/work/.hid")).toEqual([".hidden-alpha"]);
    expect(await names("~/.c")).toEqual([".config"]);
  });

  test("files are never listed", async () => {
    const shown = await names("~/work/alpha");
    expect(shown).not.toContain("alpha-notes.txt");
    expect(shown).not.toContain("alpha.md");
    expect(shown).toEqual(["alpha", "beta-alpha"]);
  });

  test("a link to a folder is listed by its own name; a link out of home, a loop or a link to a closed folder is not", async () => {
    expect(await names("~/linked")).toEqual(["linked-work"]);
    expect(await names("~/linked-work/al")).toEqual(["alpha", "Alpine", "beta-alpha"]);
    expect(await names("~/ou")).toEqual([]);
    expect(await names("~/loop")).toEqual([]);
    await empty("~/loop-a/");
    await empty("~/out/");
    expect(await names("~/work/alpha-")).toEqual([]);
  });

  test("Collie's own state and config folders are never listed, by any spelling of the path", async () => {
    expect(await names("~/.local/state/")).toEqual(["other"]);
    expect(await names("~/.local/state/co")).toEqual([]);
    expect(await names("~/.config/")).toEqual(["tool"]);
    for (const text of [
      "~/.local/state/collie/",
      "~/.local/state/collie/in",
      `${home}/.local/state/collie/`,
      "~/.local//state/collie/",
      "~/.local/./state/collie/",
      "~/.local/state/other/../collie/",
      "~/.config/collie/",
      "~/.config/collie/ro",
      "~/work/alpha-state/",
    ]) {
      await empty(text);
    }
  });

  test("a path that does not exist gives an empty list and no error", async () => {
    await empty("~/missing/");
    await empty("~/missing/al");
    await empty("~/work/missing/al");
    // A file named as the folder is not a folder either.
    await empty("~/work/alpha.md/");
    // Outside home, a `~name`, a control character and an over-long text: the same empty answer.
    await empty("/");
    await empty("/etc/");
    await empty(`${base}/outside/`);
    await empty("~other/x");
    await empty("~/work/a\u0007");
    await empty(`~/${"a".repeat(5000)}`);
    // An empty field asks nothing a list could answer.
    await empty("");
    await empty(undefined);
  });

  test("at most 30 names, with `truncated` saying more matched", async () => {
    const res = await complete("~/many/m");
    // SAFETY: a 200 from the completion route is a `FolderCompleteResponse`.
    const body = (await res.json()) as FolderCompleteResponse;
    expect(body.folders).toHaveLength(MAX_COMPLETE_FOLDERS);
    expect(body.truncated).toBe(true);
    expect(body.folders[0]).toBe("m00");
  });

  test("the module refuses a home that is the whole disk", async () => {
    expect(await completeFolders({ home: "/", privateFolders: [] }, "/", "e")).toEqual(NO_COMPLETION);
  });
});

describe("the gate and the crew link", () => {
  test("a device with no grant to start an agent gets an empty answer", async () => {
    const { c, asked } = caller({ denyAt: "write" });
    const res = await complete("~/work/al", c);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("alpha");
    // Refused at the gate, before the machine is resolved or the disk is read.
    expect(asked).toEqual(["gate:device-read"]);
  });

  test("gated at `device-read`, then resolved, then read; a member's answer comes back as it is", async () => {
    const { c, asked } = caller();
    expect((await complete("~/work/al", c)).status).toBe(200);
    expect(asked).toEqual(["gate:device-read", "resolve"]);
    const member = new Response("not found", { status: 404 });
    expect(await serveFolderRoute(completeReq("~/x"), "/api/folders/complete", caller({ resolve: member }).c, undefined, ctx)).toBe(member);
    // Not a POST, and not without the browse context.
    expect(await serveFolderRoute(new Request("http://localhost/api/folders/complete", { method: "POST" }), "/api/folders/complete", c, undefined, ctx)).toBeNull();
    expect((await serveFolderRoute(completeReq("~/x"), "/api/folders/complete", c, undefined, undefined))!.status).toBe(404);
  });

  test("the completion crosses the link as a READ, like the browser, and nothing under it does", () => {
    expect(crewRouteFor("/api/folders/complete")).toBe("folders/complete");
    expect(apiPathFor("folders/complete")).toBe("/api/folders/complete");
    expect(crewRouteFor("/api/folders/complete/x")).toBeNull();
    expect(forwardKind("folders/complete")).toBe("read");
    expect(forwardAuditAction("folders/complete")).toBeNull();
    expect(textAnswerOf("folders/complete")).toBeNull();
  });

  test("a member that does not know the call leaves the field as it is", async () => {
    // The lead forwards `?host=` with the text untouched, and an older member's plain 404 comes back as
    // it is: the phone reads that as no list (web/src/routes/new-complete.test.tsx).
    const calls: { route: string; params: unknown }[] = [];
    const transport: ForwardTransport = async (_link, route, params) => {
      calls.push({ route, params });
      const res = new Response(`{"error":"not found"}`, { status: 404 });
      return { ok: true, value: res, status: res.status, member: "laptop", receivedAt: 1, date: null };
    };
    const state: PeerState = { memberId: "laptop", health: "unreachable", lastSeenAt: 1, reason: "connection refused", version: null, conflict: null, preflight: null };
    const url = new URL(`https://lead.example/api/folders/complete?host=laptop&path=${encodeURIComponent("~/work/al")}`);
    const res = await forwardToPeer(new Request(url), url, { link: { memberId: "laptop", address: "laptop.example:8787" }, state, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, transport });
    expect(calls).toEqual([{ route: "folders/complete", params: { path: "~/work/al" } }]);
    expect(res.status).toBe(404);
  });
});
