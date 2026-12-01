import { describe, expect, test } from "bun:test";

import type { JsonObject } from "./json.ts";
import { anchorPaneOf, GRAMMAR, grammarVersions, LAUNCH_PLACE_VERSION, parsePlacement, placeVersionNeeded, SPLIT_DIRECTIONS, type PlaceProblem } from "./launch-place.ts";

function problemOf(fields: JsonObject): PlaceProblem | null {
  const parsed = parsePlacement(fields);
  return parsed.ok ? null : parsed.problem;
}

describe("parsePlacement: the legacy fields, unchanged", () => {
  test("no place and no paneId is a space", () => {
    expect(parsePlacement({ command: "x" })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
  });

  test("a paneId is a tab beside that pane, trimmed, as the route always read it", () => {
    expect(parsePlacement({ paneId: "  w1:p2 " })).toEqual({ ok: true, placement: { kind: "tab", anchorPaneId: "w1:p2" }, fromPlace: false });
  });

  test("a blank or a non-string paneId reads as no pane", () => {
    for (const paneId of ["  ", 7, null]) expect(parsePlacement({ paneId })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: false });
  });
});

describe("parsePlacement: the three shapes", () => {
  test("a space", () => {
    expect(parsePlacement({ place: { kind: "space" } })).toEqual({ ok: true, placement: { kind: "space" }, fromPlace: true });
  });

  test("a tab beside a pane is the legacy reading, from place", () => {
    expect(parsePlacement({ place: { kind: "tab", anchorPaneId: "w1:p2" } })).toEqual({ ok: true, placement: { kind: "tab", anchorPaneId: "w1:p2" }, fromPlace: true });
  });

  test("a pane, right and down", () => {
    for (const direction of ["right", "down"] as const) {
      expect(parsePlacement({ place: { kind: "pane", anchorPaneId: "%4", direction } })).toEqual({ ok: true, placement: { kind: "pane", anchorPaneId: "%4", direction }, fromPlace: true });
    }
  });

  test("the order of the keys does not matter", () => {
    expect(parsePlacement({ place: { direction: "down", anchorPaneId: "%4", kind: "pane" } }).ok).toBe(true);
  });
});

