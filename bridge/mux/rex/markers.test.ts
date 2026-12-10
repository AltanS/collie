import { describe, expect, test } from "bun:test";

import { REX_SERVER_UNSET } from "../../beacon/env-markers.ts";
import { FAKE_REX_SERVER, FakeRex } from "./fixture.ts";
import { rexBeaconMatcher, rexScopeKey } from "./markers.ts";

const BLOCK = "block:01a26164-ed57-7230-acd1-db7a0d4914cb";

describe("rex's beacon matcher", () => {
  test("the scope is the server's primary listener, without its scheme", async () => {
    const matcher = rexBeaconMatcher("rex", new FakeRex());
    expect(await matcher.scope()).toBe(rexScopeKey(FAKE_REX_SERVER));
  });

  test("a marker names a block when the id is equal and REX_SERVER is this server", async () => {
    const matcher = rexBeaconMatcher("rex", new FakeRex());
    const scope = (await matcher.scope()) ?? "";
    expect(matcher.matches({ paneId: BLOCK }, { namespace: "rex", scope: FAKE_REX_SERVER, pane: BLOCK }, scope)).toBe(true);
    expect(matcher.matches({ paneId: "block:other" }, { namespace: "rex", scope: FAKE_REX_SERVER, pane: BLOCK }, scope)).toBe(false);
  });

  test("the same block id on another rex server is another block", async () => {
    const matcher = rexBeaconMatcher("rex", new FakeRex());
    const scope = (await matcher.scope()) ?? "";
    const other = { namespace: "rex", scope: "unix:///run/user/1001/rex/server.sock", pane: BLOCK };
    expect(matcher.matches({ paneId: BLOCK }, other, scope)).toBe(false);
  });

  test("a marker from a block without REX_SERVER joins on the block id alone", async () => {
    const matcher = rexBeaconMatcher("rex", new FakeRex());
    const scope = (await matcher.scope()) ?? "";
    const unset = { namespace: "rex", scope: REX_SERVER_UNSET, pane: BLOCK };
    expect(matcher.matches({ paneId: BLOCK }, unset, scope)).toBe(true);
    expect(matcher.matches({ paneId: "block:other" }, unset, scope)).toBe(false);
  });
});
