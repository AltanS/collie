import { describe, expect, it } from "vitest";

import { collapsesAsPaste, isPastePlaceholderOnly, liftableImagePaths, liftForms, liftedPaste, liftedSpelling, pasteCarriesSend } from "./paste";

// The paste-placeholder grammar (.adr/0010). Every shape below was live-probed on 2026-08-06 in the
// collie-demo sandbox; the rejections are the load-bearing half — a `true` here fires the submit key
// into a screen we could not otherwise read, so an inconsistent token must never vouch for a send.

/** A message with `n` newlines in it, long enough that Claude would collapse it. */
function multiline(n: number): string {
  return Array.from({ length: n + 1 }, (_, i) => `line ${i} of a message long enough to collapse`).join(
    "\n",
  );
}

describe("pasteCarriesSend — the collapsed shapes", () => {
  it("accepts a fully-collapsed multi-line send whose +M matches our newline count", () => {
    // The klaracase shape: the box holds nothing but the token, and M is the number of `\n` we typed.
    expect(pasteCarriesSend(multiline(3), "[Pasted text #3 +3 lines]")).toBe(true);
    expect(pasteCarriesSend(multiline(59), "[Pasted text #7 +59 lines]")).toBe(true);
  });

  it("accepts the M-less token for a long SINGLE-line send", () => {
    // No newline in the paste → Claude omits the "+M lines" clause entirely, so S = 0 must match a
    // token that claims nothing.
    expect(pasteCarriesSend("x".repeat(1200), "[Pasted text #1]")).toBe(true);
  });

  it("accepts a token plus the literal tail a PTY chunk split left beside it", () => {
    // Observed: `[Pasted text #1 +3 lines]xxxxx… four` — the token swallowed the first chunk,
    // the second landed literally, cursor between them.
    const sent = multiline(3) + "\nand then the tail four";
    expect(pasteCarriesSend(sent, "[Pasted text #1 +3 lines]and then the tail four")).toBe(true);
  });

  it("matches a token the input box WRAPPED mid-way (extractInputDraft space-joins the rows)", () => {
    // `…+3 li` / `nes]` on two rows comes back as one space-joined line, which only a
    // whitespace-STRIPPED match can see.
    expect(pasteCarriesSend(multiline(3), "[Pasted text #3 +3 li nes]")).toBe(true);
    expect(pasteCarriesSend(multiline(3), "[Pas ted te xt #3 +3 lines]")).toBe(true);
  });

  it("accepts several tokens whose line counts add up to what we sent", () => {
    // Consecutive chunks usually merge into one token, but when they don't the sum is the claim.
    expect(pasteCarriesSend(multiline(5), "[Pasted text #1 +2 lines][Pasted text #2 +3 lines]")).toBe(
      true,
    );
  });
});

