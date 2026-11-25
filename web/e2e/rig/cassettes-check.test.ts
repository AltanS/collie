// The cassette check over the committed tree, on every CI test run (the web vitest job runs the `rig`
// project). A finding names the file and line, never the matched text. See replay/check.ts.
import { describe, expect, it } from "vitest";

import { personalNames } from "./replay/cassette";
import { checkCassettes, checkFile } from "./replay/check";
import { CASSETTE_ROOT, DATA_CASSETTE_ROOT } from "./replay/tier";

describe("the committed cassettes", () => {
  it("hold no failed mark, no key, no home path, no host name, no personal name and no file over 1 MiB", () => {
    expect(checkCassettes(CASSETTE_ROOT)).toEqual([]);
  });

  it("holds the same for the data run's cassettes, which went unchecked once", () => {
    expect(checkCassettes(DATA_CASSETTE_ROOT)).toEqual([]);
  });
});

describe("the personal names of the machine", () => {
  const head = '{"v":1,"harness":"claude","version":"2.1.1","case":"claude.x","leg":"solo","recordedAt":"t"}\n';
  const FAKE = "quillfeather";
  const names = personalNames(FAKE, "pondbox.tail1.example");

  it("takes the user name and the host name's first label, lower-cased", () => {
    expect(names).toEqual([FAKE, "pondbox"]);
  });

  it("refuses a line with the user name as a whole word, in any case, and never prints it", () => {
    const findings = checkFile("claude/2.1.1/claude.x.jsonl", `${head}{"prompt":"from operator \\"phone-${FAKE}\\""}\n{"prompt":"${FAKE.toUpperCase()}"}\n`, names);
    expect(findings).toEqual([
      "claude/2.1.1/claude.x.jsonl: line 2: the user name or host name of the machine that runs this check",
      "claude/2.1.1/claude.x.jsonl: line 3: the user name or host name of the machine that runs this check",
    ]);
    expect(findings.join("\n")).not.toContain(FAKE);
  });

  it("refuses the host name too", () => {
    expect(checkFile("claude/2.1.1/claude.x.jsonl", `${head}{"title":"me@pondbox:~"}\n`, names)).toHaveLength(1);
  });

  it("leaves a longer word that only contains the name alone", () => {
    expect(checkFile("claude/2.1.1/claude.x.jsonl", `${head}{"prompt":"${FAKE}s and un${FAKE} and ${FAKE}_x"}\n`, names)).toEqual([]);
  });

  it("matches a name with a regex character literally", () => {
    expect(personalNames("a.b+c*d", "h")).toEqual(["a.b+c*d"]);
    expect(checkFile("x.jsonl", `${head}{"a":"axbbcccd"}\n`, personalNames("a.b+c*d", "h"))).toEqual([]);
  });

  it("skips a name under four characters and the generic runner and image names", () => {
    expect(personalNames("bob", "ab")).toEqual([]);
    expect(personalNames("runner", "localhost")).toEqual([]);
    expect(personalNames("runneradmin", "fedora")).toEqual([]);
    expect(personalNames("root", "ubuntu")).toEqual([]);
    expect(checkFile("x.jsonl", `${head}{"prompt":"the runner and root and admin ran it"}\n`, personalNames("runner", "localhost"))).toEqual([]);
  });

  it("has no user name to refuse when the uid has no passwd entry", () => {
    expect(personalNames(null, "pondbox")).toEqual(["pondbox"]);
  });
});
