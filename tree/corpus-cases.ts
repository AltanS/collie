// The small cases of the text-form corpus, one per rule of `text-form.ts`. Each case is a list of nodes.
// `tree/corpus/<name>.json` holds its input, `<name>.txt` its lines and `<name>.out.json` the rest of
// the result, so a client in another language can run the same cases. The trick fixtures are the other
// half of the corpus (`fixture-views.ts`). `text-form.test.ts` holds the files to the cases and to the
// function, and writes them with `UPDATE_CORPUS=1`.

import type { JsonValue } from "./json.ts";
import { MAX_DEPTH } from "./vocabulary.ts";

export interface CorpusCase {
  /** `rule.<what it shows>`. */
  readonly name: string;
  readonly nodes: readonly JsonValue[];
}

const run = (text: string, href?: string): JsonValue => ({ kind: "run", text, attrs: href === undefined ? undefined : { href } });
const para = (...kids: JsonValue[]): JsonValue => ({ kind: "para", kids });
const text = (value: string, attrs?: Record<string, string>): JsonValue => ({ kind: "para", text: value, attrs });
const chip = (value: string, attrs?: Record<string, string>): JsonValue => ({ kind: "chip", text: value, attrs });
const button = (label: string, attrs: Record<string, string> = {}): JsonValue => ({ kind: "button", attrs: { label, ...attrs } });
const code = (...lines: string[]): JsonValue => ({ kind: "code", attrs: { lang: "sh" }, kids: lines.map((line) => ({ kind: "line", text: line })) });

/** A chain of `count` nodes: `count - 1` groups around a leaf, a button. */
function chain(count: number): JsonValue {
  let node: JsonValue = { kind: "button", attrs: { label: "Bottom", intent: "go" } };
  for (let i = 1; i < count; i++) node = { kind: "group", kids: [node] };
  return node;
}