describe("pasteCarriesSend — rejections (the guard stays shut)", () => {
  it("rejects a token claiming MORE lines than we sent", () => {
    expect(pasteCarriesSend(multiline(3), "[Pasted text #3 +9 lines]")).toBe(false);
  });

  it("rejects a fully-collapsed token whose count does not match ours exactly", () => {
    // Nothing literal beside it, so there is no chunk-split story that explains the missing lines.
    expect(pasteCarriesSend(multiline(5), "[Pasted text #3 +3 lines]")).toBe(false);
    expect(pasteCarriesSend(multiline(3), "[Pasted text #3]")).toBe(false);
  });

  it("rejects a literal fragment that is not in what we sent", () => {
    expect(
      pasteCarriesSend(multiline(3), "[Pasted text #1 +3 lines] rm -rf the wrong thing"),
    ).toBe(false);
  });

  it("rejects fragments that appear in the wrong ORDER", () => {
    const sent = `alpha bravo\ncharlie delta`;
    expect(pasteCarriesSend(sent, "charliedelta[Pasted text #1 +1 lines]alphabravo")).toBe(false);
  });

  it("rejects a stale token when OUR send was short and single-line", () => {
    // THE false-positive that would matter: `#N` is a session counter we cannot predict, so somebody
    // else's placeholder looks exactly like ours. A short single-line send would have been inserted
    // literally, so a token cannot be evidence for it.
    expect(pasteCarriesSend("ship it please", "[Pasted text #3 +3 lines]")).toBe(false);
    expect(pasteCarriesSend("x".repeat(400), "[Pasted text #3]")).toBe(false);
  });

  it("rejects a tail that stops SHORT of the end of what we sent (#110)", () => {
    // THE partial-arrival false positive. Live-probed 2026-08-17 (collie-demo, pane `w6:p1`): the
    // head collapsed into a token and two of three tails arrived literally. `Σ M ≤ S` passes (the
    // tail's own newlines were never in the token's count), and the truncated tail is still a
    // prefix-ordered substring, so the indexOf loop passes too — the trailing text being the END of
    // our message is the only thing that separates this screen from a complete one.
    const sent = `${multiline(5)} TAIL-ONE-alpha TAIL-TWO-bravo TAIL-THREE-charlie`;
    expect(pasteCarriesSend(sent, "[Pasted text #3 +5 lines] TAIL-ONE-alpha TAIL-TWO-bravo")).toBe(
      false,
    );
    // …and the complete arrival of the very same send still accepts.
    expect(
      pasteCarriesSend(sent, "[Pasted text #3 +5 lines] TAIL-ONE-alpha TAIL-TWO-bravo TAIL-THREE-charlie"),
    ).toBe(true);
  });

  it("rejects a tail truncated MID-WORD, and a lone trailing scrap", () => {
    const sent = `${multiline(3)} and then the tail four`;
    expect(pasteCarriesSend(sent, "[Pasted text #1 +3 lines] and then the tail fo")).toBe(false);
    expect(pasteCarriesSend(sent, "[Pasted text #1 +3 lines] x")).toBe(false);
  });

  it("still accepts a tail the box WRAPPED — the suffix is checked whitespace-stripped", () => {
    // The wrap falls anywhere, including inside the tail, and extractInputDraft space-joins the rows.
    const sent = `${multiline(3)} and then the tail four`;
    expect(pasteCarriesSend(sent, "[Pasted text #1 +3 lines] and then the ta il fo ur")).toBe(true);
  });

  it("keeps today's looser rule when the draft ends ON a token", () => {
    // The end of our message is inside the token there, so there is nothing visible to compare and
    // the tightening has nothing to bite on. Documented hole (see paste.ts) — rejecting a shape we
    // cannot read would turn working sends into permanent stalls, the worse of the two failures.
    const sent = `${multiline(3)} a literal middle bit and more that collapsed`;
    expect(
      pasteCarriesSend(sent, "a literal middle bit[Pasted text #2 +3 lines]"),
    ).toBe(true);
  });

  it("rejects a draft with no token at all (the generic matcher's job, not ours)", () => {
    expect(pasteCarriesSend(multiline(3), "an unrelated leftover line")).toBe(false);
    expect(pasteCarriesSend(multiline(3), "")).toBe(false);
  });
});

