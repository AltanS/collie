import { describe, expect, test } from "bun:test";

import { PUSH_LINE_MAX, PUSH_TITLE_MAX } from "./mux/durable/clean.ts";
import { MASK_INPUT_MAX, maskPushWords, PUSH_MASK } from "./push-words-mask.ts";
import { wordsPart } from "./waiting-words.ts";

// Every value below is made up for the test. None is a real key.
const FAKE = "Zq7Xw2Lp9Rt4Vb6Nm1Kc8Hd3";

describe("maskPushWords: no secret of a command reaches a push", () => {
  const cases: readonly [string, string, string][] = [
    ["a long flag with a space", `deploy --token ${FAKE}x`, `${FAKE}x`],
    ["a short flag value", "login --password hunter2", "hunter2"],
    ["a flag with =", "tool --api-key=abc123", "abc123"],
    ["a quoted flag value", `tool --secret "two words"`, "two words"],
    ["a variable", "SIGNING_KEY=abc123 make release", "abc123"],
    ["a JSON pair", `{"auth_token": "qwerty12"}`, "qwerty12"],
    ["an Authorization header", `curl -H "Authorization: Basic dXNlcjpwYXNz" https://example.test`, "dXNlcjpwYXNz"],
    ["a Cookie header", `curl -H 'Cookie: sid=abc; other=def' https://example.test`, "sid=abc"],
    ["an X- key header", `curl -H "X-Api-Key: k123" https://example.test`, "k123"],
    ["a URL's user and password", "psql postgres://admin:s3cret@db.example.test/app", "admin:s3cret"],
    ["curl -u", "curl -u admin:s3cret https://example.test", "s3cret"],
    ["a bare high-entropy token", `echo ${FAKE}`, FAKE],
    ["a vendor key", "export OPENROUTER=sk-or-v1-abcdefghijklmnopqrstuvwxyz0123", "abcdefghijklmnop"],
    ["a bearer token", "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz'", "abcdefghijklmnopqrstuvwxyz"],
  ];
  for (const [name, text, secret] of cases) {
    test(name, () => {
      const out = maskPushWords(text);
      expect(out).not.toContain(secret);
      expect(out).toContain(PUSH_MASK);
    });
  }

  test("ordinary commands keep their words", () => {
    for (const text of ["bun test bridge/notifications.test.ts", "git push origin main", "make deploy instance=next", "rm -rf node_modules/.cache", "Run the database migrations"]) {
      expect(maskPushWords(text)).toBe(text);
    }
  });

  test("a value that names a variable is left alone", () => {
    expect(maskPushWords("tool --token $TOKEN")).toBe("tool --token $TOKEN");
  });

  test("a masked run does not say how long the secret was", () => {
    expect(maskPushWords("login --password a")).toBe(maskPushWords("login --password aaaaaaaaaaaaaaaa"));
  });

  test("the work is bounded: a long hostile text is cut before the mask runs", () => {
    const hostile = "--token= ".repeat(100_000);
    const started = performance.now();
    const out = maskPushWords(hostile);
    expect(performance.now() - started).toBeLessThan(250);
    expect(out.length).toBeLessThanOrEqual(MASK_INPUT_MAX);
  });
});

describe("wordsPart: a push part is cleaned, masked, then cut", () => {
  test("a secret across the cut is masked whole, and no half of it is left", () => {
    const text = `${"a ".repeat(55)}--token ${FAKE}`;
    const out = wordsPart(text, PUSH_LINE_MAX);
    expect(out).not.toContain(FAKE.slice(0, 4));
    expect([...out].length).toBeLessThanOrEqual(PUSH_LINE_MAX);
  });

  test("a secret split by a zero-width character is joined before the mask looks", () => {
    const out = wordsPart(`deploy --token ${FAKE.slice(0, 10)}​${FAKE.slice(10)}`, PUSH_LINE_MAX);
    expect(out).not.toContain(FAKE.slice(0, 10));
  });

  test("newlines become one space, escapes and bidi controls go", () => {
    expect(wordsPart("first line\nsecond\tline", PUSH_TITLE_MAX)).toBe("first line second line");
    expect(wordsPart("\u001b[31mred\u001b[0m text", PUSH_TITLE_MAX)).toBe("red text");
    expect(wordsPart("a‮b\u0007c", PUSH_TITLE_MAX)).toBe("abc");
  });

  test("the caps are the ask's: 60 for a title, 120 for a line", () => {
    expect([...wordsPart("x".repeat(500), PUSH_TITLE_MAX)].length).toBe(PUSH_TITLE_MAX);
    expect([...wordsPart("y ".repeat(500), PUSH_LINE_MAX)].length).toBeLessThanOrEqual(PUSH_LINE_MAX);
  });
});
