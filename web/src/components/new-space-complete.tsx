import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icons/icon";
import { Collapse } from "@/components/ui/collapse";
import { fetchFolderComplete } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { Scope } from "@/lib/scope";
import { useLocale } from "@/hooks/use-locale";

// THE FOLDER FIELD COMPLETES WHILE A PERSON TYPES. Under the New page's Folder field, the folders of
// the chosen machine that match what the field holds, read through `GET /api/folders/complete`
// (bridge/folder-browse.ts `completeFolders`). The text before the field's last `/` is the folder, the
// text after it the fragment; the bridge answers the names that start with the fragment, then those
// that contain it, at most 30.
//
// A TAP, NEVER A KEY. A row's tap puts that folder in the field with a trailing `/`, so the list then
// shows its children and a person walks down a tree with taps and a few letters. The row keeps the
// focus in the field, so the soft keyboard stays open. Tab accepts the first row on a desktop keyboard,
// as an extra. The typed text is never changed by anything but a tap (or that Tab).
//
// A LIST ATTACHED TO THE FIELD, NOT A SECOND HISTORY. These rows are live answers, and the Recent and
// Favourite rows below are remembered paths; the two must never be mistaken. So the suggestions are one
// surface directly under the field, as wide as it (the dropdown of a combo box: the popover's fill, a
// uniform border, the soft shadow), in the page's flow so the keyboard and Start keep their room. Each
// row is a folder mark, then the folder's own name in the field's mono face with the letters the person
// typed in the normal ink and the rest muted, then a muted `/`. No path, no time, no chevron. The field
// is the combobox (`aria-expanded`, `aria-controls` this list), the list a listbox, the rows options.
//
// QUIET. No request while the field is empty or the page has not seen a keystroke; one read per pause
// in typing ({@link COMPLETE_DEBOUNCE_MS}), at once after a tap; an older answer never replaces a newer
// one (each read is aborted by the next, and its answer is dropped). No match, no list: there is no
// empty-state line, and a machine that predates the route, a refused device or a failed read show
// nothing either, so the field works as it did.

/** The pause after the last keystroke before the field's completion reads. */
export const COMPLETE_DEBOUNCE_MS = 150;
/** Rows the list shows; more set the quiet "more" line. */
export const COMPLETE_ROWS = 30;

/** The text after the field's last separator: what a row's name was matched against. */
export function completeFragment(text: string): string {
  const raw = text.trim();
  if (raw === "~") return "";
  const at = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  return at < 0 ? raw : raw.slice(at + 1);
}

/** A folder name in three pieces: before the match, the match, after it. They join back into the name. */
interface MatchCut {
  before: string;
  match: string;
  after: string;
}

/**
 * A name cut at the part the fragment matched: the bridge lists names that start with the fragment, then
 * names that contain it (case insensitive). With no fragment nothing was typed, so the whole name is the
 * normal ink.
 */
export function splitMatch(name: string, fragment: string): MatchCut {
  if (fragment === "") return { before: "", match: name, after: "" };
  const at = name.toLowerCase().indexOf(fragment.toLowerCase());
  if (at < 0) return { before: "", match: "", after: name };
  return { before: name.slice(0, at), match: name.slice(at, at + fragment.length), after: name.slice(at + fragment.length) };
}

/** The folder text a row's name is put after: the text up to its last separator, or home for none. */
export function completePrefix(text: string): string {
  const raw = text.trim();
  if (raw === "~") return "~/";
  const at = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  return at < 0 ? "~/" : raw.slice(0, at + 1);
}

/** The field's text for a tap on `name` under `prefix`, with the trailing separator `prefix` uses. */
export function completedText(prefix: string, name: string): string {
  return `${prefix}${name}${prefix.endsWith("\\") ? "\\" : "/"}`;
}

interface Shown {
  /** The text the answer is for. */
  text: string;
  folders: string[];
  more: boolean;
}