// A long bracketed paste that carries an image path: Claude lifts a path off its end, or off a line
// of its own, into `[Image #N]` and attaches the file (live-probed 2026-10-03, Claude Code 2.1.288).
describe("pasteCarriesSend — an image path Claude lifted out of the paste", () => {
  const long = "x".repeat(1500);
  // The shape the upload route returns: <stateDir>/uploads/<pane>-<base36 time>-<8 hex>.<ext>.
  const shot = "/home/you/.local/state/collie/uploads/w1_p1-mf3x9q-0a1b2c3d.png";
  const shot2 = "/home/you/.local/state/collie/uploads/w1_p1-mf3x9r-1b2c3d4e.jpg";
  const winShot = "C:\\Users\\Jane Doe\\AppData\\collie\\uploads\\w1_p1-mf3x9q-0a1b2c3d.png";

  it("accepts the image token beside the paste when the send ended in an upload path", () => {
    expect(pasteCarriesSend(`${long} ${shot}`, "[Image #8][Pasted text #9]")).toBe(true);
  });

  it("accepts the lifted path taking its own line's newline with it", () => {
    // Two newlines sent; the path's line went into the image, so the token claims one.
    expect(pasteCarriesSend(`${long}\n${shot}\n${long}`, "[Image #10][Pasted text #11 +1 lines]")).toBe(true);
  });

  it("accepts a Windows upload path alone on its line, spaces in the profile name and all", () => {
    expect(pasteCarriesSend(`${long}\r\n${winShot}\r\n${long}`, "[Image #10][Pasted text #11 +1 lines]")).toBe(
      true,
    );
  });

  it("accepts two tokens for two paths, one on its own line and one ending the text", () => {
    expect(pasteCarriesSend(`${long}\n${shot}\n${long} ${shot2}`, "[Image #1][Image #2][Pasted text #3 +1 lines]")).toBe(
      true,
    );
  });

  // The 2026-10-14 workshop stall: two images attached at the end of a long message became two
  // trailing paths, Claude lifted both, and only the last one was counted, so Enter never came.
  it("accepts two tokens for two paths ending the text, the shape that stalled on 2026-10-14", () => {
    const body = multiline(6) + "x".repeat(1100);
    expect(pasteCarriesSend(`${body} ${shot} ${shot2}`, "[Image #7] [Image #8][Pasted text #9 +6 lines]")).toBe(true);
    expect(pasteCarriesSend(`${body}\n${shot} ${shot2}`, "[Image #10] [Image #11][Pasted text #12 +6 lines]")).toBe(true);
  });

  it("accepts the extra newline Claude adds when another absolute path sits before the image", () => {
    const body = multiline(6) + "x".repeat(1100);
    expect(pasteCarriesSend(`${body} /usr/share/thing ${shot}`, "[Image #14][Pasted text #15 +7 lines]")).toBe(true);
    expect(pasteCarriesSend(`${body} a / b ${shot}`, "[Image #21][Pasted text #22 +7 lines]")).toBe(true);
    // The same token with the count of the send as typed is not what Claude shows; refuse it.
    expect(pasteCarriesSend(`${body} /usr/share/thing ${shot}`, "[Image #14][Pasted text #15 +6 lines]")).toBe(false);
  });

  it("accepts a path that ends a line in the middle of the paste", () => {
    const body = multiline(6) + "x".repeat(1100);
    const send = `${body.slice(0, 300)} ${shot}\n${body.slice(300)}`;
    expect(pasteCarriesSend(send, "[Image #16][Pasted text #17 +7 lines]")).toBe(true);
  });

  it("waits for the image tokens of a bracketed send before the paste token alone can vouch for it", () => {
    // Read before Claude attached the photos: the paste token is there, the image tokens are not yet.
    expect(pasteCarriesSend(`${long} ${shot}`, "[Pasted text #9]")).toBe(false);
    expect(pasteCarriesSend(`${long} ${shot}`, "[Image #8][Pasted text #9]")).toBe(true);
  });

  it("accepts a stale image code left in the text beside a real photo; it stays inside the paste", () => {
    // The 2026-10-14 draft after the numbering fix: the stale `[Image #1]` is literal text, the new
    // photo is #2 and its path ends the send.
    const body = multiline(6) + "x".repeat(1100);
    expect(pasteCarriesSend(`${body} [Image #1] ${shot}`, "[Image #2][Pasted text #3 +6 lines]")).toBe(true);
  });

  it("stalls on every broken copy of a good draft: a token dropped or added, M off by one", () => {
    const body = multiline(6) + "x".repeat(1100);
    const send = `${body} ${shot} ${shot2}`;
    expect(pasteCarriesSend(send, "[Image #7] [Image #8][Pasted text #9 +6 lines]")).toBe(true);
    expect(pasteCarriesSend(send, "[Image #8][Pasted text #9 +6 lines]")).toBe(false);
    expect(pasteCarriesSend(send, "[Image #6] [Image #7] [Image #8][Pasted text #9 +6 lines]")).toBe(false);
    expect(pasteCarriesSend(send, "[Image #7] [Image #8][Pasted text #9 +5 lines]")).toBe(false);
    expect(pasteCarriesSend(send, "[Image #7] [Image #8][Pasted text #9 +7 lines]")).toBe(false);
    expect(pasteCarriesSend(send, "[Image #7] [Image #8]")).toBe(false);
  });

  it("rejects fewer image tokens than the send had liftable paths", () => {
    expect(pasteCarriesSend(`${long} ${shot} ${shot2}`, "[Image #8][Pasted text #9]")).toBe(false);
  });

  it("rejects an image token the send had no image path for", () => {
    expect(pasteCarriesSend(`${long} /tmp/notes.txt`, "[Image #8][Pasted text #9]")).toBe(false);
  });

  it("rejects a prose mention of an image name, with a leftover [Image #1] already in the draft", () => {
    expect(pasteCarriesSend(`${long} see screenshot.png`, "[Image #1][Pasted text #9]")).toBe(false);
    expect(pasteCarriesSend(`${long}\nplease open screenshot.png now\n${long}`, "[Image #1][Pasted text #9 +1 lines]")).toBe(
      false,
    );
  });

  it("rejects an upload path in the middle of a line", () => {
    expect(pasteCarriesSend(`${long} ${shot} and then more words`, "[Image #8][Pasted text #9]")).toBe(false);
  });

  // ADR 0010, 2026-12-02 (#694): Claude takes any existing image file at an absolute path. The web cannot ask
  // the disk, so it takes the box where every image path became a token, and nothing between.
  it("takes a typed image path outside the uploads when every image path of the send became a token", () => {
    expect(pasteCarriesSend(`${long} /tmp/shot.png`, "[Image #8][Pasted text #9]")).toBe(true);
    expect(pasteCarriesSend(`${long} /tmp/shot.png ${shot}`, "[Image #7][Image #8][Pasted text #9]")).toBe(true);
    // The upload taken and the typed path gone from the kept text: the form with Collie's uploads.
    expect(pasteCarriesSend(`${long} /tmp/shot.png ${shot}`, "[Image #8][Pasted text #9]")).toBe(true);
  });

  it("rejects a typed image path when the box shows another number of tokens or a count that keeps it", () => {
    expect(pasteCarriesSend(`${long} /tmp/a.png /tmp/b.png`, "[Image #8][Pasted text #9]")).toBe(false);
    expect(pasteCarriesSend(`${long} /tmp/shot.png`, "[Image #7][Image #8][Pasted text #9]")).toBe(false);
    expect(pasteCarriesSend(`${multiline(3)}\n/tmp/shot.png`, "[Image #8][Pasted text #9 +4 lines]")).toBe(false);
    expect(pasteCarriesSend(`${multiline(3)}\n/tmp/shot.png`, "[Image #8][Pasted text #9 +3 lines]")).toBe(true);
  });

  it("rejects more image tokens than the send had upload paths (two paths, three tokens)", () => {
    expect(
      pasteCarriesSend(`${long}\n${shot}\n${long} ${shot2}`, "[Image #1][Image #2][Image #3][Pasted text #4 +1 lines]"),
    ).toBe(false);
    expect(pasteCarriesSend(`${long} ${shot}`, "[Image #7][Image #8][Pasted text #9]")).toBe(false);
  });

  // Claude Code 2.1.305 keeps every piece it did not take: a missing file stays text, and the blank pieces
  // stay (the form accepted before #694). The form with the upload taken and the rest kept proves the box.
  it("takes the 2.1.305 box where the upload is taken and a missing typed path and blank lines stay", () => {
    expect(pasteCarriesSend(`${multiline(3)} /tmp/gone.png ${shot}`, "[Image #1][Pasted text #2 +4 lines]")).toBe(true);
    expect(pasteCarriesSend(`${multiline(1)}\n\n${multiline(1)}\n\n${shot}`, "[Image #1][Pasted text #2 +5 lines]")).toBe(true);
    // The 2.1.306 box of the same sends still proves them.
    expect(pasteCarriesSend(`${multiline(3)} /tmp/gone.png ${shot}`, "[Image #1][Pasted text #2 +3 lines]")).toBe(true);
    expect(pasteCarriesSend(`${multiline(1)}\n\n${multiline(1)}\n\n${shot}`, "[Image #1][Pasted text #2 +3 lines]")).toBe(true);
    // Neither form holds a count between or beyond them.
    expect(pasteCarriesSend(`${multiline(1)}\n\n${multiline(1)}\n\n${shot}`, "[Image #1][Pasted text #2 +4 lines]")).toBe(false);
    expect(pasteCarriesSend(`${multiline(1)}\n\n${multiline(1)}\n\n${shot}`, "[Image #1][Pasted text #2 +6 lines]")).toBe(false);
  });

  it("still rejects a line count no lifted image explains", () => {
    expect(pasteCarriesSend(`${long}\n${long}\n${long}`, "[Image #10][Pasted text #11 +0 lines]")).toBe(false);
  });
});

