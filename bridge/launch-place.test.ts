import { describe, expect, test } from "bun:test";

import type { JsonObject } from "./json.ts";
import { anchorPaneOf, LAUNCH_PLACE_VERSION, parsePlacement, placeVersionNeeded, type PlaceProblem } from "./launch-place.ts";

function problemOf(fields: JsonObject): PlaceProblem | null {
  const parsed = parsePlacement(fields);
  return parsed.ok ? null : parsed.problem;
}

describe("parsePlacement: the legacy fields, unchanged", () => {
  test("no place and no paneId is a space", () => {
    expect(parsePlacement({ command: "x" })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
  });

  test("a paneId is a tab in that pane's space, trimmed, and marked legacy", () => {
    expect(parsePlacement({ paneId: "  w1:p2 " })).toEqual({ ok: true, placement: { kind: "tab", anchor: { paneId: "w1:p2" }, legacy: true }, fromPlace: false });
  });

  test("a blank or a non-string paneId reads as no pane, as the route always read it", () => {
    expect(parsePlacement({ paneId: "  " })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
    expect(parsePlacement({ paneId: 7 })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
    expect(parsePlacement({ paneId: null })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
  });
});

describe("parsePlacement: each kind of place", () => {
  test("a space", () => {
    expect(parsePlacement({ place: { kind: "space" } })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: true });
  });

  test("a tab beside a pane equals the legacy reading but for the legacy mark", () => {
    expect(parsePlacement({ place: { kind: "tab", anchorPaneId: "w1:p2" } })).toEqual({
      ok: true,
      placement: { kind: "tab", anchor: { paneId: "w1:p2" }, legacy: false },
      fromPlace: true,
    });
  });

  test("a tab in a space", () => {
    expect(parsePlacement({ place: { kind: "tab", spaceId: "w3" } })).toEqual({ ok: true, placement: { kind: "tab", anchor: { spaceId: "w3" }, legacy: false }, fromPlace: true });
  });

  test("a pane, right and down", () => {
    expect(parsePlacement({ place: { kind: "pane", anchorPaneId: "%4", direction: "right" } })).toEqual({
      ok: true,
      placement: { kind: "pane", anchorPaneId: "%4", direction: "right" },
      fromPlace: true,
    });
    expect(parsePlacement({ place: { kind: "pane", anchorPaneId: "%4", direction: "down" } })).toEqual({
      ok: true,
      placement: { kind: "pane", anchorPaneId: "%4", direction: "down" },
      fromPlace: true,
    });
  });

  test("the order of the keys does not matter", () => {
    expect(parsePlacement({ place: { direction: "down", anchorPaneId: "%4", kind: "pane" } }).ok).toBe(true);
  });
});

describe("parsePlacement: strict, every refusal", () => {
  const cases: readonly (readonly [string, JsonObject, PlaceProblem])[] = [
    ["place beside paneId", { paneId: "%1", place: { kind: "space" } }, "with_pane_id"],
    ["place beside a blank paneId", { paneId: "", place: { kind: "space" } }, "with_pane_id"],
    ["place is a string", { place: "pane" }, "not_object"],
    ["place is an array", { place: [] }, "not_object"],
    ["place is null", { place: null }, "not_object"],
    ["an unknown key (a later ratio)", { place: { kind: "pane", anchorPaneId: "%1", direction: "right", ratio: "0.3" } }, "unknown_key"],
    ["an unknown key on a space", { place: { kind: "space", extra: "x" } }, "unknown_key"],
    ["no kind", { place: { anchorPaneId: "%1" } }, "unknown_kind"],
    ["an unknown kind", { place: { kind: "window", anchorPaneId: "%1" } }, "unknown_kind"],
    ["a kind that is not a string", { place: { kind: 3 } }, "not_string"],
    ["an unknown direction (a later left)", { place: { kind: "pane", anchorPaneId: "%1", direction: "left" } }, "unknown_direction"],
    ["a pane with no direction", { place: { kind: "pane", anchorPaneId: "%1" } }, "unknown_direction"],
    ["a pane with no anchor", { place: { kind: "pane", direction: "right" } }, "no_anchor"],
    ["a tab with no anchor", { place: { kind: "tab" } }, "no_anchor"],
    ["a tab with two anchors", { place: { kind: "tab", anchorPaneId: "%1", spaceId: "w1" } }, "two_anchors"],
    ["a pane anchored on a space", { place: { kind: "pane", spaceId: "w1", direction: "right" } }, "anchor_not_allowed"],
    ["a space with an anchor", { place: { kind: "space", anchorPaneId: "%1" } }, "anchor_not_allowed"],
    ["a direction on a tab", { place: { kind: "tab", anchorPaneId: "%1", direction: "right" } }, "direction_not_allowed"],
    ["a direction on a space", { place: { kind: "space", direction: "down" } }, "direction_not_allowed"],
    ["an anchor that is not a string", { place: { kind: "pane", anchorPaneId: 4, direction: "right" } }, "not_string"],
    ["a direction that is not a string", { place: { kind: "pane", anchorPaneId: "%1", direction: ["right"] } }, "not_string"],
    ["a blank anchor", { place: { kind: "tab", anchorPaneId: "  " } }, "blank"],
  ];
  for (const [name, fields, problem] of cases) {
    test(name, () => {
      expect(problemOf(fields)).toBe(problem);
    });
  }

  test("a direction is case-sensitive: Right is not right", () => {
    expect(problemOf({ place: { kind: "pane", anchorPaneId: "%1", direction: "Right" } })).toBe("unknown_direction");
  });
});

describe("the version a body needs", () => {
  test("build 1 reads version 1", () => {
    expect(LAUNCH_PLACE_VERSION).toBe(1);
  });

  test("no place needs nothing; any place needs the version", () => {
    expect(placeVersionNeeded({ paneId: "%1" })).toBe(0);
    expect(placeVersionNeeded({ place: { kind: "space" } })).toBe(1);
    expect(placeVersionNeeded({ place: { kind: "pane", anchorPaneId: "%1", direction: "down" } })).toBe(1);
  });
});

describe("anchorPaneOf", () => {
  test("names the pane of a pane and of a tab beside a pane, nothing else", () => {
    expect(anchorPaneOf({ kind: "pane", anchorPaneId: "%1", direction: "down" })).toBe("%1");
    expect(anchorPaneOf({ kind: "tab", anchor: { paneId: "%2" }, legacy: true })).toBe("%2");
    expect(anchorPaneOf({ kind: "tab", anchor: { spaceId: "w1" }, legacy: false })).toBeUndefined();
    expect(anchorPaneOf({ kind: "space" })).toBeUndefined();
  });
});
