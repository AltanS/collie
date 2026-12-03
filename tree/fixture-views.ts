// The views of every trick fixture that holds nodes, each with a stable name. The tests of the check
// and of the text form read them, so a new fixture with a view is covered by both without a line of
// test code. A fixture with no node in it (facts, manifests, the refused documents) has no view.

import { DECISION_DOCUMENT, LEGS_DOCUMENT, NODE_FIXTURES, PLACE_DOCUMENTS, REPLY_DOCUMENTS, TRACKER_DOCUMENT } from "../web/src/lib/tricks/fixtures/index.ts";
import { asList, asObject, asString, type JsonValue } from "./json.ts";
import { OPEN_KIND_NAMES } from "./vocabulary.ts";

export interface FixtureView {
  /** `nodes.card`, `places.session.deploy`, `replies.legs-after-rerun.legs`: where the nodes sit. */
  readonly name: string;
  readonly nodes: readonly JsonValue[];
}

/** Every `view` list under a document, named by the document and the ids on the way down. */
function viewsOf(prefix: string, value: JsonValue | undefined, out: FixtureView[]): void {
  const object = asObject(value);
  if (object === undefined) {
    asList(value)?.forEach((item, i) => {
      const own = asObject(item);
      const label = asString(own?.id) ?? asString(own?.key) ?? String(i);
      viewsOf(`${prefix}.${label}`, item, out);
    });
    return;
  }
  for (const [key, inner] of Object.entries(object)) {
    const nodes = asList(inner);
    if (key === "view" && nodes !== undefined) out.push({ name: prefix, nodes });
    else if (inner !== undefined && (key === "parts" || key === "asks")) viewsOf(prefix, inner, out);
  }
}

function documentViews(name: string, document: JsonValue | undefined): FixtureView[] {
  const out: FixtureView[] = [];
  viewsOf(name, document, out);
  return out;
}

export function fixtureViews(): FixtureView[] {
  const out: FixtureView[] = OPEN_KIND_NAMES.map((kind) => ({ name: `nodes.${kind}`, nodes: [NODE_FIXTURES[kind]] }));
  for (const [place, document] of Object.entries(PLACE_DOCUMENTS)) out.push(...documentViews(`places.${place}`, document));
  out.push(...documentViews("legs", LEGS_DOCUMENT));
  out.push(...documentViews("tracker", TRACKER_DOCUMENT));
  for (const [name, document] of Object.entries(REPLY_DOCUMENTS)) out.push(...documentViews(`replies.${name}`, document));
  out.push(...documentViews("decisions", DECISION_DOCUMENT));
  return out;
}
