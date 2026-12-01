import { describe, expect, test } from "bun:test";

import {
  bridgeInstanceName,
  DEFAULT_INSTANCE,
  folderInstanceName,
  INSTANCE_NAME_PATTERN,
  instanceSuffixOf,
  isInstanceName,
  readInstanceValue,
  storedInstanceValue,
  valueAgrees,
  type InstanceEvidence,
} from "./instance-name.ts";

// ADR 0194: a person types and reads the full name; Collie stores and passes the 1.31.0 form. These
// cases pin the one place a raw value becomes a name, and the one place the stored form is made.

/** Evidence where exactly the named instances have a config folder with a `.env`. */
function evidence(present: readonly string[], injectedDir: string | null = null): InstanceEvidence {
  return {
    hasConfig: (name) => present.includes(name),
    folderOf: (name) => `/cfg/herdr.${name}`,
    injectedDir,
  };
}

describe("the name, its suffix and its stored form", () => {
  test("the pattern takes collie and collie-<1..16 of a-z0-9->, nothing else", () => {
    for (const ok of ["collie", "collie-next", "collie-v1", "collie-a", `collie-${"x".repeat(16)}`, "collie-collie-x"]) {
      expect(isInstanceName(ok)).toBe(true);
    }
    for (const bad of ["", "next", "default", "collie-", `collie-${"x".repeat(17)}`, "Collie", "collie_next", "collie-Next", "collie-a b", "xcollie"]) {
      expect(isInstanceName(bad)).toBe(false);
    }
    expect(INSTANCE_NAME_PATTERN.source).toBe("^collie(-[a-z0-9-]{1,16})?$");
    expect(DEFAULT_INSTANCE).toBe("collie");
  });

  test("the suffix is the part after collie, the one join every on-disk name uses", () => {
    expect(instanceSuffixOf("collie")).toBe("");
    expect(instanceSuffixOf("collie-next")).toBe("-next");
    expect(() => instanceSuffixOf("next")).toThrow(/not an instance name/);
    expect(() => instanceSuffixOf("")).toThrow(/not an instance name/);
  });

  test("the stored form is the 1.31.0 one: the short word, and nothing for collie", () => {
    expect(storedInstanceValue("collie")).toBeNull();
    expect(storedInstanceValue("collie-next")).toBe("next");
    expect(storedInstanceValue("collie-collie-x")).toBe("collie-x");
  });

  test("a config folder named for an instance names it; any other folder names none", () => {
    expect(folderInstanceName("/h/.config/herdr/plugins/config/herdr.collie")).toBe("collie");
    expect(folderInstanceName("/h/.config/herdr/plugins/config/herdr.collie-next/")).toBe("collie-next");
    expect(folderInstanceName("C:\\Users\\u\\cfg\\herdr.collie-next")).toBe("collie-next");
    for (const none of ["/h/.config/collie", "/srv/own-config", "/x/herdr.collie-", "/x/herdr.other", "/x/herdr.collie-Next"]) {
      expect(folderInstanceName(none)).toBeNull();
    }
  });

  test("a value agrees with a name when it is empty, the full name or its short word", () => {
    expect(valueAgrees("", "collie-next")).toBe(true);
    expect(valueAgrees("next", "collie-next")).toBe(true);
    expect(valueAgrees("collie-next", "collie-next")).toBe(true);
    expect(valueAgrees("collie", "collie-collie")).toBe(true);
    expect(valueAgrees("collie", "collie")).toBe(true);
    expect(valueAgrees("other", "collie-next")).toBe(false);
    expect(valueAgrees("next", "collie")).toBe(false);
  });
});

describe("readInstanceValue: a typed value (--instance)", () => {
  test("a full name is taken as it is", () => {
    expect(readInstanceValue("collie-next", "typed", evidence([]))).toEqual({ ok: true, name: "collie-next", legacy: false });
    expect(readInstanceValue("collie", "typed", evidence([]))).toEqual({ ok: true, name: "collie", legacy: false });
  });
  test("a short word of an instance here is refused with its full name", () => {
    expect(readInstanceValue("next", "typed", evidence(["collie-next"]))).toEqual({
      ok: false,
      kind: "unknown",
      message: 'no instance "next" here. Its name is collie-next: use --instance collie-next.',
    });
  });
  test("any other word is refused with the rule and an example", () => {
    expect(readInstanceValue("work", "typed", evidence([]))).toEqual({
      ok: false,
      kind: "unknown",
      message: 'no instance "work" here. An instance is named collie, or collie- and a word, for example collie-work.',
    });
    const odd = readInstanceValue("V 1", "typed", evidence([]));
    expect(odd.ok === false && odd.message).toBe('no instance "V 1" here. An instance is named collie, or collie- and a word, for example collie-work.');
  });
  test("default names the first instance's name", () => {
    expect(readInstanceValue("default", "typed", evidence(["collie"]))).toEqual({
      ok: false,
      kind: "unknown",
      message: 'no instance "default" here. The first instance is named collie: use --instance collie.',
    });
  });
  test("an empty value is refused: it is not the first instance", () => {
    expect(readInstanceValue("", "typed", evidence(["collie"]))).toEqual({
      ok: false,
      kind: "unknown",
      message: "--instance needs a name. An instance is named collie, or collie- and a word, for example collie-work.",
    });
  });
  test("a typed value is never read as legacy", () => {
    expect(readInstanceValue("collie-x", "typed", evidence(["collie-collie-x"]))).toEqual({ ok: true, name: "collie-x", legacy: false });
  });
});

