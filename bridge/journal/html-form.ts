// The questions of an HTML form, read off its markup.
//
// Oh My Pi (19.9) puts its `ask` to the person as a `<form>` the model wrote: a `<fieldset>` with a
// `<legend>` per question, radios and checkboxes, selects, text fields, and `<booldeck>` cards that are
// swiped yes or no. Its result names each answer by the QUESTION's text, so the text is worked out here
// the way omp does (its `fieldQuestions`): the field's own label, else the text right before it, else
// the fieldset's legend, else a lone option's label, else the field's name.
//
// Bun's own `HTMLRewriter` does the tokenizing. It hands text over with its entities still in it, so
// {@link plain} decodes the ones a form's words hold.

import type { JsonObject } from "../json.ts";

/** What a control is called: its text, or the `id` a `<label for>` elsewhere in the form points at. */
interface Named {
  /** Shown when nothing labels it. */
  fallback?: string;
  label: string;
  id: string | null;
}

interface Field extends Named {
  before: string;
  title: string;
  name: string;
  multiple: boolean;
  options: Named[];
}

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["hellip", "…"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
]);

/** Text as a page shows it: the common entities decoded, every run of white space one space. */
function plain(raw: string): string {
  return raw
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
      if (name !== undefined) return ENTITIES.get(name.toLowerCase()) ?? whole;
      const code = dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** Maximum HTML payload size read from a transcript `ask` call (256 KiB). */
const MAX_FORM_HTML_CHARS = 256 * 1024;

/** The words of a piece of markup, without its tags. */
export function markupText(html: string): string {
  const capped = html.length > MAX_FORM_HTML_CHARS ? html.slice(0, MAX_FORM_HTML_CHARS) : html;
  return plain(capped.replace(/<[a-z/!][^<>]*>?/gi, " "));
}

/** Inputs with nothing to pick or type on the phone. */
const SILENT = new Set(["hidden", "button", "submit", "reset", "image", "file"]);

/**
 * The form's questions in the shape a `questions` list has (`{ question, header?, multiple, options }`),
 * fields first and swiped cards after them, the order omp writes its answers in. A field to type in has
 * no options. Markup with no field in it gives an empty list.
 */
export function formQuestions(html: string): JsonObject[] {
  const source = html.length > MAX_FORM_HTML_CHARS ? html.slice(0, MAX_FORM_HTML_CHARS) : html;
  const fields: Field[] = [];
  const cards: Field[] = [];
  const groups = new Map<string, Field>();
  const labelFor = new Map<string, string>();
  let title = "";
  let before = "";
  let text = "";
  /** The controls of the open `<label>`, named once it closes. */
  let inLabel: Named[] | undefined;
  let card: Field | undefined;
  let sides: [string, string] = ["Yes", "No"];
  /** Text of an `<option>`, a `<textarea>` or a script belongs to nobody around it. */
  let outer: string | undefined;
  let option: Named | undefined;

  const take = (): string => {
    const said = plain(text);
    text = "";
    return said;
  };
  const endBlock = (): void => {
    if (inLabel !== undefined) {
      text += " ";
      return;
    }
    const said = take();
    if (said === "") return;
    if (card === undefined) before = said;
    else if (card.label === "") card.label = said;
  };
  const endAside = (): void => {
    if (outer === undefined) return;
    if (option !== undefined && option.label === "") option.label = plain(text);
    option = undefined;
    text = outer;
    outer = undefined;
  };
  const aside = (): void => {
    endAside();
    outer = text;
    text = "";
  };
  const field = (el: HTMLRewriterTypes.Element, multiple: boolean): Field => {
    endBlock();
    const made: Field = { label: "", id: el.getAttribute("id"), before, title, name: el.getAttribute("name") ?? "", multiple, options: [] };
    before = "";
    fields.push(made);
    return made;
  };
  const named = (control: Named, el: HTMLRewriterTypes.Element): void => {
    if (inLabel !== undefined) inLabel.push(control);
    else control.label = plain(el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "");
  };

  const rewriter = new HTMLRewriter()
    .on("p, div, li, section, h1, h2, h3, h4, h5, h6, br, hr, td, th, tr", {
      element(el) {
        endBlock();
        if (el.tagName !== "br" && el.tagName !== "hr") el.onEndTag(endBlock);
      },
    })
    .on("script, style, textarea", {
      element(el) {
        if (el.tagName === "textarea" && card === undefined) named(field(el, false), el);
        aside();
        el.onEndTag(endAside);
      },
    })
    .on("fieldset", {
      element(el) {
        const reset = (): void => {
          endBlock();
          title = "";
          before = "";
        };
        reset();
        el.onEndTag(reset);
      },
    })
    .on("legend", {
      element(el) {
        endBlock();
        el.onEndTag(() => {
          title = take();
        });
      },
    })
    .on("label", {
      element(el) {
        endBlock();
        const held: Named[] = [];
        const target = el.getAttribute("for");
        inLabel = held;
        el.onEndTag(() => {
          inLabel = undefined;
          if (held.length === 0 && target === null) return endBlock();
          const said = take();
          for (const control of held) control.label = said;
          if (held.length === 0 && target !== null) labelFor.set(target, said);
        });
      },
    })
    .on("input", {
      element(el) {
        const type = (el.getAttribute("type") ?? "text").toLowerCase();
        if (SILENT.has(type) || card !== undefined) return;
        if (type !== "radio" && type !== "checkbox") return named(field(el, false), el);
        const key = `${type} ${el.getAttribute("name") ?? ""}`;
        let group = groups.get(key);
        if (group === undefined) {
          group = field(el, type === "checkbox");
          group.id = null;
          groups.set(key, group);
        } else endBlock();
        const choice: Named = { label: "", id: el.getAttribute("id") };
        group.options.push(choice);
        named(choice, el);
        // omp shows an option with no label by its value, else by the group's name.
        choice.fallback = plain(el.getAttribute("value") ?? el.getAttribute("name") ?? "");
      },
    })
    .on("select", {
      element(el) {
        if (card !== undefined) return;
        named(field(el, el.hasAttribute("multiple")), el);
        el.onEndTag(endAside);
      },
    })
    .on("select option", {
      element(el) {
        if (card !== undefined) return;
        aside();
        option = { label: plain(el.getAttribute("label") ?? ""), id: null };
        fields.at(-1)?.options.push(option);
        el.onEndTag(endAside);
      },
    })
    .on("booldeck", {
      element(el) {
        endBlock();
        sides = [plain(el.getAttribute("yes") ?? "") || "Yes", plain(el.getAttribute("no") ?? "") || "No"];
      },
    })
    .on("booldeck card", {
      element(el) {
        endBlock();
        const [yes, no] = [plain(el.getAttribute("yes") ?? "") || sides[0], plain(el.getAttribute("no") ?? "") || sides[1]];
        const made: Field = {
          label: "",
          id: null,
          before: "",
          title: "",
          name: el.getAttribute("name") ?? "",
          multiple: false,
          options: [yes, no].map((label) => ({ label, id: null })),
        };
        card = made;
        cards.push(made);
        el.onEndTag(() => {
          endBlock();
          card = undefined;
        });
      },
    })
    .onDocument({
      text(chunk) {
        text += chunk.text;
      },
    });
  try {
    rewriter.transform(source);
  } catch {
    return [];
  }

  const called = (control: Named): string => control.label || (control.id === null ? "" : (labelFor.get(control.id) ?? ""));
  return [...fields, ...cards].map((made): JsonObject => {
    const labels = made.options.map((choice) => called(choice) || (choice.fallback ?? ""));
    const own = called(made) || made.before;
    const question = own || made.title || (labels.length === 1 ? (labels[0] ?? "") : "") || made.name;
    const out: JsonObject = { question, multiple: made.multiple && labels.length > 1, options: labels };
    if (own !== "" && made.title !== "") out.header = made.title;
    return out;
  });
}
