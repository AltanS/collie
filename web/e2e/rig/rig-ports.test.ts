import { describe, expect, test } from "vitest";

import { rigPortRange } from "./rig-lib";

// COLLIE_RIG_BASE_PORT: where the rig's port range starts, so a second rig stays off 18700-18709.

describe("the rig's port range", () => {
  test("no variable, or an empty one, is 18700-18799 as it always was", () => {
    expect(rigPortRange({})).toEqual({ lo: 18700, hi: 18799 });
    expect(rigPortRange({ COLLIE_RIG_BASE_PORT: "" })).toEqual({ lo: 18700, hi: 18799 });
  });

  test("a base port moves the whole range of 100 ports", () => {
    expect(rigPortRange({ COLLIE_RIG_BASE_PORT: "18780" })).toEqual({ lo: 18780, hi: 18879 });
    expect(rigPortRange({ COLLIE_RIG_BASE_PORT: "1024" })).toEqual({ lo: 1024, hi: 1123 });
    expect(rigPortRange({ COLLIE_RIG_BASE_PORT: "65000" })).toEqual({ lo: 65000, hi: 65099 });
  });

  test("anything else is refused with one line that names the variable and the limits", () => {
    for (const bad of ["1023", "65001", "0", "-1", "abc", "18780.5", "0x4a5c", "1e4", "99999999"]) {
      expect(() => rigPortRange({ COLLIE_RIG_BASE_PORT: bad }), bad).toThrow(/COLLIE_RIG_BASE_PORT=".*" is not usable: it must be a whole number from 1024 to 65000/);
    }
  });

  test("the default process environment is read when none is passed", () => {
    const saved = process.env.COLLIE_RIG_BASE_PORT;
    process.env.COLLIE_RIG_BASE_PORT = "18780";
    try {
      expect(rigPortRange().lo).toBe(18780);
    } finally {
      if (saved === undefined) delete process.env.COLLIE_RIG_BASE_PORT;
      else process.env.COLLIE_RIG_BASE_PORT = saved;
    }
  });
});
