import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  bridgeInstanceName,
  DEFAULT_INSTANCE,
  doubledNameNote,
  fullNameOf,
  fullNameSlip,
  INSTANCE_NAME_PATTERN,
  INSTANCE_SHORT_PATTERN,
  instanceSuffixOf,
  isInstanceName,
  readTypedInstance,
  slipSentence,
  storedInstanceValue,
} from "./instance-name.ts";
import { instanceTraces } from "./instance-files.ts";

// ADR 0194: one resolution rule (1.31.0's, over the short word), and the full name at two edges.

const ROOT = "/h/.config/herdr/plugins/config";
const has = (...folders: string[]) => (path: string) => folders.some((f) => path === join(ROOT, f, ".env"));

describe("the full name and its two spellings", () => {
  test("the pattern takes collie and collie-<1..16 of a-z0-9->, nothing else", () => {
    for (const ok of ["collie", "collie-next", "collie-a", `collie-${"x".repeat(16)}`, "collie-collie-x"]) expect(isInstanceName(ok)).toBe(true);
    for (const bad of ["", "next", "default", "collie-", `collie-${"x".repeat(17)}`, "Collie", "collie_next"]) expect(isInstanceName(bad)).toBe(false);
    expect(INSTANCE_NAME_PATTERN.source).toBe("^collie(-[a-z0-9-]{1,16})?$");
    expect(DEFAULT_INSTANCE).toBe("collie");
  });

  test("fullNameOf is 1.31.0's reading of the variable; storedInstanceValue goes back", () => {
    expect(fullNameOf(null)).toBe("collie");
    expect(fullNameOf("")).toBe("collie");
    expect(fullNameOf("next")).toBe("collie-next");
    expect(fullNameOf("default")).toBe("collie-default");
    expect(fullNameOf("collie-x")).toBe("collie-collie-x");
    expect(storedInstanceValue("collie")).toBeNull();
    expect(storedInstanceValue("collie-next")).toBe("next");
    expect(storedInstanceValue("collie-collie-x")).toBe("collie-x");
  });

  test("the suffix is 1.31.0's -<short>", () => {
    expect(instanceSuffixOf("collie")).toBe("");
    expect(instanceSuffixOf(fullNameOf("next"))).toBe("-next");
    expect(() => instanceSuffixOf("next")).toThrow(/not an instance name/);
  });
});

describe("--instance takes the full name only", () => {
  const here = (name: string) => ["collie", "collie-next"].includes(name);
  test("full names pass", () => {
    expect(readTypedInstance("collie-next", here)).toEqual({ ok: true, name: "collie-next" });
    expect(readTypedInstance("collie", here)).toEqual({ ok: true, name: "collie" });
  });
  test("the refusals", () => {
    expect(readTypedInstance("next", here)).toEqual({ ok: false, message: 'no instance "next" here. Its name is collie-next: use --instance collie-next.' });
    expect(readTypedInstance("default", here)).toEqual({ ok: false, message: 'no instance "default" here. The first instance is named collie: use --instance collie.' });
    expect(readTypedInstance("work", here)).toEqual({ ok: false, message: 'no instance "work" here. An instance is named collie, or collie- and a word, for example collie-work.' });
    expect(readTypedInstance("", here)).toEqual({ ok: false, message: "--instance needs a name. An instance is named collie, or collie- and a word, for example collie-work." });
  });
});