describe("liftableImagePaths — only the paths Claude lifts, in the shape Collie sends", () => {
  const p = "/s/uploads/w1_p1-mf3x9q-0a1b2c3d.png";

  it("counts a path on its own line and a path ending the text, once each", () => {
    expect(liftableImagePaths(`a\n${p}\nb`)).toBe(1);
    expect(liftableImagePaths(`a ${p}`)).toBe(1);
    expect(liftableImagePaths(`a\n${p}`)).toBe(1);
    expect(liftableImagePaths(`${p}\nmid ${p}\nend ${p}`)).toBe(3);
  });

  it("counts every path in a run at the end, and the first of two paths that open the text", () => {
    expect(liftableImagePaths(`a ${p} ${p}`)).toBe(2);
    expect(liftableImagePaths(`a  ${p}`)).toBe(1);
    expect(liftableImagePaths(`${p} ${p} words after`)).toBe(1);
    expect(liftableImagePaths(`${p} words after`)).toBe(0);
    expect(liftableImagePaths(`a ${p} word`)).toBe(0);
  });

  it("counts a path once when the send ends in one or two newlines", () => {
    expect(liftableImagePaths(`x\n${p}\n`)).toBe(1);
    expect(liftableImagePaths(`x\n${p}\n\n`)).toBe(1);
    expect(liftableImagePaths(`x ${p}\n`)).toBe(1);
    expect(liftableImagePaths(`x ${p}\n\n`)).toBe(1);
  });

  it("counts nothing for prose mentions, foreign paths or a path mid-line", () => {
    expect(liftableImagePaths("look at screenshot.png please")).toBe(0);
    expect(liftableImagePaths("see /tmp/shot.png")).toBe(0);
    expect(liftableImagePaths(`before ${p} after`)).toBe(0);
  });
});