describe("readInstanceValue: a stored value (the process environment or the .env)", () => {
  test("empty is collie", () => {
    expect(readInstanceValue("", "stored", evidence([]))).toEqual({ ok: true, name: "collie", legacy: false });
  });
  test("a full name is read as it is", () => {
    expect(readInstanceValue("collie-next", "stored", evidence([]))).toEqual({ ok: true, name: "collie-next", legacy: false });
  });
  test("the stored short word is read when its folder holds a .env", () => {
    expect(readInstanceValue("next", "stored", evidence(["collie-next"]))).toEqual({ ok: true, name: "collie-next", legacy: true });
  });
  test("the stored short word is read under a really injected folder", () => {
    expect(readInstanceValue("next", "stored", evidence([], "/srv/own-config"))).toEqual({ ok: true, name: "collie-next", legacy: true });
  });
  test("a short word, no folder for it and nothing injected: refused, a typo included, with the folder looked for", () => {
    expect(readInstanceValue("nxet", "stored", evidence(["collie-next"]))).toEqual({
      ok: false,
      kind: "unknown",
      message:
        'COLLIE_INSTANCE="nxet" names no instance here: there is no /cfg/herdr.collie-nxet/.env. An instance is named collie, or collie- and a word, for example collie-nxet.',
    });
  });
  test("a value of no usable shape is refused with the rule and an example", () => {
    expect(readInstanceValue("V 1", "stored", evidence([]))).toEqual({
      ok: false,
      kind: "unusable",
      message:
        'COLLIE_INSTANCE="V 1" is not an instance name. An instance is named collie, or collie- and a word of up to 16 lowercase letters, digits and dashes, for example collie-work.',
    });
  });
  describe("a value with two readings (collie-x: the instance collie-x, or the short word of collie-collie-x)", () => {
    test("only the full folder: the full name", () => {
      expect(readInstanceValue("collie-x", "stored", evidence(["collie-x"]))).toEqual({ ok: true, name: "collie-x", legacy: false });
    });
    test("only the short word's folder: that instance", () => {
      expect(readInstanceValue("collie-x", "stored", evidence(["collie-collie-x"]))).toEqual({ ok: true, name: "collie-collie-x", legacy: true });
    });
    test("both folders: refused, naming both and an example", () => {
      expect(readInstanceValue("collie-x", "stored", evidence(["collie-x", "collie-collie-x"]))).toEqual({
        ok: false,
        kind: "ambiguous",
        message:
          'COLLIE_INSTANCE="collie-x" can name two instances here: both /cfg/herdr.collie-x/.env and /cfg/herdr.collie-collie-x/.env exist. Write the full name of the one you mean, for example COLLIE_INSTANCE=collie-collie-x.',
      });
    });
    test("neither: the full name", () => {
      expect(readInstanceValue("collie-x", "stored", evidence([]))).toEqual({ ok: true, name: "collie-x", legacy: false });
    });
  });
});

describe("bridgeInstanceName: the folder decides, and a bridge never comes up as another instance", () => {
  const folder = "/h/.config/herdr/plugins/config/herdr.collie-next";
  const none = () => false;
  test("the folder's name, with the short word _exec-bridge passes, the full name, or none", () => {
    for (const raw of ["next", "collie-next", undefined]) {
      expect(bridgeInstanceName({ raw, configDir: folder, injected: true, fileExists: none })).toEqual({ name: "collie-next", warning: null, trusted: true });
    }
  });
  test("a value that names another instance loses to the folder, with one log line", () => {
    const r = bridgeInstanceName({ raw: "other", configDir: folder, injected: true, fileExists: none });
    expect(r.name).toBe("collie-next");
    expect(r.trusted).toBe(true);
    expect(r.warning).toContain("does not match the config folder");
  });
  test("the old short name collie beside the first instance: the folder settles it, no stop", () => {
    const first = "/h/.config/herdr/plugins/config/herdr.collie-collie";
    expect(bridgeInstanceName({ raw: "collie", configDir: first, injected: true, fileExists: () => true }).name).toBe("collie-collie");
  });
  test("no folder named for an instance: the value, read under an injected folder", () => {
    expect(bridgeInstanceName({ raw: "lab", configDir: "/srv/own-config", injected: true, fileExists: none })).toEqual({ name: "collie-lab", warning: null, trusted: true });
  });
  test("no folder evidence and a value it cannot read: it starts as collie, untrusted, and says why", () => {
    const r = bridgeInstanceName({ raw: "nxet", configDir: "/h/.config/collie", injected: false, fileExists: none });
    expect(r.name).toBe("collie");
    expect(r.trusted).toBe(false);
    expect(r.warning).toContain("leaves the front-door record and tailscale serve alone");
  });
});
