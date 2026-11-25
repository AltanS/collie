import { useEffect, useRef, useState } from "react";

import { FolderRowButton } from "@/components/new-space-folders";
import { Collapse } from "@/components/ui/collapse";
import { LIST_ROW_CORNERS, ListGroup } from "@/components/ui/list-group";
import { fetchFolderComplete } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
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
// QUIET. No request while the field is empty or the page has not seen a keystroke; one read per pause
// in typing ({@link COMPLETE_DEBOUNCE_MS}), at once after a tap; an older answer never replaces a newer
// one (each read is aborted by the next, and its answer is dropped). No match, no list: there is no
// empty-state line, and a machine that predates the route, a refused device or a failed read show
// nothing either, so the field works as it did.

/** The pause after the last keystroke before the field's completion reads. */
export const COMPLETE_DEBOUNCE_MS = 150;
/** Rows the list shows; more set the quiet "more" line. */
export const COMPLETE_ROWS = 30;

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
  /** The text Tab would put in the field (the first row's), or `null` while there is no list. */
  onFirst?: (text: string | null) => void;
  /** The read. The bridge's route in the app; a test stands in its own. */
  read?: typeof fetchFolderComplete;
}

export function FolderComplete({ value, active, scope, onPick, onFirst, read = fetchFolderComplete }: FolderCompleteProps) {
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

  return (
    <Collapse open={live !== null}>
      {live !== null ? (
        <div data-slot="folder-complete" className="flex flex-col gap-1">
          <ListGroup as="ul" aria-label={t("newPage.browse.list")}>
            {live.folders.map((name) => {
              const next = completedText(prefix, name);
              return (
                <li key={name} className="flex items-stretch">
                  <FolderRowButton
                    name={name}
                    path={next}
                    label={t("newPage.browse.open", { name })}
                    corners={cn(LIST_ROW_CORNERS, "pr-3.5")}
                    keepFocus
                    onClick={() => pick(next)}
                  />
                </li>
              );
            })}
          </ListGroup>
          {live.more ? <p className="text-xs text-muted-foreground">{t("newPage.browse.more")}</p> : null}
        </div>
      ) : null}
    </Collapse>
  );
}