describe("liftedPaste — the paste Claude keeps", () => {
  const p = "/s/uploads/w1_p1-mf3x9q-0a1b2c3d.png";

  it("keeps the send whole when nothing is lifted", () => {
    expect(liftedPaste("one /usr/x\ntwo")).toEqual({ images: 0, text: "one /usr/x\ntwo" });
  });

  it("joins the kept pieces with newlines once a path is lifted", () => {
    expect(liftedPaste(`one /usr/x ${p}`)).toEqual({ images: 1, text: "one\n/usr/x" });
    expect(liftedPaste(`one\n${p}\ntwo`)).toEqual({ images: 1, text: "one\ntwo" });
  });

  it("drops the blank pieces and the other image paths once a path is lifted, and keeps them when none is (2.1.306, #694)", () => {
    expect(liftedPaste(`one\n\ntwo\n\n${p}`)).toEqual({ images: 1, text: "one\ntwo" });
    expect(liftedPaste(`one\n   \ntwo /tmp/gone.png ${p}`)).toEqual({ images: 1, text: "one\ntwo" });
    expect(liftedPaste("one\n\ntwo /tmp/gone.png")).toEqual({ images: 0, text: "one\n\ntwo /tmp/gone.png" });
  });
});

describe("liftForms — the forms of a send that names images", () => {
  const p = "/s/uploads/w1_p1-mf3x9q-0a1b2c3d.png";

  it("is one form when the send names no image path beyond the uploads, two when it does", () => {
    expect(liftForms(`one ${p}`)).toEqual([{ images: 1, text: "one" }]);
    expect(liftForms("one two")).toEqual([{ images: 0, text: "one two" }]);
    expect(liftForms("one /tmp/a.png")).toEqual([
      { images: 0, text: "one /tmp/a.png" },
      { images: 1, text: "one" },
    ]);
    expect(liftForms(`one /tmp/a.png ${p}`)).toEqual([
      { images: 1, text: "one" },
      { images: 1, text: "one\n/tmp/a.png" },
      { images: 2, text: "one" },
    ]);
  });

  it("adds the form that keeps every piece not taken, blank pieces too, only beside a taken upload (2.1.305)", () => {
    expect(liftForms(`one\n\ntwo\n\n${p}`)).toEqual([
      { images: 1, text: "one\ntwo" },
      { images: 1, text: "one\n\ntwo\n" },
    ]);
    expect(liftForms(`one\ntwo ${p}`)).toEqual([{ images: 1, text: "one\ntwo" }]);
    expect(liftForms("one\n\ntwo")).toEqual([{ images: 0, text: "one\n\ntwo" }]);
  });
});

