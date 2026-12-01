import { describe, expect, test } from "bun:test";

import { EXIT } from "./io.ts";
import { configureScript } from "./remote.ts";
import { harness, run, text } from "./remote.harness.ts";

// ADR 0194: `crew add <host> --instance collie` writes no COLLIE_INSTANCE line, so a line already in
// the member's .env would keep it another instance. It is refused before anything is written; every
// case that worked before writes the same bytes.

const line = (value: string) => ({ "instance-line": { stdout: `collie-instance-line=${value}\n` } });

describe("crew add --instance collie and the member's own line", () => {
  test("a line there is refused before the first write, naming the instance and the two ways on", async () => {
    const h = harness({ answers: line("hc") });
    expect(await run(h, ["nas.example", "--instance", "collie"])).toBe(EXIT.USAGE);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "instance-line"]);
    expect(text(h.io)).toContain("nas.example is the instance collie-hc: its ");
    expect(text(h.io)).toContain("/.env says COLLIE_INSTANCE=hc. Use --instance collie-hc, or remove that line there.");
  });

  test("a member that does not answer the read is not written either", async () => {
    const h = harness({ answers: { "instance-line": { code: 1, stdout: "" } } });
    expect(await run(h, ["nas.example", "--instance", "collie"])).toBe(EXIT.FAIL);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "instance-line"]);
  });

  test("no line there: it goes on, and writes exactly the script of a run with no --instance", async () => {
    const plain = harness();
    expect(await run(plain, ["nas.example"])).toBe(EXIT.OK);
    const first = harness({ answers: line("") });
    expect(await run(first, ["nas.example", "--instance", "collie"])).toBe(EXIT.OK);
    const configure = (h: typeof plain) => h.calls.find((c) => c.leg === "configure")?.script;
    expect(configure(first)).toBe(configure(plain));
    // The run with no flag never asks: its legs are what they were.
    expect(plain.calls.map((c) => c.leg)).not.toContain("instance-line");
  });

  test("the short word typed on this build (`--instance hc`) is refused before the first SSH byte, naming collie-hc", async () => {
    const h = harness();
    expect(await run(h, ["nas.example", "--instance", "hc"])).toBe(EXIT.USAGE);
    expect(h.calls).toEqual([]);
    expect(text(h.io)).toContain("error: --instance hc is not an instance name. An instance is named collie, or collie- and a word, for example collie-hc.");
    const old = harness();
    expect(await run(old, ["nas.example", "--instance", "default"])).toBe(EXIT.USAGE);
    expect(old.calls).toEqual([]);
    expect(text(old.io)).toContain("error: --instance default is not an instance name. The first instance is named collie.");
  });

  test("a named member's script is byte for byte the 1.31.0 one (the short word, no read)", async () => {
    const h = harness();
    expect(await run(h, ["nas.example", "--instance", "collie-hc"])).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("instance-line");
    const configure = h.calls.find((c) => c.leg === "configure")?.script ?? "";
    expect(configure).toContain("printf 'COLLIE_INSTANCE=%s\\n' 'hc'");
    expect(configureScript({ configDir: "/cfg", host: "h", port: 1, mux: null, instance: "hc" })).toContain("COLLIE_INSTANCE");
  });
});