export const SMALL_CASES: readonly CorpusCase[] = [
  {
    name: "rule.inline-link",
    nodes: [
      para(run("See "), run("the log", "https://example.org/x"), run(" for details.")),
      para(run("Open "), { kind: "link", text: "the run", attrs: { href: "https://example.org/run" } }, run(" or"), { kind: "link", text: "the pane", attrs: { href: "lodge:w6X:3", rel: "pane" } }),
      { kind: "line", kids: [run("  at "), run("a.ts:3", "https://example.org/a"), run("  (here)")] },
    ],
  },
  {
    name: "rule.block-controls",
    nodes: [
      { kind: "bar", attrs: { label: "Actions" }, kids: [button("Go", { intent: "go" }), { kind: "link", text: "Docs", attrs: { href: "https://example.org/docs" }, id: "docs" }] },
      { kind: "row", text: "Open row", attrs: { href: "https://example.org/row", end: "now", badge: "2" } },
    ],
  },
  {
    name: "rule.off-with-reason",
    nodes: [
      { kind: "bar", kids: [button("Rerun", { intent: "rerun", disabled: "no free runner" }), button("Stop", { intent: "stop", disabled: "" }), button("Idle")] },
      { kind: "row", text: "Report", attrs: { href: "https://example.org/r", disabled: "run still going" } },
      button("Wipe", { does: "wipe", badge: "3", disabled: "needs a session" }),
    ],
  },
  {
    name: "rule.inert-button",
    nodes: [button("Does nothing"), button("Copies", { does: "copy", value: "text" }), button("Icon only", { icon: "check", intent: "x" })],
  },
  {
    name: "rule.fence-code",
    nodes: [code("if (x) {", "\t  tab and two spaces after   ", "", "  trailing   ", "}"), { kind: "code", kids: [{ kind: "line", text: "no language" }] }, { kind: "code", kids: [] }],
  },
  {
    name: "rule.fence-diff",
    nodes: [{ kind: "diff", text: "@@ -1,2 +1,2 @@\n context  \n-old\n+new\n\tmoved", attrs: { file: "src/a.ts" } }, { kind: "diff", text: "-only" }],
  },
  {
    name: "rule.fence-indented-by-container",
    nodes: [{ kind: "group", attrs: { label: "Patch" }, kids: [{ kind: "diff", text: "-a\n+b", attrs: { file: "x.ts" } }, text("done")] }, { kind: "list", kids: [{ kind: "group", kids: [code("one")] }] }],
  },
  {
    name: "rule.table",
    nodes: [
      {
        kind: "table",
        kids: [
          { kind: "col", text: "Case" },
          { kind: "col", text: "a | b" },
          { kind: "cell", text: "x|y" },
          { kind: "cell", text: "1" },
          { kind: "cell", text: "z" },
          { kind: "cell" },
          { kind: "cell" },
          { kind: "cell" },
          { kind: "cell", text: "last" },
        ],
      },
    ],
  },
  {
    name: "rule.table-no-head",
    nodes: [{ kind: "table", kids: [{ kind: "cell", text: "one" }, { kind: "cell", text: "two" }] }, { kind: "table", kids: [] }],
  },
  {
    name: "rule.chips",
    nodes: [
      { kind: "bar", kids: [chip("a"), chip("b"), chip("c", { at: "1", clock: "ago" }), chip("d"), { kind: "chip", attrs: { at: "1", clock: "ago" } }] },
      para(run("Status"), chip("ok"), chip("done"), run(" now")),
    ],
  },
  {
    name: "rule.heading-and-quote",
    nodes: [text("Heading", { role: "heading" }), text("Quoted line\n\nafter a blank", { role: "quote" }), text("Plain"), text("Two\nlines", { role: "heading" })],
  },
  {
    name: "rule.card-heading",
    nodes: [{ kind: "card", kids: [text("Deploy", { role: "heading" }), text("green")] }],
  },
  {
    name: "rule.para-line-breaks",
    nodes: [text("\n\nfirst   line\nsecond\n\n\nafter two blanks\n\n"), para(run("one\n  two"), run(" "), run("\nthree"))],
  },
  {
    name: "rule.select",
    nodes: [
      {
        kind: "select",
        attrs: { label: "Language", value: "de" },
        kids: [{ kind: "option", text: "English", attrs: { value: "en" } }, { kind: "option", text: "Deutsch", attrs: { value: "de" } }, { kind: "option", text: "plain" }],
      },
      { kind: "select", attrs: { label: "By text", value: "two" }, kids: [{ kind: "option", text: "one" }, { kind: "option", text: "two" }] },
    ],
  },
  {
    name: "rule.hidden-characters",
    nodes: [
      text("zero\u200bwidth, joiner\u200d, marks\u200e\u200f, embed\u202a\u202e\u202c, word\u2060join, isolate\u2066\u2069, bom\ufeff, tag\u{e0041}\u{e007f}"),
      text("bell\u0007 escape\u001b[31m del\u007f c1\u0085next"),
      { kind: "code", kids: [{ kind: "line", text: "a\u200bb\tc \u202e" }] },
      chip("\u200b"),
    ],
  },
  {
    name: "rule.tabs",
    nodes: [{ kind: "line", text: "a\tb" }, { kind: "line", text: "abcd\te" }, { kind: "line", text: "\t\tx\t" }, text("a\tb")],
  },
  {
    name: "rule.unknown-container",
    nodes: [
      { kind: "carousel", text: "Newer container", kids: [button("Inside", { intent: "go" }), text("also here"), { kind: "carousel", kids: [{ kind: "link", text: "Deep", attrs: { href: "https://example.org/d" } }] }] },
      { kind: "carousel" },
    ],
  },
  {
    name: "rule.meter",
    nodes: [
      { kind: "meter", attrs: { label: "an eighth", value: "0.125" } },
      { kind: "meter", attrs: { label: "a half", value: ".5" } },
      { kind: "meter", attrs: { label: "round up", value: "0.005" } },
      { kind: "meter", attrs: { label: "round down", value: "0.145" } },
      { kind: "meter", attrs: { label: "sign", value: "+0.25" } },
      { kind: "meter", attrs: { label: "too big", value: "1e3" } },
      { kind: "meter", attrs: { label: "below", value: "-1" } },
      { kind: "meter", attrs: { label: "not a number", value: "abc" } },
      { kind: "meter", attrs: { label: "with max", value: "3", max: "7" } },
      { kind: "meter", attrs: { value: "0.5" } },
    ],
  },
  {
    name: "rule.notes",
    nodes: [
      { kind: "group", attrs: { label: "Notes" }, kids: [
        { kind: "row", text: "danger row", attrs: { tone: "danger", state: "working" } },
        { kind: "row", text: "warn row", attrs: { tone: "warn", current: "" } },
        { kind: "row", text: "plain row", attrs: { tone: "ok" } },
        button("Toggle", { intent: "t", pressed: "mixed", confirm: "Sure?" }),
        chip("a chip", { tone: "warn" }),
        { kind: "turn", attrs: { who: "agent", state: "done" }, kids: [text("said it")] },
        { kind: "mark", attrs: { state: "lost" } },
      ] },
    ],
  },
  {
    name: "rule.context",
    nodes: [
      { kind: "group", attrs: { label: "Legs" }, kids: [{ kind: "row", text: "case 24 red", kids: [button("Rerun", { intent: "rerun" })] }, { kind: "bar", attrs: { label: "Tools" }, kids: [button("Copy", { does: "copy" })] }] },
      { kind: "card", kids: [text("Deploy", { role: "heading" }), button("Redeploy", { intent: "deploy" })] },
      button("Outside", { intent: "x" }),
    ],
  },
  {
    name: "rule.target-fields",
    nodes: [
      { id: "everything", kind: "button", attrs: { label: "Everything", intent: "go", value: "1", does: "copy", confirm: "Sure?", pressed: "true", key: "g", opens: "sheet-1", pref: "theme", holds: "menu", repeat: "", tone: "danger", icon: "check" } },
      { id: "to-img", kind: "image", attrs: { alt: "A chart", caption: "Q3" , to: "https://example.org/chart" } },
      { kind: "link", text: "Pane", attrs: { href: "lodge:w6X:3", rel: "pane" } },
    ],
  },
  {
    name: "rule.inputs",
    nodes: [
      { kind: "field", attrs: { label: "Name", value: "Rex", intent: "save" } },
      { kind: "field", attrs: { label: "Token", value: "hunter2", kind: "secret", intent: "save" } },
      { kind: "composer", attrs: { intent: "send" } },
      { kind: "form", attrs: { intent: "save" }, kids: [{ kind: "field", attrs: { label: "Inside" } }, button("Save", { intent: "save" })] },
    ],
  },
  {
    name: "rule.blank-ends",
    nodes: [{ kind: "spacer" }, { kind: "spacer", attrs: { label: "Top" } }, text("middle"), { kind: "spacer" }, { kind: "spacer" }],
  },
  {
    name: "rule.depth-edge",
    nodes: [text("before"), chain(MAX_DEPTH)],
  },
  {
    name: "rule.depth-cap",
    nodes: [text("before"), chain(MAX_DEPTH + 1), text("between"), chain(MAX_DEPTH + 6), text("after")],
  },
  {
    name: "rule.list-and-rows",
    nodes: [{ kind: "list", kids: [{ kind: "row", text: "One", attrs: { end: "x" }, kids: [text("second line"), button("Go", { intent: "go" })] }, { kind: "group", attrs: { label: "Inner" }, kids: [{ kind: "row", text: "Two" }] }] }],
  },
  {
    name: "rule.runs-as-written",
    nodes: [para(run("case 24 red"), run(": draft")), para(run("a "), run("b")), para(run("a  "), run("  b")), { kind: "line", kids: [run("make   "), run("ok")] }],
  },
  {
    name: "rule.words-only",
    nodes: [
      { kind: "number", text: "68", attrs: { label: "Load", unit: "%" } },
      { kind: "spark", attrs: { label: "T", values: Array.from({ length: 15 }, (_, i) => String(i)).join(" ") } },
      { kind: "compare", kids: [{ kind: "image", attrs: { caption: "old" } }, { kind: "image", attrs: { caption: "new" } }] },
      { kind: "image", attrs: { src: "media/a.png", alt: "", w: "1", h: "1" } },
      { kind: "tool", attrs: { name: "Read", summary: "a.ts" }, kids: [{ kind: "para", text: "ok" }] },
      { kind: "sheet", attrs: { title: "Move" }, kids: [button("Go", { intent: "go" })] },
      { kind: "toast", text: "Saved" },
    ],
  },
];