describe("collapsesAsPaste — which sends go as one bracketed paste", () => {
  it("frames only what Claude would collapse: over 800 characters", () => {
    expect(collapsesAsPaste("x".repeat(800))).toBe(false);
    expect(collapsesAsPaste("x".repeat(801))).toBe(true);
  });
});

describe("isPastePlaceholderOnly", () => {
  it("is true for token-only drafts, including a wrapped one", () => {
    expect(isPastePlaceholderOnly("[Pasted text #3 +3 lines]")).toBe(true);
    expect(isPastePlaceholderOnly("[Pasted text #3 +3 li nes]")).toBe(true);
    expect(isPastePlaceholderOnly("[Pasted text #1][Pasted text #2 +4 lines]")).toBe(true);
    expect(isPastePlaceholderOnly("[Image #8][Pasted text #9]")).toBe(true);
  });

  it("is false once the user's own text sits beside the token, and for a plain draft", () => {
    expect(isPastePlaceholderOnly("[Pasted text #1 +3 lines] and the tail")).toBe(false);
    expect(isPastePlaceholderOnly("please review the diff")).toBe(false);
    expect(isPastePlaceholderOnly("")).toBe(false);
  });
});

// The journal's spelling of a send (journal/receipt-queue.ts): a queue row or a prompt writes `[Image #N]` where
// the box showed the token. A yes hides a waiting message as a duplicate, so every near miss is a no.
describe("liftedSpelling — a queue row that wrote the picture as a token", () => {
  const shot = "/home/you/.local/state/collie/uploads/w1_p1-mf3x9q-0a1b2c3d.png";
  const shot2 = "/home/you/.local/state/collie/uploads/w1_p1-mf3x9r-1b2c3d4e.jpg";

  it("takes a picture sent alone as its one token", () => {
    expect(liftedSpelling(shot, "[Image #24]")).toBe(true);
  });

  it("takes words and a picture, wherever the token sits, white space folded", () => {
    expect(liftedSpelling(`look at the header ${shot}`, "look at the header [Image #3]")).toBe(true);
    expect(liftedSpelling(`look at the header ${shot}`, "[Image #3]look at  the header")).toBe(true);
    expect(liftedSpelling(`look at the header\n${shot}\nand fix it`, "look at the header\n[Image #3]\nand fix it")).toBe(true);
  });

  it("takes two pictures only as two tokens", () => {
    expect(liftedSpelling(`${shot} ${shot2}`, "[Image #7] [Image #8]")).toBe(true);
    expect(liftedSpelling(`${shot} ${shot2}`, "[Image #7]")).toBe(false);
    expect(liftedSpelling(shot, "[Image #7] [Image #8]")).toBe(false);
  });

  it("refuses other words beside the token", () => {
    expect(liftedSpelling(`look at the header ${shot}`, "look at the footer [Image #3]")).toBe(false);
    expect(liftedSpelling(shot, "[Image #24] and more")).toBe(false);
  });

  it("refuses a send with no image path, and a plain text, whatever the row says", () => {
    expect(liftedSpelling("/tmp/elsewhere.txt", "[Image #1]")).toBe(false);
    expect(liftedSpelling("plain words", "plain words")).toBe(false);
  });

  it("takes a typed image path outside the uploads only when every image path became a token (#694)", () => {
    expect(liftedSpelling("look at /tmp/elsewhere.png", "look at [Image #1]")).toBe(true);
    expect(liftedSpelling("look at /tmp/a.png /tmp/b.png", "look at [Image #1]")).toBe(false);
    expect(liftedSpelling("look at /tmp/a.png", "look at [Image #1] [Image #2]")).toBe(false);
  });

  it("takes a queued message with paragraphs and a picture, the blank lines gone (2.1.306)", () => {
    expect(liftedSpelling(`first\n\nsecond\n\n${shot}`, "first\nsecond\n[Image #4]")).toBe(true);
  });

  it("takes a queued message where 2.1.305 kept a missing typed path beside the picture", () => {
    expect(liftedSpelling(`look at /tmp/gone.png ${shot}`, "look at\n/tmp/gone.png [Image #4]")).toBe(true);
    expect(liftedSpelling(`look at /tmp/gone.png ${shot}`, "look at [Image #4]")).toBe(true);
    expect(liftedSpelling(`look at /tmp/gone.png ${shot}`, "look at /tmp/other.png [Image #4]")).toBe(false);
  });
});