describe("parsePlacement: strict, every refusal", () => {
  const cases: readonly (readonly [string, JsonObject, PlaceProblem])[] = [
    ["place beside paneId", { paneId: "%1", place: { kind: "space" } }, "with_pane_id"],
    ["place beside a blank paneId", { paneId: "", place: { kind: "space" } }, "with_pane_id"],
    ["place beside paneId: null, decided on purpose", { paneId: null, place: { kind: "space" } }, "with_pane_id"],
    ["place is a string", { place: "pane" }, "not_object"],
    ["place is an array", { place: [] }, "not_object"],
    ["place is null", { place: null }, "not_object"],
    ["an unknown key (a later ratio)", { place: { kind: "pane", anchorPaneId: "%1", direction: "right", ratio: "0.3" } }, "unknown_key"],
    ["an unknown key on a space", { place: { kind: "space", extra: "x" } }, "unknown_key"],
    ["a tab in a named space is not in build 1", { place: { kind: "tab", spaceId: "w1" } }, "unknown_key"],
    ["no kind", { place: { anchorPaneId: "%1" } }, "missing_kind"],
    ["an empty place", { place: {} }, "missing_kind"],
    ["an unknown kind", { place: { kind: "window", anchorPaneId: "%1" } }, "unknown_kind"],
    ["a kind that is not a string", { place: { kind: 3 } }, "not_string"],
    ["a kind of null", { place: { kind: null } }, "not_string"],
    ["an unknown direction (a later left)", { place: { kind: "pane", anchorPaneId: "%1", direction: "left" } }, "unknown_direction"],
    ["a pane with no direction", { place: { kind: "pane", anchorPaneId: "%1" } }, "unknown_direction"],
    ["a pane with no anchor", { place: { kind: "pane", direction: "right" } }, "no_anchor"],
    ["a tab with no anchor", { place: { kind: "tab" } }, "no_anchor"],
    ["a space with an anchor", { place: { kind: "space", anchorPaneId: "%1" } }, "anchor_not_allowed"],
    ["a direction on a tab", { place: { kind: "tab", anchorPaneId: "%1", direction: "right" } }, "direction_not_allowed"],
    ["a direction on a space", { place: { kind: "space", direction: "down" } }, "direction_not_allowed"],
    ["an anchor that is not a string", { place: { kind: "pane", anchorPaneId: 4, direction: "right" } }, "not_string"],
    ["an anchor of null", { place: { kind: "tab", anchorPaneId: null } }, "not_string"],
    ["a direction that is not a string", { place: { kind: "pane", anchorPaneId: "%1", direction: ["right"] } }, "not_string"],
    ["a blank anchor", { place: { kind: "tab", anchorPaneId: "  " } }, "blank"],
    ["a padded anchor is never trimmed into another id", { place: { kind: "tab", anchorPaneId: " %1" } }, "padded"],
    ["a padded direction", { place: { kind: "pane", anchorPaneId: "%1", direction: "right " } }, "padded"],
  ];
  for (const [name, fields, problem] of cases) {
    test(name, () => {
      expect(problemOf(fields)).toBe(problem);
    });
  }

  test("__proto__ is an unknown key, never a kind or a property of the table", () => {
    const fields: JsonObject = JSON.parse('{"place":{"kind":"space","__proto__":{"kind":"pane"}}}');
    expect(problemOf(fields)).toBe("unknown_key");
    expect(problemOf({ place: { kind: "__proto__" } })).toBe("unknown_kind");
    expect(problemOf({ place: { kind: "toString" } })).toBe("unknown_kind");
    expect(problemOf({ place: { kind: "pane", anchorPaneId: "%1", direction: "constructor" } })).toBe("unknown_direction");
  });

  test("a direction is case-sensitive: Right is not right", () => {
    expect(problemOf({ place: { kind: "pane", anchorPaneId: "%1", direction: "Right" } })).toBe("unknown_direction");
  });

  test("every problem token the parser can give is reached by a case above", () => {
    const reached = new Set(cases.map(([, , problem]) => problem));
    const parserTokens: readonly PlaceProblem[] = ["not_object", "unknown_key", "missing_kind", "unknown_kind", "unknown_direction", "no_anchor", "direction_not_allowed", "anchor_not_allowed", "not_string", "blank", "padded", "with_pane_id"];
    for (const token of parserTokens) expect({ token, reached: reached.has(token) }).toEqual({ token, reached: true });
  });
});

describe("the version a placement needs is derived from the grammar table", () => {
  test("build 1 reads version 1, and the constant is the newest since in the table", () => {
    expect(LAUNCH_PLACE_VERSION).toBe(1);
    expect(LAUNCH_PLACE_VERSION).toBe(Math.max(...grammarVersions()));
  });

  test("every kind, key and direction names a positive whole since no newer than the build", () => {
    for (const since of grammarVersions()) {
      expect(Number.isSafeInteger(since) && since >= 1 && since <= LAUNCH_PLACE_VERSION).toBe(true);
    }
    expect(SPLIT_DIRECTIONS).toEqual(["right", "down"]);
    expect(Object.keys(GRAMMAR.kinds)).toEqual(["space", "tab", "pane"]);
  });

  test("every accepted shape maps to its number", () => {
    const accepted: readonly (readonly [JsonObject, number])[] = [
      [{ kind: "space" }, 1],
      [{ kind: "tab", anchorPaneId: "%1" }, 1],
      [{ kind: "pane", anchorPaneId: "%1", direction: "right" }, 1],
      [{ kind: "pane", anchorPaneId: "%1", direction: "down" }, 1],
    ];
    for (const [place, needs] of accepted) {
      const parsed = parsePlacement({ place });
      if (!parsed.ok) throw new Error(`refused ${JSON.stringify(place)}`);
      expect({ place, needs: placeVersionNeeded(parsed.placement) }).toEqual({ place, needs });
    }
  });
});

describe("anchorPaneOf", () => {
  test("names the pane of a pane and of a tab, nothing for a space", () => {
    expect(anchorPaneOf({ kind: "pane", anchorPaneId: "%1", direction: "down" })).toBe("%1");
    expect(anchorPaneOf({ kind: "tab", anchorPaneId: "%2" })).toBe("%2");
    expect(anchorPaneOf({ kind: "space" })).toBeUndefined();
  });
});