describe("the one guard", () => {
  const ev = (exists: (p: string) => boolean, injectedDir: string | null = null) => ({ configRoot: ROOT, injectedDir, home: "/h", fileExists: exists });
  test("a full name, no config for 1.31.0's reading, a config for its own: the slip", () => {
    expect(fullNameSlip("collie-next", ev(has("herdr.collie-next")))).toBe("collie-next");
    expect(fullNameSlip("collie", ev(has("herdr.collie")))).toBe("collie");
    expect(fullNameSlip("collie-next", ev(has(), join(ROOT, "herdr.collie-next")))).toBe("collie-next");
  });
  test("every other case is no slip: 1.31.0's reading stands", () => {
    expect(fullNameSlip("next", ev(has("herdr.collie-next")))).toBeNull();
    expect(fullNameSlip("collie-x", ev(has("herdr.collie-collie-x", "herdr.collie-x")))).toBeNull();
    expect(fullNameSlip("collie-next", ev(has()))).toBeNull();
    // The folder in use names another instance: no slip, whatever else exists.
    expect(fullNameSlip("collie", ev(has("herdr.collie"), join(ROOT, "herdr.collie-x")))).toBeNull();
    expect(fullNameSlip(undefined, ev(has("herdr.collie")))).toBeNull();
  });
  test("an install 1.31.0 really ran under the doubled name is no slip: it keeps that name, and doctor gets a note", () => {
    const dir = join(ROOT, "herdr.collie-x");
    const ran = (...more: string[]) => (p: string) => has("herdr.collie-x")(p) || more.includes(p);
    for (const trace of instanceTraces("/h", dir, "collie-collie-x")) {
      expect(fullNameSlip("collie-x", ev(ran(trace), dir))).toBeNull();
      expect(doubledNameNote("collie-x", ev(ran(trace), dir))).toBe(
        "note: this instance is named collie-collie-x, because COLLIE_INSTANCE=collie-x takes the short word and Collie adds collie- in front. It has run under that name before, so it keeps that name and keeps working. A command reaches it with --instance collie-collie-x. Nothing is wrong. Do not edit that line: the instance would get another name and a second service.",
      );
    }
    expect(fullNameSlip("collie-x", ev(ran(), dir))).toBe("collie-x");
    expect(doubledNameNote("collie-x", ev(ran(), dir))).toBeNull();
    // A trace of the full name itself (collie-x) is not 1.31.0's doubled reading.
    expect(fullNameSlip("collie-x", ev(ran("/h/.config/systemd/user/collie-x.service"), dir))).toBe("collie-x");
  });
  test("a value in a .env file: the sentence names only the file fix", () => {
    expect(slipSentence("collie-next", "/c/.env")).toBe(
      "COLLIE_INSTANCE takes the short word, the part after `collie-`. In /c/.env, write `COLLIE_INSTANCE=next`, not `collie-next`.",
    );
    expect(slipSentence("collie", "/c/.env")).toBe(
      "COLLIE_INSTANCE takes the short word, the part after `collie-`, and the first instance has none. In /c/.env, remove the line `COLLIE_INSTANCE=collie`.",
    );
  });
  test("a value in the environment only: the sentence offers both ways", () => {
    expect(slipSentence("collie-next", null)).toBe(
      "COLLIE_INSTANCE takes the short word, the part after `collie-`. Set `COLLIE_INSTANCE=next`, not `collie-next`, or use `--instance collie-next`.",
    );
    expect(slipSentence("collie", null)).toBe(
      "COLLIE_INSTANCE takes the short word, the part after `collie-`, and the first instance has none. Unset COLLIE_INSTANCE, or use `--instance collie`.",
    );
  });
});

describe("the bridge's reader", () => {
  test("1.31.0's reading, and the folder's name only in the guard's case", () => {
    const dir = join(ROOT, "herdr.collie-next");
    expect(bridgeInstanceName({ raw: "next", configDir: dir, home: "/h", fileExists: has("herdr.collie-next") })).toEqual({ name: "collie-next", warning: null });
    expect(bridgeInstanceName({ raw: undefined, configDir: join(ROOT, "herdr.collie"), home: "/h", fileExists: has("herdr.collie") })).toEqual({ name: "collie", warning: null });
    const slip = bridgeInstanceName({ raw: "collie-next", configDir: dir, home: "/h", fileExists: has("herdr.collie-next") });
    expect(slip.name).toBe("collie-next");
    expect(slip.warning).toContain("COLLIE_INSTANCE takes the short word");
    // A member made by `crew add --instance`: folder herdr.collie, value `next` → 1.31.0's collie-next.
    expect(bridgeInstanceName({ raw: "next", configDir: join(ROOT, "herdr.collie"), home: "/h", fileExists: has("herdr.collie") }).name).toBe("collie-next");
  });
});

// Round 8, point 12: which shapes are names, on purpose. A full name exists for every short word 1.31.0
// accepted (`[a-z0-9-]{1,16}`), so every instance 1.31.0 could run has a name here, the odd ones included.
describe("INSTANCE_NAME_PATTERN follows 1.31.0's short-word rule", () => {
  test("collie--x, a trailing hyphen and collie-collie-x are names, and round-trip to their short word", () => {
    for (const [name, short] of [
      ["collie--x", "-x"],
      ["collie-x-", "x-"],
      ["collie-collie-x", "collie-x"],
      ["collie-0123456789abcdef", "0123456789abcdef"],
    ] as const) {
      expect([name, isInstanceName(name), INSTANCE_SHORT_PATTERN.test(short), storedInstanceValue(name), fullNameOf(short)]).toEqual([name, true, true, short, name]);
    }
  });
  test("what 1.31.0 refused is no name either", () => {
    for (const name of ["collie-", "collie-0123456789abcdefg", "collie-X", "collie-a.b", "collie-a b", "Collie", "next", "default"]) {
      expect([name, isInstanceName(name)]).toEqual([name, false]);
    }
  });
});