interface FolderCompleteProps {
  /** The Folder field's text, as typed. */
  value: string;
  /** Whether to complete at all: the person typed on this visit, and the browser is not open. */
  active: boolean;
  /** The machine the page would start on: absent is this collie. */
  scope: Scope | undefined;
  /** Put this text in the field (a tap on a row). Never a create. */
  onPick: (text: string) => void;
  /** The id of the list, for the field's `aria-controls`. */
  listId?: string;
  /** The text Tab would put in the field (the first row's), or `null` while there is no list. */
  onFirst?: (text: string | null) => void;
  /** The read. The bridge's route in the app; a test stands in its own. */
  read?: typeof fetchFolderComplete;
}

export function FolderComplete({ value, active, scope, onPick, onFirst, listId, read = fetchFolderComplete }: FolderCompleteProps) {
  useLocale();
  const [shown, setShown] = useState<Shown | null>(null);
  // The text the next read is for when it should not wait: the one a tap just put in the field.
  const immediate = useRef<string | null>(null);
  const host = scope?.host;
  const session = scope?.session;
  const text = value.trim();

  useEffect(() => {
    if (!active || text === "") {
      setShown(null);
      return;
    }
    const ctrl = new AbortController();
    const wait = immediate.current === text ? 0 : COMPLETE_DEBOUNCE_MS;
    immediate.current = null;
    const load = async (): Promise<void> => {
      let next: Shown | null = null;
      try {
        const got = await read(text, { host, session }, ctrl.signal);
        if (got.outcome === "body") {
          next = { text, folders: got.body.folders.slice(0, COMPLETE_ROWS), more: got.body.truncated || got.body.folders.length > COMPLETE_ROWS };
        }
      } catch {
        next = null;
      }
      // A newer keystroke aborted this read: its answer is for a text the field no longer holds.
      if (!ctrl.signal.aborted) setShown(next);
    };
    const timer = setTimeout(() => void load(), wait);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [active, text, host, session, read]);

  // The last answer stays on screen while the next one is read, so a keystroke does not make the list
  // jump; each row's text is built from the text ITS answer was for, so a tap always names a folder the
  // bridge listed. The next answer replaces it, and an aborted older one never does.
  const live = active && text !== "" && shown !== null && shown.folders.length > 0 ? shown : null;
  const prefix = live === null ? "" : completePrefix(live.text);
  const first = live === null ? null : completedText(prefix, live.folders[0]!);

  useEffect(() => {
    onFirst?.(first);
  }, [first, onFirst]);

  function pick(next: string) {
    immediate.current = next.trim();
    onPick(next);
  }

  const fragment = live === null ? "" : completeFragment(live.text);

  return (
    // -mt-1: the field's column gap is 8px, and the list sits 4px under the field, attached to it.
    <Collapse open={live !== null} className="-mt-1">
      {live !== null ? (
        <div data-slot="folder-complete" className="overflow-hidden rounded-md border border-border bg-popover shadow-lg">
          <div id={listId} role="listbox" aria-label={t("newPage.browse.list")} className="flex flex-col divide-y divide-border">
            {live.folders.map((name) => {
              const next = completedText(prefix, name);
              const cut = splitMatch(name, fragment);
              return (
                // A row is an option, not a button: the field keeps the focus (so the soft keyboard
                // stays open; the option is focusable by script only, `tabIndex -1`) and the tap is on
                // the row itself.
                <div
                  key={name}
                  role="option"
                  tabIndex={-1}
                  aria-selected={false}
                  aria-label={t("newPage.browse.open", { name })}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(next)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    pick(next);
                  }}
                  className="flex min-h-11 cursor-pointer items-center gap-2.5 px-3.5 py-1.5 transition-colors active:bg-muted"
                >
                  <Icon name="folder" aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate font-mono text-sm text-muted-foreground">
                    {cut.before}
                    {cut.match === "" ? null : (
                      <span data-part="match" className="text-foreground">
                        {cut.match}
                      </span>
                    )}
                    {cut.after}
                    {"/"}
                  </span>
                </div>
              );
            })}
          </div>
          {live.more ? <p className="border-t border-border px-3.5 py-2 text-xs text-muted-foreground">{t("newPage.browse.more")}</p> : null}
        </div>
      ) : null}
    </Collapse>
  );
}
