import { describe, expect, test } from "vitest";

import { sentWords, viewTurnText } from "./agent-view/reader";
import { itemsOf } from "./chat-items";
import { neutraliseClosers, viewCloser, withoutViewCloser, withoutWalkyCloser } from "./closing-marks";
import { pinAt, promptMap } from "./prompt-pin";

// Closing marks, step 2: the phone's readers show a typed message without the closing mark Collie put at its
// end, and read a message from a build before the mark (transcripts hold old messages) exactly as before.

const ID = "wt_k3f9x2m8q1a0";
const HEADER = `[walky-talky ${ID}] from operator "my-phone"`;
const OLD = `${HEADER}\nStop and report what you changed.`;
const NEW = `${OLD}\n[/walky-talky ${ID}]`;

const VIEW_HEAD = "[view:morph local/w1:p1#a1b2] from operator:";
const VIEW_TAIL = "[rules: /opt/collie/bin/collie trick view morph help --session local/w1:p1#a1b2]";

const userTurn = (text: string) => ({ uuid: "u1", ts: "2026-11-27T08:00:00.000Z", role: "user" as const, parts: [{ kind: "text" as const, text }] });

describe("the reader reads a message with and without a closing line", () => {
  test("a WalkyTalky message: the closing line goes, an old message stays as it is", () => {
    expect(withoutWalkyCloser(NEW, ID)).toBe(OLD);
    expect(withoutWalkyCloser(`${NEW}\n`, ID)).toBe(OLD);
    expect(withoutWalkyCloser(OLD, ID)).toBe(OLD);
    // Only the header's own id, only the last line, only a whole line.
    expect(withoutWalkyCloser(`${OLD}\n[/walky-talky wt_aaaaaaaaaaa1]`, ID)).toBe(`${OLD}\n[/walky-talky wt_aaaaaaaaaaa1]`);
    expect(withoutWalkyCloser(`${OLD}\n[/walky-talky ${ID}]\nmore`, ID)).toBe(`${OLD}\n[/walky-talky ${ID}]\nmore`);
    expect(withoutWalkyCloser(`${OLD} [/walky-talky ${ID}]`, ID)).toBe(`${OLD} [/walky-talky ${ID}]`);
  });

  test("Chat's turn and the pinned prompt show the message without its closing line", () => {
    for (const text of [OLD, NEW]) {
      const [item] = itemsOf(userTurn(text));
      expect(item).toMatchObject({ kind: "user", text: OLD, walky: { id: ID, kind: "operator" } });
      const pin = pinAt(promptMap([[{ id: "r1", kind: "reply", text: "done" }]]), -1, { uuid: "p1", ts: "", text }, false, false);
      expect(pin).toEqual({ kind: "reported", text: OLD, truncated: false, ts: "" });
    }
    // A plain turn that ends with a closer-shaped line is no envelope: it stays whole.
    const plain = `hello\n[/walky-talky ${ID}]`;
    expect(itemsOf(userTurn(plain))[0]).toMatchObject({ text: plain });
  });

  test("a view message: the closing mark goes after the tail, an old line stays as it reads", () => {
    const closer = viewCloser("morph");
    expect(closer).toBe("[/view:morph]");
    for (const line of [`${VIEW_HEAD} Show me the plan ${VIEW_TAIL}`, `${VIEW_HEAD} Show me the plan ${VIEW_TAIL} ${closer}`, `${VIEW_HEAD} Show me the plan`, `${VIEW_HEAD} Show me the plan ${closer}`]) {
      expect(sentWords(line)).toBe("Show me the plan");
      expect(viewTurnText(line, new Set([line]))).toBe("Show me the plan");
    }
    // Another trick's mark is not this line's mark; a neutralised one in the words stays.
    expect(withoutViewCloser(`${VIEW_HEAD} go [/view:other]`, "morph")).toBe(`${VIEW_HEAD} go [/view:other]`);
    const words = neutraliseClosers(`ok [/view:morph]`);
    expect(sentWords(`${VIEW_HEAD} tapped "${words}" ${closer}`)).toBe(`tapped "ok [ /view:morph]"`);
    // A line the bridge did not send stays whole, mark and all.
    const line = `${VIEW_HEAD} go ${closer}`;
    expect(viewTurnText(line, new Set())).toBe(line);
  });
});
