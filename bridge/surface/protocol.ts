// The Send Protocol v1 (M56 spec 05; the contract is in the M56 README, "Send Protocol", and the
// steps in experiments/reader-stability/ARCHITECTURE.md section 2). One request, one lock per pane,
// one receipt, a closed list of outcomes. The box is proven by what typing does, not by what it looks
// like, and the submit key leaves only through the key gate.
//
// Steps, each bounded as (max reads, max ms):
//   accept  write `<stateDir>/sends/<id>.json` before any key; the same id returns the same receipt
//   S0      (2, 1200) a fresh read after the request arrived, stable across two mux calls; the
//           Surface must be free, or unknown(no-match) with the hash of the rows the person saw
//   probe   (3, 900) on the probed path: write the probe character, require exactly that one new run
//           and no other change, Backspace through the gate, require the S0 box again. A probe that
//           fails with its character standing once in the box gets one Backspace and one more read.
//           The bound counts only the reads: the two writes are outside it (`probeWrite` in gapsMs,
//           and the request's bound grows by them), and the Backspace half always gets time for one read.
//           A probe that showed nowhere on a pane whose turn is idle reads on for LATE_PROBE (2, 3200)
//           before it refuses (the late-probe window, below)
//   write   the whole text in one write per line (a bracketed paste where the multiplexer and the
//           profile allow it); a line break is the profile's newline key, through the gate. Where
//           the multiplexer frames a paste itself (`pasteBlock`), a long or multi-line message is ONE
//           paste instead (`wholePaste`: never a command, never a text that starts with a reserved lead)
//   S1      (6, 2500) read until the box holds exactly the predicted text (or the profile's collapse
//           form) and nothing else moved; else `typed_not_submitted`. A turn that started after an
//           idle S0 meets S0's turn rule on that read; a send it refuses or holds ends the same way.
//           A command on a harness whose profile declares a command list needs two such reads, at
//           least COMMAND_SETTLE_MS (160 ms) apart, that agree on the rows under the box: a list drawn
//           late is never what Enter acts on (`commandSettle` in gapsMs)
//   commit  the profile's submit keys through the gate with a 150 ms token minted after `submit-sent` is on disk (a slow write must not spend the token's lifetime)
//   S2      (6, 3000) read until the box is empty or a running sign shows: `sent`; else `unknown`. A command
//           that found nothing reads once more (6, 3000): its own screen may be slow to draw
// A request past the sum of the bounds ends `unknown` and releases the lock. A protocol token never carries Escape; a person's Stop does, through the key gate, with a receipt (ADR 0116).
// The sum starts once the profile and the binary's version are known (`profile` in gapsMs), never at
// the accept, and its detail names the step that ran out; a step whose end is the bound ends with its
// own outcome when its timer wakes late (ADR 0124).
//
// A send into a running turn: when the screen shows the turn running, no modal and an empty box, and
// the harness's profile says Enter queues while running (`keys.enterWhileRunning: "queues"`), the send
// goes ahead and the harness takes it after the turn. Such a send is always probed. The turn prints
// above the box while the text goes in, so the probe and S1 let the transcript move. The rows under
// the box keep their count, the cue read inside the frame may not grow, and the Surface must claim no
// modal. The frameless cue read is left out: a turn draws list and pointer rows around the box. S2
// needs the box empty, because the running sign shows from the start. A modal there, or two reads in
// a row with no box, ends `unknown(dialog_after_enter)`. The receipt says `queued`. A harness whose
// profile does not queue, a command, and a box that would go out as a command are refused
// `turn_running`; something open at the box is refused `not_free`.
//
// A harness whose Enter steers the running turn (`keys.enterWhileRunning: "steers"`) takes the same
// queued path only when its profile names a queue key (`keys.queueKey`). The commit then presses that
// key instead of the submit keys. Enter never goes into such a turn: any send on the queued path
// (S0 read a turn, or the rows above moved) presses the queue key, never Enter (commitKeys). Without a
// queue key the send is refused `turn_running`. Such a profile may name the queue key as its submit
// key too (Codex: Tab sends on an idle box and queues in a turn), and a command then takes
// `keys.commandSubmit`. On such a harness the receipt says `queued` only when S2 or the late read
// sees the harness's queued row with the text (`keys.queuedRow`); otherwise it says sent.
//
// The steer (M69): Enter never steers a turn by accident; a steer is the person's explicit choice
// (`when: "steer"`), never the default, never an agent's. Only a send the phone posted for a person
// (`fromPhone`) may ask for it; walky talky, hooks and every other caller are refused
// `steer_not_allowed`, and a command, a pane with no profile, a profile with no `keys.steer` or a
// version not trusted with a turn (turnTrusted) are refused `steer_unsupported`, both before any read.
// Otherwise the steer runs the same S0, dialog gate and draft check as a send. An S0 that reads the turn idle sends it as
// a plain send (`sent`); so does an S1 that reads the turn ended, with the keys a plain send presses
// there. In a turn the text goes in on the queued path (probe, write), then `keys.steerDelayMs`, then
// S1, the read the key is minted on, after the pause: a dialog there (`dialog_open`), no box or a modal
// it cannot tell (`unreadable`), or the text gone from the box (`mismatch`) ends `typed_not_submitted`
// with no key. Then the profile's `keys.steer` through the gate instead of the queue key. Reads at 0.4, 1.2 and
// 2 s after the key decide (a read at 0.1 s is not reliable): the profile's steer witness
// (`keys.steerWitness`) says `steered` (a transcript row or a marker row counts only once the box let
// the text go: it reads empty or holds other text; a block counts as drawn); the queued row with the text says the harness queued it
// (`sent`, `queued`); the text still in the box after the last read is `typed_not_submitted`;
// anything else is `unknown(no_evidence)`. A steer is never held and never joins a pane's held sends.
//
// A turn the screen does not mark: Claude Code 2.1.301 draws no spinner while the answer streams, so
// S0 reads idle. On a harness that queues, a send may see the rows above the
// box move while Collie types, if the frame stays, the rows under the box keep their count, the cue
// inside the frame stays and the Surface claims no modal (aboveMovedInTurn). A command may too, at its
// probe, where the turn rule would let it into a running turn (the harness queues commands, or runs
// that one at once): an agent that prints its released queue after a menu answer reads idle for some
// seconds, and a command sent then was refused `probe_failed` (2026-11-15). The rows above may only
// scroll and grow: each read shares two rows in order with the read before it (aboveScrolled), so a
// screen that replaced the conversation fails. From there it takes the queued path; the receipt says
// `queued` only on S0's running read or a witness (in S2, or one late read where a turn may run). A
// harness whose queue key is its submit key takes this path too: its submit key is right either way. An
// S2 that ends with the text still in the box ends `unknown(dialog_after_enter)`: a dialog that drew
// before Enter took it and closed.
//
// A pane whose harness has a profile is read through its input frame. A pane with no profile (a bare
// shell, a program, an agent Collie has no profile for) has no input box to prove free, so a send or
// a command on it is typed and Entered blind, as before the protocol: no probe, no S1, no S2, never
// held. Its one S0 read only looks for a password prompt on the last rows, which refuses the send
// before any key (#103). Its receipt says `sent` once Enter went out, and its `saw` says `no-profile`.
// Rows that look like a live agent's (`blindRoadSign`) refuse it, with one exception (2026-12-04): an
// agent that died hard leaves its box or footer on screen and the shell's prompt comes back on the box's
// prompt row. Where the sign is a box or a footer, no cue and no anchored menu sign shows, the send is
// the person's own from the paired device (`fromPhone`, the route's word), and the multiplexer's LIVE
// foreground read (`SendDeps.foregroundLive`, an opt-in: Herdr; the Herdr core's snapshot may trail) names
// the pane's shell (`paneForegroundOf`, the menu sign's own `shell`), the send goes on as a shell send;
// its receipt says `foreground: "shell"`. Every other caller (WalkyTalky, a hook, the CLI, a held
// release) never reads the proof and is refused as before: its text is prose for an agent, not a shell
// line (counsel, 2026-12-04). After the text is typed the foreground is read once more, fresh, right
// before Enter: anything but the shell there (a program, unknown, a throw) presses no Enter and ends
// `typed_not_submitted(changed)`, the text left in the pane. No read, a failed, late or empty one, or any
// other process: refused as before. The person's override never reads the proof: it takes the override road
// (the text, no key) in every case, as before, also on a dead agent's box with a shell in front. A pane that
// has a profile but whose frame S0 cannot find reads unknown(no-match): every send on it is probed,
// and the probe's own landing spot (the row and column where the probe character appeared) is what S1
// and S2 compare against.
//
// The launch window: a pane where an agent is starting is a shell, or an empty screen, for the first
// seconds, and the multiplexer may name no agent yet, so the pane has no profile of its own and a blind
// send would type into the shell and press Enter there (omp gang, 2026-10-25 and gang three S3: `sent`,
// and the text later sat as an unsent draft in the agent's box). `SendDeps.starting` names the harness
// that is starting in the pane (the bridge launched it, the pane's foreground process is its binary, or
// the multiplexer named it a moment ago), while no frame of it has been read there yet. The send then
// reads the screen with that harness's profile: with its input box on screen it runs the normal steps,
// always probed, and the window ends once the probe shows (`SendDeps.framed`); with none it ends
// `refused(probe_failed)` before any key, no probe included, saying the pane may still be starting. On a
// pane the multiplexer names already, a dialog the profile lifts keeps its own path. A box can be drawn
// before it reads keys (omp 18.12.6, about twenty seconds; gang three, 2026-10-26): a probe that never
// shows in it ends `refused(probe_failed)` with the same words, presses no Backspace (it would wait in the
// terminal too, and land in what comes next), and tells the window (`SendDeps.deaf`), which stays open.
// Nothing here names a harness.
//
// Collie's probe characters are Collie's own residue (probe-marker.ts): an idle box whose whole text is
// one or more of them, and nothing else, is no person's draft. A send, a command, Add to it, Replace and
// Discard prove that box as a draft, take out exactly those characters (one Backspace each), and go on
// from a read that shows the box empty; a box that does not empty ends `probe_failed`. A probe character
// beside any other text is never taken out. The hold queue reads that box as empty too (`tickHolds`): a
// held send whose only blocker is the residue goes, and its run takes the characters out first.
//
// At most one of Collie's probe characters is unaccounted for per pane (live checks of 1.24.1,
// 2026-10-26): a probe typed into the box of a harness that is starting, with no Backspace after it,
// is pending until it shows (`SendDeps.pending`), for at most 30 s from the moment it was typed
// (`PENDING_PROBE_MS`, launch-window.ts). While one is, a send, a command, Add to it and Replace
// type no probe: a new request is refused `probe_failed` before any key, with the window's words, and
// a released one goes back to its place without spending a try. The hold queue does not release while
// the pending character has not shown. Once it shows, the residue rule takes it out, whether or not it
// is still pending. Past its life it blocks nothing: a box that swallowed it (a program that flushes
// its input as it starts) would otherwise keep the pane from any send for the launch window's two
// minutes, and the next send's own probe is how Collie learns the box reads keys now.
//
// The pane's generation (its agent and session id) may move under a send: the multiplexer names the
// agent a launch window read a moment ago, or the agent's session id resolves. A move whose agent is the
// harness of the send's own profile is the same program, and the send goes on; any other move (another
// harness, a shell again, the pane gone, a pane with no profile) ends it as before (checkGeneration).
//
// A manual send (the screen takes the two-tap Send: no frame found, an unreadable overlay, a weak cue)
// compares less than a free one: the rows under the box (hints, footers, status rows) and the rest
// of the box may change while the probe and the text go in, as a `command` lets them. The rows
// above the box may lose text (go blank, or move because rows vanished) but never gain any, and a
// modal cue that shows still fails.
//
// A box that scrolls its draft (`idle.frame.scroll`; OMP keeps the last 17 rows in view): once it stands
// at that height (Frame.scrolled) the head of a long text is out of view. S1, and Submit and Discard's
// own check, then compare the rows in view with the END of the typed text (boxHolds), as strictly as a
// box that fits; a box under that height, and a text written as one paste, are compared in full. The
// receipt's detail says only the end was compared. Discard and Replace count their clear keys before
// the first one: what a box shows, or on a scrolled box the length of the text Collie typed (a
// Discard). With no length known the request is refused `draft_present` before any key, so a clear
// never stops half way through a person's draft (omp gang, 2026-10-25).
//
// A draft read is a reading until a probe proves it (2026-10-25): a pane can keep a stale image of an
// earlier, taller layout at its foot (a resize that never reached a background pane), whose editor row
// shows a draft while the live editor, drawn higher up, is empty. So no request acts on an idle box's
// draft before a probe: a send or command it would refuse `draft_present`, an Add to it, a Replace, a
// Discard, and a returned card's Submit. The probe character must land in that box, after the draft;
// then it goes again with one Backspace and the request goes on as before. When it lands elsewhere it
// is taken back with one Backspace, and when it shows nowhere it is left alone. Either way the frame is
// stale. A character that lands INSIDE the draft says that the cursor stands there (issue 985): an Add to it
// or a Replace takes it back, brings the cursor to the draft's end with the profile's `keys.draftEnd`, and
// probes once more; only that second probe, after the draft, lets the request go on. Collie never asks the
// multiplexer to redraw a stale frame (ADR 0008: a pane's geometry is the operator's).
// S0 reads once more after one S0 gap: a box that now reads empty, or shows other rows and takes a
// second probe, carries the request on from that read with the send's own probe forced. The same rows
// again, or a second probe that does not land, ends `probe_failed` with the cause `stale_screen` and
// the key pad as the only offer; nothing is deleted. One second read per request, never a loop.
// A probe that fails, goes out again with one Backspace and leaves text in the box proves a real
// draft that is not Collie's (a stale row painted over the live box row): the send ends
// `draft_present` with the draft's offers, never held (2026-10-26).
// A box whose whole text is Collie's own probe characters is the one exception to the stale verdict
// (#623, 2026-10-31): the agent took those keys and drew them, only later than the probe looked. A
// harness that is busy for seconds (Claude Code 2.1.314 with a subagent running under its agents
// footer) draws a probe long after its reads end, so the first send ends `probe_failed` with the box
// empty, and the next one finds the late characters. When that box's own proof fails the same way, the
// refusal carries the cause `late_keys` and says to wait and send again, not to redraw the pane; the
// keys and the stale mark are the same as above. A late box is a reading of one moment, not a fix:
// the send is still refused, and the next send takes the characters out once the agent draws again.
// The late-probe window (M80 spec 09, 2026-11-01) is the fix for the first send: when the probe's own
// reads saw the screen without the character and the pane's turn read idle at S0, the probe reads on
// for LATE_PROBE before it refuses. A character that shows in that window is a live probe, and the send
// goes on from there (Backspace, the text, Enter); one that still shows nowhere ends `probe_failed` as
// before, and `gapsMs.probe` carries the whole wait. A free, responsive pane never waits for it: the
// window opens only after the probe's reads saw nothing. A running turn on a harness that takes a message
// during it gets the same time in closer reads (LATE_READS), and so does the Backspace after the probe.
// One rule for every harness: omp 18.6.1 right after its start under load (the browser leg's model
// picker, M80 spec 08) refused the same way, its box idle and empty, the probe read twice in 242 ms.
// A probe that shows in the window but changed more than the box gets one second chance (2026-11-01,
// the first Herdr leg with the window: omp's first redraw after its start painted the whole screen
// with the probe, so S0's rows were stale, `probe 3337`, "changed more than the box"). The cleanup
// takes the character out as before; then a fresh S0 must read the turn idle, no modal, the box as S0
// had it, no new cue and no new row under the box (a popup the probe opened and that stayed fails
// here), and the probe goes once more from that read with the probe's own bound and the full compare,
// no window. Its pass carries the request on from the fresh read; anything else ends as the first
// probe did. Once per send, only after a probe the window showed; `keys` holds both probes, and
// `gapsMs.probe` the whole wait.
//
// A placeholder on a read with no styling (M78 spec 06, 2026-10-30): a multiplexer that hands out plain
// text (herdr-core) drops the faint attribute and the colour that mark an empty box's placeholder, so a
// placeholder of free words (a suggestion; the profile says so with `idle.placeholders.anyText`) reads
// as a draft. On such a read the draft's probe decides by where the character lands. A typed draft has
// its cursor at its end: the character lands after the same text, and the request is refused
// `draft_present` as above. A placeholder is not in the input: the character lands at the start of the
// box, alone or followed by other text (the placeholder went or changed), never before the same text
// again (a draft whose cursor stands at its start). Then one Backspace, a read with no probe character
// and the box as it was or empty, and the request goes on as one into an empty box: from there a read
// with no styling whose box shows exactly that text reads as the empty box (`ghostView`), until the text
// Collie types is those same words. Anything else fails as the probe does (`probe_failed`). A send or a
// command takes this proof under a notice too: the probe and its Backspace are none of its keys. A
// styled read never takes this path and makes no extra write. Both of the proof's writes are the
// probe's (`probeWrite`), so a slow key press after a raw write stays outside its read bound.
// A marked send (`draftHolds`, a walky talky delivery) takes the same probe on such a read, once: when
// it comes, and from the hold when two polls read the same box text at least DRAFT_LEFT_MS apart
// (`tickHolds`). The placeholder sends it now; a draft, or a probe that fails, keeps it held as
// `draft_present`, never a refusal. The same text is not probed again after a draft, and only after
// PLACEHOLDER_RETRY_MS after a failed probe; a marked send never takes the stale-screen second read.
//
// A screen in flux (2026-10-26): for 50 to 100 ms after a resize Herdr shows the old frame re-wrapped
// to the new width, so S0's two reads differ in grid size (row count or widest row), or the read is torn
// (cut inside the box). That is no reason yet to hold or refuse: S0 reads once more after SETTLE_MS
// (150 ms), before any key, and that read is judged. One more S0, never a loop; its gap is `settle`.
//
// A command in a running turn (M56 spec 15): a profile whose harness queues a command entered during
// a turn (`keys.commandWhileRunning: "queues"`, measured in the lab) sends it on the queued path like a
// message. Its popup may fill the rows under the box, so S1 asks only that the rows above scrolled.
//
// A command the harness runs at once in a turn (`keys.commandsRunInTurn`, measured in the lab: OMP's
// `/goal`) is neither queued nor held. It goes on the same probed path into the turn, but the commit
// presses the command keys, because the harness takes the command before the turn sees any text. The
// receipt says `sent`, never `queued`. It needs the trust a queued send needs (turnTrusted); on an
// unread version or a revoked range the command is held as before. It does not wait behind the pane's
// held sends either: it acts on the session now, so a chain of turns cannot keep it out.
//
// The held send (M56 spec 15): a send that would be refused `turn_running` (a harness that does not
// take it during a turn) is held instead when the protocol has a hold queue (holds.ts). The receipt says
// `held`; the poll releases the oldest held request of a pane the first time its Surface reads free, as
// a fresh run of these steps under the same request id. A later send or command on that pane joins the
// end of the queue. A hold lasts 30 minutes, then ends `expired` with its text kept for a Resend; the
// person may cancel it while it waits. A held command whose Enter could steer a turn waits for the turn
// to end: two free polls after a poll read it running, two free polls at least two seconds apart after
// only its own hold read it (the turn ended between polls), or the quiet rule when no turn was read
// since the last release. Its run reads the turn again before any key.
//
// A draft holds a walky talky message (M62 spec 02): a send its caller marks `draftHolds` is held over
// a draft instead of refused `draft_present`, and nothing is typed while the draft is there. It goes
// once two polls in a row, at least two seconds apart, read the box empty and the pane idle, or after
// the turn a submitted draft starts. Its caller names the hold's end (`holdUntil`), so one clock runs for it, and checks the pane
// once more before it goes (`releaseCheck`). Every other send keeps the refusal and its offers.
//
// The person's override (M102 spec 12, ADR 0142 rule 1): a phone send (`fromPhone`) that carries
// `override` and the rows hash the person saw is never refused for a reading alone. Where S0 reads the
// screen free, or where the manual Send is open (`takesManualSend`) and no menu sign shows, it runs these
// steps as before, the probe and the commit included: the person's second tap with the live screen in
// view sends the text WITH the submit key (the receipt says `word: "override"`). Anywhere else the reading would have refused (a box not free, a turn
// that is unknown or does not queue, a draft, a stale, torn or contested read, a pane with no profile
// whose rows look like an agent's) it takes the override road: no probe, the text written in one piece
// (a bracketed paste where the multiplexer has one), and NO key at all, Enter included. It ends
// `typed_not_submitted(override)`; the person presses Enter on the key pad, with the live screen above
// it. Only five things refuse such a send: the pane is gone (or the write grant, at the route); a sign-in
// field (the secret path keeps it); a question or permission the reader read (hard stop 6a, its card
// answers it); a screen that moved since the person looked (`stale_surface`); and the generic menu sign
// (menu-sign.ts, `menu_open`), which also guards an override on the manual Send. On the blind road (no
// profile) the sign is a guess, so there it refuses the first send only where the screen shows an
// agent's input box or footer (`blindRoadSign` frame or footer) and the sign is no row of one-key items: the override past it takes the
// override road, no key, and its receipt keeps the sign (2026-11-25, a guess must not be a wall). On a
// plain program, or at a one-key row, no override passes, and the refusal carries no rows hash. The
// override road reads the pane once more right before it writes. Both refusals carry the
// rows now and their hash. The rows compare of an override masks digits and spinner glyphs and, over a
// found box, reads from the box's top edge down ({@link Snap.looseHash}): a clock or a streaming turn
// above the box is no screen the person must see again. That loose compare never lets a key through: a
// commit on the manual Send presses Enter only on the exact rows hash, and one whose rows match only loosely
// takes the override road (the text, no key; 2026-11-17). A text of more than one line takes the road only
// where the multiplexer pastes a whole text (`pasteBlock`), else it is refused `multiline`: a line break
// could submit it. An override is never held, joins no hold queue, and one id writes at most once. A held
// row says `heldLong` once it waited HELD_LONG_MS (two minutes). A send Collie makes alone (a held release,
// a queued send, WalkyTalky, a hook, a steer) never takes this road and is unchanged, with one stricter
// rule: on the blind road (no profile) the menu sign refuses every such send `menu_open`, before any key, by
// what stands in the pane's foreground (`SendDeps.paneForeground`, pane-binary.ts): a shell reads no sign;
// a program or an unknown one (no foreground read: tmux, zellij) the sign anchored at the bottom
// (menu-sign.ts `anchor`), or the whole window where a profile's rows show; the receipt names it (an override's `menu_open` on a pane with a profile too)
// (`menuSign: { kind, row }`, never the text). The
// manual Send's turn rule (`steeringTurn`) refuses no override: a turn that does not queue it is typed
// with no key too. An override typed after a draft says so on its receipt (`draftSeen`).
//
// The agent's own word (M102 spec 13): a receipt opens for a prompt edge when the submit key goes out
// (`openSend`), on the data road when the text is handed to the part. An `unknown` that ends with it open,
// on a harness whose profile maps an edge event to `prompt` (profile data) and on a pane whose hooks send
// prompt edges (`promptEdges`, the edge router's word), says until when it waits
// (`awaitingEventUntil`, the open receipt's window: 30 s, 10 minutes when queued behind a turn). A prompt
// edge with the same salted text hash inside that window settles it `effective` (`promptEdge`). The hash
// misses when the agent took a changed text (a folded paste it did not unwrap, an image path, queued
// messages joined, a command it rewrote, a tab the data road kept and the screen road made a space): a
// miss costs only the wait. The one wrong match is the same text typed at the desk inside the window.
//
// Rows live only in the short memory ring below; the receipt and the request file hold hashes.
// No harness name lives here (no-harness-names.test.ts scans this folder).

import { sendByData, type DataDoor, type DataLimits } from "./data-send.ts";
import { pickSendPath } from "./path.ts";
import { SHELL_PROMPT } from "./shell-prompt.ts";
import { statSync } from "node:fs";
import { MUX_SHELL_AGENT } from "../mux/agents.ts";
import type { MuxAck, MuxGrid, MuxGridRequest, MuxOutcome } from "../mux/types.ts";
import { isErrorBlocked, type AgentStatus, type BlockedBy } from "../types.ts";
import { noEchoPromptIn } from "../../web/src/lib/no-echo.ts";
import { everyImage, isUploadImagePath, liftPieces, liftTakenOnly, pastePieces } from "../../web/src/lib/upload-path.ts";
import { BAD_HEAD, hasViewHead, VIEW_NO_PROFILE } from "../../web/src/lib/agent-view/wire.ts";
import { readRows } from "../../web/src/lib/surface/split.ts";
import { pointsAt, staleListUnder } from "../../web/src/lib/surface/command-list.ts";
import type { PopupRead } from "../../web/src/lib/surface/popup.ts";
import { ANCHOR_ROWS, menuSign, type MenuBox, type MenuSign } from "../../web/src/lib/surface/menu-sign.ts";
import type { ForegroundAsk, PaneForeground } from "../pane-binary.ts";
import type { PaneLockFiles } from "./pane-lock.ts";
import { commandListAnyText, commandListAt, isRunningRow, noticeOver, ownCommandList, popupAt, readCues, readCuesFor, runningSign, typedIdle, withoutCommandList, withoutPopup, withoutPromptEchoes, type CommandListRead, type Cue } from "../../web/src/lib/surface/cues.ts";
import { loadProfiles } from "../../web/src/lib/surface/profile.ts";
import { silhouetteAnswer, type ReaderSource, type SilhouetteAnswer, type SilhouetteRing } from "../report-shape.ts";
import { inputFrameOf, surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { snowless } from "../../web/src/lib/surface/snow.ts";
import { boxInk, emptyBoxRefusal, findInputFrame, readIsUnstyled, rowText, spanInk, type Frame, type FrameRow } from "../../web/src/lib/surface/frame.ts";
import { CODE_REJECTED_PLAIN, fieldShows, rejectionDetail, signInPending, signInRejections } from "../../web/src/lib/surface/secret-field.ts";
import { liftAsk, liftDialog, readerBlocks } from "../../web/src/lib/surface/lift.ts";
import type { AboveNotice } from "../../web/src/lib/surface/notice.ts";
import type { CommandListRows, FooterRow, OtherScreenRow, Profile, ProfileMatch, QueuedRow, SteerWitness } from "../../web/src/lib/surface/profile.ts";
import {
  offersFor,
  RECEIPT_DETAIL_MAX,
  reservedLead,
  sendLines,
  surfaceWords,
  takesManualSend,
  HELD_LONG_MS,
  wsFree,
  type ReadMark,
  type SendAnswer,
  type SendCap,
  type SendCause,
  type SendMode,
  type SendOffer,
  type SendOutcome,
  type SendReason,
  type SendReceipt,
  type SendReceiptRow,
  type SendStep,
  type SendWhen,
  type SurfaceWords,
  type HeldCancelAnswer,
  type HeldRow,
  STALE_SCREEN,
  ANOTHER_SEND,
} from "../../web/src/lib/surface/send.ts";
import { askOf, frameImageKey, isFree, shortHash, type Surface, type SurfaceTurn } from "../../web/src/lib/surface/surface.ts";
import { closingReceipt, normalizePrompt, receiptWindowMs, type OpenReceipt } from "../../web/src/lib/surface/edges.ts";
import type { CapState, CounterKey, ExampleEntry, InboxEntry } from "./counters.ts";
import { askLifetimeOf, type AskBook } from "./ask.ts";
import type { KeyGate } from "./key-gate.ts";
import type { RequestStore, SendRecord } from "./requests.ts";
import { HOLD_BRIDGE_MAX, HOLD_ENDED_KEEP_MS, HOLD_PANE_MAX, heldRow, type HeldEntry, type HoldCause, type HoldInput, type HoldStore } from "./holds.ts";
import { QueuedSends, type BoxReading, type ReceiptQueued } from "./queued.ts";
import { PROBE_MARKER, probeCharOf, probeResidue } from "./probe-marker.ts";

/** The step bounds, written as (max reads, max ms). */
export const BOUNDS = {
  // 4000 ms, not 1200: S0 writes nothing, so a slow one costs only the wait, and a pane whose reads take 0.5 s
  // each held every message for good ("bound"), idle agent or not. Measured S0 on a loaded machine: p90 1126 ms, max 1656.
  s0: { reads: 2, ms: 4000 },
  probe: { reads: 3, ms: 900 },
  s1: { reads: 6, ms: 2500 },
  s2: { reads: 6, ms: 3000 },
  /** A notice's digit, written with no submit key: the notice gone and the box empty (it takes S1's and S2's place). */
  notice: { reads: 6, ms: 2000 },
} as const;

/**
 * The late-probe window (the header, M80 spec 09): when the probe showed nowhere and the pane's turn is
 * idle, it reads twice more inside this many ms before it refuses. A busy agent takes typed keys and draws
 * them seconds late: Claude Code 2.1.314 with a subagent running drew Collie's probes several seconds
 * after the probe's reads ended (#623), and omp 18.6.1 drew its first keys late right after its start on
 * a loaded machine (M80 spec 08). The reads come 1000 and 3000 ms after the probe's own reads ended
 * (`firstGapMs`, then twice that), and the last one has 200 ms to come back inside the window. The
 * request's bound grows by it.
 */
export const LATE_PROBE = { reads: 2, ms: 3200, firstGapMs: 1000 } as const;

/**
 * The same patience for a pane whose turn runs, and for the Backspace that takes the probe out. On a machine
 * with more work than cores the bridge's own read comes back late, whatever the agent does: a send refused at
 * 971 ms against the 900 ms bound met an agent that drew its keys in 216 ms at most (a machine at load 100,
 * 2026-12-25). These reads run only where the send would else be refused, start close together so a free
 * machine waits little, and end inside the same 3200 ms.
 */
export const LATE_READS = { reads: 4, ms: LATE_PROBE.ms, firstGapMs: 200 } as const;

/**
 * The patience for a written text on a harness that draws a long one late (`paste.drawnLate`). Codex 0.179 on
 * Windows shows the first characters of a long paste and the rest about a second later, or later still: 800
 * characters ended S1 with two of them in the box, and the whole text stood there unsent (2027-01-02). The reads go
 * on only while the box holds the start of the typed text and nothing else ({@link stillArriving}). A person may have
 * put another draft there meanwhile, so here the box must prove the whole text: literally, or as a fold that
 * names its exact count of characters ({@link provenWhole}). A fold without a count does not show whose text it is.
 */
export const LATE_TYPED = { reads: 6, ms: 6000, firstGapMs: 250 } as const;

/** The session lock's bound: the sum of the step bounds a send can take (the notice wait stands in for S1 and S2). A request past it ends `unknown`. */
export const LOCK_BOUND_MS = BOUNDS.s0.ms + BOUNDS.probe.ms + BOUNDS.s1.ms + BOUNDS.s2.ms;

/** The probe character on a pane with no profile: Collie's one probe marker (probe-marker.ts). */
export const GENERIC_PROBE = PROBE_MARKER;
/** The submit key on a pane with no profile. */
const GENERIC_SUBMIT = ["Enter"] as const;
/** The clear key on a pane with no profile. Never Escape. */
const GENERIC_CLEAR = { key: "Backspace", slack: 16 } as const;
/** The reserved leads on a pane with no profile: a slash command, a shell line, a file mention. */
const GENERIC_LEADS = ["/", "!", "@"] as const;
/** The pause between the text and Enter on a pane with no profile: the 350 ms the reply route waited before the protocol. */
export const BLIND_SETTLE_MS = 350;
/** What a blind send's receipt says it saw: nothing was read, because the pane has no profile to read it by. */
const BLIND_SAW: SurfaceWords = { turn: "unknown", modal: "unknown", composer: "unknown", reason: "no-profile" };
/** The refusal of a blind send at a password prompt. Never the prompt's row: it may name a user or a key file. */
/** Why a sign-in code is refused where S0 reads no sign-in field (2026-11-17). */
export const NO_SECRET_FIELD = "The sign-in field is not on the screen any more. Nothing was typed.";
const NO_ECHO_REFUSAL = "A password prompt is waiting on the last row. Collie does not type into it from the text box. Use Type to answer it.";

/** The blind road refuses (M100 spec 06, item 1): the pane's last rows look like an agent's, not a shell's. */
const BLIND_ROAD_REFUSAL = "Collie cannot tell which agent runs in this pane, and its last rows show an input box, a dialog or an agent's footer, so nothing was typed. Use Type to answer it.";
/** The dead agent's shell send: the second foreground read, right before Enter, no longer names the shell. */
const PANE_CHANGED = "The pane changed while Collie typed: its shell no longer shows in front, so Enter was not pressed. The text is in the pane.";


/** The rows a profile names under its box: its footer rows (chrome rows included) and its hint rows. */
function namedBelow(profile: Profile): readonly RegExp[] {
  const below = profile.idle.volatile.below;
  return [...(below.footerRows ?? []).map((row) => row.pattern), ...(below.hints ?? [])].map((source) => new RegExp(source, "u"));
}

/** Whether a row from `from` on is a shell prompt (SHELL_PROMPT). */
function promptAfter(texts: readonly string[], from: number): boolean {
  return texts.slice(from + 1).some((text) => text.trim().length > 0 && SHELL_PROMPT.test(text.trimEnd()));
}

/**
 * Whether a box a profile's frame found is live (lead review of 9d61e5b41). The frame walk already holds
 * the rows under the box to what that same profile allows there: its statusline and footer, its named
 * footer and hint rows, a widget or a popup, at most `maxTailRows` of them. What marks the box as a
 * leftover is the shell's own row: a shell prompt after the box's prompt row (inside an open box, which
 * runs to the screen's end, or under the box), or the box's prompt row itself when it is the screen's
 * last filled row and reads as a bare shell prompt.
 *
 * Measured on the fixtures on 2026-11-13: holding the rows under the box to the profile's named rows
 * alone, as first asked, let 31 more live agent screens (statuslines, widgets and popups under the box)
 * through to a blind Enter; this rule refuses every live screen the old one did.
 */
function liveFrame(texts: readonly string[], frame: Frame): boolean {
  if (promptAfter(texts, frame.interior.prompt)) return false;
  const last = texts.findLastIndex((text) => text.trim().length > 0);
  return !(last === frame.interior.prompt && SHELL_PROMPT.test(texts[last]!));
}

/**
 * Why a pane the multiplexer cannot name (no profile, the blind road: a shell, ADR 0107) must not take a
 * blind send, or null when it may (M100 spec 06, item 1, approved 2026-11-13). Its rows are read under
 * every profile Collie ships, as data, and only a live sign counts (lead review of 9d61e5b41): an agent
 * that exited leaves its last frame, footer and hints on screen with a shell prompt under them, and
 * that pane is a shell.
 *
 * - `frame`: an input box a profile's frame finds, with no shell prompt in it or under it ({@link liveFrame}).
 * - `cue`: a strong modal cue, or a lifted ask, with no shell prompt under its first row.
 * - `footer`: the last filled rows are footer or hint rows one profile names
 *   (`idle.volatile.below.footerRows` and `hints`), with nothing after them.
 *
 * The multiplexers' screen reads carry no cursor row (MuxGrid), so a cursor under the sign is not read.
 */
export function blindRoadSign(rows: readonly FrameRow[], surface: Surface, profiles: Iterable<Profile> = loadProfiles().values()): "frame" | "cue" | "footer" | null {
  const all = [...profiles];
  const texts = rows.map((row) => rowText(row).trimEnd());
  if (
    all.some((profile) => {
      const frame = findInputFrame(rows, profile.idle);
      return frame !== null && liveFrame(texts, frame);
    })
  )
    return "frame";
  if (liveCue(rows, surface, texts)) return "cue";
  const last = texts.findLastIndex((text) => text.trim().length > 0);
  if (last < 0) return null;
  return all.some((profile) => namedBelow(profile).some((row) => row.test(texts[last]!))) ? "footer" : null;
}

/** {@link blindRoadSign}'s `cue`: a strong modal cue, or a lifted ask, with no shell prompt under its first row. */
function liveCue(rows: readonly FrameRow[], surface: Surface, texts: readonly string[]): boolean {
  const cues = readCuesFor(rows, null, null);
  const last = texts.findLastIndex((text) => text.trim().length > 0);
  const cueFrom = cues.cues.length > 0 ? Math.min(...cues.cues.map((cue) => cue.row)) : last - 1;
  return (askOf(surface.modal) !== null || cues.strength === "strong") && !promptAfter(texts, cueFrom);
}

/**
 * Whether a blind road sign may be what a dead program left, when the pane's shell stands in the foreground
 * (2026-12-04): only an agent's input box or footer (`frame`, `footer`), with no live cue and no anchored
 * menu sign on the rows. A shell can ask by itself, with itself in the foreground (its `read` builtin, a
 * `select` list, a continuation line), and that is what a cue or a menu sign there would be: those still
 * refuse, as does a `cue` sign. The foreground half is the caller's ({@link SendProtocol} `deadAgentRows`).
 */
export function leftByDeadAgent(road: "frame" | "cue" | "footer", rows: readonly FrameRow[], surface: Surface): boolean {
  if (road !== "frame" && road !== "footer") return false;
  const texts = rows.map((row) => rowText(row).trimEnd());
  if (liveCue(rows, surface, texts)) return false;
  return menuSign(texts, null, { anchor: ANCHOR_ROWS }) === null;
}

/** The refusal of a box that does not take keys, after its second S0 read (2026-10-25); the phone reads the same words. */
export { STALE_SCREEN };
/** The wait before a stale box's second S0 read: one S0 gap. */
const REREAD_GAP_MS = 120;

/** The detail of a send that never got a whole screen to decide on. */
const PARTIAL_READ = "The terminal says rows may be missing from the screen it reads, so Collie cannot prove the box is free. Nothing was typed.";

/** The detail after a failed probe whose one Backspace took the character out again. */
const PROBE_REMOVED = "One Backspace removed the probe character, so the box is clean again.";
/**
 * The detail of a probe that never showed in the box of a harness that is starting: the box is drawn but
 * reads no keys yet. The first sentence is the launch window's.
 */
function deafDetail(match: ProfileMatch | null, probe: string): string {
  return `The ${match?.profile.id ?? "agent"} input box does not take keys yet; it may still be starting. Send again in a moment: Collie first takes its probe character (${probe}) out of the box.`;
}
/**
 * The detail of a send refused before any key because a probe character an earlier send typed into the
 * box of a harness that is starting has not shown yet (the header): no second one is typed. The first
 * sentence is the launch window's.
 */
function pendingDetail(match: ProfileMatch | null, probe: string): string {
  return `The ${match?.profile.id ?? "agent"} input box does not take keys yet; it may still be starting. Nothing was typed: Collie's earlier probe character (${probe}) has not shown in the box yet. Send again in a moment: Collie first takes it out of the box.`;
}
/** The detail of a box that held only Collie's probe characters and did not read empty after one Backspace each. */
function residueLeft(probe: string): string {
  return `The box held only Collie's probe characters (${probe}), and Backspace did not empty it. Check the pane before you type.`;
}
/** The detail after a failed probe that left its character where Collie cannot take it out. */
/**
 * The detail of a probe whose Backspace no read confirmed, where the reads are no proof the box is
 * wrong: the pane is starting (its box redraws while the agent comes up), or no read after Backspace
 * found the box. Live check W2 of 1.24.1 (9 of 14 runs, 2026-10-26): the box read empty and idle a
 * moment later, and the old words said Backspace had not given it back.
 */
function unconfirmedClean(probe: string): string {
  return `Collie could not confirm the box was clean after its probe character (${probe}). Nothing was sent. Send again in a moment.`;
}
function probeMayRemain(probe: string): string {
  return `A probe character (${probe}) may remain in the box. Check the pane before you type.`;
}

/**
 * The receipt's detail of a refusal `write_failed`. The multiplexer's own words (tmux or zellij
 * stderr) stay in the bridge log: a receipt lives seven days and its list is returned to the phone.
 */
const WRITE_FAILED = "Collie could not type into the pane.";

/**
 * The wait for the screen after a text write the multiplexer did not confirm ({@link SendProtocol.unconfirmedWrite}):
 * the core holds a terminal's input behind a slow read for about three seconds (herdr-core 0.1.14, HC_API.md).
 */
const UNCONFIRMED_WRITE = { reads: 5, ms: 3200 } as const;

/** How many of the text's first characters a read of a pane with no frame looks for after an unconfirmed write. */
const UNCONFIRMED_HEAD = 6;

/**
 * A text write's answer: null when it went, the multiplexer's sentence when it took the text and did not
 * confirm it in time (`unconfirmed`: it may still land, MuxRefusal), and a `write_failed` refusal for any
 * other refusal (nothing of the text is in the box).
 */
function writeAck(ack: MuxAck): string | null {
  if (ack.ok) return null;
  if (ack.reason === "unconfirmed") return ack.detail;
  throw new Ended("refused", "write_failed", { detail: ack.detail });
}

/** The detail after a Submit that went out on a box holding another text than the request named. */
const HELD_OTHER = "The box held a different text than the request when Enter went out.";

/** The detail of a WalkyTalky message that stopped before its submit key and took its own text out of the box again. */
const MAIL_TAKEN_BACK = "Enter was not pressed, so the typed message was taken out of the box again. It waits in the inbox.";

/** The detail of a send that found its own text, left typed by an earlier send, in the box and pressed only the submit key. */
const FINISHED_OWN = "The box already held this text, typed by an earlier send, so only the submit key was pressed.";

/**
 * How long a text an earlier send left typed may be finished by a send of the same text
 * ({@link SendProtocol.finishesOwnText}). Past it the send reads the box as a draft again.
 */
export const LEFT_TYPED_MS = 30 * 60 * 1000;

/** A text a send typed into a pane's box and left there (`typed_not_submitted`), with the pane's generation then. */
interface LeftTyped {
  readonly generation: string;
  /** The text's lines as written, joined by a line break. */
  readonly text: string;
  readonly at: number;
}

/**
 * Whether a request's typed text may be remembered as left in the box, and finished by a later send: a
 * send, a command or a Replace someone asked for now. A release from the hold queue, a WalkyTalky
 * message (`draftHolds`), an agent view's send, a steer, a blind send and a notice's digit are not.
 */
function ownTextKind(state: RunState): boolean {
  const { request } = state;
  if (request.mode !== "send" && request.mode !== "command" && request.mode !== "replace") return false;
  return request.view === undefined && request.when === undefined && request.draftHolds !== true && state.released !== true && !state.blind && !state.noticeKey && !state.steer;
}

/** Rows one protocol read asks for. A viewport read never moves the screen. */
export const SEND_READ_LINES = 120;
/** The bottom window the probe must land in and the rows hash covers. */
export const CLUSTER_ROWS = 24;
/** The gap before the first poll of a step; each later gap doubles. */
const FIRST_GAP_MS = 80;
/**
 * The least time the probe's Backspace half gets: its first gap and one read's share of the probe's
 * bound, so it always reads once. At {@link FIRST_GAP_MS} alone the poll slept its gap and found no
 * time left to read, and the probe ended "could not confirm" (workshop, herdr-core, 2026-10-30).
 */
const PROBE_BACK_FLOOR_MS = FIRST_GAP_MS + BOUNDS.probe.ms / BOUNDS.probe.reads;
/** The gap between the two S0 reads. */
const S0_GAP_MS = 120;
/**
 * The pause before the one more S0 of a screen whose geometry is in flux (2026-10-26, omp gang three
 * 02-desync): for 50 to 100 ms after a resize Herdr shows the old frame re-wrapped to the new width,
 * until the program draws again. Measured as `gapsMs.settle`, with the S0 read that saw it.
 */
const SETTLE_MS = 150;
/**
 * The least time between the two S1 reads a command's Enter needs, on a harness whose profile declares a
 * command list (2026-10-26, omp gang three tester 05, W1): the list under the box is drawn after the
 * text, by an asynchronous lookup and the next frame, and under load omp 18.6.1 drew it after S1's first
 * read (80 ms), so Enter ran `/loop`, 4 of 4. 160 ms is S1's own second gap (twice {@link FIRST_GAP_MS}),
 * so the read that agrees sits about 240 ms after the write, where an S1 that missed its first read
 * reads next. The omp gang's receipts say how far a key's echo reaches: of 684 probes (the probe key,
 * then its Backspace, each polled from 80 ms), 529 took under 200 ms and all but one under 490 ms, which
 * is each half seen by its second read at the latest, about 240 ms after its key; one took 570 ms.
 * Measured as `gapsMs.commandSettle`.
 */
export const COMMAND_SETTLE_MS = 160;
/** The detail of a command whose S1 reads never agreed on the rows under the box before S1's bound ran out. */
const LIST_MOVING = "The rows under the box did not hold still after the command was typed, so Enter was not pressed.";
/** Emptying a box (replace, discard) borrows the S2 bound: a read after every batch, inside S2's reads and ms. */
const CLEAR_BOUND = BOUNDS.s2;
/** Keys per clear batch; a read sits between two batches. */
const CLEAR_BATCH = 256;
/** The ms one clear read may take, from the S2 bound it borrows: 500. A long draft's clear gets one per read it needs. */
const CLEAR_READ_MS = CLEAR_BOUND.ms / CLEAR_BOUND.reads;
/** Reads a clear keeps beyond one per batch: the read that sees the box empty, and one late redraw. */
const CLEAR_SPARE_READS = 2;
/** The looks a clear adds once its keys are out, for a machine too busy to redraw the box at once: 3 s. */
const CLEAR_SETTLE = { reads: 15, gapMs: 200 } as const;
/** The longest draft one request empties: 64 batches, about 33 s. A longer one is refused before any key. */
const CLEAR_MAX_CHARS = 16_384;
/** The detail of a Replace or Discard refused on a box that hides the head of a draft Collie cannot measure. */
const TALL_DRAFT = "The draft is taller than the box, so Collie cannot see how long it is. Nothing was deleted. Empty the box with the key pad, then send again.";
/** The detail of a Replace or Discard refused on a draft longer than one request empties. */
const LONG_DRAFT = "The draft is longer than Collie empties in one request. Nothing was deleted. Empty the box with the key pad, then send again.";
/** The detail of a receipt whose S1 compared only the rows a scrolled box showed with the end of the text. */
const TAIL_ONLY = "The box showed only the last rows of this long text. Collie compared those with the end of the text.";
/** Reads a clear gets on top when its profile names a `keys.clearAll`: one to see the box after the stroke, one spare. */
const CLEAR_ALL_READS = 2 + 2;
/** Unchanged reads, after a Backspace batch, before the profile's `keys.clearAll` goes: the first may be a late redraw. */
const CLEAR_ALL_AFTER = 3;
/** Texts this short take the probed path whatever the profile says. */
const SHORT_TEXT = 3;

/** The detail of a text that holds a paste chip's token: typed, the token would expand to a file pasted earlier. */
const CHIP_TOKEN = "This text holds the label of a paste chip. Typed into the box, the label would expand to a file or text pasted earlier, not to your words. Nothing was typed. Write the text without the label.";

/** What a reserved lead is, for the refusal's sentence: each is sent as a `command`, never as a plain send. */
const LEAD_ROUTES = new Map<string, string>(Object.entries({
  "/": "A slash command is sent as a command (mode command), not as a message.",
  "!": "A shell line is sent as a command (mode command), not as a message.",
  "@": "A file mention at the start is sent as a command (mode command), not as a message.",
}));

// ── Ports ────────────────────────────────────────────────────────────────────────────────────────

/** What the protocol needs of a multiplexer besides keys (which only the gate sends). */
export interface ProtocolMux {
  readGrid(paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>>;
  typeText(paneId: string, text: string): Promise<MuxAck>;
  /** A bracketed paste, where the multiplexer has one. */
  pasteText?(paneId: string, text: string): Promise<MuxAck>;
  /** One bracketed paste of the whole text, line breaks included, where the multiplexer frames it itself. */
  pasteBlock?(paneId: string, text: string): Promise<MuxAck>;
}

/** The pane a request is for, as the bridge's own snapshot names it. */
export interface SendTarget {
  readonly session: string;
  readonly paneId: string;
  /** The agent string the multiplexer reports; it picks the profile by id. */
  readonly harness: string;
  /**
   * The multiplexer's own word for the pane (`""` for a shell), set only when {@link harness} was named
   * from the program in the pane's foreground instead ({@link SendDeps.paneHarness}, #793).
   */
  readonly muxHarness?: string;
}

/** What {@link SendProtocol.expireHoldsOnStart} did on start: the ids it ended `expired`, and the ids it dropped. */
export interface HoldsOnStart {
  readonly ended: string[];
  readonly dropped: string[];
}

/**
 * What the protocol tells the counters (M56 spec 09). Every call is made after the fact and inside a
 * try: a ledger that throws or is slow never changes an outcome and never blocks a send. The cap only
 * adds the one confirm its answer asks for.
 */
export interface SendLedger {
  /** `released` marks the run of a held request (M56 spec 15): its `sent` or `effective` also counts as `held_sent`. */
  send(key: CounterKey, end: { readonly outcome: string; readonly reason?: string | undefined; readonly probed: boolean; readonly released?: boolean }): void;
  noteManual(key: CounterKey): void;
  capState(harness: string, version: string): CapState;
  inbox(entry: InboxEntry): void;
  example(entry: ExampleEntry): void;
  /** A settled send a prompt edge confirmed (M56 spec 11). Optional, so an older ledger still fits. */
  confirmEffective?(key: CounterKey, from: "sent" | "unknown"): void;
  /** An `unknown` send the person marked arrived (M102 spec 01). Optional, so an older ledger still fits. */
  arrived?(key: CounterKey): void;
}

/** A receipt a prompt edge may still close (M56 spec 11): open from the submit key until the window ends. */
interface OpenSend extends OpenReceipt {
  /** Set at the submit key, or at settle when a witness after Enter saw the send queue (S2, late). */
  queued?: boolean;
  readonly key: CounterKey;
  /** Settled already, as `sent` or `unknown`: a match writes the record again. */
  settled: boolean;
  /** Matched while the request still ran: its `sent` settles as `effective`. */
  effective: boolean;
}

/** The most open receipts one protocol keeps. The oldest go first. */
const OPEN_SENDS_MAX = 64;

/** A profile match at the version of the program read: `binary` is the file the version command ran, set when the pane's program was read; absent when the PATH binary was found by name. */
export type PaneProfileMatch = ProfileMatch & { readonly binary?: string };

/**
 * The status a send's `muxStatus` reports for the pane's agent (ADR 0199 point 3). An agent that stopped
 * on an error (`blocked` with `blockedBy: "error"`, herdr-core) waits on nothing, so it is no report:
 * Collie's own reading decides that send, and the manual Send keeps its two taps.
 */
export function muxSendStatus(agent: { readonly status: AgentStatus; readonly blockedBy?: BlockedBy | undefined } | undefined): AgentStatus | undefined {
  if (agent === undefined || isErrorBlocked(agent)) return undefined;
  return agent.status;
}

export interface SendDeps {
  readonly mux: ProtocolMux;
  readonly gate: KeyGate;
  readonly store: RequestStore;
  readonly locks: SessionLocks;
  readonly ring: RowRing;
  /**
   * The harness's profile at its binary's version, or null when the harness has no profile. With
   * `paneId`, the version is the one the pane's own program reports when the multiplexer shows it
   * (bridge/pane-binary.ts), and `binary` names the file that was read (for a bare argv[0] that is the process's own executable, which may be the same file the PATH holds); else the PATH binary's, with no `binary`.
   */
  readonly profile: (harness: string, paneId?: string) => Promise<PaneProfileMatch | null>;
  /**
   * The harness that is starting in this pane, or null (the launch window, `bridge/launch-window.ts`).
   * `named` is the agent the multiplexer names, for a pane with a profile of its own, and null for a
   * pane with none. A pane that has one takes no key until that harness's input box is on screen
   * ({@link SendProtocol}, the launch window). A throw reads as null. Absent: no pane is starting.
   */
  readonly starting?: ((paneId: string, named: string | null) => Promise<string | null> | string | null) | undefined;
  /**
   * The harness the program in the pane's foreground runs, or null (bridge/pane-binary.ts
   * `paneHarnessOf`: an exact match of the profiles' binary table, a proven pid, one harness only). Asked
   * only for a pane the multiplexer names no agent on (#793): a shell pane where a person started pi by
   * hand gets pi's profile instead of the blind road. A throw reads as null. Absent: no pane is named so.
   */
  readonly paneHarness?: ((paneId: string) => Promise<string | null> | string | null) | undefined;
  /**
   * What stands in the pane's foreground, for the blind road's menu sign (M102 spec 12, pane-binary.ts
   * `paneForegroundOf`): `shell` reads no sign, `program` and `unknown` the anchored one. A throw, or
   * absent (a multiplexer with no foreground read), reads as `unknown`. `fresh` asks for a read of the pane
   * now, never a kept or shared answer: the dead agent's shell send reads once more right before Enter.
   */
  readonly paneForeground?: ((paneId: string, ask?: ForegroundAsk) => Promise<PaneForeground> | PaneForeground) | undefined;
  /**
   * Whether {@link paneForeground} reads the pane live (Herdr's `pane.process_info`): true only for a
   * multiplexer whose registry entry opts in with `foregroundLive: true` (mux/registry.ts). A read that answers from a snapshot (the
   * Herdr core, up to 3 s behind a process that just took the pane, and only the group's leader) is no
   * proof for a blind Enter. Absent or false: a shell foreground never lifts the blind road's refusal.
   */
  readonly foregroundLive?: boolean | undefined;
  /** The box of `harness` took a key on the pane while it was starting: its window ends. Never throws into a send. */
  readonly framed?: ((paneId: string, harness: string) => void) | undefined;
  /**
   * The box of `harness` is on screen but its probe never showed, on a pane where it is starting: the
   * window stays open (it opens again inside its bound if a box read ended it), and the pane counts one
   * more probe character that may still show. Answers whether the pane is starting; 0 or a throw: not.
   * `typedAt` is when the run typed that character: it blocks the pane for its own life from there.
   */
  readonly deaf?: ((paneId: string, harness: string, typedAt?: number) => number) | undefined;
  /**
   * How many probe characters a send typed into the pane's box that never showed and were never taken
   * out ({@link deaf} counts them), while its harness is starting, typed less than `PENDING_PROBE_MS`
   * (30 s, launch-window.ts) ago; 0 when none, or the window ended. While any is pending a send types
   * no probe (the header). A throw reads as 0. Absent: none.
   */
  readonly pending?: ((paneId: string) => number) | undefined;
  /** The pane's generation now, or null when the pane is gone. */
  readonly generation: (paneId: string) => string | null;
  /** The counters, the cap and the lab's folders. Absent in a test that does not need them. */
  readonly ledger?: SendLedger | undefined;
  /**
   * The bridge's ring of blanked shape captures (bridge/report-shape.ts, ADR 0123 amendment 2026-11-25):
   * a send that ends `refused`, `typed_not_submitted` or `unknown` leaves the shape of its last read
   * there, for the report of that send. Never a raw row. Absent: no capture is kept.
   */
  readonly silhouettes?: SilhouetteRing | undefined;
  /** The session's ask book (M56 spec 08): a dialog a read lifts is named by its single-use id. */
  readonly asks?: AskBook;
  /**
   * The hold queue (M56 spec 15), shared by the bridge's sessions. With it, a send the harness cannot
   * take during its turn is held and sent once the pane reads free; without it, that send is refused
   * `turn_running`.
   */
  readonly holds?: HoldStore;
  /**
   * A blind send went out (M61, ADR 0107): on a pane with no profile, the text was typed and Enter
   * went through the gate, and the receipt says `sent`. Called once, after the receipt is settled and
   * inside a try, never for a refusal, a replay or a send that did not submit. What the caller keeps
   * of it is the caller's business: the bridge keeps the line only for a shell pane (bridge/sent.ts).
   */
  readonly blindSent?: (sent: { readonly session: string; readonly paneId: string; readonly text: string }) => void;
  /**
   * The caller's last word before a held request goes out (M62 spec 02): false ends it
   * `refused(pane_gone)` with nothing typed. The bridge asks walky talky, which checks that the pane
   * still holds the instance the message was meant for. Absent: every release goes ahead.
   */
  readonly releaseCheck?: (requestId: string, session: string, paneId: string) => boolean;
  /**
   * A request proved the box a pane's screen shows does not take keys, and a second S0 read showed the
   * same rows (2026-10-25): `frame` names the box's rows ({@link frameImageKey}). The bridge's Surface marks the
   * reads that show the same rows `staleFrame` until one differs. Called inside a try.
   */
  readonly staleFrame?: (paneId: string, frame: string) => void;
  /**
   * A request's probe proved the text a pane's box shows the harness's own suggestion (issue 854), on a
   * styled read: its words and the one colour they wear. The bridge's Surface reads a box that shows the
   * same words in the same colour as empty until it shows anything else. Called inside a try.
   */
  readonly suggestion?: (paneId: string, ghost: { readonly text: string; readonly ink: string }) => void;
  /**
   * Whether prompt edges reach the bridge from this pane's agent (M102 spec 13): its live hook source
   * sent a prompt or a start edge (`EdgeRouter.promptEdgesOf`). The profile says which harness CAN send
   * one; this says that this pane's hooks DO. Absent, or false: an `unknown` carries no wait, and the
   * person may send again at once (ADR 0197: a harness whose prompt hook is opt in, never installed).
   */
  readonly promptEdges?: (paneId: string) => boolean;
  /**
   * The status the multiplexer reports for the pane's agent now, or undefined for none. `blocked`
   * refuses a send Collie cannot prove on the screen before any key (ADR 0199 point 3): the manual
   * Send and a Submit or Discard confirmed on the rows hash. A throw reads as no report. Absent: none.
   * Build it with {@link muxSendStatus}, so an error stop is no report.
   */
  readonly muxStatus?: ((paneId: string) => AgentStatus | undefined) | undefined;
  /** Whether an upload path still names a file the harness can attach (`wholePaste`). Absent: a regular file on this disk. */
  readonly imageFile?: (path: string) => boolean;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * The data road (M99 spec 03, `bridge/surface/path.ts`): a part inside the agent program takes a
   * plain send over the inside wire. Absent, or `enabled()` false (the kill switch): every send takes
   * the screen road exactly as before.
   */
  readonly data?: DataRoad;
  /**
   * Test seam (M102 spec 15): the Surface each read folds goes through this before any step reads it,
   * so the invariant suites can put ANY Surface on a screen the readers would read otherwise. The bridge
   * never sets it. Absent: the folded Surface as it is.
   */
  readonly surfaceSeam?: ((read: Surface, paneId: string) => Surface) | undefined;
}

/** What the Send Protocol needs for the data road. */
export interface DataRoad {
  /** The kill switch, read per send. */
  enabled(): boolean;
  readonly door: DataDoor;
  readonly limits?: DataLimits;
}

/** A request as the route checked it. */
export interface SendRequest {
  readonly id: string;
  readonly text: string;
  readonly mode: SendMode;
  readonly rowsHash?: string;
  /** The Surface revision the phone showed when the person tapped, or 0. */
  readonly revision?: number;
  /** The person's answer to the cap's extra confirm (M56 spec 09). */
  readonly capAck?: boolean;
  /**
   * A walky talky delivery (M62 spec 02): a draft in the box holds this send instead of refusing it.
   * Nothing is typed over the draft: the hold goes once the box reads empty and the pane idle. Every
   * other caller leaves it out and keeps the refusal and its offers.
   */
  readonly draftHolds?: boolean;
  /** With {@link draftHolds}: when the hold ends, epoch ms. It replaces the hold store's own clock. */
  readonly holdUntil?: number;
  /** With {@link draftHolds}: the id of the WalkyTalky message this send types. Its hold row carries it, so the phone knows the row is a message's. */
  readonly walky?: string;
  /** `steer` (M69): into the running turn with the profile's steer key, see the header. Absent: as before. */
  readonly when?: SendWhen;
  /**
   * The request is a person's send from the phone: the bridge's `POST /api/send` route, or the reply
   * route with a request id the phone minted. Only such a request may steer. Every other caller
   * (walky talky, hooks, the CLI) leaves it out.
   */
  readonly fromPhone?: boolean;
  /**
   * The person's commit tap on a screen Collie could not read (M102 spec 01): set only by the phone's
   * commit tap. The protocol honours it only with {@link fromPhone} and a passed manual gate, and then
   * the receipt says `word: "override"`. An override is never held by Collie; where the harness queues in a turn it goes in as the manual commit does.
   */
  readonly override?: boolean;
  /**
   * A Send on a queued message a Stop gave back to the box (ADR 0122): set by `POST /api/send` alone,
   * for `resendOf` of a returned card, never read off a body. The submit then needs the S0 read, taken
   * under the pane lock right before the key, to show an idle turn as well as the exact text in the box.
   */
  readonly returnedCard?: boolean;
  /**
   * A send from an agent view (bridge/agent-view/service.ts `prepareSend`): set by `POST /api/send` alone,
   * never read off a body. `check` runs under the pane lock right before the first key and names why the
   * send may not go (the screen, the switch or the trick moved), or null. `head` is true when the text
   * carries the view's head: such a send is never held, never steers, and is refused while a turn runs,
   * while a dialog shows and at an answer box. Typed text sent plain (`head` false) answers a question
   * as the person's own words and is never held either.
   */
  readonly view?: { readonly head: boolean; readonly check: () => string | null };
  /**
   * The text is for a sign-in field (`idle.frame.secret`): the phone saw one and says so. The record
   * keeps no line of it, and it takes the screen road only. A send that meets such a field without it
   * loses its line at S0.
   */
  readonly secret?: boolean;
}

export { BAD_HEAD, VIEW_NO_PROFILE };
/** Why a send from a view is refused while held sends wait on the pane: a view send never queues. */
export const VIEW_BEHIND_HELD = "Sends are waiting on this session; a send from a view does not queue behind them.";
/** Why a send from a view is refused while the turn runs. */
export const VIEW_IN_TURN = "The agent is working; a send from a view goes only to a free session.";
/** Why a send from a view is refused while a dialog or an answer box shows. */
export const VIEW_AT_QUESTION = "A question or a dialog is open in this session; answer it first.";
/** Why a send from a view is refused while the person's draft is in the box: no key touches it. */
export const VIEW_AT_DRAFT = "Your draft is in this session's box; send it or clear it first.";

// ── The lock and the ring ────────────────────────────────────────────────────────────────────────

/**
 * One lock per pane, held by one request until it settles or its bound passes. With `shared` (M102 spec
 * 16, pane-lock.ts) every take also takes the pane's file lock that every bridge on the machine shares,
 * for the same span: the in-memory check stays the first, cheap gate.
 */
export class SessionLocks {
  private readonly held = new Map<string, { owner: string; until: number }>();

  constructor(private readonly shared?: SharedPaneLock) {}

  /** Take the lock, or false when another request holds it inside its bound (here, or on another bridge). A lock past its bound is free. */
  acquire(key: string, owner: string, until: number, now: number): boolean {
    const current = this.held.get(key);
    if (current !== undefined && current.owner !== owner && current.until >= now) return false;
    if (this.shared !== undefined && !this.shared.take(paneOfLockKey(key), owner, until)) return false;
    if (current !== undefined && current.owner !== owner) this.shared?.release(paneOfLockKey(key), current.owner);
    this.held.set(key, { owner, until });
    return true;
  }

  /** Whether any request holds the lock inside its bound. */
  busy(key: string, now: number): boolean {
    const current = this.held.get(key);
    return current !== undefined && current.until >= now;
  }

  /** Whether `owner` still holds the lock inside its bound. */
  owns(key: string, owner: string, now: number): boolean {
    const current = this.held.get(key);
    return current !== undefined && current.owner === owner && current.until >= now;
  }

  release(key: string, owner: string): void {
    if (this.held.get(key)?.owner !== owner) return;
    this.held.delete(key);
    this.shared?.release(paneOfLockKey(key), owner);
  }
}

/** What {@link SessionLocks} needs of the machine-wide pane lock (pane-lock.ts `PaneLockFiles`). */
export type SharedPaneLock = Pick<PaneLockFiles, "take" | "release">;

/** The pane id of a lock key (`<session> NUL <pane>`): the shared lock is keyed by the pane, not by a bridge's session name. */
function paneOfLockKey(key: string): string {
  return key.slice(key.lastIndexOf("\u0000") + 1);
}

/** One read's rows, kept in memory only: they can hold secrets. */
export interface RingEntry {
  readonly requestId: string;
  readonly step: string;
  readonly at: number;
  readonly rows: readonly string[];
}

/** The short memory ring of rows the protocol read. Never written to disk, never on the wire. */
export class RowRing {
  private readonly entries: RingEntry[] = [];
  constructor(private readonly capacity = 32) {}

  push(entry: RingEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
  }

  of(requestId: string): RingEntry[] {
    return this.entries.filter((entry) => entry.requestId === requestId);
  }

  get size(): number {
    return this.entries.length;
  }
}

// ── One read ─────────────────────────────────────────────────────────────────────────────────────

/** One screen read as the protocol sees it. */
interface Snap {
  readonly revision: number;
  /** The gate's revision for the pane, taken with this read. */
  readonly gateRevision: number;
  readonly rows: readonly FrameRow[];
  /** Row texts, trailing blanks cut. */
  readonly texts: readonly string[];
  /** Row texts with faint (SGR 2) runs dropped, trailing blanks cut: a placeholder is faint. A running
   *  row's spinner glyph and bracketed digits are fixed marks ({@link steadyRow}), so its ticking
   *  timer moves no compare. */
  readonly plain: readonly string[];
  /** {@link plain} as read, nothing masked: what the lab's example keeps. */
  readonly plainRaw: readonly string[];
  readonly frame: Frame | null;
  /** The profile's `idle.volatile.above.ticks`: the rows above the box are read through {@link tickMarked}. */
  readonly ticks: boolean;
  /** The profile's `idle.volatile.above.snow`: the rows above the box are read through {@link snowless}. */
  readonly snow: boolean;
  readonly surface: Surface;
  readonly cueStrength: "none" | "weak" | "strong";
  /** The cues of the framed read behind {@link cueStrength}, for a refusal's example. */
  readonly cues: readonly Cue[];
  /** The generic cues of the bottom cluster read as if no frame were found: a popup under the box
   *  that walks like a status row escapes the framed read, never this one. Compared with S0's. */
  readonly bareCues: "none" | "weak" | "strong";
  /** The generic cues of the rows under the frame's bottom edge, read as if no frame were found: a
   *  pointer list that takes the place of status rows there. "none" with no frame. */
  readonly belowCues: "none" | "weak" | "strong";
  /** The framed cue read found cues, and every one stands under the frame's bottom edge. */
  readonly cuesUnderBox: boolean;
  /** The notice the profile names over the frame ({@link noticeOver}), left out of every cue read; null with none. */
  readonly notice: AboveNotice | null;
  /** The rows under the frame that count, the profile's hint rows left out ({@link readBelow}); 0 with no frame. */
  readonly below: number;
  /** The rows under the frame behind {@link below}: the hint rows and the rows that count ({@link readBelow}). */
  readonly belowRows: BelowRows;
  /** The profile's `idle.volatile.below.losesText`: a later row that only lost words of this read's hint row is no new row ({@link belowCount}). */
  readonly belowLosesText: boolean;
  /** The profile's `idle.volatile.below.losesRows`: the last rows under the box may go to a box that grew by as many ({@link belowCount}). */
  readonly belowLosesRows: boolean;
  /** The chrome rows of the accepted named footer run ({@link chromeRows}): no count, no settle key and no rows hash reads them. Empty with no frame. */
  readonly chrome: ReadonlySet<number>;
  /** The name of the other screen whose own row stands under the frame ({@link otherScreenOf}); null with no frame. */
  readonly otherScreen: string | null;
  /** The typeahead popup the box's text opened ({@link popupAt}), its rows left out of every count and cue read; null with none. */
  readonly popup: PopupRead | null;
  /** The profile's command list at the frame and the command its pointer rests on ({@link commandListAt}); null with none. */
  readonly commandList: CommandListRead | null;
  /** The same list read whatever the box's text is ({@link commandListAnyText}): what a pointer under a path-like text rests on. */
  readonly listAnyText: CommandListRead | null;
  /** That list when it is the typeahead of the command the box holds ({@link ownCommandList}); null otherwise. */
  readonly ownList: CommandListRead | null;
  /** A short hash of the whole read. */
  readonly hash: string;
  /** A short hash of the bottom window, the rows a person checks before a two-tap send. */
  readonly rowsHash: string;
  /**
   * The rows compare of the person's override (M102 spec 12): the bottom window's checked rows with
   * digits and spinner glyphs as fixed marks ({@link looseRow}), and over a found box only from its top
   * edge down. Never on the wire: the bridge keeps which {@link rowsHash} it handed out for which of these.
   */
  readonly looseHash: string;
  /**
   * The rows compare of the manual Send's two taps (ADR 0199): the bottom window's checked rows with each
   * clock run outside the box as one fixed mark ({@link clockMarked}). Never on the wire: the bridge keeps
   * which {@link rowsHash} it handed out for which of these.
   */
  readonly clockHash: string;
}

function plainOf(row: FrameRow): string {
  let out = "";
  for (const run of row.segments) if (run.dim !== true) out += run.text;
  return out.trimEnd();
}

/** Without the ruled footer or the profile's named footer rows. */
function withoutNamedRows(rows: readonly FrameRow[], frame: Frame | null): readonly FrameRow[] {
  if (frame?.ruled === true) return rows.slice(0, frame.bottom + 1);
  if (frame === null || frame.volatile.named.length === 0) return rows;
  const named = new Set(frame.volatile.named.map((hit) => hit.row));
  return rows.map((row, i) => (named.has(i) ? { segments: [] } : row));
}

/**
 * A read's grid size: how many rows it has and how wide its widest row is, blanks kept. Two reads of one
 * pane geometry share it; a resize between them (or the old frame re-wrapped to the new width, as
 * Herdr shows it for a moment) gives two sizes. The text inside the rows plays no part.
 */
function gridSizeOf(snap: Snap): string {
  let width = 0;
  for (const row of snap.rows) width = Math.max(width, rowText(row).length);
  return `${String(snap.rows.length)}x${String(width)}`;
}

/**
 * Whether two reads that do not agree show the pane's geometry in flux rather than a box that changed:
 * their grid sizes differ ({@link gridSizeOf}), or one has a frame and the other reads as nothing at all, no
 * frame, no cue, no dialog (`no-match`, or `torn`: cut inside the box). Herdr's `visible` read keeps
 * the pane's own row count, so the old frame re-wrapped to a narrower width can share the new size;
 * it then has no frame. A dialog that opened is not this: it reads as a dialog.
 */
function inFlux(first: Snap, second: Snap): boolean {
  if (gridSizeOf(first) !== gridSizeOf(second)) return true;
  if ((first.frame === null) === (second.frame === null)) return false;
  const reason = (first.frame === null ? first : second).surface.reason;
  return reason === "no-match" || reason === "torn";
}

/** The index past the last non-blank row. */
function contentEnd(texts: readonly string[]): number {
  let end = texts.length;
  while (end > 0 && texts[end - 1]!.trim().length === 0) end--;
  return end;
}

/** Spinner glyphs a status row turns through: braille cells and the star and arc sets. */
const SPINNER_GLYPHS = /[\u2800-\u28ff✢✳✶✻✽✺✹✷✸◐◓◑◒◴◵◶◷◰◱◲◳]/gu;

/** A row as the override's rows compare reads it: a spinner that turned, a counter or a clock that ticked reads the same. */
export function looseRow(row: string): string {
  return row.replace(SPINNER_GLYPHS, "*").replace(/\d+/gu, "0");
}

/**
 * A clock's run on a row: a time with its unit (`42s`, `21m`, `1.5h`, `250ms`) or a time of day
 * (`12:03`, `12:03:04`), with the blanks around it. A bare number is no clock: "Delete 3 files?" keeps
 * its digit.
 */
const CLOCK_RUN = /\s*(?<![\p{L}\p{N}.:])(?:\d{1,2}(?::\d{2}){1,2}|\d+(?:\.\d+)?(?:ms|[smhd]))(?![\p{L}\p{N}])\s*/gu;

/**
 * A row as the clock compare reads it (ADR 0199): each clock run is one fixed mark, and the blanks
 * around it go with it, so a right-aligned `9s  │` and `10s │` read the same. Every other character
 * counts, digits that are no clock included.
 */
export function clockMarked(row: string): string {
  return row.replace(CLOCK_RUN, " # ").replace(/ +/gu, " ").trim();
}

/**
 * A read's rows as the clock compare reads them: the rows outside the found box clock-marked, the
 * box's own rows (its edges included) as read. A draft that changed is a change, a time in it or not.
 */
function clockRows(rows: readonly string[], box: { readonly top: number; readonly bottom: number } | null, first = 0): readonly string[] {
  return rows.map((row, i) => (box !== null && first + i >= box.top && first + i <= box.bottom ? row : clockMarked(row)));
}

/** The most rows hashes the bridge remembers it handed out, with their loose form. */
const ISSUED_MAX = 512;

/** A run of rows: `first` included, `end` not. */
interface RowWindow {
  readonly first: number;
  readonly end: number;
}

function bottomWindow(texts: readonly string[]): RowWindow {
  const end = contentEnd(texts);
  return { first: Math.max(0, end - CLUSTER_ROWS), end };
}

/** A spinner glyph at the start of a running row: one or two characters with no letter and no digit. */
const SPINNER_LEAD = /^(\s*)[^\p{L}\p{N}\s]{1,2}(?=\s)/u;
/**
 * A spinner row by its words: a glyph, a verb that ends in an ellipsis, and at most one bracket group
 * after it, to the end of the row. In the first second of a turn the row has no bracket group yet
 * ("✶ Wibbling…"), then gains its timer ("* Wibbling… (4s · ↓ 304 tokens)"). The turn label does
 * not read this pattern (the running sign needs the timer); only the compares do.
 */
const SPINNER_VERB_ROW = /^(\s*)[^\p{L}\p{N}\s]{1,2}(\s+\p{L}[^()]*?(?:…|\.\.\.))\s*(?:\([^()]*\))?\s*$/u;
/** A bracketed run on a running row: where its timer and its token count stand. */
const BRACKET = /\([^()]*\)/gu;

/**
 * A row's plain text as the compares of a pane with no frame see it. A spinner row (SPINNER_VERB_ROW)
 * reads as its verb behind a fixed glyph mark, its bracket group dropped, so the row before and after
 * its timer shows compare equal. On another row that shows a running sign (an interrupt hint, a
 * spinner with text after its bracket), the spinner glyph at its start and the digits inside its
 * brackets read as fixed marks, so a timer and a token count that ticked between two reads
 * are not a moved screen, a probe that changed two rows, or a row that gained text. A row that the
 * profile names as a running row (`signs`) shows its braille spinner glyph and its digits as fixed marks. Every other
 * character of the row still counts: a row such as "2. No, tell Claude... (3m)" that changes its
 * words, or stops being a running row, still changes every compare.
 */
export function steadyRow(row: string, signs: readonly RegExp[] = []): string {
  // A row the profile names as a running row (idle.runningRows) shows its spinner glyph as a fixed mark.
  if (signs.some((sign) => sign.test(row.trimEnd()))) return tickMarked(row);
  // A spinner row with or without its bracket group reads as the glyph mark and the verb alone.
  const verb = SPINNER_VERB_ROW.exec(row);
  if (verb !== null) return `${verb[1] ?? ""}*${verb[2] ?? ""}`;
  if (!isRunningRow(row)) return row;
  return row.replace(SPINNER_LEAD, "$1*").replace(BRACKET, (run) => run.replace(/\d+/gu, "0"));
}

/**
 * A row with its braille glyphs and its digit runs read as fixed marks: a spinner that turned, a
 * counter or a clock that ticked reads the same. Every other character still counts.
 */
function tickMarked(row: string): string {
  return row.replace(/[\u2800-\u28ff]/gu, "*").replace(/\d+/gu, "0");
}

/** A row above the box as the transcript compares read it: the snow off, then its ticks as fixed marks, each only where the profile says so. */
function aboveRow(row: string, reading: Pick<Snap, "ticks" | "snow">): string {
  const still = reading.snow ? snowless(row) : row;
  return reading.ticks ? tickMarked(still) : still;
}

function mark(snap: Snap | null): ReadMark | null {
  return snap === null ? null : { revision: snap.revision, hash: snap.hash };
}

/** What a frame says about the box: its text, or "" when it shows the placeholder. */
function boxText(frame: Frame): string {
  return frame.placeholder ? "" : frame.interior.text;
}

const CUE_RANK = { none: 0, weak: 1, strong: 2 } as const;

/**
 * Whether a modal cue grew since `before`: the framed read's or the bare cluster's. On a free S0 there
 * was none, so any cue counts; on a manual send the person confirmed a screen that already showed one
 * (an unreadable overlay, a weak cue), and only a stronger one is news.
 */
function cueAppeared(before: Snap, after: Snap): boolean {
  return CUE_RANK[after.cueStrength] > CUE_RANK[before.cueStrength] || CUE_RANK[after.bareCues] > CUE_RANK[before.bareCues];
}

/**
 * The cue check of a send into a running turn: the cue read with the frame found, and the frameless
 * cue read of the rows UNDER the frame, may not grow. The frameless read of the rows above is left
 * out, because a turn draws what it reads as a cue there: Claude Code's queued row (a pointer row
 * with the text, over a "ctrl+enter to send now" hint) and a numbered list streamed above the box.
 * Nothing of a turn draws under the box, so a pointer list that takes the place of status rows there
 * still counts. A real dialog over the box takes the box away or makes the Surface claim a modal.
 */
function framedCueGrew(before: Snap, after: Snap): boolean {
  return CUE_RANK[after.cueStrength] > CUE_RANK[before.cueStrength] || CUE_RANK[after.belowCues] > CUE_RANK[before.belowCues];
}

/**
 * The cue check of a `command`, in a turn or not. Its popup fills the rows under the box and reads as a
 * pointer list there (the generic cues of the rows under the frame and of the bare cluster), while the
 * Surface claims no modal and the cue read with the frame stays put (lab fixtures
 * claude--autocomplete-slash-short, claude-lab--working-popup-open--w82). A verified attached list
 * above the box accounts for the Surface's unreadable modal alone. A different screen or a cue
 * that grew inside the frame still stops the command.
 */
function commandCueGrew(before: Snap, after: Snap, ownAttachedList: boolean): boolean {
  if (commandPopup(after)) return false;
  const modal = modalAtBox(after) && !(ownAttachedList && after.surface.modal === "unreadable" && after.otherScreen === null);
  return modal || CUE_RANK[after.cueStrength] > CUE_RANK[before.cueStrength];
}

/**
 * Whether a read shows a screen drawn where the box stands, on a harness that draws its dialogs there
 * (`idle.dialogsInBox`): the frame walk still finds two rules, but a strong cue reads between them, so
 * the Surface reads no box. pi 0.87.1 and 1.3.0 open the `/model` selector so (lab, 2026-10-17), and the
 * selector's own rows hold the word `model`, so the box's text alone cannot tell that the command went.
 */
function screenInBox(snap: Snap, state: RunState): boolean {
  return snap.frame !== null && state.match?.profile.idle.dialogsInBox === true && snap.cueStrength === "strong";
}

/**
 * The command's own popup as the framed read sees it: a weak cue, all of it under the box, and a Surface
 * that claims only `unknown`, never an ask or an unreadable dialog. Claude Code's full slash list, open
 * while the box holds `/`, reads so (claude-lab--popup-slash-all--w82, review of spec 15, L1).
 */
function commandPopup(snap: Snap): boolean {
  return snap.frame !== null && snap.surface.modal === "unknown" && snap.cueStrength === "weak" && snap.cuesUnderBox;
}

/**
 * How long after S2 the late witness reads. Claude Code 2.1.301 empties the box one redraw before it
 * draws the queued row (lab, 2026-10-16: the row stood there 0.6 s after the receipt).
 */
const LATE_WITNESS_MS = 300;

/** How many rows from a queued hint are read for the queued texts. */
const QUEUED_SCAN_ROWS = 24;

/**
 * When the reads after a steer key go, in ms after it (M69). The lab (2026-10-23) saw no witness at
 * 0.1 s on pi (the row not drawn yet) and on OMP (the box still full), and Codex's header gone by 2 s,
 * the line by then in the transcript.
 */
const STEER_READS_MS = [400, 1200, 2000] as const;

/**
 * How many rows above the box hold the text as a transcript row the pattern takes: a row whose group
 * `text`, with the rows it wrapped onto, is the whole text (white space aside).
 */
function transcriptRows(snap: Snap, source: string, text: string): number {
  if (snap.frame === null) return 0;
  const start = new RegExp(source, "u");
  const want = wsFree(text);
  const above = snap.texts.slice(0, snap.frame.top);
  let count = 0;
  for (let at = 0; at < above.length; at++) {
    const head = start.exec(above[at]!);
    if (head === null) continue;
    let got = wsFree(head.groups?.["text"] ?? "");
    for (let next = at + 1; got.length < want.length && want.startsWith(got) && next < above.length && next - at <= QUEUED_SCAN_ROWS; next++) got += wsFree(above[next]!);
    if (got === want) count++;
  }
  return count;
}

/** How many rows above the box a marker pattern takes. */
function markerRows(snap: Snap, source: string): number {
  if (snap.frame === null) return 0;
  const marker = new RegExp(source, "u");
  return snap.texts.slice(0, snap.frame.top).filter((row) => marker.test(row)).length;
}

/**
 * Whether one steer witness ({@link SteerWitness}) holds on a read after the steer key, against the
 * read the key was bound to: a block with the text that was not there before; or, only once the box
 * let the text go (`letGo`: the read found a box that reads empty or holds other text), a transcript
 * row with the text more than before while no queued row holds the text, or more marker rows than
 * before. A transcript row alone is not enough: a short text ("ok") is also a line the agent may write,
 * and a marker alone does not say which text the harness took. With the text still in the box, neither counts.
 */
function steerWitnessed(before: Snap, after: Snap, witness: SteerWitness, text: string, queuedNow: boolean, letGo: boolean): boolean {
  if (witness.hint !== undefined) {
    const plain: QueuedRow = { pattern: witness.pattern, hint: witness.hint, hintGap: witness.hintGap ?? 0 };
    const withBetween: QueuedRow = witness.between === undefined ? plain : { ...plain, between: witness.between };
    const base: QueuedRow = witness.header === undefined ? withBetween : { ...withBetween, header: witness.header };
    const block: QueuedRow = witness.hintAbove === true ? { ...base, hintAbove: true } : base;
    return showsQueued(after, block, text) && !showsQueued(before, block, text);
  }
  if (!letGo) return false;
  if (witness.transcript === true) return !queuedNow && transcriptRows(after, witness.pattern, text) > transcriptRows(before, witness.pattern, text);
  return markerRows(after, witness.pattern) > markerRows(before, witness.pattern);
}

/**
 * Whether a read shows a text as a message the harness queued, by the profile's own drawing of one
 * (`keys.queuedRow`): a hint row above the box, and by it, past at most `hintGap` blank rows, the
 * queued texts — over the hint, or under it when the profile sets `hintAbove` (Muse draws its
 * `Queued input` header over the texts; lab, Muse Code 1.4.10, 2026-10-18). Each text starts on a
 * row the pattern matches, its wrapped rows indented under it. One of them, joined and
 * whitespace-free, must equal the text. A row of the profile's `between` pattern starts an entry of
 * another kind in the same block (pi's `Follow-up:` rows between its `Steering:` rows and the hint):
 * it and its wrapped rows are passed over. With a `header` (the hint under the texts), the block
 * counts only when the row over its first text is that header: OMP draws `After yield · N` over a
 * queue and `Steering · N` over a waiting steer, both with the same rows and hint. With both, a
 * `between` row is the header of another block stacked over the same hint (OMP draws `Steering · 1`,
 * its text, then `After yield · 1`, its text, then one `└ Alt+↑ to edit`): a text under it is that
 * block's, and the scan goes on upward to the next header. Rows inside the box are never read.
 */
function showsQueued(snap: Snap, queuedRow: QueuedRow | undefined, text: string): boolean {
  if (queuedRow === undefined || snap.frame === null || wsFree(text).length === 0) return false;
  const start = new RegExp(queuedRow.pattern, "u");
  const hint = new RegExp(queuedRow.hint, "u");
  const between = queuedRow.between === undefined ? null : new RegExp(queuedRow.between, "u");
  const header = queuedRow.header === undefined ? null : new RegExp(queuedRow.header, "u");
  const want = wsFree(text);
  const above = snap.texts.slice(0, snap.frame.top);
  for (let at = above.length - 1; at >= 0; at--) {
    if (!hint.test(above[at]!)) continue;
    if (queuedRow.hintAbove === true) {
      let i = at + 1;
      for (let gap = 0; i < above.length && gap < queuedRow.hintGap && above[i]!.trim().length === 0; gap++) i++;
      // Downward through the queued texts: an indented row belongs to the text over it.
      let parts: string[] | null = null;
      // Inside an entry of another kind (`between`): its wrapped rows are passed over.
      let other = false;
      for (const ceil = Math.min(above.length, i + QUEUED_SCAN_ROWS); i < ceil; i++) {
        const row = above[i]!;
        const head = start.exec(row);
        if (head !== null) {
          if (parts !== null && wsFree(parts.join("")) === want) return true;
          parts = [head.groups?.["text"] ?? ""];
          other = false;
          continue;
        }
        if (between?.test(row) === true) {
          if (parts !== null && wsFree(parts.join("")) === want) return true;
          parts = null;
          other = true;
          continue;
        }
        if (other && /^\s+\S/u.test(row)) continue;
        if (parts === null || !/^\s+\S/u.test(row)) break;
        parts.push(row.trim());
      }
      if (parts !== null && wsFree(parts.join("")) === want) return true;
      continue;
    }
    let i = at - 1;
    for (let gap = 0; i >= 0 && gap < queuedRow.hintGap && above[i]!.trim().length === 0; gap++) i--;
    // Upward through the queued texts: an indented row waits for the row that starts its text.
    let wrapped: string[] = [];
    // With a header: the text was found in the block, which counts once its header shows over it.
    let found = false;
    for (const floor = Math.max(0, i - QUEUED_SCAN_ROWS); i >= floor; i--) {
      const row = above[i]!;
      const head = start.exec(row);
      if (head !== null) {
        if (wsFree([head.groups?.["text"] ?? "", ...wrapped].join("")) === want) {
          if (header === null) return true;
          found = true;
        }
        wrapped = [];
        continue;
      }
      if (between?.test(row) === true) {
        // Another entry, with the rows it wrapped onto: passed over. Under a header it is the header of
        // another block over the same hint (OMP's `After yield · N` under its `Steering · N` block): the
        // texts found so far were that block's.
        wrapped = [];
        found = false;
        continue;
      }
      // The block's header ends it, before the indented-row rule could take it for a wrapped row.
      if (header?.test(row) === true) {
        if (found) return true;
        break;
      }
      if (!/^\s+\S/u.test(row)) break;
      wrapped = [row.trim(), ...wrapped];
    }
  }
  return false;
}

/**
 * The S1 rule of a message into a framed box (2026-10-17 decision, after two live sends near the end of
 * a turn were left typed): once the text is typed, only the box and what is under it decide. Enter may
 * go out when the frame is still there, its interior holds exactly the typed text, the rows under it
 * keep their count and read no stronger cue than at S0, and the Surface claims no dialog. The rows
 * above the box may move or finish freely, in a running turn or an idle one: the answer streaming,
 * ending, or printing a list, a menu or a "(y/n)" line there is the agent's text, not a dialog.
 *
 * The screen-replaced guard is "the frame with our text is gone": no frame, a frame whose interior
 * does not hold the text, or a frame with another count of rows under it. A read like that waits; when
 * no read passes, the send ends `typed_not_submitted` with the text in the box. A dialog that appeared
 * ends it at once (`modal_cue`).
 *
 * The rows above no longer tell a replaced screen apart, so the box's own identity does: a box with a
 * row under it that the profile names as another screen's (`idle.volatile.below.otherScreens`) is not
 * the conversation's box, and the send ends at once (`other_screen`, reported as `changed`). Claude
 * Code's agents screen draws a box of its own with a one-row key-hint footer, the same count as a
 * conversation with the statusline off, and Enter there starts a new background session with the text.
 */
function typedBoxVerdict(s0: Snap, snap: Snap, prefix: string, lines: readonly string[], collapse: RegExp | null, whole: WholePaste | null): "pass" | "wait" | "modal_cue" | "mismatch" | "changed" | "other_screen" {
  // Another screen's box first: the Surface reads that screen as unreadable too, and the detail names it.
  if (snap.otherScreen !== null) return "other_screen";
  if (modalAtBox(snap) || framedCueGrew(s0, snap)) return "modal_cue";
  if (s0.frame === null || snap.frame === null) return "changed";
  if (boxHolds(snap.frame, prefix, lines, collapse, whole) === null) return "mismatch";
  if (!belowKept(s0, snap)) return "changed";
  return "pass";
}

/**
 * The probe's half of the box-only rule ({@link typedBoxVerdict}): the frame is there, its interior
 * holds exactly what it held plus the probe character, the rows under it keep their count and read no
 * stronger cue than at S0, the box is not another screen's ({@link otherScreenOf}), and the Surface
 * claims no dialog. The rows above may move: an answer that streams there, a row still growing above
 * queued messages, or the turn ending, is not the box.
 */
function probeBoxPasses(s0: Snap, snap: Snap, prefix: string, probe: string): boolean {
  if (s0.frame === null || snap.frame === null) return false;
  if (snap.otherScreen !== null) return false;
  if (modalAtBox(snap) || framedCueGrew(s0, snap)) return false;
  if (!belowKept(s0, snap)) return false;
  return wsFree(boxText(snap.frame)) === wsFree(prefix) + probe;
}

/**
 * Whether the probe character landed INSIDE the draft (issue 985): the box holds exactly the draft with the
 * one probe character in it and text after it, and nothing else moved (no modal, no cue, no other screen,
 * the rows under the box kept their count). Never on a box at its scroll height, which shows only a slice
 * of its draft.
 */
function landsInside(s0: Snap, snap: Snap, draft: string, probe: string): boolean {
  if (s0.frame === null || snap.frame === null || snap.otherScreen !== null) return false;
  if (s0.frame.scrolled === true || snap.frame.scrolled === true) return false;
  if (modalAtBox(snap) || framedCueGrew(s0, snap) || !belowKept(s0, snap)) return false;
  if (countIn(snap.texts, probe) !== countIn(s0.texts, probe) + 1) return false;
  const [before, after, ...more] = boxText(snap.frame).split(probe);
  if (before === undefined || after === undefined || more.length > 0) return false;
  return wsFree(after).length > 0 && wsFree(before + after) === wsFree(draft);
}

/**
 * Whether the probe character landed at the START of a box that read a draft, on a read with no
 * styling (M78 spec 06): it stands there once, alone or followed by other text, and nothing else moved
 * (no modal, no cue, no other screen, the rows under the box kept their count). A typed draft has its
 * cursor at its end, so its probe lands after it; a placeholder is not in the input, so the probe lands
 * where the input starts and the placeholder goes or changes. The probe before the same text again is a
 * draft whose cursor stands at its start: no placeholder.
 */
function landsAtStart(s0: Snap, snap: Snap, draft: string, probe: string): boolean {
  if (s0.frame === null || snap.frame === null || snap.otherScreen !== null || !readIsUnstyled(snap.rows)) return false;
  if (modalAtBox(snap) || framedCueGrew(s0, snap) || cueAppeared(s0, snap)) return false;
  if (!belowKept(s0, snap)) return false;
  if (countIn(snap.texts, probe) !== countIn(s0.texts, probe) + 1) return false;
  const box = wsFree(boxText(snap.frame));
  return box.startsWith(probe) && box.slice(probe.length) !== wsFree(draft);
}

/**
 * Whether a box that reads a draft may be the placeholder instead (M78 spec 06): the profile says its
 * placeholder may be any text (`idle.placeholders.anyText`), and the read carries no styling at all, so
 * the attribute or colour that marks the placeholder is gone. Only a probe can tell the two apart then.
 */
function mayHoldPlaceholder(match: PaneProfileMatch | null, s0: Snap): boolean {
  return match?.profile.idle.placeholders.anyText === true && readIsUnstyled(s0.rows);
}

/**
 * Whether the profile's suggestion may wear any style (`idle.placeholders.anyStyle`, issue 854): omp
 * paints its prompt suggestion in the active theme's `dim` colour, one of 92, so no read can tell it from
 * a typed draft and only behaviour proves it ({@link suggestionWent}).
 */
function anyStyle(match: PaneProfileMatch | null): boolean {
  return match?.profile.idle.placeholders.anyStyle === true;
}

/** Whether a box that reads a draft may be the harness's own suggestion, which only a probe tells apart ({@link mayHoldPlaceholder}, {@link anyStyle}). */
function mayShowSuggestion(match: PaneProfileMatch | null, s0: Snap): boolean {
  return mayHoldPlaceholder(match, s0) || anyStyle(match);
}

/**
 * The strict half of the probe proof, for a suggestion in any style (issue 854): the probe character
 * made the WHOLE text go. The box shows the probe alone, once more on the screen than at S0, and nothing
 * else moved (no modal, no cue, no other screen, the rows under the box kept their count). A typed
 * draft keeps its text when a character is typed: the probe stands after it (or before it, with the
 * cursor at its start), and a typed head before a suggestion's tail ("Moun" + "tains.") keeps the head.
 * A draft that a selection made the probe replace goes too; {@link SendProtocol.draftProbe} then waits
 * for the same text to come back on Backspace, which a deleted draft never does.
 */
function suggestionWent(s0: Snap, snap: Snap, draft: string, probe: string): boolean {
  if (s0.frame === null || snap.frame === null || snap.otherScreen !== null) return false;
  // A box at its scroll height is never a suggestion (PR 857): text stands above its view.
  if (s0.frame.scrolled === true || snap.frame.scrolled === true) return false;
  if (wsFree(draft).length === 0 || draft.includes(probe)) return false;
  if (modalAtBox(snap) || framedCueGrew(s0, snap) || cueAppeared(s0, snap)) return false;
  if (!belowKept(s0, snap)) return false;
  if (countIn(snap.texts, probe) !== countIn(s0.texts, probe) + 1) return false;
  return wsFree(boxText(snap.frame)) === probe;
}

/** The colour of a read's box text when one colour covers it ({@link boxInk}); null with no box or on a read with no styling. */
function inkOf(snap: Snap): string | null {
  return snap.frame === null || readIsUnstyled(snap.rows) ? null : boxInk(snap.rows, snap.frame);
}

/** A suggestion a probe proved (issue 854, M78 spec 06): its text, and its colour on a styled read (null on a read with no styling). */
interface ProvenGhost {
  readonly text: string;
  readonly ink: string | null;
}

/**
 * A read as the run knows its box (M78 spec 06): on a read with no styling, a box whose text is exactly
 * the one a probe proved a placeholder ({@link RunState.ghost}) is the empty box, its frame marked as a
 * placeholder and its Surface's composer `empty`. Every other read is as it was read.
 */
function ghostView(ghost: ProvenGhost | null, snap: Snap): Snap {
  const { frame } = snap;
  // A box at its scroll height is never the empty box (fold.ts `composerOf`): text stands above its view.
  if (ghost === null || frame === null || frame.placeholder || frame.scrolled === true || frame.interior.text !== ghost.text) return snap;
  // A styled read shows the suggestion only in the colour it was proven in (issue 854): the same words
  // in another colour are a draft (a suggestion accepted with Tab, the words typed by hand).
  if (!readIsUnstyled(snap.rows) && (ghost.ink === null || boxInk(snap.rows, frame) !== ghost.ink)) return snap;
  const surface: Surface = snap.surface.composer === "draft" ? { ...snap.surface, composer: "empty" } : snap.surface;
  return { ...snap, frame: { ...frame, placeholder: true }, surface };
}

/**
 * A read as the run knows a box it typed into after a probe proved a suggestion (issue 854): the
 * harness keeps showing the suggestion's rest after the typed text while that text starts it (omp:
 * "Moun" typed, "tains." in the suggestion's colour after it). Where the box shows exactly the proven
 * text on its prompt row, Collie's text `typed` is a strict start of it, the typed part wears another
 * colour and the rest wears the proven colour, the box reads as holding `typed`. Every other read is as
 * it was read; a read with no styling cannot show the two parts, so it stays as read.
 */
function suggestionTailView(ghost: ProvenGhost | null, typed: string, snap: Snap): Snap {
  const { frame } = snap;
  if (ghost === null || ghost.ink === null || frame === null || frame.placeholder || typed.length === 0) return snap;
  if (frame.interior.text !== ghost.text || !ghost.text.startsWith(typed) || typed.length >= ghost.text.length) return snap;
  const row = snap.rows[frame.interior.prompt];
  if (row === undefined) return snap;
  const at = rowText(row).lastIndexOf(ghost.text);
  if (at < 0) return snap;
  const head = spanInk(row, at, at + typed.length);
  const tail = spanInk(row, at + typed.length, at + ghost.text.length);
  if (tail !== ghost.ink || head === ghost.ink) return snap;
  return { ...snap, frame: { ...frame, interior: { ...frame.interior, text: typed } } };
}

/**
 * A read without the harness's inline word completion (`idle.inlineHint`: omp draws the rest of a word
 * after the cursor) in a theme whose colour the profile does not name. The box's last run is cut when it
 * is letters only, in another colour than the text it hangs on with no attribute, and what stands before
 * it ends in exactly what Collie typed. Letters typed at the desk wear the text's colour and stay.
 */
function completionTailView(match: PaneProfileMatch | null, typed: string, snap: Snap): Snap {
  const { frame } = snap;
  const want = wsFree(typed);
  if (match?.profile.idle.inlineHint === undefined || frame === null || frame.placeholder || want.length === 0) return snap;
  const runs = (snap.rows[frame.interior.last]?.segments ?? []).filter((run) => run.text.length > 0);
  while (runs.length > 0 && runs.at(-1)!.text.trim() === "") runs.pop();
  const tail = runs.at(-1);
  const before = runs.at(-2);
  if (tail?.fg === undefined || before === undefined || before.fg === tail.fg || !/\S$/u.test(before.text)) return snap;
  if (tail.bold || tail.dim || tail.italic || tail.underline || tail.strike || tail.inverse) return snap;
  const word = tail.text.trimEnd();
  if (!/^\p{L}+$/u.test(word) || !frame.interior.text.endsWith(word)) return snap;
  const text = frame.interior.text.slice(0, -word.length);
  if (!wsFree(text).endsWith(want)) return snap;
  return { ...snap, frame: { ...frame, interior: { ...frame.interior, text } } };
}

/**
 * A read as the run knows a sign-in field (`idle.frame.secret`): a field that hides or scrolls what is
 * typed shows the run's own text only in its drawn form (a mask, the end of a long text). Where the
 * field shows exactly that form ({@link fieldShows}), the box reads as holding the text, so every
 * compare after it checks the one text it typed. Every other read is as it was read.
 */
function secretView(typed: string, snap: Snap): Snap {
  const { frame } = snap;
  const secret = frame?.secret;
  if (frame === null || secret === undefined || frame.placeholder) return snap;
  const shown = frame.interior.text;
  const line = typed.trim();
  if (shown === line || !fieldShows(shown, line, secret)) return snap;
  return { ...snap, frame: { ...frame, interior: { ...frame.interior, text: line } } };
}

/** The outcomes a report may list, whose last read the shape ring keeps (ADR 0123 amendment 2026-11-25). */
const SILHOUETTE_OUTCOMES: ReadonlySet<SendOutcome> = new Set<SendOutcome>(["refused", "typed_not_submitted", "unknown"]);

function profileOfMatch(match: PaneProfileMatch | null): ReaderSource["profile"] {
  if (match === null) return null;
  return { id: match.profile.id, status: match.status, range: match.range?.range ?? null, version: match.version };
}

/** What the reader made of a read, for its shape capture: codes and row numbers only. */
function readerOfSnap(snap: Snap, match: PaneProfileMatch | null): ReaderSource {
  return { unstyled: readIsUnstyled(snap.rows), partial: false, frame: snap.frame, cues: snap.cues, strength: snap.cueStrength, sign: menuSignOf(snap, match?.profile.idle.runningRows), profile: profileOfMatch(match) };
}

/** The read's rows for the memory ring: a sign-in field's rows are left out, since they may show the secret. */
function ringRows(texts: readonly string[], frame: Frame | null): readonly string[] {
  if (frame?.secret === undefined) return texts;
  return texts.map((row, i) => (i >= frame.interior.prompt && i <= frame.interior.last ? "" : row));
}

/**
 * Why a steer's last read before the key refused the press (M69, counsel on the Edge 5 candidate): a
 * dialog (an ask, or one Collie cannot read) is `dialog_open`, because the steer key would answer it;
 * no read, no box, or a modal the Surface cannot tell is `unreadable`, because the key would land blind.
 */
function steerBlocked(snap: Snap | null, why: SendReason): SendReason {
  if (snap === null) return "unreadable";
  const { modal } = snap.surface;
  if (modal !== "none" && modal !== "unknown") return "dialog_open";
  if (snap.frame === null || modal === "unknown") return "unreadable";
  // A box that is there and no modal: the screen moved some other way, and S1's own word says how.
  return why;
}

/** Reads in a row with no frame before a queued send counts the box as gone: one may be a torn read. */
const FRAMELESS_READS = 2;
/** What the agent said where it did not take a sign-in code, set by S2's read test; null while it said nothing. */
interface CodeRejection {
  words: string | null;
}

/** The gap between the reads of a sign-in code's settle window ({@link Profile} `idle.signInSettleMs`). */
const CODE_SETTLE_GAP_MS = 500;

/**
 * Whether the Surface claims a modal while the box is found. A read with no box (a torn read, a
 * redraw) claims no modal here: two of those in a row count instead (FRAMELESS_READS).
 */
function modalAtBox(snap: Snap): boolean {
  return snap.frame !== null && snap.surface.modal !== "none";
}

/**
 * One bad frame per guard (M100 spec 03): the first read that shows a cue, a modal claim or rows under
 * the box that changed answers `wait`. After it the guard passes only on two reads in a row that pass
 * the whole test against the stable read (lead review of 9d61e5b41): the first clean read answers
 * `wait`, the second passes. A second bad read answers `fail`, as the guard did before. A lifted ask
 * and a box that went away (S0 had one) answer `fail` at once: they are no single frame. A guard that
 * never struck passes on its first passing read, with no read added.
 */
interface Strike {
  /** The guard's bad read: the one wait, or `fail`. */
  (snap: Snap): Verdict;
  /** Whether the one wait is spent. */
  readonly used: () => boolean;
  /** Each read's verdict passes through here, last: after the strike, a pass needs a second pass in a row. */
  readonly settle: (verdict: Verdict) => Verdict;
  /** The last read answered `wait` for the strike or for its second clean read: a bound that ends on it ends as a failed read. */
  readonly holding: () => boolean;
  /** While holding: the clean reads still owed before a pass, two right after the strike, then one. */
  readonly owed: () => number;
}

function oneStrike(s0: Snap): Strike {
  let spent = false;
  let hitNow = false;
  let clean = 0;
  let held = false;
  const hit = (snap: Snap): Verdict => {
    if (spent || askOf(snap.surface.modal) !== null || (s0.frame !== null && snap.frame === null)) return "fail";
    spent = true;
    hitNow = true;
    return "wait";
  };
  const settle = (verdict: Verdict): Verdict => {
    const struck = hitNow;
    hitNow = false;
    held = false;
    if (struck) {
      clean = 0;
      held = verdict === "wait";
      return verdict;
    }
    if (!spent) return verdict;
    if (verdict !== "pass") {
      clean = 0;
      return verdict;
    }
    clean += 1;
    if (clean >= 2) return "pass";
    held = true;
    return "wait";
  };
  return Object.assign(hit, { used: () => spent, settle, holding: () => held, owed: () => (held ? 2 - clean : 0) });
}

/** Whether the framed cue read found cues and every one stands on a row of the frame itself: the box's own rows, not a list drawn under or over it. */
function cuesInsideFrame(snap: Snap, frame: Frame): boolean {
  return snap.cues.length > 0 && snap.cues.every((cue) => cue.row >= frame.top && cue.row <= frame.bottom);
}

/**
 * How many rows under the box of `after` count against `before` (#847): {@link Snap.below}, less the
 * rows that a hint row of `before` gives by losing words only ({@link excusedBelow}), when the profile
 * says its hint rows may lose text (`idle.volatile.below.losesText`), plus the last rows that went to a
 * taller box ({@link rowsGivenToBox}), when the profile says its rows under the box may go that way
 * (`idle.volatile.below.losesRows`), plus the footer rows a popup over them was read with
 * ({@link footerInPopup}). Every compare of the rows under the box against S0 reads this one
 * count, so the rule holds at the probe, its second read, S1, the turn's compares and a held send's next
 * try alike.
 */
function belowCount(before: Snap, after: Snap): number {
  const excused = after.belowLosesText ? excusedBelow(before.belowRows.hints, after.belowRows.counted) : 0;
  const given = after.belowLosesRows ? rowsGivenToBox(before, after) : 0;
  const count = after.below - excused + given;
  return count + footerInPopup(before, after, count);
}

/** The first visible character of a row; undefined on a blank or missing one. */
function firstGlyph(row: string | undefined): string | undefined {
  return [...(row ?? "").trim()][0];
}

/**
 * How many rows the count of `after` misses against `before` because a popup took them: over the footer
 * rows a layout names, a popup's last rows may be footer rows (`PopupRead.loose`), and one read cannot say.
 * The other read can: the rows are the footer's when they make its count and each starts with the glyph of
 * the other read's row in its place. Negative when `before` is the read with the popup; 0 when nothing is proven.
 */
function footerInPopup(before: Snap, after: Snap, count: number): number {
  const missing = before.below - count;
  const [short, long] = missing > 0 ? [after, before] : [before, after];
  const n = Math.abs(missing);
  if (short.popup === null || n > (short.popup.loose ?? 0)) return 0;
  const rows = short.texts.slice(short.popup.last + 1 - n, short.popup.last + 1);
  return rows.every((row, i) => firstGlyph(row) === firstGlyph(long.belowRows.counted[i])) ? missing : 0;
}

/**
 * How many rows under the box of `before` went to the box by `after`: Claude Code in a short pane drops
 * the last rows under its box, the mode row and then the statusline, when the draft needs their room.
 * The rows that count under the box of `after` are the first rows of `before`'s, unchanged and in order,
 * and the box grew by at least the rows that went. 0 otherwise: a row with new or changed text, a row
 * gone from the middle, or rows gone while the box kept its height still move the screen.
 */
function rowsGivenToBox(before: Snap, after: Snap): number {
  if (before.frame === null || after.frame === null) return 0;
  const had = before.belowRows.counted;
  const kept = after.belowRows.counted;
  const gone = had.length - kept.length;
  if (gone <= 0 || kept.some((row, i) => row !== had[i])) return 0;
  const grew = after.frame.bottom - after.frame.top - (before.frame.bottom - before.frame.top);
  return grew >= gone ? gone : 0;
}

/** Whether the rows under the box of `after` keep the count of `before`'s ({@link belowCount}). */
function belowKept(before: Snap, after: Snap): boolean {
  return belowCount(before, after) === before.below;
}

/** The words of a row: its runs of non-blank characters. */
function wordsOf(row: string): string[] {
  return row.split(/\s+/u).filter((word) => word.length > 0);
}

/**
 * Whether `after` is `before` with words left out and nothing else (#847): the words of `after` stand,
 * in order, among the words of `before`, at least one is kept and at least one went. A word added, or
 * changed by one character, is no lost text.
 */
export function lostWordsOnly(before: string, after: string): boolean {
  const had = wordsOf(before);
  const kept = wordsOf(after);
  if (kept.length === 0 || kept.length >= had.length) return false;
  let at = 0;
  for (const word of kept) {
    while (at < had.length && had[at] !== word) at++;
    if (at === had.length) return false;
    at++;
  }
  return true;
}

/**
 * How many of the rows `counted` (rows under a later box that match no hint) a hint row of S0 (`hints`)
 * gives by losing words only ({@link lostWordsOnly}). Each hint row gives at most one row: the most
 * rows that can be paired, one to one.
 */
export function excusedBelow(hints: readonly string[], counted: readonly string[]): number {
  if (hints.length === 0 || counted.length === 0) return 0;
  const owner: Array<number | null> = hints.map(() => null);
  const pair = (row: number, seen: boolean[]): boolean => {
    for (let h = 0; h < hints.length; h++) {
      if (seen[h] === true || !lostWordsOnly(hints[h]!, counted[row]!)) continue;
      seen[h] = true;
      const held = owner[h] ?? null;
      if (held === null || pair(held, seen)) {
        owner[h] = row;
        return true;
      }
    }
    return false;
  };
  let n = 0;
  for (let row = 0; row < counted.length; row++) if (pair(row, [])) n++;
  return n;
}

/** The rows under a frame's bottom edge as {@link readBelow} sorts them. */
interface BelowRows {
  /** How many rows count. */
  readonly count: number;
  /** The rows a hint pattern took, trailing blanks cut. */
  readonly hints: readonly string[];
  /** The rows that count, trailing blanks cut. */
  readonly counted: readonly string[];
}

const NO_BELOW: BelowRows = { count: 0, hints: [], counted: [] };

/**
 * The non-blank rows under a frame's bottom edge, the profile's hint rows left out
 * (`idle.volatile.below.hints`): a harness may hide or swap a hint there once the box holds text
 * (Codex 0.163.0 drops "← for agents · ? for shortcuts" at the first character), which is not a
 * moved screen. The rows of a list under the box are left out the same way (`list`): a stale list under
 * an empty box (`commandList.staleWhenEmpty`), which the harness drops at the next key, and the list the
 * box's own text opened ({@link ownCommandList}), which comes and goes with that text. A probe typed
 * after `/s` in pi's box closes pi's fuzzy list, and that is no moved screen (issue 638). The rows
 * of the named footer run that the profile marks as chrome ({@link chromeRows}) are left out too:
 * Claude Code's agents panel gains a row when a background agent starts or resumes, on its own.
 * The hint rows and the rows that count are kept by text, for {@link belowCount}.
 */
function readBelow(texts: readonly string[], frame: Frame | null, hints: readonly RegExp[], list: CommandListRead | null = null, popup: PopupRead | null = null, chrome: ReadonlySet<number> = new Set()): BelowRows {
  // A ruled footer can rewrap as soon as typing replaces the hint. The frame already checked its shape.
  if (frame === null || frame.ruled === true) return NO_BELOW;
  const hinted: string[] = [];
  const counted: string[] = [];
  for (let i = frame.bottom + 1; i < texts.length; i++) {
    // A chrome row of the accepted named footer run (`footerRows[].chrome`) comes and goes on its own.
    if (chrome.has(i)) continue;
    // The rows of a stale list or of the box's own list under it go with the text that opened them.
    if (list !== null && i >= list.first && i <= list.last) continue;
    // A typeahead popup (`volatile.below.popups`) comes and goes with the text: its rows are not a screen that moved.
    if (popup !== null && i >= popup.first && i <= popup.last) continue;
    const text = texts[i]!.trimEnd();
    if (text.trim().length === 0) continue;
    if (hints.some((hint) => hint.test(text))) hinted.push(text);
    else counted.push(text);
  }
  return { count: counted.length, hints: hinted, counted };
}

/**
 * The rows under the box that the profile marks as chrome (`idle.volatile.below.footerRows[].chrome`),
 * taken only from the rows the frame walk accepted as the named footer run (`frame.volatile.named`).
 * That walk names nothing when anything else stands in the run (a popup, a dialog, a row no entry
 * matches, a run taller than `footerMaxRows`), so a row that only looks like chrome there still counts.
 */
function chromeRows(frame: Frame | null, rows: readonly FooterRow[] | undefined): ReadonlySet<number> {
  const footer = frame?.volatile.footer ?? null;
  if (frame === null || footer === null || rows === undefined) return new Set();
  const names = new Set(rows.filter((row) => row.chrome === true).map((row) => row.name));
  if (names.size === 0) return new Set();
  // Only the rows of the footer run itself: a row the walk names on the statusline's last row (a hint
  // on the mode row) stays counted, whatever entry it matches.
  return new Set(frame.volatile.named.filter((hit) => names.has(hit.name) && hit.row >= footer.first && hit.row <= footer.last).map((hit) => hit.row));
}

/**
 * The name of the other screen that owns the box, when a row under the frame matches one of the
 * profile's `idle.volatile.below.otherScreens`: Claude Code's agents screen draws a box of its own
 * ("describe a task for a new session") with its key-hint row under it, and Enter there starts a new
 * background session with the text. Null with no frame or no such row.
 */
function otherScreenOf(texts: readonly string[], frame: Frame | null, screens: readonly OtherScreenRow[]): string | null {
  if (frame === null || screens.length === 0) return null;
  const compiled = screens.map((screen) => ({ name: screen.name, pattern: new RegExp(screen.pattern, "u") }));
  for (let i = frame.bottom + 1; i < texts.length; i++) {
    const text = texts[i]!.trimEnd();
    const hit = compiled.find((screen) => screen.pattern.test(text));
    if (hit !== undefined) return hit.name;
  }
  return null;
}

/**
 * The rows above a frame, the volatile band over the top edge left out, trailing blanks cut. The typed
 * command's own list over the box ({@link ownCommandList}) is no transcript either: a tall pane draws
 * it there once the command is typed, and it may reach past the band.
 */
function transcriptAbove(snap: Snap, frame: Frame): string[] {
  // A ruled box's blank separator already marks the end of the transcript. Keep the row before
  // it so the same transcript still matches when an attached list appears over the box.
  const blankBoundary = frame.ruled === true && snap.texts[frame.top - 1]?.trim() === "";
  const band = blankBoundary ? frame.top : (frame.volatile.above?.first ?? frame.top);
  const end = snap.ownList?.side === "above" ? Math.min(band, snap.ownList.first) : band;
  // A profile whose rows above may tick in place or carry falling snow (`idle.volatile.above.ticks`, `snow`):
  // a counter or a flake that moved is no moved screen.
  const rows = snap.texts.slice(0, end).map((t) => aboveRow(t, snap).trimEnd());
  while (rows.length > 0 && rows[rows.length - 1]!.length === 0) rows.pop();
  return rows;
}

/**
 * Whether everything outside the box stayed put between two reads of a framed pane: the transcript
 * above (it may scroll up by as many rows as the box grew, plus one), the same count of rows under
 * the box (a popup adds rows there), and no modal cue. The volatile band over the box may change.
 */
function outsideUnchanged(before: Snap, after: Snap, losesText = false): boolean {
  if (before.frame === null || after.frame === null) return false;
  if (cueAppeared(before, after)) return false;
  if (!belowKept(before, after)) return false;
  if (aboveUnchanged(before, after)) return true;
  return losesText && lostTextOnly(transcriptAbove(before, before.frame), transcriptAbove(after, after.frame), SCROLLBACK_SLACK);
}

/**
 * Whether the profile says the rows above its box may lose text once the box holds a character
 * (`idle.volatile.above.losesText`): Codex 0.163.0 hides its welcome picture and its tip row then,
 * and the screen moves down, so up to three rows at the very top may come back from the scrollback.
 * Rows that only lose text still never gain any lower down, so a dialog or a line of output near the
 * box still fails.
 */
function aboveLosesText(state: RunState): boolean {
  return state.match?.profile.idle.volatile.above.losesText === true;
}

/**
 * Whether the rows of `after` only lost text against `before`: each non-blank row of `after` stands,
 * in the same order, among the non-blank rows of `before`. A row that went blank, rows that vanished
 * and moved the rest, rows scrolled off the top all pass; a row with new text (a dialog, a line of
 * output, a timer that ticked) fails. A manual send allows this above the box.
 */
function lostTextOnly(before: readonly string[], after: readonly string[], topSlack = 0): boolean {
  const kept = before.map((row) => row.trimEnd()).filter((row) => row.length > 0);
  let k = 0;
  let seen = 0;
  for (const row of after) {
    const text = row.trimEnd();
    if (text.length === 0) continue;
    seen++;
    let at = k;
    while (at < kept.length && kept[at] !== text) at++;
    if (at === kept.length) {
      // `topSlack`: the first rows of `after` may come back from the scrollback when a row lower down
      // hid and the screen moved down. Only at the very top, never in the rows near the box.
      if (seen <= topSlack) continue;
      return false;
    }
    k = at + 1;
  }
  return true;
}

/** How many rows at the top of the screen may come back from the scrollback on a profile whose rows above lose text. */
const SCROLLBACK_SLACK = 3;

/**
 * What a send into a running turn asks of a framed pane: no modal cue grew and the rows under the box
 * keep their count. The transcript above may change, because the running turn prints there while the
 * text goes in (live on Claude Code 2.1.301: the reply streams above the box).
 */
function turnOutsideUnchanged(before: Snap, after: Snap): boolean {
  if (before.frame === null || after.frame === null) return false;
  if (framedCueGrew(before, after)) return false;
  return belowKept(before, after);
}

/**
 * The non-blank rows above row `end`, as the scroll compares see them: a spinner row steadied, the snow
 * off where the profile names it. Both sides of a compare come from here, so an answer's own `✻` or `*`
 * reads the same on each.
 */
function steadyAbove(snap: Snap, end: number): string[] {
  const rows = snap.plain.slice(0, end);
  return (snap.snow ? rows.map(snowless) : rows).filter((row) => row.trim().length > 0);
}

/** The non-blank rows above a frame's top edge ({@link steadyAbove}). */
function bandAbove(snap: Snap, frame: Frame): string[] {
  return steadyAbove(snap, frame.top);
}

/**
 * Whether the rows above the box only scrolled and grew from one read to the next: the first two
 * non-blank rows of `after` stand, in order and next to each other, among the rows of `before`, the
 * last row of `before` left out (it grows while an answer streams). A screen that replaced the
 * conversation (Claude Code's background agents screen, which has a prompt-shaped box of its own)
 * shares no such pair and fails.
 */
/** Whether `first` and `second` stand next to each other, in that order, among `rows`. */
function pairIn(rows: readonly string[], first: string, second: string): boolean {
  for (let k = 0; k + 1 < rows.length; k++) if (rows[k] === first && rows[k + 1] === second) return true;
  return false;
}

function aboveScrolled(before: Snap, after: Snap): boolean {
  if (before.frame === null || after.frame === null) return false;
  const was = bandAbove(before, before.frame).slice(0, -1);
  const now = bandAbove(after, after.frame);
  if (now.length < 2) return false;
  // One pinned row: the screen's first row may stay where it is while the rows under it scroll, and
  // then those rows carry the check (Codex 0.163.0 keeps the turn's prompt row at the top while its
  // answer streams under it; lab, 2026-10-16). The rest of the rule holds for them.
  const pinned = now.length >= 3 && was.length > 1 && now[0] === was[0] && pairIn(was.slice(1), now[1]!, now[2]!);
  return (pairIn(was, now[0]!, now[1]!) || pinned) && bottomHeld(before, now);
}

/**
 * The bottom anchor of {@link aboveScrolled}. Scrolling takes rows away at the top, never at the
 * bottom, so the last rows of `before` stay in `after`, in order, even where a replaced screen kept
 * the same header on top. The anchor is the last two settled rows of `before` (above the volatile
 * band over the box, where a spinner, a tip and a queued row come and go). A short screen with fewer
 * settled rows is anchored by its band's last two rows: the second to last as it was, the last one
 * as it was, grown, or cut at a wrapped word (one row is a prefix of the other). Rows may stand
 * between the two in `after`: a turn prints above its spinner.
 */
function bottomHeld(before: Snap, now: readonly string[]): boolean {
  if (before.frame === null) return false;
  const end = before.frame.volatile.above === null ? before.frame.top : before.frame.volatile.above.first;
  const settled = steadyAbove(before, end);
  const band = bandAbove(before, before.frame);
  const pair = settled.length >= 2 ? settled.slice(-2) : band.slice(-2);
  const first = pair[0];
  const last = pair[1];
  if (first === undefined || last === undefined) return false;
  // The last row grew, or lost a word to the next row; a row cut to less than half is another row.
  const holdsLast = (row: string): boolean => (settled.length >= 2 ? row === last : row.startsWith(last) || (row.length * 2 >= last.length && last.startsWith(row)));
  return now.some((row, i) => row === first && now.slice(i + 1).some(holdsLast));
}

/** A row above the box that shows a spinner by its words, with or without its timer. */
function spinnerAbove(snap: Snap | null): boolean {
  if (snap === null || snap.frame === null) return false;
  return snap.texts.slice(0, snap.frame.top).some((row) => SPINNER_VERB_ROW.test(row) || isRunningRow(row));
}

/** The rows under the box as read, nothing masked: a ticking subagent timer there changes them. */
function belowRows(snap: Snap): string | null {
  return snap.frame === null ? null : snap.plain.slice(snap.frame.bottom + 1).join("\n");
}

/** Whether a row under the box shows a running sign or a spinner by its words. */
function runningBelow(snap: Snap | null): boolean {
  if (snap === null || snap.frame === null) return false;
  return snap.texts.slice(snap.frame.bottom + 1).some((row) => SPINNER_VERB_ROW.test(row) || isRunningRow(row));
}

/**
 * Whether the rows under the box changed between two reads whose box holds the same text. Only such
 * a pair says something moved there on its own: Claude Code's footer follows the box (a hint for an
 * empty box, "ctrl+g to edit in nano" once it holds text), so S0 against S1 always differs.
 */
function belowMovedAlone(before: Snap | null, after: Snap): boolean {
  if (before === null || before.frame === null || after.frame === null) return false;
  if (boxText(before.frame) !== boxText(after.frame)) return false;
  return belowRows(before) !== belowRows(after);
}

/**
 * Whether the profile would take a message in a running turn (its Enter queues, or it names a queue
 * key) but the binary's version could not be read, so {@link queuesInTurn} says no (#594).
 */
function versionUnread(match: ProfileMatch | null): boolean {
  return match !== null && match.version === null && (match.profile.keys.enterWhileRunning === "queues" || match.profile.keys.queueKey !== undefined);
}

/** Whether the profile may be trusted with a running turn: a version the binary reported, on a range that is not revoked. */
function turnTrusted(match: ProfileMatch | null): match is ProfileMatch {
  return match !== null && match.version !== null && match.status !== "revoked" && match.range?.status !== "revoked";
}

/**
 * Whether the harness's Enter itself queues while a turn runs (`keys.enterWhileRunning: "queues"`).
 * Only then may a send that S0 read as idle take the queued path when the rows above move, and only
 * then is the harness's queued row a witness after an Enter.
 */
function enterQueues(match: ProfileMatch | null): boolean {
  return turnTrusted(match) && match.profile.keys.enterWhileRunning === "queues";
}

/**
 * Whether the harness takes a message while its turn runs: its Enter queues, or its profile names a
 * queue key (`keys.queueKey`) for a harness whose Enter does something else in a turn (steers it).
 * Both need a version the binary reported, on a range that is not revoked. A provisional version
 * counts, unless the nearest older range it borrows is revoked. Every send into a turn is probed,
 * whatever the status: a dialog can open at any moment of a turn.
 */
function queuesInTurn(match: ProfileMatch | null): boolean {
  return enterQueues(match) || (turnTrusted(match) && match.profile.keys.queueKey !== undefined);
}

/**
 * Whether a pane's harness may be steered (M69): its profile names a steer key (`keys.steer`, which
 * parses only with a witness and only where Enter steers) and may be trusted with a running turn
 * ({@link turnTrusted}). The pane view's `canSteer` and the protocol read this one rule.
 */
export function steerTrusted(match: ProfileMatch | null): boolean {
  return turnTrusted(match) && match.profile.keys.enterWhileRunning === "steers" && match.profile.keys.steer !== undefined && match.profile.keys.steerWitness !== undefined;
}

/**
 * Whether a released command's keys can never steer a turn: a version the binary reported, and an Enter
 * that queues in a turn or no Enter among the command's keys. Else a held command waits for the end of
 * the turn it was held for (review of spec 15, Q1; `tickHolds`): pi and OMP send a command with an Enter
 * that steers, so a command released into a turn would join it as text instead of running.
 */
function commandCannotSteer(match: ProfileMatch | null): boolean {
  if (!turnTrusted(match)) return false;
  const keys = match.profile.keys;
  return keys.enterWhileRunning === "queues" || !(keys.commandSubmit ?? keys.submit).includes("Enter");
}

/**
 * Whether the harness also queues a command entered while its turn runs (`keys.commandWhileRunning:
 * "queues"`, measured in the lab, M56 spec 15). Only then does a command take the queued path; on
 * every other harness a command in a turn is held by Collie (or refused, with no hold queue).
 */
function commandQueues(match: ProfileMatch | null): boolean {
  return queuesInTurn(match) && match?.profile.keys.commandWhileRunning === "queues";
}

/**
 * The keys that commit a send: the profile's submit keys, or its queue key for a send that goes into
 * a running turn on a harness whose Enter does not queue, so Enter never steers such a turn. A command
 * the harness runs at once in a turn ({@link runsInTurnEntry}) steers nothing: the turn gate marks it,
 * and it takes the command keys, as on an idle box.
 */
function commitKeys(state: RunState): readonly string[] {
  const keys = state.match?.profile.keys;
  if (keys === undefined) return GENERIC_SUBMIT;
  if (state.runsInTurn) return keys.commandSubmit ?? keys.submit;
  // A steer the person asked for, into a turn S0 and S1 both read running (M69): the steer key only.
  if (state.steer) {
    if (keys.steer === undefined) throw new Ended("typed_not_submitted", "changed", { detail: STEER_UNSUPPORTED });
    return keys.steer;
  }
  // A box whose layout names its own submit keys (`idle.frame.submit`, the key its hint prints) takes
  // those: a box that answers the agent's question has no turn to queue behind.
  const own = state.marks.s1?.frame?.submit;
  if (own !== undefined) return own;
  // The queued path on a harness whose Enter does not queue: S0 read a turn, or the rows above moved
  // while Collie typed. Only the queue key goes in; no other rule routes the submit keys there.
  if ((state.queued || state.streamed) && keys.enterWhileRunning !== "queues") {
    if (keys.queueKey === undefined) throw new Ended("typed_not_submitted", "changed", { detail: TURN_RUNNING });
    return [keys.queueKey];
  }
  if (state.command || state.request.mode === "command") return keys.commandSubmit ?? keys.submit;
  return keys.submit;
}

/**
 * Whether the box answers a question the agent asked: a frame whose layout says so (`idle.frame.answers`),
 * or the profile's `idle.answerPrompt` on the frame's prompt row.
 */
/** Whether a send's text is a sign-in code: the phone named it (`secret`), or S0 read a sign-in field. */
function isSecretSend(state: RunState): boolean {
  return state.request.secret === true || state.secretField === true;
}

function answersQuestion(match: ProfileMatch | null, snap: Snap): boolean {
  if (snap.frame?.answers === true) return true;
  const source = match?.profile.idle.answerPrompt;
  if (source === undefined || snap.frame === null) return false;
  const row = snap.texts[snap.frame.interior.prompt];
  return row !== undefined && new RegExp(source, "u").test(row);
}

/**
 * Whether the receipt's `queued` comes only from a witness: a harness whose Enter does not queue but
 * that takes a message in a turn through its queue key. Its queue key may be its submit key too, so a
 * send S0 read as idle may still queue, and one S0 read as running may meet the turn's end. Only the
 * harness's queued row with the text, seen in S2 or the late read, says queued.
 */
function labelFromWitness(match: ProfileMatch | null): boolean {
  return queuesInTurn(match) && !enterQueues(match);
}

/**
 * Why a request may not go into a running turn, or null when it may: a command the profile never lets
 * wait (`keys.neverHeld`) is refused first, on any harness, so that no later refusal can turn it into a
 * held send; the harness must queue, unless the command is one it runs at once in a turn
 * ({@link runsInTurnEntry}); nothing may be open at the box (a popup above or under it that the frame
 * walks past, read by the frameless cues); and what the box would hold once Enter goes out must not be
 * a command (a request in mode command, or a box text plus the new text that starts with a reserved
 * lead) unless the harness queues commands or runs that one at once. Discard always may, and is never
 * a never-held command. A command the harness runs at once is marked on the state (`runsInTurn`): the
 * commit then presses the command keys.
 *
 * `cues` says which frameless read stands for "open at the box". At S0 it is the whole screen
 * (`bareCues`). After the text is typed it is the rows under the box only (`belowCues`): the turn's
 * own answer above the box may be a numbered list or a menu, and on Claude Code 2.1.302 a list that
 * streamed in while Collie typed made the whole-screen read strong, so the send ended
 * `typed_not_submitted(changed)` with the text left in the box (live, 2026-10-17).
 */
function turnRefusal(state: RunState, s0: Snap, frame: Frame, cues: "screen" | "below" = "screen"): Ended | null {
  const { surface } = s0;
  const { request } = state;
  const text = sendLines(request.text).join("");
  const box = boxText(frame);
  const goesOut = request.mode === "append" ? box + text : request.mode === "submit" ? box : text;
  const leads = state.match?.profile.reservedLeads ?? GENERIC_LEADS;
  const isCommand = request.mode === "command" || state.command || reservedLead(goesOut, leads) !== null || (request.mode === "submit" && reservedLead(text, leads) !== null);
  // A command the profile never lets wait is refused before anything else, so that the refusal that
  // follows on a harness that takes nothing in a turn cannot turn it into a held send.
  if (request.mode !== "discard" && isCommand && neverHeldEntry(goesOut, state.match) !== null) {
    state.neverHold = true;
    return new Ended("refused", "turn_running", { surface, detail: NEVER_HELD });
  }
  const atOnce = request.mode !== "discard" && isCommand && runsInTurnEntry(goesOut, state.match) !== null;
  if (!atOnce && !queuesInTurn(state.match)) return new Ended("refused", "turn_running", { surface, detail: versionUnread(state.match) ? TURN_VERSION_UNREAD : TURN_RUNNING });
  if ((cues === "screen" ? s0.bareCues : s0.belowCues) === "strong") return new Ended("refused", "not_free", { surface, detail: OPEN_AT_BOX });
  if (request.mode === "discard") return null;
  if (atOnce) {
    state.runsInTurn = true;
    return null;
  }
  if (isCommand && !commandQueues(state.match)) return new Ended("refused", "turn_running", { surface, detail: COMMAND_IN_TURN });
  return null;
}

/**
 * The turn rule of a manual send on a harness whose Enter does not queue (it steers the turn, or no lab
 * run measured it): no box was found to read the turn from, so any running sign on the screen counts.
 * Then a command the profile never lets wait is refused first, a command the harness runs at once in a
 * turn ({@link runsInTurnEntry}) goes ahead marked `runsInTurn` (the command keys), and otherwise the
 * send takes the queue key (`"queue"`), or is refused when the profile names none (or the turn holds a
 * command). Null when the rule does not apply or no running sign shows. Enter never steers a turn by
 * accident: a steer is the person's explicit choice (`when: "steer"`), never the default, never an agent's.
 */
function steeringTurn(state: RunState, snap: Snap): Ended | "queue" | null {
  const profile = state.match?.profile;
  if (profile === undefined || profile.keys.enterWhileRunning === "queues" || state.request.mode === "discard") return null;
  const signs = (profile.idle.runningRows ?? []).map((source) => new RegExp(source, "u"));
  const runs = snap.texts.some((row) => isRunningRow(row) || signs.some((sign) => sign.test(row.trimEnd())));
  if (!runs) return null;
  const leads = profile.reservedLeads;
  const isCommand = state.request.mode === "command" || state.command || reservedLead(state.request.text, leads) !== null;
  // The never-held check comes first, as in turnRefusal: the refusal after it would be held.
  if (isCommand && neverHeldEntry(state.request.text, state.match) !== null) {
    state.neverHold = true;
    return new Ended("refused", "turn_running", { surface: snap.surface, detail: NEVER_HELD });
  }
  if (isCommand && runsInTurnEntry(state.request.text, state.match) !== null) {
    state.runsInTurn = true;
    return "queue";
  }
  if (!queuesInTurn(state.match)) return new Ended("refused", "turn_running", { surface: snap.surface, detail: TURN_RUNNING });
  if (isCommand && !commandQueues(state.match)) return new Ended("refused", "turn_running", { surface: snap.surface, detail: COMMAND_IN_TURN });
  return "queue";
}

/** The detail of a send in a turn whose submit key left the text in the box: a dialog may have taken it. */
const ENTER_MISSED_BOX = "The submit key did not reach the box. A dialog may have taken it. Check the transcript.";

/** The detail of a held send that met a box answering the agent's question: it waits for an ordinary box. */
const ANSWER_BOX = "The input box answers a question the agent asked. A held message waits for the question to close.";
/** The detail of a send that is no person's own at a box answering the agent's question: only the person answers it. */
const ANSWER_BOX_PERSON = "The input box answers a question the agent asked. Only a send from the phone answers it; this message waits for the question to close.";
/** The detail of a command at a box answering the agent's question: the box would take it as the answer. */
const ANSWER_BOX_COMMAND = "The input box answers a question the agent asked, and would take the command as the answer. Close the question first.";
/** The detail of a text of more than one line at a box whose line break submits it (`idle.frame.newlineSubmits`). */
const NEWLINE_SUBMITS = "This input box submits at a line break, so only one line can be sent here. Send the text as one line.";
/**
 * Submit or Discard on a box that no longer holds the text: what the person saw is gone. The route
 * reads this exact sentence to tell a returned card's Discard that only the card may go (ADR 0122).
 */
export const BOX_CHANGED = "The box no longer holds this text.";
/** A returned card's Send on a turn that runs again (ADR 0122): nothing is pressed. */
const RETURNED_BUSY = "The agent is busy again. Your message stays in its box; send it when the turn ends.";
/** The detail of a send refused because the turn runs. */
const TURN_RUNNING = "The agent is working, and this harness does not take a message during a turn.";
/**
 * The turn refusal on a harness that takes a message in a turn, on a version Collie could not read
 * (#594): the profile's queue key is trusted only on a version the binary reported (ADR 0091).
 */
const TURN_VERSION_UNREAD = "The agent is working, and Collie could not read this agent's version, so it does not type into a running turn. Run collie doctor to see why.";
/** The detail of a steer from a caller that is not a person's send from the phone (M69). */
const STEER_NOT_ALLOWED = "Only a person's send from the phone can steer a turn. This message waits for the turn instead.";
/** The detail of a steer on a pane Collie cannot steer (M69). */
const STEER_UNSUPPORTED = "Collie cannot steer this agent's turn. Send it without Steer, and it waits for the turn.";
/** The detail of a steer of a command (M69): only a message steers. */
const STEER_MESSAGE_ONLY = "Only a message can steer a turn, not a command.";
/** The detail of a steer whose text stayed in the box (M69). */
const STEER_NOT_TAKEN = "The steer key went out, but the text is still in the box.";
/** The detail of a steer with no sign either way (M69). */
const STEER_NO_EVIDENCE = "The steer key went out, but the screen did not show whether the agent took it.";
/** The `unconfirmed` detail of a screen Collie cannot read: the same words as the phone's catalog line, which hides it. */
const MANUAL_DETAIL = "Collie cannot read this screen. Check the pane, then tap Type here.";
const SHORT_PANE: SendCause = "short_pane";

/**
 * The rows a profile's input box takes on the screen: its prompt row and each edge the harness draws
 * (a blank or open edge takes none). Claude Code's rule, prompt and rule take three.
 */
function boxRows(profile: Profile): number {
  const { top, bottom } = profile.idle.frame;
  return (top.blank === true ? 0 : 1) + 1 + (bottom.blank === true || bottom.open === true ? 0 : 1);
}

/**
 * The `unconfirmed` detail of a read that holds fewer rows than the box takes (cause `short_pane`), or
 * null. A multiplexer never reads more rows than the viewport holds, so a read that short on a screen
 * with no box says the pane cannot draw one: a tab that fills with splits squeezes its panes (seven
 * review shells left a Claude Code pane two rows tall, 2026-10-30), and the person fixes the layout, not
 * the screen. The manual Send stays offered: the harness takes keys it cannot draw.
 */
function shortPaneDetail(harness: string, snap: Snap, profile: Profile | null): string | null {
  if (profile === null) return null;
  const needs = boxRows(profile);
  const rows = snap.rows.length;
  if (rows >= needs) return null;
  return `The read holds ${rows === 1 ? "one row" : `${String(rows)} rows`}, and the ${harness} input box takes at least ${String(needs)}. The pane may be too short to draw it: zoom or resize it on the desktop, or close the panes beside it in its tab, then send again.`;
}

/** The `unconfirmed` detail of a send whose whole text, or first line, is one of the keys a notice above the box printed. */
const NOTICE_KEY_DETAIL = "That message would answer the notice above the box. Check the pane, then tap Type here.";
/** The detail of a notice digit refused where no commit can go ahead (a running turn, a Replace). */
const NOTICE_KEY_HELD_DETAIL = "That message would answer the notice above the box. Answer it on its card, or send it once the turn has ended.";
/** The detail of a notice's digit that still stands in the box when the notice wait ends. */
const NOTICE_DIGIT_LEFT = "The key is still in the box: the notice did not take it. Check the pane.";
/** The detail of a notice's digit gone from the box while the notice still stands. */
const NOTICE_NOT_TAKEN = "The notice did not take the number. Check the pane.";
/** The {@link SendAnswer.cause} of every send the notice digit rule decides. */
const NOTICE_KEY: SendCause = "notice_key";
/** The detail of a send the multiplexer's `blocked` refused: the phone shows it under its sentence. */
const MUX_BLOCKED = "The multiplexer says the agent is waiting on you. Answer it on the screen, then send again.";
/** The cause of a refusal on a screen whose input box does not take keys (2026-10-25). */
const STALE_CAUSE: SendCause = "stale_screen";
/** The cause of that refusal when the box held only Collie's probe characters: they showed late (#623). */
const LATE_CAUSE: SendCause = "late_keys";
/**
 * The detail of a `late_keys` refusal: the box held only Collie's earlier probe characters, which the
 * agent drew after the probe's reads had ended, and its proof did not show in time either (#623).
 */
const LATE_KEYS =
  "The box holds only Collie's earlier probe characters: the agent took those keys but showed them late, so it may be busy. Wait a moment, then send again. Collie takes them out first.";

/**
 * The refusal of a send whose box would hold one of a notice's digits alone where no commit can go
 * ahead (a running turn, a Replace): the person answers the notice on its card or in the pane.
 */
function noticeRefusal(s0: Snap): Ended {
  return new Ended("refused", "unconfirmed", { surface: s0.surface, offers: ["keys"], detail: NOTICE_KEY_HELD_DETAIL, cause: NOTICE_KEY });
}
/** Whether a profile names a prompt event: an edge the harness writes when it takes a prompt (M102 spec 13). */
function namesPromptEvent(profile: Profile | null): boolean {
  return profile !== null && Object.values(profile.edges?.events ?? {}).includes("prompt");
}

/** The detail of an override refused because the screen moved since the person looked (M102 spec 12). */
const OVERRIDE_MOVED = "The screen moved since you looked. Check it, then tap again.";
/** The detail of an override refused by the generic menu sign (M102 spec 12). */
const MENU_OPEN = "A menu or a yes/no prompt is open on the screen, and typed text could pick an option. Answer it with the keys.";
/** The detail of an override typed on a screen Collie could not read (M102 spec 12). */
const OVERRIDE_TYPED = "Your text is in the box. Collie pressed no key on a screen it cannot read: press Enter on the keys when the screen is right.";
/** The detail of an override that found its own text in the box already: nothing typed again. */
const OVERRIDE_ALREADY_TYPED = "The box already held this text, typed by an earlier send, so nothing was typed again. Press Enter on the keys to send it.";
/** The detail of an override of more than one line where the multiplexer cannot paste it whole (M102 spec 12). */
const OVERRIDE_ONE_LINE = "On a screen Collie cannot read, only one line goes in at a time here: a line break could submit it. Send one line, or type the rest with the keys.";

/**
 * Why a send a crash cut short ended `unknown`: `interrupted` when its first key went out (`startedAt`)
 * and its submit key did not (no `submitSentAt`, written right before that key): text may sit in the box,
 * Enter was not pressed. `crash` for the rest: nothing typed yet, or the submit key may have gone out
 * (2026-11-17, second review: a crash after Enter used to answer `interrupted`).
 */
export function crashReason(record: Pick<SendRecord, "startedAt" | "submitSentAt">): "crash" | "interrupted" {
  return record.startedAt !== undefined && record.submitSentAt === undefined ? "interrupted" : "crash";
}

/**
 * Whether a request is the person's override (M102 spec 12): the phone's own send or command with the
 * rows hash the person saw and `override`. A held request, a walky talky message, a view's send, a
 * steer and a sign-in code never are, whatever they carry.
 */
function overrideAsked(request: SendRequest): boolean {
  if (request.override !== true || request.fromPhone !== true || request.rowsHash === undefined) return false;
  if (request.mode !== "send" && request.mode !== "command") return false;
  return request.secret !== true && request.view === undefined && request.when !== "steer" && request.draftHolds !== true;
}

/**
 * The refusal of an override (`stale_surface`, `menu_open`): nothing typed, the rows now and their hash, the
 * key pad offered. `past: false` is a refusal no override can pass (the blind road's guards, 2026-11-25): it
 * carries no rows hash, so nothing binds a "Send anyway" to it, and the phone's card offers none.
 */
function overrideRefusal(reason: "stale_surface" | "menu_open", snap: Snap, detail: string, sign?: MenuSign, past = true): Ended {
  const win = bottomWindow(snap.texts);
  const note: EndNote = { surface: snap.surface, framed: snap.frame !== null, rows: snap.texts.slice(win.first, win.end), offers: ["keys"], detail };
  if (past) note.rowsHash = snap.rowsHash;
  // The blind road names which sign it read and where (never the row's text): the receipt keeps it.
  if (sign !== undefined) note.menuSign = { kind: sign.kind, row: sign.row };
  return new Ended("refused", reason, note);
}

/**
 * The generic menu sign on a read (menu-sign.ts). A box the reader found counts only while the reader
 * saw no dialog (modal none, or a weak cue): its rows, a notice the profile names over it and the named
 * footer rows under it are left out. On an unreadable read the whole bottom window is read.
 *
 * `turnRows` are the profile's running rows (`idle.runningRows`). On a read whose turn runs, a row over
 * or under the box that is a running sign (one of those, or the generic spinner and interrupt hint) is
 * the turn's status and is left out too: its "esc to cancel" names the key that stops the turn, not a
 * menu's. Every other row is read as before, so a menu drawn during a turn still shows its sign.
 */
function menuSignOf(snap: Snap, turnRows: readonly string[] = []): MenuSign | null {
  return menuSign(snap.texts, menuBoxOf(snap, turnRows));
}

function menuBoxOf(snap: Snap, turnRows: readonly string[] = []): MenuBox | null {
  const { frame, surface } = snap;
  if (frame === null || (surface.modal !== "none" && surface.modal !== "unknown")) return null;
  const skip = new Set<number>();
  for (let i = frame.interior.first; i <= frame.interior.last; i++) skip.add(i);
  if (snap.notice !== null) for (let i = snap.notice.first; i <= snap.notice.end; i++) skip.add(i);
  for (const hit of frame.volatile.named) skip.add(hit.row);
  if (surface.turn === "running") for (const i of turnStatusRows(snap.texts, frame, turnRows)) skip.add(i);
  return { top: frame.top, skip };
}

/** The rows over and under a box that are running signs: the generic ones, or one of the profile's `turnRows`. */
function turnStatusRows(texts: readonly string[], frame: Frame, turnRows: readonly string[]): number[] {
  const signs = turnRows.map((source) => new RegExp(source, "u"));
  const rows: number[] = [];
  for (let i = 0; i < texts.length; i++) {
    if (i >= frame.top && i <= frame.bottom) continue;
    const text = texts[i]!.trimEnd();
    if (text.length > 0 && (isRunningRow(text) || signs.some((sign) => sign.test(text)))) rows.push(i);
  }
  return rows;
}

/** The detail of a command refused because the turn runs. */
const COMMAND_IN_TURN = "A command waits until the turn ends.";
/** The detail of a command the profile never lets wait in a turn (`keys.neverHeld`). */
const NEVER_HELD = "Collie does not queue this command during a turn. Send it when the turn ends.";

/**
 * The profile's entry in `keys.neverHeld` that a text matches, or null. A one-character entry (`!`)
 * matches every line that starts with it; a longer one matches the command word alone or followed by
 * a space (`/clear`, `/clear all`, never `/clearly`).
 */
export function neverHeldEntry(text: string, match: ProfileMatch | null): string | null {
  const list = match?.profile.keys.neverHeld ?? [];
  const t = text.trim();
  for (const entry of list) {
    if (entry.length === 1 ? t.startsWith(entry) : t === entry || (t.startsWith(entry) && /\s/u.test(t.charAt(entry.length)))) return entry;
  }
  return null;
}

/**
 * The profile's entry in `keys.commandsRunInTurn` that a command matches, or null: the command word
 * alone or followed by white space (`/goal`, `/goal pause`, never `/goals`), on one line: a text with a line break matches nothing. Only where the profile may
 * be trusted with a running turn at all ({@link turnTrusted}): a version the binary reported, on a range
 * that is not revoked. A provisional version borrows the list as it borrows the queue key; an unread
 * version or a revoked range matches nothing, so such a command is held as before.
 */
export function runsInTurnEntry(text: string, match: ProfileMatch | null): string | null {
  if (!turnTrusted(match)) return null;
  // One line only: a text with a line break is not the command the harness runs at once, so it takes the hold or queue path.
  if (/\r|\n/u.test(text)) return null;
  const t = text.trim();
  for (const entry of match.profile.keys.commandsRunInTurn ?? []) {
    if (t === entry || (t.startsWith(entry) && /\s/u.test(t.charAt(entry.length)))) return entry;
  }
  return null;
}
/** The words for a step in {@link boundDetail}: what the step waits for. */
function phaseWords(phase: string): string {
  switch (phase) {
    case "s0":
      return "S0, the two reads of the box";
    case "probe":
      return "the probe";
    case "write":
      return "the write";
    case "s1":
      return "S1, the read of the typed text";
    case "commit":
      return "the submit key";
    case "s2":
      return "S2, the wait for the box to take the text";
    case "clear":
      return "the clear of the box";
    default:
      return phase;
  }
}

/**
 * The detail of a send that ran past its bound (#594): the step it was in, how long that step had run,
 * and the gaps of the steps before it, so a report says which one used the time. The `profile` gap
 * (the version read before S0) is named too, though the bound no longer counts it.
 */
function boundDetail(state: RunState, now: number): string {
  const phase = phaseWords(state.phase);
  const spent = Object.entries(state.gaps).map(([step, ms]) => `${step} ${String(ms)} ms`);
  spent.push(`${state.phase} ${String(Math.max(0, now - state.stepStart))} ms so far`);
  return `The send ran past its bound at ${phase} (${spent.join(", ")}).`;
}

/** The detail of a held send (M56 spec 15): the harness cannot take it during the turn, so Collie keeps it. */
const HELD = "The agent is working. Collie keeps this and sends it when the turn ends.";
/** The detail of a send refused in the launch window: the harness starting in the pane has drawn no input box yet. */
function notStartedDetail(match: ProfileMatch | null): string {
  return `The pane shows no ${match?.profile.id ?? "agent"} input box yet; it may still be starting. Nothing was typed.`;
}
/** The detail of a send held because the box was not free or would not hold still: no turn was read. */
const HELD_BOX = "The input box is not free. Collie keeps this and sends it when the box is free.";
/** The line of a held send that ended because its pane closed. */
const HELD_PANE_GONE = "The pane closed before the held text could go out.";
/** The detail of a marked send held because the box holds a draft (M62 spec 02). */
const HELD_DRAFT = "The box holds a draft. Collie keeps this and sends it when the box is empty.";
/** The detail of a send held for a turn only because the version could not be read (#594). */
const HELD_VERSION_UNREAD = "The agent is working, and Collie could not read this agent's version. Collie keeps this and sends it when the turn ends. Run collie doctor to see why.";
/** The detail a held answer carries, by what it was held for. */
function heldDetail(end: Ended): string {
  if (end.extra.detail === HELD_BEHIND) return HELD_BEHIND;
  if (end.extra.detail === TURN_VERSION_UNREAD) return HELD_VERSION_UNREAD;
  if (end.reason === "draft_present") return HELD_DRAFT;
  return end.reason === "turn_running" ? HELD : HELD_BOX;
}

/** The cause a held request keeps from the refusal it was held from ({@link holdsEnd} lets only these through). */
function holdCauseOf(end: Ended): HoldCause {
  switch (end.reason) {
    case "turn_running":
    case "not_free":
    case "bound":
    case "draft_present":
    case "probe_failed":
      return end.reason;
    default:
      // holdsEnd holds no other refusal; a box hold is the plain reading if one ever does.
      return "not_free";
  }
}

/**
 * What a poll's Surface says holds a held request now, or null when it says nothing new (the pane reads
 * free, or the turn is unknown): a running turn, something open at the box (a cue or a dialog), or a
 * draft in the box. The turn comes first, as the refusal rules read it.
 */
function causeOf(surface: Surface): HoldCause | null {
  if (surface.turn === "running") return "turn_running";
  if (surface.modal !== "none") return "not_free";
  if (surface.turn === "idle" && surface.composer === "draft") return "draft_present";
  return null;
}
/**
 * Whether an end is a failed probe that left nothing behind (2026-10-17): the only keys were the probe
 * character and the one Backspace of its cleanup, and a read after that Backspace showed the box as at
 * S0. Nothing of the text went in, so the hold queue may take it like a box that was not free.
 */
function cleanProbe(state: RunState, end: Ended): boolean {
  return end.reason === "probe_failed" && end.extra.probeClean === true && probeOnly(state);
}
/** The only keys that left were the probe and the Backspace that took it out again. */
function probeOnly(state: RunState): boolean {
  return state.keys.length === 2 && state.keys[0] === "probe" && state.keys[1] === "Backspace";
}
/**
 * The receipt's line for a send left typed in the box at S1 (2026-10-17): which rule kept Enter back.
 * Only the receipt carries it; the phone's own sentence for `typed_not_submitted` stays.
 */
function typedDetail(reason: SendReason): string | undefined {
  switch (reason) {
    case "changed":
      return "The frame with the typed text was gone, or the rows under the box changed, so Enter was not pressed.";
    case "mismatch":
      return "The box did not hold exactly the typed text, so Enter was not pressed.";
    case "modal_cue":
      return "Something opened at the box after the text was typed, so Enter was not pressed.";
    default:
      return undefined;
  }
}
/** The detail of a typed command whose list over or under the box pointed at another command: Enter would have run that one. */
const LIST_ELSEWHERE = "The command list at the box pointed at another command, so Enter was not pressed.";
/** The detail of a Submit of a typed command whose list under the box points at another command: Enter would run that one. */
const SUBMIT_ELSEWHERE = "The command list at the box points at another command, so Enter was not pressed. Discard the text, or pick the command with the keys.";
/** The detail of a typed command with a typeahead popup open under the box: Enter would act on the popup. */
const POPUP_AT_ENTER = "A popup is open under the box, and Enter would act on it, so Enter was not pressed. Submit the text, or discard it.";
const OCCUPIED_ABOVE = "The rows above the input box do not prove that it has the keys. Check the terminal.";
/** The detail of a send whose S1 read showed a turn that started after S0, one the turn rule would refuse or hold (PR 491). */
const TURN_STARTED = "A turn started while the text was typed, so Enter was not pressed. The text is in the box. Submit it when the turn ends.";

/**
 * Whether a read shows a command typed into the box while the harness's command list under it points
 * at another command ({@link commandListAt}): Enter picks the highlighted entry, so it would run
 * that one. A list whose pointer rests on the typed command ({@link pointsAt}, the profile's `rows`) is
 * its own typeahead and passes; a list with no pointer is left to the cue read.
 */
function listPointsElsewhere(snap: Snap, prefix: string, lines: readonly string[], collapse: RegExp | null, rows: CommandListRows | undefined): boolean {
  // The profile's `notForText` hides a list from the Surface for a path-like text (the file popup stands there),
  // never from this check: a pointer on a row that is no entry of the path itself would be pressed by Enter.
  const list = snap.commandList ?? snap.listAnyText;
  if (list === null || list.pointed === null || snap.frame === null) return false;
  if (!commandBoxMatches(boxText(snap.frame), prefix, lines, collapse)) return false;
  return !pointsAt(list, prefix + lines.join(""), rows);
}

/**
 * Whether a send's Enter waits for two S1 reads that agree on the rows under the box (2026-10-26): a
 * command, on a harness whose profile declares a command list. A list drawn after the first read would
 * otherwise get the Enter, and Enter picks its pointed entry.
 */
function commandSettles(state: RunState): boolean {
  return state.command && state.match?.profile.idle.volatile.below.commandList !== undefined;
}

/** Whether Enter would act on a popup under the box instead of submitting the typed `lines` as they are. */
function popupTakesEnter(snap: Snap, lines: readonly string[]): boolean {
  return snap.popup !== null && !(snap.popup.submitsAsTyped === true && lines.length === 1);
}

/** Whether a read shows no list at the box: no command list, no popup, no pointer cue under the box. */
function noListAtBox(snap: Snap): boolean {
  return snap.commandList === null && snap.listAnyText === null && snap.ownList === null && snap.popup === null && snap.belowCues === "none";
}

/**
 * What two S1 reads of a command must share before Enter: the rows under the box (a list there is what
 * Enter acts on) and the rows of a list over the box, or, where both reads show no list at all, nothing
 * more (a footer may tick there on its own). With no frame, the bottom window.
 */
function settleKey(snap: Snap): string {
  if (snap.frame === null) return `rows:${snap.rowsHash}`;
  if (noListAtBox(snap)) return "none";
  const above = [snap.commandList, snap.listAnyText, snap.ownList].flatMap((list) => (list !== null && list.side === "above" ? [list.first] : []));
  const from = above.length === 0 ? snap.frame.top : Math.min(...above);
  // The chrome rows under the box (an agents panel) tick on their own and are never the list: left out.
  const under = snap.frame.bottom + 1;
  const below = snap.plain.slice(under).map((row, i) => (snap.chrome.has(under + i) ? "" : row));
  return `list:${shortHash([...snap.plain.slice(from, snap.frame.top), "--", ...below].join("\n"))}`;
}

/** The refusal of a send whose box is not free. The phone's tap gets the rows hash with it: the person's override binds to it (M102 spec 12). */
function notFree(state: RunState, s0: Snap): Ended {
  const { surface } = s0;
  return new Ended("refused", "not_free", state.request.fromPhone === true ? { surface, rowsHash: s0.rowsHash, detail: "The input box is not free." } : { surface, detail: "The input box is not free." });
}

/** The detail of a typed send whose box turned out to be another screen's (the agents screen): Enter was held back. */
function otherScreenDetail(screen: string): string {
  return `The typed text went into the ${screen}'s own box, not the conversation's, so Enter was not pressed.`;
}
/** The first half of a failed probe's detail when its character went into another screen's box. */
function probeOtherScreen(screen: string): string {
  return `The probe character went into the ${screen}'s own box, not the conversation's.`;
}
/** The detail of a send held behind earlier held sends on the same pane: it never jumps the queue. */
const HELD_BEHIND = "Earlier messages wait for this pane. Collie sends this after them.";
/**
 * The modes a hold takes: a new text. Submit and Discard name a box that holds text, which a free pane
 * never has, and Add to it names the draft in the box now, which a later free pane does not hold.
 */
/**
 * The command id of a later data try of one send: the record id with a time mark, at most 64 characters
 * (the wire's id shape). Only a WalkyTalky message that its part sent back over a draft is tried again.
 */
export function retryCommandId(recordId: string, now: number, serial: number): string {
  return `${recordId.slice(0, 44)}-d${Math.max(0, Math.floor(now)).toString(36)}${(serial % 46656).toString(36)}`;
}

/** The modes that type the request's text and then press a submit key: the ones the end of a mention matters to. */
const MENTION_TYPED: ReadonlySet<SendMode> = new Set<SendMode>(["send", "command", "append", "replace"]);

/** The regular expression source of a sign, every character taken literally. */
function literal(sign: string): string {
  return sign.replace(/[\\^$.*+?()[\]{}|/-]/gu, "\\$&");
}

/**
 * Whether a text ENDS on a word that keeps the harness's own file list open (ADR 0203, ADR 0208): its last word
 * starts with `opens`, the sign that opens that list, alone, with a path or a partial name, or with a path in
 * double quotes. A text that ends on white space does not: the list follows only the word at the cursor, and a
 * space closed it. The test reads `opens`, never `lead`: Codex's pick writes a plain path (`lead: ""`), and its
 * list still opens on `@`.
 */
export function endsOnMention(text: string, opens: string): boolean {
  return new RegExp(`(?:^|\\s)${literal(opens)}(?:"[^"\\r\\n]+"|[^\\s"]\\S*)?$`, "u").test(text);
}

/**
 * A send whose text ends on a word that keeps the harness's own file list open, on a harness whose profile names
 * `mention.end: "space"` (ADR 0203, ADR 0208): the same request with one space after its text, so that list closes
 * before the submit key, which would otherwise take the list's highlight and send nothing. Every step after this one
 * (the typing, the box compare, the receipt) reads the request with the space. Only a mode that types the text and
 * then submits, and never a sign-in code; any other request, profile or text comes back as it was. The stored
 * record keeps the text the client sent, so a retry of the id still matches it. A harness whose `end` is `submit`
 * needs nothing here: its submit key ignores the list.
 */
export function withMentionEnd(request: SendRequest, match: PaneProfileMatch | null): SendRequest {
  const mention = match?.profile.mention;
  if (mention?.end !== "space" || !MENTION_TYPED.has(request.mode) || request.secret === true) return request;
  return endsOnMention(request.text, mention.opens) ? { ...request, text: `${request.text} ` } : request;
}

/**
 * A `command` whose text starts with the sign that opens the harness's file list, on a harness whose profile does
 * not reserve that sign (ADR 0203, ADR 0208): the same request as a plain `send`. A client that cannot see the
 * profile (the web's `COMMAND_LEADS` holds `@` for every harness) marks `@README.md` a command; on such a harness
 * the sign only opens the harness's file list and the text is a message, so it commits as one. The test reads
 * `opens`, so Codex (a plain-path `lead`, a list on `@`) gets the same answer as the others. The bridge decides it
 * from profile data, so every client gets one answer. The stored record keeps the mode the client sent.
 */
export function mentionAsMessage(request: SendRequest, match: PaneProfileMatch | null): SendRequest {
  const profile = match?.profile;
  const opens = profile?.mention?.opens;
  if (request.mode !== "command" || profile === undefined || opens === undefined) return request;
  if (reservedLead(request.text, profile.reservedLeads) !== null || !request.text.trimStart().startsWith(opens)) return request;
  return { ...request, mode: "send" };
}

const HOLDABLE: ReadonlySet<SendMode> = new Set<SendMode>(["send", "command", "replace"]);
/** The modes that join the end of a pane's queue: a new message or command the person typed. */
const JOINS: ReadonlySet<SendMode> = new Set<SendMode>(["send", "command"]);
/**
 * The refusals at a release that mean "not yet" rather than "no": the pane read free on the poll but not
 * at S0 (a turn began again, a dialog drew, someone typed at the desk) or another send held the lock.
 * Nothing was typed. The request goes back to its place, at most {@link HOLD_TRIES} times.
 */
const NOT_YET: ReadonlySet<SendReason> = new Set<SendReason>(["turn_running", "busy", "not_free", "draft_present", "bound"]);
/** How often a release may go back to the queue before it ends with the refusal it met. */
const HOLD_TRIES = 5;

/**
 * The detail of a send left typed because the box's own rows read as a list (a cue inside the frame) while the box holds exactly
 * the typed text: nothing opened, the box shape could not be read. The known case is a draft of two lines under a composer shape
 * whose prompt glyph stands on the first row (omp's `claude` shape, omp-gang 04-readers, 2026-10-26).
 */
const BOX_UNREADABLE_DRAFT = "The box shape could not be read: the rows of the box look like a list, though nothing opened. A draft of two or more lines in a composer shape that puts a prompt glyph on its first row is a known gap. Enter was not pressed.";
/** The detail of a send into a turn refused because something is open at the box (a popup over or under it). */
const OPEN_AT_BOX = "Something is open at the input box.";
/**
 * The detail of a queued send whose Enter met a dialog. Measured on Claude Code 2.1.301 (2026-10-16):
 * an Enter that lands 0, 25, 50, 100 or 200 ms after a permission dialog draws answers it with the
 * dialog's first option, so the person must look at the card before answering it again.
 */
const DIALOG_AFTER_ENTER = "A dialog opened as the message went in. Check the card before you answer it.";

/**
 * How far the typed command's own list may scroll the rows above the box ({@link ownCommandList}): its
 * row count. On a short pane the list drawn under the box pushes the whole screen up, the box and the
 * transcript with it (harness lab, tmux 120 x 40, Claude Code 2.1.302, 2026-10-17: a twelve-row list
 * under the box moved the box up eleven rows). The rows that left at the top went into the scrollback;
 * what stays above must still be the same transcript, in order. 0 with no own list.
 *
 * The list's region is taller than its rows. Claude Code 2.1.302 draws blank rows under the list down
 * to a height the pane sets (12 rows and 8 blank on the lab's 40-row tmux pane, 12 and 5 on a 36-row
 * Herdr pane), and the read leaves them out. On a screen whose rows already reach the bottom, the
 * terminal scrolls for those blank rows too: the box moved up 16 rows where the list's rows plus one
 * allowed 13, so every /model sent from such a screen was left typed (`changed`; fix rig, Herdr
 * 120 x 36, 2026-10-17). Those blank rows count too, as the rows S0 drew at the bottom that are blank
 * after the write, but only when the list stands under the box, nothing is drawn under the list, and
 * at least {@link SCROLL_ANCHOR_ROWS} transcript rows still show above to compare.
 *
 * A list under the box counts its footer too (`commandList.footer`): the rows under its last entry are
 * the list's own (the list read takes no other rows there), and they push the screen up as its entries
 * do. On a screen whose status row stood on the last row, a one-entry list with a blank row, a key-hint
 * row and a status row under it moved the box up three rows where its one row plus one allowed two, so
 * every `/compact` sent there was left typed (`changed`; scratch rig, Herdr 120 x 40, 2026-12-08).
 */
function ownListScroll(before: Snap, after: Snap): number {
  const list = after.ownList;
  if (list === null) return 0;
  const rows = list.side === "under" ? Math.max(list.last + 1, contentEnd(after.texts)) - list.first : list.last - list.first + 1;
  if (list.side !== "under" || after.frame === null || contentEnd(after.texts) !== list.last + 1) return rows;
  if (transcriptAbove(after, after.frame).filter((row) => row.trim().length > 0).length < SCROLL_ANCHOR_ROWS) return rows;
  return rows + Math.max(0, contentEnd(before.texts) - contentEnd(after.texts));
}

/** How many non-blank transcript rows must still show above the box before blank rows under a list may count as scroll. */
const SCROLL_ANCHOR_ROWS = 2;

/** {@link aboveUnchanged} for a manual send: the transcript above the box may lose text, never gain it. `topSlack` as in {@link lostTextOnly}. */
function aboveLostOnly(before: Snap, after: Snap, topSlack = 0): boolean {
  if (before.frame === null || after.frame === null) return false;
  return lostTextOnly(transcriptAbove(before, before.frame), transcriptAbove(after, after.frame), topSlack);
}

/** What a manual send asks of a framed pane: no modal cue grew, and the transcript above the box only lost text. */
function manualOutsideUnchanged(before: Snap, after: Snap): boolean {
  return !cueAppeared(before, after) && aboveLostOnly(before, after);
}

/**
 * {@link outsideUnchanged} for a `command`: the transcript above the box only; its popup may fill the
 * rows under it. The transcript may scroll up by as many rows as the box grew, plus one, plus `scroll`.
 */
function aboveUnchanged(before: Snap, after: Snap, scroll = 0): boolean {
  if (before.frame === null || after.frame === null) return false;
  const a = transcriptAbove(before, before.frame);
  const b = transcriptAbove(after, after.frame);
  const grew = after.frame.bottom - after.frame.top - (before.frame.bottom - before.frame.top);
  // The box moved up (its list opened under it, or it grew): the volatile band is a fixed number of rows
  // counted up from the box's top edge, so it now reaches higher and takes the last rows of the transcript
  // into itself. That happens when the transcript is shorter than the pane and blank rows fill the gap
  // over the box: the list takes its room from the blank rows, the transcript stays where it was, and the
  // band, no longer padded by blank rows, covers its last lines (omp 18.12.6, `/plan` with plan mode on,
  // tester 14, 2026-10-25: three lines went into the band). The rows that stay must still be the same,
  // in order, and no row is new: the transcript may end earlier by up to the band's height.
  const bandRows = after.frame.volatile.above === null ? 0 : after.frame.volatile.above.last - after.frame.volatile.above.first + 1;
  const bandMoved = after.frame.top < before.frame.top;
  for (let shift = 0; shift <= Math.max(0, grew) + 1 + scroll; shift++) {
    const tail = a.slice(shift);
    if (tail.length === b.length && tail.every((row, i) => row === b[i])) return true;
    const lost = tail.length - b.length;
    if (bandMoved && lost > 0 && lost <= bandRows && b.some((row) => row.length > 0) && b.every((row, i) => row === tail[i])) return true;
    if (shift > 0 && pinnedScroll(a, b, shift)) return true;
  }
  return false;
}

/**
 * The scroll of {@link aboveUnchanged} under one pinned row: the screen's first row stays where it is,
 * the same text, while the rows under it scroll up by `shift`. Every row under the pinned one must be
 * the row `shift` lower down before, so no row is new; only rows that left at the top are gone. The
 * running-turn compare holds the same rule ({@link aboveScrolled}). Claude Code 2.1.319 over Herdr
 * (lab, 2026-11-07, 215 columns, a full screen): a slash command whose text wraps grows the box one row
 * up, the transcript scrolls one row, and the screen's first row stays blank; read as a changed screen,
 * every long `/subtask` was typed and never submitted.
 */
function pinnedScroll(before: readonly string[], after: readonly string[], shift: number): boolean {
  if (before.length === 0 || after.length < 2 || before[0] !== after[0]) return false;
  const rest = before.slice(1 + shift);
  if (rest.length !== after.length - 1) return false;
  return rest.some((row) => row.length > 0) && rest.every((row, i) => row === after[i + 1]);
}

/** The lines with the first one's lead character cut: a shell line's `!` turns into the box's prompt glyph. */
function withoutLead(lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const first = lines[0]!.trimStart();
  return [first.slice(1).trimStart(), ...lines.slice(1)];
}

/** A mode marker a harness may draw in front of a command's text once it read the lead: `!`, `$`, `>`. */
const MODE_MARKER = /^\s*[^\p{L}\p{N}\s]{1,3}/u;

/**
 * Whether the box holds a command's text: as written, with its lead cut, or with the lead turned into
 * a mode marker in front of the rest (`! echo ok` for `!echo ok`). White space and wrapping are
 * ignored, as in {@link boxMatches}.
 */
export function commandBoxMatches(box: string, prefix: string, lines: readonly string[], collapse: RegExp | null): boolean {
  if (boxMatches(box, prefix, lines, collapse)) return true;
  const rest = withoutLead(lines);
  if (boxMatches(box, prefix, rest, collapse)) return true;
  const marker = MODE_MARKER.exec(box);
  return marker !== null && boxMatches(box.slice(marker[0].length), prefix, rest, collapse);
}

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/u.test(ch);
}

/** A text the write sends as ONE paste (`pasteBlock`): what the harness keeps of it in the box. */
export interface WholePaste {
  /** The image files the harness takes off the paste; each shows as one `image` token before the rest. */
  readonly images: number;
  /** The profile's image token, or null when the profile names none (then `images` is 0). */
  readonly image: RegExp | null;
  /** The text that stays in the paste, as lines, when the harness takes the images off it. */
  readonly lines: readonly string[];
  /**
   * The text as typed, as lines: what the box shows when the harness takes NO image off the paste.
   * Claude Code 2.1.312 attaches an upload path only when the path is the whole paste; a path
   * among other text stays text, on its own row (lab, 2026-10-30, after the field case of
   * 2026-10-29: a two-paragraph message ending its first paragraph with the upload path was typed,
   * read back with the path as text, and never submitted). Equal to `lines` when `images` is 0.
   */
  readonly literal: readonly string[];
  /**
   * The form where the harness took EVERY image-shaped piece of the text (an absolute path with an
   * image extension, in any folder, {@link everyImage}) off the paste: Claude Code 2.1.305 and 2.1.306
   * attach any existing image file a person typed, not only Collie's uploads (pull request #694). The
   * bridge asks the disk about no path a person typed, so it cannot know which of them exist; this
   * form holds when all of them did, by the token count and the fold count. A text where one exists
   * and another does not matches no form, and the send stalls as before. Absent when it equals the
   * `images` form (the text names no image path beyond Collie's own uploads that are still there).
   */
  readonly everyImage?: { readonly images: number; readonly lines: readonly string[] };
  /**
   * The other kept text for the `images` form, as lines: only the taken uploads leave the paste, and
   * the blank pieces and the other image-shaped pieces stay ({@link liftTakenOnly}). Claude Code
   * 2.1.305 keeps a missing file as text (lab, 2026-10-21), and this is the form the protocol
   * accepted before pull request #694, so a box in it proves the send with the same token count and
   * the same exact fold count. Absent when it equals `lines` (no upload taken, or nothing else to keep).
   */
  readonly keptAll?: readonly string[];
  /**
   * False for a paste the harness never folds into its collapse form: a lone upload path
   * ({@link uploadAlone}) is one short line, far under {@link WHOLE_PASTE_MIN_CHARS}, so a fold in
   * its box is not the typed text. Absent: the paste may fold.
   */
  readonly folds?: false;
  /**
   * The collapse form's `lines` group counts the paste's lines, not its line breaks (the profile's
   * `paste.foldLines: "lines"`, opencode: one line folds to `[Pasted ~1 lines]`). Absent: the line
   * breaks, as Claude Code counts them.
   */
  readonly foldsLines?: true;
}

/**
 * One line of at most this many characters is written as before, never as a whole paste: Claude Code
 * inserts a paste this short literally (ADR 0010, the 2026-10-03 addendum: 800 literal, 801 a token).
 */
const WHOLE_PASTE_MIN_CHARS = 800;

function isImageFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether a text goes as ONE paste, and what the box then shows of it; null for the write per line.
 * Only where the profile measured it (`paste.block`), only for a message of more than one line, of
 * more than {@link WHOLE_PASTE_MIN_CHARS} on one line (a dictation is often one long line), holding
 * a character named in `paste.blockChars`, or for a lone upload path of any length ({@link uploadAlone}),
 * and never for a text that starts with a reserved lead: a slash command, a shell line or a file mention keeps
 * the write it has always had, so the harness reads the lead as typed. With the profile's image
 * token, the pieces that are Collie's own uploads (the shape the web adapter's `liftedPaste` reads)
 * and still a file on this disk come off the paste the way the harness takes them (lab, Claude Code
 * 2.1.305: `<text> /shot.jpg` shows `[Image #1][Pasted text #2]`), and the kept text is
 * {@link liftPieces}'s, the one rule in `web/src/lib/upload-path.ts`: without the blank pieces and
 * the other image paths once an image is taken (2.1.306), or with them kept ({@link WholePaste.keptAll},
 * 2.1.305 and the form before #694). An image path a person typed elsewhere is
 * never looked up on the disk; the box may show it taken ({@link WholePaste.everyImage}) or kept as
 * text (`literal`), and any other box stalls the send instead of guessing (ADR 0010, 2026-12-02).
 */
export function wholePaste(match: ProfileMatch | null, lines: readonly string[], imageFile: (path: string) => boolean = isImageFile): WholePaste | null {
  const paste = match?.profile.paste;
  if (match === null || paste?.block !== true) return null;
  const alone = uploadAlone(match, lines, imageFile);
  if (alone !== null) return alone;
  const text = lines.join("\n");
  const hasBlockChar = paste.blockChars !== undefined && [...paste.blockChars].some((ch) => text.includes(ch));
  if (lines.length === 1 && text.length <= WHOLE_PASTE_MIN_CHARS && !hasBlockChar) return null;
  if (reservedLead(lines[0] ?? "", match.profile.reservedLeads) !== null) return null;
  const counted: Pick<WholePaste, "foldsLines"> = paste.foldLines === "lines" ? { foldsLines: true } : {};
  if (paste.image === undefined) return { images: 0, image: null, lines, literal: lines, ...counted };
  const image = new RegExp(paste.image, "uy");
  // Only an upload path is checked on the disk: Collie wrote that file itself.
  // Asked once per piece, though two forms read the answer.
  const files = new Set(pastePieces(text).map((piece) => piece.trim()).filter((piece) => isUploadImagePath(piece) && imageFile(piece)));
  const taken = (piece: string): boolean => files.has(piece);
  const own = liftPieces(text, taken);
  const rest = liftTakenOnly(text, taken);
  const every = liftPieces(text, everyImage);
  const typed: Pick<WholePaste, "everyImage"> = every.images > own.images ? { everyImage: { images: every.images, lines: every.text.split("\n") } } : {};
  const older: Pick<WholePaste, "keptAll"> = own.images > 0 && rest.text !== own.text ? { keptAll: rest.text.split("\n") } : {};
  return { images: own.images, image, lines: own.images === 0 ? lines : own.text.split("\n"), literal: lines, ...older, ...typed, ...counted };
}

/**
 * A message that is nothing but the path of one saved upload (a screenshot sent with no words): the
 * whole text, trimmed, is one piece in Collie's upload shape ({@link isUploadImagePath}, the shape
 * `startsWithUploadPath` reads for the reserved lead) and still a file on this disk. Its one paste
 * is the whole paste, so the harness may attach it: Claude Code 2.1.312 shows `[Image #1]` and
 * nothing else (live check 2026-10-30, release 1.25.0: a 94-character path ended
 * typed_not_submitted, `mismatch`, because one short line was compared only as its literal text).
 * The image form holds the token and no text; the literal form (`literal`) holds the path as typed,
 * for a version that keeps it as text. Either form is exactly the typed text; anything else fails.
 * Null for any other text, and on a profile with no image token. Not tied to `pasteBlock`: one line
 * is one paste on every multiplexer (the write per line), so tmux reads it the same way.
 */
export function uploadAlone(match: ProfileMatch | null, lines: readonly string[], imageFile: (path: string) => boolean = isImageFile): WholePaste | null {
  const image = match?.profile.paste?.image;
  if (image === undefined || lines.length !== 1) return null;
  const path = (lines[0] ?? "").trim();
  if (pastePieces(path).length !== 1 || !isUploadImagePath(path) || !imageFile(path)) return null;
  return { images: 1, image: new RegExp(image, "uy"), lines: [""], literal: lines, folds: false };
}

/**
 * The tail half of the box compare, for a box at its scroll height (omp gang, 2026-10-25): the box
 * shows the END of the typed text, white space and wrapping ignored as in {@link boxMatches}, and less
 * than all of it. Every character the box shows must stand at the end of the text, in order, and the
 * last one must be the text's last: what is in view is compared as strictly as a box that fits.
 */
export function boxMatchesTail(box: string, prefix: string, lines: readonly string[]): boolean {
  // A view with no text (blank rows only) proves nothing: a scrolled box's head may hold anything.
  const seen = wsFree(box);
  const typed = wsFree(prefix + lines.join(""));
  return seen.length > 0 && seen.length < typed.length && typed.endsWith(seen);
}

/**
 * Whether a framed box holds the typed text: `all` of it ({@link boxMatches}), or, on a box at the
 * height where its profile scrolls the draft (`idle.frame.scroll` keeps the last rows,
 * {@link Frame.scrolled}), its `tail` ({@link boxMatchesTail}); null otherwise. A box that shows fewer
 * rows than that height shows its whole draft, so it is never compared by its tail. A whole paste with
 * no lifted images (`whole.images === 0`) that the harness kept literal and scrolled (agy 1.5.30 keeps
 * 3 paragraphs of 800 characters literal and scrolls them to `> ↑ N more lines`) is compared by its tail
 * the same way; a paste with lifted images is not.
 */
function boxHolds(frame: Frame, prefix: string, lines: readonly string[], collapse: RegExp | null, whole: WholePaste | null): "all" | "tail" | null {
  const box = boxText(frame);
  // A scrolled box whose rows in view hold no text confirms nothing, by the whole compare or the tail.
  if (frame.scrolled === true && wsFree(box).length === 0) return null;
  if (boxMatches(box, prefix, lines, collapse, whole)) return "all";
  return frame.scrolled === true && (whole === null || whole.images === 0) && boxMatchesTail(box, prefix, lines) ? "tail" : null;
}

/**
 * Whether the box text equals `prefix` then each line, white space and wrapping ignored. A line may
 * also show as the profile's collapse form (a long paste the harness folded), whose line count, if it
 * carries one, must say one line: each written line is its own write. A text written as ONE paste
 * (`whole`) first shows its image tokens, then may stand as one collapse form for all of it, whose
 * line count is exactly the line breaks the kept text holds (Claude Code counts `+M lines` as the
 * `\n`s in the paste; lab, 2.1.304), or its lines where the profile says the harness counts so
 * (`paste.foldLines`, {@link WholePaste.foldsLines}: opencode, #749), or else lands literally, never
 * one line of it folded. Its tokens
 * are read with white space taken out, since the box may wrap inside one. Without `whole` none of this
 * is read: a profile that writes per line keeps the rule above.
 */
export function boxMatches(box: string, prefix: string, lines: readonly string[], collapse: RegExp | null, whole: WholePaste | null = null): boolean {
  if (boxMatchesForm(box, prefix, lines, collapse, whole)) return true;
  // A paste the protocol expected to lose its images may have kept them as text: Claude Code 2.1.305
  // took an upload path out of a text (the `images` form above), 2.1.312 leaves it in unless the path
  // is the whole paste (`literal`). Both forms hold exactly the typed text, so either proves the box;
  // a box that holds neither still fails.
  if (whole === null) return false;
  if (whole.images > 0 && boxMatchesForm(box, prefix, whole.literal, collapse, { ...whole, images: 0, lines: whole.literal })) return true;
  // The uploads taken and every other piece kept, blank pieces and missing image files too (2.1.305,
  // the form staging accepted before #694): the same tokens, then exactly that kept text.
  const kept = whole.keptAll;
  if (kept !== undefined && boxMatchesForm(box, prefix, kept, collapse, { ...whole, lines: kept })) return true;
  // Every image path of the text taken, the ones a person typed outside the uploads too (#694): as
  // many image tokens as the text has image paths, then exactly the text the harness kept.
  const every = whole.everyImage;
  return every !== undefined && boxMatchesForm(box, prefix, every.lines, collapse, { ...whole, images: every.images, lines: every.lines });
}

/** Whether a fold token's character count matches `raw` in either UTF-16 units or Unicode code points. */
function charsMatch(got: number, raw: string): boolean {
  return got === raw.length || got === [...raw].length;
}

/** Whether the box shows a beginning of the typed text and less than all of it (white space aside): the harness has not drawn the rest yet. */
export function stillArriving(box: string, prefix: string, lines: readonly string[]): boolean {
  const seen = wsFree(box);
  const typed = wsFree(prefix + lines.join(""));
  return seen.length < typed.length && typed.startsWith(seen);
}

/** Whether the box itself proves the whole typed text: it holds every character, or one fold that names their exact count. */
export function provenWhole(box: string, prefix: string, lines: readonly string[], collapse: RegExp | null): boolean {
  if (wsFree(box) === wsFree(prefix + lines.join(""))) return true;
  if (collapse === null || lines.length !== 1) return false;
  const fold = new RegExp(`^(?:${collapse.source})$`, collapse.flags.replace(/[gy]/gu, "")).exec(box.trim());
  const count = fold?.groups?.chars;
  return count !== undefined && charsMatch(Number(count), prefix + lines[0]!);
}

/** {@link boxMatches} for one form of the box: the images taken off (`whole.images`) or none. */
function boxMatchesForm(box: string, prefix: string, lines: readonly string[], collapse: RegExp | null, whole: WholePaste | null): boolean {
  let p = 0;
  const skip = (): void => {
    while (isSpace(box[p])) p++;
  };
  const eat = (part: string): boolean => {
    let q = p;
    for (const ch of wsFree(part)) {
      while (isSpace(box[q])) q++;
      if (!box.startsWith(ch, q)) return false;
      q += ch.length;
    }
    p = q;
    return true;
  };
  const eatCollapse = (line: string): boolean => {
    if (collapse === null) return false;
    skip();
    collapse.lastIndex = p;
    const m = collapse.exec(box);
    if (m === null || m.index !== p) return false;
    const lineCount = m.groups?.lines;
    if (lineCount !== undefined && Number(lineCount) > 1) return false;
    const charCount = m.groups?.chars;
    if (charCount !== undefined && !charsMatch(Number(charCount), line)) return false;
    p += m[0].length;
    return true;
  };
  if (!eat(prefix)) return false;
  if (whole !== null) {
    const expected = whole.foldsLines === true ? lines.length : lines.length - 1;
    const joined = lines.join("\n");
    const expectedChars = joined.length;
    const expectedCodePoints = [...joined].length;
    const foldMatches = (m: RegExpExecArray | null, squeezed: boolean): boolean => {
      if (m === null) return false;
      const count = m.groups?.lines;
      if (count !== undefined) return Number(count) === expected;
      const chars = m.groups?.chars;
      if (chars !== undefined) {
        if (!squeezed) return charsMatch(Number(chars), joined);
        const n = m.groups?.n;
        if (n === undefined) return charsMatch(Number(chars), joined);
        const digits = n + chars;
        return [String(expectedChars), String(expectedCodePoints)].some((want) => digits.endsWith(want) && digits.length > want.length);
      }
      return lines.length === 1;
    };
    // First match with word-boundary spaces preserved (normalized to one space), so adjacent numeric
    // groups separated by a space (agy's `#5 1001 chars`) never collide before checking the count.
    const spaced = box.slice(p).trim().replace(/\s+/gu, " ");
    let sp = 0;
    const takeSpaced = (token: RegExp | null): RegExpExecArray | null => {
      if (token === null) return null;
      while (sp < spaced.length && spaced[sp] === " ") sp++;
      const sticky = new RegExp(token.source, "uy");
      sticky.lastIndex = sp;
      const m = sticky.exec(spaced);
      if (m !== null) sp += m[0].length;
      return m;
    };
    let imagesOk = true;
    for (let i = 0; i < whole.images; i++) {
      if (takeSpaced(whole.image) === null) {
        imagesOk = false;
        break;
      }
    }
    if (imagesOk) {
      const m = whole.folds === false ? null : takeSpaced(collapse);
      if (m !== null && sp === spaced.length) return foldMatches(m, false);
    }
    // The tokens are read with all white space taken out, the box's and the pattern's: the box may wrap
    // inside a token (`+9 li` / `nes]`, ADR 0010).
    let squeezed = "";
    const at: number[] = [];
    for (let i = p; i < box.length; i++) {
      if (isSpace(box[i])) continue;
      squeezed += box[i];
      at.push(i);
    }
    at.push(box.length);
    let q = 0;
    const take = (token: RegExp | null): RegExpExecArray | null => {
      if (token === null) return null;
      const bare = new RegExp(token.source.replaceAll(" ", ""), "uy");
      bare.lastIndex = q;
      const m = bare.exec(squeezed);
      if (m !== null) q += m[0].length;
      return m;
    };
    for (let i = 0; i < whole.images; i++) if (take(whole.image) === null) return false;
    const after = q;
    const m = whole.folds === false ? null : take(collapse);
    if (m !== null && q === squeezed.length && foldMatches(m, true)) return true;
    p = at[after]!;
  }
  for (const line of lines) {
    const at = p;
    if (eat(line)) continue;
    p = at;
    // A whole paste folds whole or lands literally, never one line of it.
    if (whole !== null || !eatCollapse(line)) return false;
  }
  skip();
  return p === box.length;
}

/** Where the probe character landed on a pane with no frame: the row and the index in its plain text. */
interface Landing {
  readonly row: number;
  readonly index: number;
  /** The plain text of that row with the probe in it. */
  readonly probed: string;
  /** The probe's length in UTF-16 units. */
  readonly width: number;
}

/** The part of the probed row after the probe: what stays right of the typed text. */
function afterProbe(landing: Landing): string {
  return landing.probed.slice(landing.index + landing.width);
}

/**
 * Whether every row under `row` in `before` still reads the same in `after`, or went blank: a hint
 * that hides once the box holds a character. By default rows are matched by screen row: a read is
 * the viewport, so row i is the same screen row in both, and a harness with no frame keeps its
 * footer there while the box grows upward. A multiplexer may leave out the trailing blank rows
 * (Herdr's pane read does, live on Codex 0.163.0 once its hint row hid), so the two reads may differ
 * in length; a row a read left out is blank. `offset` moves the match when the box itself moved. A
 * row that shows other text fails: a list under a search field that narrows to the typed text is
 * not a hint.
 */
function belowHeldOrBlank(before: readonly string[], after: readonly string[], row: number, offset = 0): boolean {
  const end = Math.max(before.length, after.length - offset);
  for (let i = row + 1; i < end; i++) {
    const now = after[i + offset] ?? "";
    if (now.trim().length > 0 && wsFree(now) !== wsFree(before[i] ?? "")) return false;
  }
  return true;
}

/** How many times `needle` stands in the rows. */
function countIn(rows: readonly string[], needle: string): number {
  let n = 0;
  for (const row of rows) n += row.split(needle).length - 1;
  return n;
}

/**
 * The probe's landing on a pane with no frame: exactly one row of the read changed, inside the bottom
 * window, and the change is the probe character put in (blanks next to it may appear where a faint
 * placeholder stood). Null on anything else.
 *
 * With `freeBelow` (a manual send) see {@link looseLanding}.
 */
export function probeLanding(before: readonly string[], after: readonly string[], probe: string, options: { readonly freeBelow?: boolean } = {}): Landing | null {
  if (options.freeBelow === true) return looseLanding(before, after, probe);
  const endA = contentEnd(before);
  const endB = contentEnd(after);
  const end = Math.max(endA, endB);
  let changed = -1;
  for (let i = 0; i < end; i++) {
    if ((before[i] ?? "") === (after[i] ?? "")) continue;
    if (changed >= 0) return null;
    changed = i;
  }
  if (changed < 0 || changed < end - CLUSTER_ROWS) return null;
  const was = before[changed] ?? "";
  const now = after[changed] ?? "";
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head++;
  let tail = 0;
  while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  if (was.length - head - tail !== 0) return null;
  const put = now.slice(head, now.length - tail);
  if (put.trim() !== probe) return null;
  return { row: changed, index: head + put.indexOf(probe), probed: now, width: probe.length };
}

/**
 * The probe's landing on a pane with no frame, for a manual send. The probe stands exactly once more
 * in the read than at S0, on the lowest row of the bottom window that holds one more than before:
 * the landing row. Its text up to the probe (blanks cut) must start the row S0 had there, or a row
 * of S0 lower down when rows above vanished and moved the box up; what followed on that row may
 * change. The rows above may only lose text (a welcome picture that hides once the box holds a
 * character, live on a fresh Codex 0.163.0), never gain it. A row under it may go blank (the hint
 * row Codex 0.162.1 and 0.163.0 hide), never show other text. `row` is the landing row in S0's rows.
 */
function looseLanding(before: readonly string[], after: readonly string[], probe: string): Landing | null {
  if (countIn(after, probe) !== countIn(before, probe) + 1) return null;
  const win = bottomWindow(after);
  let row = -1;
  for (let i = win.end - 1; i >= win.first && row < 0; i--) if (countIn([after[i] ?? ""], probe) > countIn([before[i] ?? ""], probe)) row = i;
  if (row < 0) return null;
  const now = after[row]!;
  const index = now.indexOf(probe);
  const head = now.slice(0, index).trimEnd();
  for (let from = row; from < contentEnd(before); from++) {
    if (!(before[from] ?? "").startsWith(head)) continue;
    if (!lostTextOnly(before.slice(0, from), after.slice(0, row))) continue;
    if (!belowHeldOrBlank(before, after, from, row - from)) continue;
    return { row: from, index, probed: now, width: probe.length };
  }
  return null;
}

/**
 * Whether a failed probe left its character where one Backspace takes it out: it stands exactly once
 * in the read, and in the box. With a frame that is the interior; with none it is a row of the bottom
 * window that reads as it did at S0 once the character is cut, the landing row.
 */
export function probeInBox(s0: { readonly plain: readonly string[] }, now: { readonly texts: readonly string[]; readonly plain: readonly string[]; readonly frame: Frame | null }, probe: string): boolean {
  if (countIn(now.texts, probe) !== 1) return false;
  const row = now.texts.findIndex((text) => text.includes(probe));
  if (now.frame !== null) return row >= now.frame.interior.first && row <= now.frame.interior.last;
  const win = bottomWindow(now.texts);
  if (row < win.first || row >= win.end) return false;
  return wsFree((now.plain[row] ?? "").replace(probe, "")) === wsFree(s0.plain[row] ?? "");
}

/** The index of the last row with any non-blank character, or -1. */
function lastFilled(rows: readonly string[]): number {
  return rows.findLastIndex((row) => row.trim().length > 0);
}

/** The whole read as one compare string, white space dropped. */
function flat(rows: readonly string[]): string {
  return wsFree(rows.join(""));
}

/** On a pane with no frame: the rows as they should read once `typed` stands where the probe stood. */
function predictedRows(base: readonly string[], landing: Landing, typed: string): string[] {
  const rows = [...base];
  rows[landing.row] = landing.probed.slice(0, landing.index) + typed + afterProbe(landing);
  return rows;
}

/**
 * S1 of a manual send on a pane with no frame: the lowest row of the bottom window from which the
 * read goes on with the landing row up to the probe's spot and then the typed text (wrapped or not)
 * is the box. The rows above it may only lose text against S0's rows above the landing row (they
 * may scroll up, a welcome picture may hide), never gain it. What follows the text on that row may
 * differ, and a row under it may go blank (a hint that hides).
 */
function typedOnLanding(s0: readonly string[], now: readonly string[], landing: Landing, typed: string): boolean {
  if (!belowHeldOrBlank(s0, now, landing.row)) return false;
  const line = flat([landing.probed.slice(0, landing.index) + typed]);
  const win = bottomWindow(now);
  for (let row = win.end - 1; row >= win.first; row--) {
    if (!flat(now.slice(row)).startsWith(line)) continue;
    return lostTextOnly(s0.slice(0, landing.row), now.slice(0, row));
  }
  return false;
}

/**
 * S2 of a manual send on a pane with no frame: the landing row as S0 read it (the empty box) stands
 * again in the bottom window, and from that row down nothing holds the typed text. The transcript
 * above it may now show the text as the person's message. A landing row that read blank at S0 proves
 * nothing and never passes here.
 */
function emptyBoxBack(s0: readonly string[], now: readonly string[], landing: Landing, typed: string): boolean {
  return emptiedTo(s0[landing.row] ?? "", now, typed);
}

/**
 * Whether a row of the bottom window reads as `empty` (the box with nothing in it: its prompt glyph,
 * a placeholder's plain part) and from that row down nothing holds the typed text. An empty form that
 * is blank proves nothing and never passes.
 */
function emptiedTo(emptyRow: string, now: readonly string[], typed: string): boolean {
  const empty = wsFree(emptyRow);
  if (empty.length === 0) return false;
  const win = bottomWindow(now);
  for (let i = win.end - 1; i >= win.first; i--) {
    if (wsFree(now[i] ?? "") !== empty) continue;
    return !flat(now.slice(i)).includes(flat([typed]));
  }
  return false;
}

/** Where a text stands in a read with no frame: its row, and the row's plain text before it (the box's head). */
interface Located {
  readonly row: number;
  readonly head: string;
  /** The text as it was found: as written, with a command's lead cut, or only its first characters when the box holds a different text. */
  readonly text: string;
  /** True when only the start of the text stands there: the box holds a different text than the one asked for. */
  readonly partial: boolean;
}

/** The shortest start of `text` that is `length` characters long with white space dropped. */
function startOf(text: string, length: number): string {
  let out = "";
  for (const ch of text) {
    if (flat([out]).length >= length) break;
    out += ch;
  }
  return out;
}

/** How many leading characters `a` and `b` share. */
function sharedStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * The lowest spot of the bottom window where the read goes on with `text` (wrapped or not, white space
 * ignored): on a pane with no frame, the box that holds a text typed earlier. Null when it stands
 * nowhere there. With `partial`, a spot that goes on with the start of the text counts too, when that
 * start is at least two characters and at most two short of the whole text: the box a person's own
 * Backspace shortened. A row that shares less (a footer that starts alike) is not the box.
 * The lowest row wins, so an echo of the same text higher up (the harness's history) never beats the box.
 */
export function locateText(plain: readonly string[], text: string, partial = false): Located | null {
  const want = flat([text]);
  if (want.length === 0) return null;
  const first = [...want][0]!;
  const least = partial ? Math.min(want.length, Math.max(2, want.length - 2)) : want.length;
  const win = bottomWindow(plain);
  for (let row = win.end - 1; row >= win.first; row--) {
    const line = plain[row] ?? "";
    let best: { index: number; shared: number } | null = null;
    for (let i = line.indexOf(first); i >= 0; i = line.indexOf(first, i + 1)) {
      const shared = sharedStart(flat([line.slice(i), ...plain.slice(row + 1, win.end)]), want);
      if (shared >= least && (best === null || shared > best.shared)) best = { index: i, shared };
    }
    if (best !== null) return { row, head: line.slice(0, best.index), text: best.shared === want.length ? text : startOf(text, best.shared), partial: best.shared < want.length };
  }
  return null;
}

// ── The run ──────────────────────────────────────────────────────────────────────────────────────

interface RunState {
  readonly request: SendRequest;
  /** The person overrode a stop: the phone's commit passed the manual gate (M102 spec 01). Set in `gateManual` only. */
  overrode: boolean;
  readonly record: SendRecord;
  readonly target: SendTarget;
  readonly match: PaneProfileMatch | null;
  readonly lockKey: string;
  /** The request's bound. Emptying a long draft moves it later by its own bound ({@link SendProtocol.stretch}). */
  deadline: number;
  readonly marks: { s0: Snap | null; s1: Snap | null; s2: Snap | null };
  readonly gaps: Partial<Record<SendStep, number>>;
  readonly keys: string[];
  probed: boolean;
  /** When the run last typed its probe character: a pending one's life runs from there ({@link SendDeps.deaf}). */
  probeAt?: number;
  /** The time the probe's writes took so far, outside its read bound ({@link SendProtocol.probeWrite}). */
  probeWriteMs?: number;
  /** The newest read came back marked partial (`MuxGrid.partial`) and was taken as no read. */
  partialRead?: boolean;
  /**
   * The multiplexer took the submit keys and did not confirm them in time (`unconfirmed`): the keys may
   * still land, so the send is no `typed_not_submitted` and they are never sent again. The S2 read
   * decides ({@link SendProtocol.awaitSent}); this is the multiplexer's own sentence. Null otherwise.
   */
  enterUnconfirmed: string | null;
  /** The screen at S0 took the manual Send (no frame found, an unreadable overlay, a weak cue): the probe and S1 compare less. */
  manual: boolean;
  /** The pane has no profile: the text went in blind, with no read ({@link SendProtocol.blindSend}). */
  blind: boolean;
  /**
   * A harness is starting in the pane ({@link SendDeps.starting}): `match` is its profile (the pane's
   * own, or the starting harness's on a pane with none), and nothing is typed or pressed until S0 finds
   * its input box. {@link RunState.startingNamed} says whether the pane has a profile of its own.
   */
  starting: boolean;
  /** The pane has a profile of its own: a dialog the profile lifts keeps its own path in the window. */
  startingNamed: boolean;
  /**
   * The pane's generation this run holds to: the accepted one, or the one a move that only named the
   * send's own harness brought ({@link SendProtocol.checkGeneration}).
   */
  generation: string;
  /** The text is a command: sent as one, or a draft that starts with a reserved lead (Submit and Discard of a command). */
  command: boolean;
  /** The text went, or a draft stands, as ONE paste ({@link wholePaste}); null for the write per line. */
  whole: WholePaste | null;
  /**
   * The confirmed commit of a digit a notice over the empty box printed ({@link SendProtocol.gateSend}):
   * no probe, the digit alone, no submit key; the notice taking it is the send.
   */
  noticeKey: boolean;
  /** A Submit or Discard found the box holding another text than the request names (the person's own Backspace shortened it). */
  heldOther: boolean;
  /** A send found the text an earlier send left typed in the box and pressed only the submit key ({@link SendProtocol.finishesOwnText}). */
  finishedOwn?: boolean;
  /**
   * The text write was not confirmed and did not show inside its wait ({@link SendProtocol.unconfirmedWrite}):
   * the send ends `unknown`, and the text may land later. It is remembered like a text left typed, so a
   * send of the same text that finds exactly it in the box presses only the submit key.
   */
  writeUnseen?: boolean;
  /**
   * The box stood at its scroll height and showed only the end of the text: S1 (or Submit and
   * Discard's own check) compared those rows with the end of the text (boxHolds). The receipt says so.
   */
  tailOnly: boolean;
  /** All the box should hold once the text is written: a draft it is added to, then the text. Set at S1. */
  typedText?: string;
  /** S0 read a running turn on a harness that queues, or S2 saw the harness's queued row with the text: the receipt says `queued`. */
  queued: boolean;
  /**
   * The rows above the box moved while Collie typed, on a harness that queues, with everything else
   * held ({@link SendProtocol.aboveMovedInTurn}): a turn the screen does not mark (Claude Code 2.1.301
   * draws no spinner while the answer streams). From there the send takes the queued path; the receipt
   * says `queued` only on S0's running read or the S2 witness.
   */
  streamed: boolean;
  /** Two reads with the same box text saw the rows under the box change (belowMovedAlone): a turn may run. */
  belowMoved: boolean;
  /** When the first of the two agreeing S1 reads of a command was taken ({@link commandSettles}); null for every other send. */
  settledFrom: number | null;
  /** S2 or the late read saw the harness's queued row with the text ({@link showsQueued}). */
  witnessed: boolean;
  /**
   * A turn gate let a command through that the harness runs at once in a turn
   * ({@link runsInTurnEntry}). It rides the turn path's reads (`queued` or `streamed` say how it got
   * there), but the commit presses the command keys and the receipt never says `queued`.
   */
  runsInTurn: boolean;
  /** The read before the latest one, for the compares that ask how the screen moved from read to read. */
  previousRead: Snap | null;
  /** The latest read. */
  lastRead: Snap | null;
  stepStart: number;
  /** The step that runs now (a read's step name, `write`, `commit`): the bound's detail names it ({@link boundDetail}). */
  phase: string;
  /** The run of a held request (M56 spec 15): its `sent` also counts under `held_sent`. */
  released?: boolean;
  /**
   * The run of a Deliver now (M99 spec 05, decision of 2026-11-13): the person chose to hand this
   * WalkyTalky message to the agent by data while their own draft stays in the box. Only the data road
   * runs it; the draft is not asked, everything else is.
   */
  overDraft?: boolean;
  /** The turn gate refused a command the profile never lets wait (`keys.neverHeld`): it is not held either. */
  neverHold?: boolean;
  /** A release met a box that answers the agent's question (`idle.answerPrompt`): it waits, and the try does not count. */
  answerWait?: boolean;
  /** S0 read a sign-in field (`idle.frame.secret`): the text is a secret, named by the phone or not. */
  secretField?: boolean;
  /** The override road typed after a draft in the box (M102 spec 12): the receipt carries `draftSeen`. */
  draftSeen?: boolean;
  /** The override found its own text in the box already and typed nothing: the receipt carries `textAlreadyTyped`. */
  textAlreadyTyped?: boolean;
  /**
   * The blind road's menu sign the person's override went past (2026-11-25): the text went in with no key,
   * and the receipt keeps the sign (`menuSign`, kind and row) so a report shows the person went past it.
   */
  pastSign?: MenuSign;
  /**
   * The blind road's box or footer was what a dead agent left: the pane's live foreground read named its
   * shell (2026-12-04), so the send went on as a shell send. The receipt carries `foreground: "shell"`.
   */
  shellForeground?: boolean;
  /**
   * A release met a box that is still starting: its probe never showed, or an earlier probe character
   * is still pending there (the header). It goes back to its place, the try does not count, and the
   * pane's next free poll that shows the character, or the end of the window, sends it again.
   */
  startWait?: boolean;
  /** A steer (M69) that S0 read into a running turn: the commit presses `keys.steer`, and the reads after it look for the steer witness. */
  steer: boolean;
  /** The steer witness showed after the steer key: the receipt says `steered`. */
  steered: boolean;
  /** The probe proved S0's draft a stale image and S0 read once more (the header): once per request. */
  reread: boolean;
  /** The cursor of the person's draft was walked to its end once ({@link SendProtocol.caretToEnd}). */
  caretMoved: boolean;
  /**
   * The box text a probe proved a placeholder on a read with no styling (the header, M78 spec 06): a
   * later read with no styling whose box shows exactly it reads as the empty box ({@link ghostView}).
   * Null until then, and null again once the text Collie types is that same text.
   */
  ghost: ProvenGhost | null;
  /**
   * A marked send (`draftHolds`, a walky talky delivery) that probed a box which may show its
   * placeholder as a draft (M78 spec 06): the box text it probed, else null. Its end goes back to the
   * hold as `draft_present` whatever the probe proved, and the pane's watch remembers the text.
   */
  placeholderProbe: string | null;
  /** That probe did not tell the placeholder from a draft (it failed); the watch may try the same text again later. */
  placeholderFailed: boolean;
}

/** What the hold queue knows of one pane between polls (M56 spec 15 review). */
interface PaneWatch {
  /** A poll read a running turn since the last release (a hold is made from such a read). */
  sawRunning: boolean;
  /** Polls in a row that read the pane free. */
  freeReads: number;
  /** When the first of those free polls came; null while the run is empty. */
  freeSince: number | null;
  /**
   * A poll itself read a running turn since the last release (a hold's own read does not count). A
   * command that waits for a turn goes on two free polls after such a read; after the hold's read alone
   * its two free polls must span {@link DRAFT_LEFT_MS}.
   */
  pollSawRunning: boolean;
  /** Polls in a row that found no pane. */
  missing: number;
  /**
   * The pane's holds were made from a box that was not free (no turn read), and since then no poll read
   * a running turn and no release ran (2026-10-26). Its cause clears on the first free poll.
   */
  cleared?: boolean;
  /**
   * A marked request held over a draft on a read with no styling, where the profile's placeholder may be
   * any text (M78 spec 06): the box text the polls read, and since when they read it unchanged. Null
   * once a poll reads anything else.
   */
  plainDraft?: { readonly box: string; readonly since: number } | null;
  /** The last box text a marked request's run probed for that, when, and whether the probe failed. */
  placeholderTried?: { readonly box: string; readonly at: number; readonly failed: boolean };
}

/**
 * After a failed placeholder probe (M78 spec 06), how long the hold waits before it probes the same box
 * text again. A probe that proved a draft is never repeated on the same text; a changed text is probed
 * once it held still over {@link DRAFT_LEFT_MS}.
 */
const PLACEHOLDER_RETRY_MS = 30_000;
/** The words of a marked send held because its placeholder probe could not tell the placeholder from a draft. */
const PLACEHOLDER_UNPROVEN = "The box reads as a draft, and the probe could not tell it from the box's placeholder. Collie keeps this and tries again.";

/** Polls in a row a pane must read free, after a running turn, before its oldest held request goes. */
const FREE_POLLS = 2;
/**
 * With no running turn read since the last release: the polls in a row, and the time they must span,
 * before the next held request goes anyway. A released command that starts no turn (/help, /status),
 * or a turn shorter than one poll, then never stalls the queue (review of spec 15, V1).
 */
const QUIET_FREE_POLLS = 5;
const QUIET_FREE_MS = 10_000;
/**
 * A hold made from a box that was not free, with no turn read and no release since (2026-10-26, omp
 * gang three 03-launch headline 6): its cause has cleared once this many polls in a row read the pane
 * idle with an empty box. Its release reads S0 fresh, two reads that must agree, before any key; one that
 * finds the box not free goes back to its place. The quiet rule stays for the requests after a release
 * and the turn rules for a turn a poll read: there a turn may yet draw. An idle pane polls every
 * `pollIdleMs` (12 s), so five quiet polls kept a send held for about 50 s on an idle, empty box.
 */
const CLEARED_FREE_POLLS = 1;
/**
 * A marked request held over a draft (M62 spec 02) goes on two free reads in a row, and the second
 * comes at least this long after the first. The poll ticks on every screen update, so two reads can be
 * a few hundred milliseconds apart, and a draft just submitted reads as an empty box over an idle pane
 * until the agent draws its turn. Field case 2026-10-21 (browser leg case 9, Claude Code on Haiku): two
 * reads about a second after the Enter released the message, the turn showed while it was typed, and
 * it ended `typed_not_submitted(changed)` with the text left in the box. A box the person cleared waits
 * these two seconds; a submitted draft's turn shows inside them and makes it a turn hold.
 */
const DRAFT_LEFT_MS = 2000;
/** Polls in a row with no pane before its held requests end `pane_gone`. */
const MISSING_POLLS = 3;
/**
 * Poll reads in a row, each taken after the row ended, that show the pane's box empty under no modal
 * before a held row that ended `typed_not_submitted` goes ({@link SendProtocol.tickTyped}). Two, as a
 * queued card's idle-and-empty exit (queued.ts `IDLE_EMPTY_POLLS`): one read can be a frame on its way.
 */
const TYPED_GONE_POLLS = 2;
/**
 * The least time between two reads that count for {@link SendProtocol.tickTyped}. A poke after a send
 * takes two reads a few milliseconds apart, and those are one look at the pane, not two.
 */
const TYPED_GONE_GAP_MS = 1500;
/** No typed row goes sooner than this after it ended, so the person sees its card ({@link SendProtocol.tickTyped}). */
const TYPED_GONE_SEEN_MS = 5000;

/** The agent part of a pane generation (`<agent>:<session id>`): a session id that resolves or a /clear keeps it. */
function agentOfGeneration(generation: string): string {
  const at = generation.indexOf(":");
  return at < 0 ? generation : generation.slice(0, at);
}

/** Whether the multiplexer's agent name `agent` is the harness of this profile: its id, or a name the profile lists. */
function namesProfile(profile: Profile | null | undefined, agent: string): boolean {
  if (profile === null || profile === undefined || agent === "") return false;
  return agent === profile.id || (profile.identity.agentNames ?? []).includes(agent);
}

/** The profile a held send reads with: the one its held receipt names, or null for a send held with none (the blind road). */
function heldProfile(record: SendRecord): Profile | null {
  const id = record.receipt?.profileId;
  return id === null || id === undefined ? null : (loadProfiles().get(id) ?? null);
}

type Verdict = "pass" | "wait" | "fail";

/** What an end carries besides its outcome: the screen it saw, the rows hash, a sentence, and whether the pane had a frame. */
interface EndNote {
  surface?: Surface;
  rowsHash?: string;
  detail?: string;
  framed?: boolean;
  cap?: SendCap;
  /** The offers, when an end's own differ from the shared rules (a Submit or Discard to look at again). */
  offers?: SendOffer[];
  /** A failed probe whose one Backspace was read back: the box holds what it held at S0 (2026-10-17). */
  probeClean?: boolean;
  /** S0's two reads differed in grid size ({@link gridSizeOf}): the pane's geometry moved between them (2026-10-26). */
  inFlux?: boolean;
  /** Which rule decided the end, copied onto the answer ({@link SendAnswer.cause}). */
  cause?: SendCause;
  /** An `unknown` whose receipt keeps {@link detail} too (the part's word on a data send). Others keep it on the answer only. */
  keepDetail?: true;
  /** The rows the hash covers, on a refused override (M102 spec 12); the answer only, never the receipt. */
  rows?: readonly string[];
  /** The sign a `menu_open` read (M102 spec 12, either road): its kind and row, on the answer and the receipt. */
  menuSign?: MenuSign;
  /** The draft the offer is over ({@link draftShown}); the answer only, never the receipt, a log or a trace. */
  draftText?: string;
  /** {@link draftText} holds only the first {@link DRAFT_TEXT_MAX} characters of the draft. */
  draftCut?: true;
}

/** The most requests {@link SendProtocol} keeps on the screen road after a dropped data try. */
const DROPPED_KEEP = 256;

/**
 * The line of a data send the part answered `failed` with any reason but the ones that prove nothing
 * was submitted: the part's reason and its own words, and that it may still have arrived. Never the text.
 */
export function partFailedDetail(reason: string | null, detail: string | null): string {
  const why = reason === null ? "no reason" : detail === null ? reason : `${reason}: ${detail}`;
  return `The agent's plugin took this message and reported a failure (${why}). It may still have arrived, so check the session before you send it again.`;
}

/** A receipt being built, field by field. */
type ReceiptDraft = { -readonly [K in keyof SendReceipt]: SendReceipt[K] };

/** A row of the list of recent sends being built, field by field. */
type RowDraft = { -readonly [K in keyof SendReceiptRow]: SendReceiptRow[K] };

/** An answer being built, field by field. */
type AnswerDraft = { -readonly [K in keyof SendAnswer]: SendAnswer[K] };

/**
 * The receipt's words with the colour of the draft they saw (issue 854): when the words say `draft` and
 * one of the run's reads behind that very Surface shows the box text in one colour ({@link inkOf}).
 * Two people asked for it to tell omp's themes apart; it is a colour, never text.
 */
function withInk(words: SurfaceWords, saw: Surface, reads: readonly (Snap | null)[]): SurfaceWords {
  if (words.composer !== "draft") return words;
  const read = reads.find((snap) => snap !== null && snap.surface === saw) ?? null;
  const ink = read === null ? null : inkOf(read);
  return ink === null ? words : { ...words, ink };
}

/** The note of an end that saw `snap`, when it saw one. */
function sawNote(snap: Snap | null, note: EndNote): EndNote {
  if (snap !== null) note.surface = snap.surface;
  return note;
}

/**
 * Whether Submit and Discard would be taken on `surface`, the screen a `typed_not_submitted` answer last saw:
 * a box that holds a draft or nothing under no modal, or a screen the manual road takes. Anything else (a
 * torn read, a dialog, a turn nobody can read) is refused `not_free` by both verbs, so the answer must not
 * offer them (omp-gang three, S1: the offered Submit and Discard answered `not_free`).
 */
function submitDiscardOpen(surface: Surface): boolean {
  if (takesManualSend(surface)) return true;
  return surface.turn !== "unknown" && surface.modal === "none" && (surface.composer === "draft" || surface.composer === "empty");
}

/** The offers of an end: the shared rules, but Submit and Discard only where they would be taken. */
function offersOf(outcome: SendOutcome, reason: SendReason | undefined, framed: boolean, surface: Surface | undefined): SendOffer[] {
  if (outcome === "typed_not_submitted" && surface !== undefined && !submitDiscardOpen(surface)) return ["keys"];
  return offersFor(outcome, reason, framed);
}

/** An answer with the note's screen, rows hash and sentence copied on where they are set. */
function answerWith(draft: AnswerDraft, note: EndNote): SendAnswer {
  if (note.surface !== undefined) draft.surface = note.surface;
  if (note.rowsHash !== undefined) draft.rowsHash = note.rowsHash;
  if (note.detail !== undefined) draft.detail = note.detail;
  if (note.cap !== undefined) draft.cap = note.cap;
  if (note.cause !== undefined) draft.cause = note.cause;
  if (note.rows !== undefined) draft.rows = note.rows;
  if (note.menuSign !== undefined) draft.menuSign = note.menuSign;
  if (note.draftText !== undefined) draft.draftText = note.draftText;
  if (note.draftCut === true) draft.draftCut = true;
  return draft;
}

/** A read that a step's own bound cut short, before the request's bound. The step decides what it means. */
class StepLate extends Error {
  constructor() {
    super("step bound");
  }
}

/** A crash answer with the pane as it reads now, so the person checks it before sending again. */
function withLook(answer: SendAnswer, look: Snap | null, reason: "crash" | "interrupted" = "crash"): SendAnswer {
  if (look === null) return answer;
  const seen: SendAnswer = { ...answer, surface: look.surface, rowsHash: look.rowsHash };
  if (reason === "crash") return { ...seen, detail: "The bridge restarted during this send, so Collie cannot say whether it went out. Check the screen before you send again." };
  // Its first key had left (M102 spec 16): the rows now ride along, so the phone can show what the box holds.
  const win = bottomWindow(look.texts);
  return { ...seen, rows: look.texts.slice(win.first, win.end), detail: INTERRUPTED };
}

/** The detail of a send the bridge stopped after its first key (M102 spec 16). */
export const INTERRUPTED = "The bridge stopped in the middle of this send: its text may be in the box, and Enter may not have been pressed. Collie does not type it again; check the screen.";

class Ended extends Error {
  constructor(
    readonly outcome: SendOutcome,
    readonly reason: SendReason | undefined,
    readonly extra: EndNote = {},
  ) {
    super(`${outcome}${reason === undefined ? "" : `(${reason})`}`);
  }
}

/**
 * The Send Protocol for one bridge session. Holds no state of its own beyond what its ports hold: the
 * lock map, the gate's revisions, the request files and the ring.
 */
/** Why a Deliver now did not go, the message still held for the draft (M99 spec 05, decision of 2026-11-13). */
export type OverDraftMiss = "busy" | "not-linked" | "not-taken";

/**
 * How a Deliver now ended: `sent` (the part submitted it), `unknown` (taken, no word: it may have arrived,
 * and nothing sends it again), a miss (still held), `going` (a release or another tap runs it now),
 * `not-held` (no such request held for a draft on this pane), `ended` (its run ended it another way).
 */
export type OverDraftAnswer =
  /** `went` and `went-unknown`: a run already going (a release, or another ask) ended so; this ask ran nothing. */
  | { readonly result: "sent" | "unknown" | "went" | "went-unknown" | "going" | "not-held" | OverDraftMiss }
  | { readonly result: "ended"; readonly outcome: string };

export class SendProtocol {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly inFlight = new Map<string, Promise<SendAnswer>>();
  /** The runs whose first key was marked on disk ({@link firstKey}). */
  private readonly started = new WeakSet<RunState>();
  /** Why a Deliver now went back to its place, for its answer (spec 05): written by its run, read once. */
  private readonly overDraftMisses = new Map<string, OverDraftMiss>();
  /** The hold queue's view of each pane with held requests, by session and pane (M56 spec 15 review). */
  private readonly watches = new Map<string, PaneWatch>();
  /** Receipts a prompt edge may close as `effective` (M56 spec 11), oldest first. */
  private readonly openSends: OpenSend[] = [];
  /** Sends that settled `sent` + `queued`, with their texts, until the journal or the box closes them (ADR 0122). */
  private readonly queuedSends: QueuedSends;
  /** Per ended `typed_not_submitted` row: the empty-box polls in a row since it ended, and the newest one's time ({@link tickTyped}). */
  private readonly typedEmpty = new Map<string, { count: number; at: number }>();
  /** Releases that went back because their box was still starting ({@link RunState.startWait}): no turn can come from them. */
  private readonly startWaits = new Set<string>();
  /** The text a send of this phone or client typed and left in the box, per pane ({@link LeftTyped}, {@link finishesOwnText}). */
  private readonly leftTyped = new Map<string, LeftTyped>();
  /** A serial for {@link retryCommandId}: two tries of one send never share a command id. */
  private dataRetries = 0;
  /**
   * Requests whose data try the part answered `dropped` (the agent said it entered nothing): they stay on
   * the screen road for the rest of their life, a release from the hold queue included. Gone at settle.
   */
  private readonly droppedByData = new Set<string>();
  /**
   * Rows hashes this bridge handed out (each read's), newest last, with their loose form (M102 spec 12,
   * {@link rowsSeen}) and a hash of the box's text as that read showed it, or null with no box (an
   * offer is a yes to one draft, {@link offerDraftSeen}).
   */
  private readonly issued = new Map<string, { readonly loose: string; readonly clock: string; readonly draft: string | null }>();

  constructor(private readonly deps: SendDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.queuedSends = new QueuedSends({
      store: deps.store,
      generation: deps.generation,
      matches: (box, lines, collapse) => boxMatches(box, "", lines, collapse),
      now: this.now,
      busy: (session, paneId) => deps.locks.busy(`${session}\u0000${paneId}`, this.now()),
    });
  }

  /**
   * The pane's open queued sends, oldest first (ADR 0122): sends that settled `sent` + `queued` inside
   * the bound, each `queued` or `returned`. The live window decides which of them the journal already
   * shows as a prompt; this only lists what Collie's receipts left open.
   */
  queuedOf(session: string, paneId: string): ReceiptQueued[] {
    return this.queuedSends.of(session, paneId);
  }

  /**
   * One read of a pane (ADR 0122): its input box ("" for an empty box, null when the read found no box)
   * and its turn. Marks the open queued sends whose texts the box holds as returned (their receipts take
   * `late: "returned"`), ends the returned ones it no longer holds, keeps a running turn's queued cards
   * alive, and turns a queued card unconfirmed after polls of an idle turn over an empty box
   * (QueuedSends.boxRead). Returns the ids the box holds. The poll's Surface read and the Stop's
   * read-back both call it. Never throws.
   */
  boxRead(session: string, paneId: string, reading: BoxReading): string[] {
    try {
      return this.queuedSends.boxRead(session, paneId, reading);
    } catch (err) {
      console.warn(`[send] box read on ${paneId} failed: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * The poll's tick for queued sends, after the Surface read the panes: one {@link boxRead} per pane
   * with open queued sends. `boxOf` answers the newest read's box and when it was taken, or null.
   */
  tickQueued(session: string, boxOf: (paneId: string) => Omit<BoxReading, "poll"> | null): void {
    for (const paneId of this.queuedSends.panes(session)) {
      const read = boxOf(paneId);
      if (read !== null) this.boxRead(session, paneId, { ...read, poll: true });
    }
  }

  /**
   * The poll's tick for the held rows that ended `typed_not_submitted` (#739). Such a row says its text
   * is still in the box and offers Submit and Discard on that box. It used to have no exit but a tap or
   * the hour of {@link HoldStore.prune}: on a crew member's pane, where the card has no buttons, it stood
   * over an empty box until the hour ran out, and a restart read it back from disk. It now ends the way
   * a returned queued card does (queued.ts, ADR 0122), when a later read shows the box without it, with
   * the stricter reading of "without it" that cannot misread a wrapped, folded or scrolled draft: the
   * box found and EMPTY, under no modal and with no turn running, on {@link TYPED_GONE_POLLS} poll reads
   * in a row, each taken after the row ended, at least {@link TYPED_GONE_GAP_MS} after the one before it,
   * and while no send runs on the pane (during a run the box holds that send's own text). Any other read
   * starts the count again. No row goes before {@link TYPED_GONE_SEEN_MS} after it ended, so a person
   * sees its card. The row's file goes and nothing is pressed; a box that
   * shows only Collie's probe characters is not empty here, the safe side. No harness name: every
   * profile reads its empty box as `""` (`SurfaceShadow.boxOf`, a placeholder included).
   * Returns the ids that went, for a test. Never throws.
   */
  tickTyped(session: string, readOf: (paneId: string) => { readonly box: string | null; readonly at: number; readonly turn: SurfaceTurn } | null, surfaceOf: (paneId: string) => Surface | undefined): string[] {
    const holds = this.deps.holds;
    if (holds === undefined) return [];
    const gone: string[] = [];
    const open = new Set<string>();
    try {
      for (const entry of holds.list(session)) {
        if (entry.state !== "ended" || entry.outcome !== "typed_not_submitted") continue;
        open.add(entry.id);
        const read = readOf(entry.paneId);
        const surface = surfaceOf(entry.paneId);
        const endedAt = entry.endedAt ?? entry.heldAt;
        // A read from before the row ended, or one already counted, says nothing new.
        const last = this.typedEmpty.get(entry.id);
        if (read === null || read.at <= endedAt || (last !== undefined && read.at <= last.at)) continue;
        const running = this.deps.locks.busy(`${session}\u0000${entry.paneId}`, this.now());
        if (running) continue;
        // Empty, and at rest: a turn that runs may still draw into the box.
        const empty = read.box === "" && read.turn !== "running" && surface !== undefined && surface.modal === "none" && surface.turn !== "running";
        if (!empty) {
          this.typedEmpty.delete(entry.id);
          continue;
        }
        // A read too soon after the one counted is the same look at the pane.
        if (last !== undefined && read.at - last.at < TYPED_GONE_GAP_MS) continue;
        const count = Math.min((last?.count ?? 0) + 1, TYPED_GONE_POLLS);
        if (count < TYPED_GONE_POLLS || read.at < endedAt + TYPED_GONE_SEEN_MS) {
          this.typedEmpty.set(entry.id, { count, at: read.at });
          continue;
        }
        this.typedEmpty.delete(entry.id);
        if (holds.remove(entry.id)) gone.push(entry.id);
      }
    } catch (err) {
      console.warn(`[send] typed rows on ${session} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // The count of a row that went another way (Dismiss, Submit, Discard, the hour) goes with it.
    for (const id of this.typedEmpty.keys()) if (!open.has(id) && holds.get(id) === null) this.typedEmpty.delete(id);
    if (gone.length > 0) console.log(`[send] ${String(gone.length)} typed row(s) on ${session} retired: the box reads empty`);
    return gone;
  }

  /**
   * The unmasked text of a queued send that is back in the box, for the Send or Discard on its card
   * (`POST /api/send` with `resendOf` and mode `submit` or `discard`); null when the row is not back
   * in the box on this pane.
   */
  returnedSource(session: string, paneId: string, id: string): string | null {
    return this.queuedSends.returnedText(session, paneId, id);
  }

  /** A returned row's Send or Discard was taken: the row goes now rather than at the next read. */
  dismissReturned(id: string): void {
    this.queuedSends.drop(id);
  }

  /**
   * Run `work` holding the pane's send lock, as one request of this protocol would (ADR 0122, the 2026-11-22
   * addendum: the take-back of a waiting queue, bridge/surface/dequeue.ts). While it runs no send of this
   * bridge types into the pane, and the poll's box reads leave the queued cards alone. Answers `busy()` with
   * nothing run when another request holds the lock, here or on another bridge.
   */
  async underPaneLock<T>(session: string, paneId: string, owner: string, spanMs: number, work: () => Promise<T>, busy: () => T): Promise<T> {
    const key = `${session}\u0000${paneId}`;
    const { locks } = this.deps;
    if (!locks.acquire(key, owner, this.now() + spanMs, this.now())) return busy();
    try {
      return await work();
    } finally {
      locks.release(key, owner);
    }
  }

  /**
   * A take-back moved these texts out of the agent's queue into the person's composer: the open queued
   * sends of the pane with the same texts go, oldest first, one per text, so no card and no returned card
   * stands for them later (QueuedSends.takenBack).
   */
  takenBack(session: string, paneId: string, texts: readonly string[]): void {
    this.queuedSends.takenBack(session, paneId, texts);
  }

  /**
   * A take-back pressed its key and the log showed no `back` move: the open queued sends with these texts stop
   * turning `returned` on a box match, because a box that shows one holds a recalled copy (QueuedSends.blindToBox).
   */
  blindToBox(session: string, paneId: string, texts: readonly string[]): void {
    this.queuedSends.blindToBox(session, paneId, texts);
  }

  /**
   * The newest settled requests for a pane, newest first, as the session page lists them (M56 spec 09).
   * The request files hold receipts and the line Sent would keep (requests.ts), so no row of the screen
   * can come out of here, and of the text only that line.
   */
  /** The road a request's send took (M99 spec 03): `data`, `screen` after a data try, or null for the screen road with no data try. */
  pathOf(id: string): "data" | "screen" | null {
    return this.deps.store.get(id)?.path ?? null;
  }

  recent(paneId: string, limit = 10): SendReceiptRow[] {
    const rows: SendReceiptRow[] = [];
    for (const record of this.deps.store.list().toReversed()) {
      if (rows.length >= limit) break;
      const receipt = record.receipt;
      if (record.paneId !== paneId || receipt === undefined) continue;
      const row: RowDraft = { requestId: record.id, at: record.acceptedAt, mode: record.mode, outcome: receipt.outcome, keys: receipt.keys, gapsMs: receipt.gapsMs, harness: receipt.harness, version: receipt.version };
      if (receipt.reason !== undefined) row.reason = receipt.reason;
      if (receipt.profileId !== null) row.profileId = receipt.profileId;
      if (receipt.profileStatus !== null) row.profileStatus = receipt.profileStatus;
      if (receipt.cap !== undefined) row.cap = receipt.cap;
      if (receipt.queued === true) row.queued = true;
      if (receipt.late !== undefined) row.late = receipt.late;
      if (receipt.word !== undefined) row.word = receipt.word;
      if (receipt.awaitingEventUntil !== undefined) row.awaitingEventUntil = receipt.awaitingEventUntil;
      if (receipt.draftSeen === true) row.draftSeen = true;
      if (receipt.menuSign !== undefined) row.menuSign = receipt.menuSign;
      if (receipt.textAlreadyTyped === true) row.textAlreadyTyped = true;
      // A refusal's line and the Surface words are stored to be read later: the list carries them.
      if (receipt.detail !== undefined) row.detail = receipt.detail;
      if (receipt.saw !== undefined) row.saw = receipt.saw;
      if (record.line !== undefined) row.line = record.line;
      if (record.caller !== undefined) row.caller = record.caller;
      if (record.via === "token" && record.client !== undefined) {
        row.via = "token";
        row.client = record.client;
      }
      rows.push(row);
    }
    return rows;
  }

  /**
   * The person's "It arrived" on a pane's `unknown` send (M102 spec 01): the receipt takes `word:
   * "arrived"` beside its outcome, and the counters count it apart from the plain `unknown`. The store
   * decides (requests.ts `markArrived`); a `marked` answer is told to the ledger inside a try, because a
   * counter never blocks. Returns the store's answer.
   */
  markArrived(session: string, paneId: string, requestId: string): "marked" | "not_found" | "not_unknown" | "already" {
    const marked = this.deps.store.markArrived(requestId, paneId);
    if (marked !== "marked") return marked;
    const receipt = this.deps.store.get(requestId)?.receipt;
    if (receipt === undefined) return marked;
    try {
      // The counters' own key (`keyOf`): the profile id names the harness when there is one, `-` where there is none.
      const harness = receipt.profileId ?? (receipt.harness === "" ? "-" : receipt.harness);
      this.deps.ledger?.arrived?.({ harness, version: receipt.version ?? "-", profileId: receipt.profileId ?? "-", status: receipt.profileStatus ?? "-" });
    } catch (err) {
      console.warn(`[surface] counters failed on ${session}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return marked;
  }

  /**
   * A prompt edge on a pane (M56 spec 11): the harness took a prompt whose salted hash is `promptHash`.
   * `writtenAt` is when the hook wrote the edge. The newest open receipt on the pane with the same
   * hash, sent no later than that and inside its window (10 minutes queued, 30 seconds otherwise),
   * closes as `effective`: at once when it has settled, or at its settle when it still runs. Returns
   * the request id it closed, or null. Never throws; a counter or a write that fails is a warning.
   */
  promptEdge(paneId: string, promptHash: string, writtenAt: number): string | null {
    this.pruneOpen(this.now());
    const match = closingReceipt(this.openSends, paneId, promptHash, writtenAt);
    if (match === null) return null;
    const entry = this.openSends.find((open) => open.id === match.id);
    if (entry === undefined) return null;
    // The harness took the prompt: a queued send is not waiting any more. A submitted one stays: a Stop may give it back.
    this.queuedSends.taken(entry.id);
    if (!entry.settled) {
      entry.effective = true;
      return entry.id;
    }
    this.openSends.splice(this.openSends.indexOf(entry), 1);
    try {
      const from = this.deps.store.markEffective(entry.id);
      if (from !== null) this.deps.ledger?.confirmEffective?.(entry.key, from);
      return from === null ? null : entry.id;
    } catch (err) {
      console.warn(`[send] could not close ${entry.id} as effective: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Drops open receipts past the window, and the oldest past the cap. */
  private pruneOpen(now: number): void {
    for (let i = this.openSends.length - 1; i >= 0; i--) {
      if (now - this.openSends[i]!.at > receiptWindowMs(this.openSends[i]!)) this.openSends.splice(i, 1);
    }
    if (this.openSends.length > OPEN_SENDS_MAX) this.openSends.splice(0, this.openSends.length - OPEN_SENDS_MAX);
  }

  /** The submit key is about to go out: the receipt opens for a prompt edge. */
  private openSend(state: RunState): void {
    const at = this.now();
    this.pruneOpen(at);
    // The lines as they were written: the harness reports what it took, control bytes and markers cut.
    const promptHash = this.deps.store.hashText(normalizePrompt(sendLines(state.request.text).join("\n")));
    const open: OpenSend = { id: state.record.id, paneId: state.target.paneId, promptHash, at, key: this.keyOf(state), settled: false, effective: false };
    this.openSends.push(state.queued && !state.runsInTurn ? { ...open, queued: true } : open);
  }

  /** Closes a receipt opened for a text that was not submitted after all (the data road gave it back). */
  private closeOpen(id: string): void {
    const at = this.openSends.findIndex((open) => open.id === id);
    if (at >= 0) this.openSends.splice(at, 1);
  }

  /** At settle: a matched `sent` becomes `effective`; a `sent` or `unknown` stays open; any other end closes it. */
  private settleOpen(state: RunState, outcome: SendOutcome): SendOutcome {
    const entry = this.openSends.find((open) => open.id === state.record.id);
    if (entry === undefined) return outcome;
    // A witness after Enter (S2, or the late read) can find the send queued behind a turn: the
    // receipt then waits the queued window for its prompt edge.
    if (state.queued && !state.runsInTurn) entry.queued = true;
    if (entry.effective && (outcome === "sent" || outcome === "unknown")) {
      this.openSends.splice(this.openSends.indexOf(entry), 1);
      return "effective";
    }
    if (outcome === "sent" || outcome === "unknown") entry.settled = true;
    else this.openSends.splice(this.openSends.indexOf(entry), 1);
    return outcome;
  }

  /**
   * The answer to a request whose id the store knows: its stored receipt, or, when the bridge died while
   * it ran, the `unknown` it ends with now. `handle` answers a replay with this.
   */
  private async replayAnswer(request: SendRequest, record: SendRecord, target: SendTarget): Promise<SendAnswer> {
    const stored = record.receipt;
    if (stored !== undefined) {
      // A command's draft refusal offers no Add on a replay either: the same rule, read from the same request.
      const command = stored.reason === "draft_present" && draftCommand(request, await this.deps.profile(target.harness, target.paneId));
      const replay: SendAnswer = { receipt: stored, offers: stored.terminalOnly === true ? [] : offersFor(stored.outcome, stored.reason, stored.profileId !== null, command), replayed: true };
      // A send a crash cut short: read the pane now and report it beside the stored receipt. One cut
      // short after its first key (`interrupted`, M102 spec 16) also carries the rows now: text may be in the box.
      if (stored.outcome !== "unknown" || (stored.reason !== "crash" && stored.reason !== "interrupted")) return replay;
      return withLook(replay, await this.lookAfterCrash(request, record, target), stored.reason);
    }
    // Unsettled and not running here: the bridge died while it ran, and the start-up recovery has
    // not seen it. It ends `unknown` now, like recovery would end it, with the pane read as S2.
    const look = await this.lookAfterCrash(request, record, target);
    const state = this.bareState(request, record, target, null);
    state.marks.s2 = look;
    const reason = crashReason(record);
    const receipt = this.receiptOf(state, "unknown", reason);
    this.deps.store.settle(request.id, receipt);
    this.count(state, receipt);
    return withLook({ receipt, offers: offersFor("unknown", reason, false), replayed: true }, look, reason);
  }

  /**
   * The stored answer of a request id this pane already settled, or null when the store knows no such
   * settled request here. A Resend or a returned card's Send whose answer was lost is retried under
   * the same id: the route asks this before it looks for the source row, which that first try may
   * have taken away (it must not send twice, and it must not answer 404).
   */
  async settledAnswer(request: SendRequest, target: SendTarget): Promise<SendAnswer | null> {
    const record = this.deps.store.get(request.id);
    if (record === null || record.receipt === undefined) return null;
    if (record.session !== target.session || record.paneId !== target.paneId) return null;
    return this.replayAnswer(request, record, target);
  }

  /** One request, start to receipt. Never throws for a pane's state; every end is an answer. */
  async handle(request: SendRequest, asked: SendTarget): Promise<SendAnswer> {
    if (request.mode === "prepare") return this.prepare(await this.namedTarget(asked));
    const running = this.inFlight.get(request.id);
    if (running !== undefined) {
      // The same id while it runs: wait for it, then answer the stored receipt.
      await running;
      return this.handle(request, asked);
    }
    // The pane's generation is taken when the request arrives, before any read: the program's name below waits on one.
    const generation = this.deps.generation(asked.paneId) ?? "gone";
    const accepted = this.deps.store.accept({
      id: request.id,
      session: asked.session,
      paneId: asked.paneId,
      paneGeneration: generation,
      surfaceRevision: request.revision ?? 0,
      mode: request.mode,
      text: request.text,
      secret: request.secret === true,
    });
    if (accepted.kind === "id_reused") {
      // The stored request is someone else's; this refusal is not stored under its id.
      const detail = "This request id was already used for another text.";
      const receipt = this.receiptOf(this.bareState(request, accepted.record, asked, null), "refused", "id_reused", undefined, { detail });
      return { receipt, offers: [], detail };
    }
    if (accepted.kind === "replay") return this.replayAnswer(request, accepted.record, await this.namedTarget(asked));
    // In flight from the accept on: the program's name below waits on a read, and a retry of the same id
    // in that time waits for this run instead of answering a receipt that is not written yet.
    const work = this.acceptedRun(request, accepted.record, asked, generation);
    this.inFlight.set(request.id, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(request.id);
    }
  }

  /** A new request after its accept: named by the pane's program where the multiplexer names none, then held or run. */
  private async acceptedRun(request: SendRequest, record: SendRecord, asked: SendTarget, generation: string): Promise<SendAnswer> {
    const target = await this.namedTarget(asked);
    // A pane with held sends: a new message or command joins the end of its queue, it never jumps. A
    // manual send joins too: the screen the person confirmed is not the one its turn will come on.
    // A pane with no profile never holds: its send goes in blind (see the header), so it skips this.
    // A command the harness runs at once in a turn (runsInTurnEntry) does not join: it acts on the
    // session now, and turns that follow each other with no free read (a goal that chains its turns)
    // would keep the sends ahead of it, and so the command too, waiting.
    const holds = this.deps.holds;
    const waiting = holds?.waiting(target.session, target.paneId) ?? [];
    // A queue of marked sends held over a draft only (M62 spec 02) does not take an unmarked send: that
    // one runs, and a draft still in the box refuses it with its offers, as on a pane with no queue.
    // A send from an agent view never joins a queue: it goes now or is refused `busy` (rule 8).
    if (request.view !== undefined && waiting.length > 0) return this.settle(this.bareState(request, record, target, null), new Ended("refused", "busy", { detail: VIEW_BEHIND_HELD }));
    const draftOnly = request.draftHolds !== true && waiting.every((entry) => entry.draftHolds === true && entry.cause === "draft_present");
    // A steer never joins (M69): it is for the turn that runs now, and goes in ahead of the held sends,
    // which wait for that turn to end anyway. Nor does a sign-in code (`secret`): a held text waits on
    // disk in plain form, and the code is for the field on screen now, not for a later turn.
    // Nor does the person's override (M102 spec 01 and 12): it is for the screen the person sees now.
    const joins = holds !== undefined && JOINS.has(request.mode) && waiting.length > 0 && !draftOnly && request.when !== "steer" && request.secret !== true && !overrideAsked(request);
    const match = joins ? ((await this.deps.profile(target.harness, target.paneId)) ?? (await this.heldPlainProfile(request, waiting, target.paneId, generation))) : null;
    if (match !== null && !(request.mode === "command" && runsInTurnEntry(request.text, match) !== null)) {
      const state = this.bareState(request, record, target, match);
      const refusal = textRefusal(request, match);
      if (refusal !== null) return this.settle(state, refusal);
      // A command the profile never lets wait is refused, never held: it would act on a later session.
      if (state.command && neverHeldEntry(request.text, match) !== null) return this.settle(state, new Ended("refused", "turn_running", { detail: NEVER_HELD }));
      return this.hold(state, new Ended("refused", "turn_running", { detail: HELD_BEHIND }));
    }
    return this.run(request, record, target);
  }

  // ── The held send (M56 spec 15) ──

  /**
   * Plain sends to one pane go first in, first out (2026-10-26, live check W4): a pane with no profile of
   * its own (a pane where an agent is starting, which the multiplexer still names a shell) that holds an
   * earlier plain send gives a new plain send the profile that earlier one was held with, so it joins the
   * queue behind it instead of going out ahead. Null for any other mode (Replace, Add to it, Submit, a
   * steer and commands keep their own rules), and when no earlier plain send is held there.
   *
   * The profile never crosses agents (counsel review, 2026-10-26): only a held send taken for the pane's
   * `generation` now lends it. A held omp send on a pane omp has left (a shell now, or another harness)
   * is the poll's to end `pane_gone`; a send that comes before that poll would otherwise go in with
   * omp's profile on a shell.
   */
  private async heldPlainProfile(request: SendRequest, waiting: readonly HeldEntry[], paneId: string, generation: string): Promise<PaneProfileMatch | null> {
    if (request.mode !== "send") return null;
    for (const entry of waiting) {
      if (entry.mode !== "send") continue;
      const record = this.deps.store.get(entry.id);
      if (record?.paneGeneration !== generation) continue;
      const id = record.receipt?.profileId;
      if (id === null || id === undefined) continue;
      const match = await this.deps.profile(id, paneId);
      if (match !== null) return match;
    }
    return null;
  }

  /**
   * Whether an end is one the hold queue takes instead: a refusal before any key, of a new text, that
   * means "not yet". `turn_running` as before; `not_free` and `bound` (a box that is not free, a screen
   * that would not hold still) only for a message, never a command: a command at a box Collie could
   * not read stays a refusal. `draft_present` and `unconfirmed` need the person, so they stay refusals,
   * except a `draft_present` on a send its caller marked `draftHolds` (a walky talky delivery, M62
   * spec 02): that one is held, typed once the box reads empty and the pane idle.
   * A `probe_failed` whose cleanup was read back (see {@link cleanProbe}) counts as no key, and is held
   * like `not_free`; one whose box Collie could not confirm clean stays a refusal. A cleanup that reads
   * a draft in the box is no such end: the probe proved a real draft, and it ends `draft_present`
   * ({@link probeCleanup}, 2026-10-26).
   *
   * The box holds (`not_free`, `bound`, a clean `probe_failed`) also need a profile and a send that is
   * not manual (review, 2026-10-17): a pane with no profile, or a screen the person confirmed with Type
   * here, never reads free, so such a hold would wait out its 30 minutes with every later message
   * behind it, and its release carries no rows hash for the confirm. A `replace` whose text starts with
   * a reserved lead is a command here too.
   */
  private holdsEnd(state: RunState, end: Ended): boolean {
    if (this.deps.holds === undefined || end.outcome !== "refused") return false;
    // A send from an agent view never queues: the person taps again once the session is free.
    if (state.request.view !== undefined) return false;
    // An override is never held (M102 spec 01): the hold queue would type it later, on a screen nobody saw.
    if (state.request.override === true) return false;
    // A steer is never held (M69): it is for the turn that runs now, and a later turn is the wrong one.
    if (state.request.when === "steer") return false;
    // A sign-in code is never held: a held text waits on disk in plain form (holds.ts), and a code is
    // good for one try. The person sends it again once the field is free.
    if (isSecretSend(state)) return false;
    const clean = cleanProbe(state, end);
    // A draft proven live by its probe (2026-10-25) left the box as it was: it holds like an unprobed one did.
    if (state.keys.length > 0 && !clean && !(end.reason === "draft_present" && (probeOnly(state) || state.placeholderProbe !== null))) return false;
    if (!HOLDABLE.has(state.request.mode) || state.neverHold === true) return false;
    if (end.reason === "turn_running") return true;
    if (state.manual || state.match === null) return false;
    const leads = state.match.profile.reservedLeads;
    const command = state.command || state.request.mode === "command" || (state.request.mode === "replace" && reservedLead(sendLines(state.request.text)[0] ?? "", leads) !== null);
    if (end.reason === "draft_present") return state.request.draftHolds === true && !command;
    return (end.reason === "not_free" || end.reason === "bound" || clean) && !command;
  }

  /** The request goes to the end of its pane's queue; the answer's receipt says `held`. */
  private hold(state: RunState, end: Ended): SendAnswer {
    const holds = this.deps.holds!;
    const { request, target } = state;
    if (holds.waiting(target.session, target.paneId).length >= HOLD_PANE_MAX) {
      return this.settle(state, new Ended("refused", "busy", { detail: `This pane already holds ${String(HOLD_PANE_MAX)} messages. Cancel one, or wait for the turn to end.` }));
    }
    if (holds.waitingCount() >= HOLD_BRIDGE_MAX) {
      return this.settle(state, new Ended("refused", "busy", { detail: `Collie already holds ${String(HOLD_BRIDGE_MAX)} messages on this machine. Cancel one, or wait for a turn to end.` }));
    }
    // A pane's first held request starts its watch afresh (2026-10-26, live check W3): a watch outlives
    // the requests it watched (a release that went out, a cancel), and one left from a release kept the
    // next box hold off its first free poll, for the quiet rule's ten seconds and more.
    if (holds.waiting(target.session, target.paneId).length === 0) this.watches.delete(`${target.session}\u0000${target.paneId}`);
    // A hold made from a `turn_running` refusal read the turn running: the pane's release waits for it
    // to end. One made from a box that was not free read no turn: it goes on the quiet rule, or after a
    // turn a poll reads.
    if (end.reason === "turn_running" && end.extra.detail !== HELD_BEHIND) this.watchOf(target.session, target.paneId).sawRunning = true;
    else if (end.reason !== "turn_running") this.quietWatch(target.session, target.paneId);
    const command = state.command || request.mode === "command";
    const waitsForTurn = command && !commandCannotSteer(state.match);
    // What holds it, for the phone's sentence and a marked send's caller: the refusal it came from, or
    // what the newest request ahead of it waits on when it joins the queue behind.
    const ahead = holds.waiting(target.session, target.paneId).at(-1)?.cause;
    const cause = end.extra.detail === HELD_BEHIND ? (ahead ?? "turn_running") : holdCauseOf(end);
    const unread = end.extra.detail === TURN_VERSION_UNREAD;
    const input = { id: request.id, session: target.session, paneId: target.paneId, harness: target.harness, mode: request.mode, text: request.text, revision: request.revision ?? 0, command, waitsForTurn, cause, versionUnread: unread };
    if (request.draftHolds === true) {
      // A marked send keeps its caller's clock.
      let marked: HoldInput = { ...input, draftHolds: true };
      if (request.walky !== undefined) marked = { ...marked, walky: request.walky };
      if (request.holdUntil !== undefined) marked = { ...marked, expiresAt: request.holdUntil };
      holds.add(marked);
    } else {
      holds.add(input);
    }
    this.notePlaceholderTried(state);
    const receipt = this.receiptOf(state, "held", undefined);
    this.deps.store.hold(state.record.id, receipt);
    this.count(state, receipt);
    return answerWith({ receipt, offers: [] }, { ...end.extra, detail: heldDetail(end) });
  }

  /**
   * A release that met a pane not ready yet: back to its place, its receipt `held` again. After
   * {@link HOLD_TRIES} such tries it ends with the refusal it met, its text kept for a Resend.
   */
  private backToQueue(state: RunState, end: Ended): SendAnswer {
    const holds = this.deps.holds!;
    const entry = holds.get(state.record.id);
    // An open question is a wait, not a failed try: the request waits for it to close, up to its own
    // expiry. So is a draft for a marked send (M62 spec 02): its own clock bounds it.
    const draft = end.reason === "draft_present" && entry?.draftHolds === true;
    // So is a box that is still starting: its own window bounds it.
    const counted = state.answerWait !== true && state.startWait !== true && !draft;
    if (entry === null || (counted && entry.tries + 1 >= HOLD_TRIES)) return this.settle(state, end);
    holds.putBack(state.record.id, counted);
    if (state.startWait === true) this.startWaits.add(state.record.id);
    if (draft) holds.setCause(state.record.id, "draft_present");
    this.notePlaceholderTried(state);
    const receipt = this.receiptOf(state, "held", undefined);
    this.deps.store.hold(state.record.id, receipt);
    return answerWith({ receipt, offers: [] }, { ...end.extra, detail: HELD });
  }

  /** A marked send's placeholder probe, on its pane's watch: the same box text is not probed again (tickHolds). */
  private notePlaceholderTried(state: RunState): void {
    if (state.placeholderProbe === null) return;
    this.watchOf(state.target.session, state.target.paneId).placeholderTried = { box: state.placeholderProbe, at: this.now(), failed: state.placeholderFailed };
  }

  /** The phone's rows for a pane's held requests, oldest first (the snapshot carries them). */
  heldOf(session: string, paneId: string): HeldRow[] {
    return this.deps.holds?.list(session, paneId).map((entry) => {
      const row = heldRow(entry, this.now());
      return this.deps.store.get(entry.id)?.receipt?.terminalOnly === true ? Object.assign(row, { terminalOnly: true as const }) : row;
    }) ?? [];
  }

  /** The hold queue's view of a pane, made on first use. */
  /**
   * The watch of a pane whose first hold read no turn (a box that was not free): unlike
   * {@link watchOf}'s first sight, it starts with no running read, so the hold goes on the quiet rule
   * or after a turn a poll reads. A pane already watched keeps what its watch saw.
   */
  private quietWatch(session: string, paneId: string): void {
    const key = `${session}\u0000${paneId}`;
    if (!this.watches.has(key)) this.watches.set(key, { sawRunning: false, freeReads: 0, freeSince: null, pollSawRunning: false, missing: 0, cleared: true });
  }

  private watchOf(session: string, paneId: string): PaneWatch {
    const key = `${session}\u0000${paneId}`;
    let watch = this.watches.get(key);
    if (watch === undefined) {
      // First sight of a pane with held requests: a hold is made from a read of a running turn, and after
      // a restart the turn may have ended while the bridge was down, so the running read counts as done.
      watch = { sawRunning: true, freeReads: 0, freeSince: null, pollSawRunning: false, missing: 0 };
      this.watches.set(key, watch);
    }
    return watch;
  }

  /**
   * One held request goes out: a fresh run of the steps under the same request id, the receipt the
   * run's own. The file says `running` before the first await, so a cancel that comes after it is
   * refused `busy`, and one that came before it leaves nothing to release. Null when the request is not
   * held (cancelled, already running, gone). The request file takes the pane's generation now: a session
   * id that resolved, or a /clear, since the hold is the same pane (the poll checked the agent).
   */
  async release(id: string, overDraft = false): Promise<SendAnswer | null> {
    const holds = this.deps.holds;
    const entry = holds?.get(id) ?? null;
    if (holds === undefined || entry === null || entry.state !== "held" || this.inFlight.has(id)) return null;
    if (holds.markRunning(id) === null) return null;
    const watch = this.watchOf(entry.session, entry.paneId);
    // Every release starts the wait again: the next request waits for a running turn, then a free pane.
    watch.sawRunning = false;
    watch.freeReads = 0;
    watch.freeSince = null;
    watch.pollSawRunning = false;
    watch.cleared = false;
    const record = this.deps.store.rearm(id, this.deps.generation(entry.paneId) ?? undefined);
    if (record === null) {
      holds.remove(id);
      return null;
    }
    const base: SendRequest = { id, text: entry.text, mode: entry.mode, revision: entry.revision };
    let request: SendRequest = base;
    if (entry.draftHolds === true) request = { ...request, draftHolds: true };
    if (entry.draftHolds === true && entry.walky !== undefined) request = { ...request, walky: entry.walky };
    const target: SendTarget = { session: entry.session, paneId: entry.paneId, harness: entry.harness };
    const work = this.run(request, record, target, true, overDraft);
    this.inFlight.set(id, work);
    let answer: SendAnswer;
    try {
      answer = await work;
    } catch (err) {
      // A throw that is not an end (a bug, a disk error): the request ends unknown, the text kept.
      holds.end(id, "unknown", "crash");
      throw err;
    } finally {
      this.inFlight.delete(id);
    }
    const outcome = answer.receipt?.outcome;
    if (this.startWaits.delete(id) && outcome === "held") {
      // Back because the box is still starting: at most a probe character went in, and no turn can come
      // from it. The hold's cause has cleared once the box shows that character or reads free.
      watch.cleared = true;
      return answer;
    }
    if (outcome === "held") {
      // Back in its place with nothing typed: no turn came from it, so the pane need not run again first.
      watch.sawRunning = true;
      return answer;
    }
    if (outcome === "sent" || outcome === "effective") holds.remove(id);
    else holds.end(id, outcome ?? "unknown", answer.receipt?.reason);
    return answer;
  }

  /**
   * The hold queue's tick on the session's poll, after the Surface read the panes. Per pane with held
   * requests, oldest first:
   *  - a request past its time ends `expired` (a text after 30 minutes, a command after 10);
   *  - the pane ends its requests `refused(pane_gone)` when it holds another agent now, or when three
   *    polls in a row found no pane; a session id that resolved, or a /clear, keeps them;
   *  - the oldest held request goes only once a poll read a running turn since the last release, and
   *    then two polls in a row read the pane free; or, with no turn read, once five polls in a row read
   *    it free over at least ten seconds. A hold made from a box that was not free, with no turn read
   *    and no release since, goes on the first poll that reads the pane free ({@link CLEARED_FREE_POLLS}):
   *    its cause has cleared, and its run reads S0 fresh before any key. A box whose whole text is
   *    Collie's own probe characters reads as empty here (`boxOf`, probe-marker.ts), and a box where a
   *    probe character of a starting harness is still pending (`SendDeps.pending`) reads as not free. A
   *    pane's first held request starts its watch afresh. A command whose Enter could steer a turn (`waitsForTurn`)
   *    counts the hold's own read of the turn only when its two free polls also span
   *    {@link DRAFT_LEFT_MS}: a turn that ended before the first poll ends its wait there, and a turn a
   *    poll read ends it on two free polls as before. It still never goes while a poll reads the turn,
   *    and its run reads the turn once more before any key. A release starts that wait again;
   *  - a marked request held over a draft (M62 spec 02) goes once two polls in a row read the pane free,
   *    the box empty and the pane idle (the shape of hold.ts `DESK_READS`), the second at least
   *    {@link DRAFT_LEFT_MS} after the first. A poll that reads a turn
   *    makes it a turn hold: the draft was submitted, and it goes after that turn. Each poll writes what
   *    holds a marked request now (`cause`), and the caller's `releaseCheck` has the last word.
   *  - a marked request held over a draft that may be the placeholder (M78 spec 06: a read with no
   *    styling, `unstyledOf`, and a profile whose placeholder may be any text) goes once two polls read
   *    the same box text at least {@link DRAFT_LEFT_MS} apart, if that text was not probed yet (or its
   *    probe failed {@link PLACEHOLDER_RETRY_MS} ago): its run probes the box once.
   * Every end keeps the text. Returns the releases it started, for a test to wait on. Never throws: a
   * release that fails is a warning.
   */
  tickHolds(
    session: string,
    surfaceOf: (paneId: string) => Surface | undefined,
    boxOf?: (paneId: string) => string | null,
    unstyledOf?: (paneId: string) => boolean,
  ): Promise<SendAnswer | null>[] {
    const holds = this.deps.holds;
    if (holds === undefined) return [];
    const now = this.now();
    holds.prune();
    const started: Promise<SendAnswer | null>[] = [];
    const panes = new Map<string, HeldEntry[]>();
    for (const entry of holds.list(session)) {
      if (entry.state === "ended") continue;
      // A hold never waits on a reading alone for long unmarked (M102 spec 12, decision 6): the phone shows the screen.
      if (entry.state === "held" && entry.heldLong !== true && now - entry.heldAt >= HELD_LONG_MS) holds.markLong(entry.id);
      const rows = panes.get(entry.paneId);
      if (rows === undefined) panes.set(entry.paneId, [entry]);
      else rows.push(entry);
    }
    // A pane whose held requests all left (sent, cancelled, ended) keeps no watch: what it saw belonged to them.
    const prefix = `${session}\u0000`;
    for (const key of this.watches.keys()) if (key.startsWith(prefix) && !panes.has(key.slice(prefix.length))) this.watches.delete(key);
    for (const [paneId, entries] of panes) {
      const watch = this.watchOf(session, paneId);
      const generation = this.deps.generation(paneId);
      watch.missing = generation === null ? watch.missing + 1 : 0;
      let busy = false;
      let next: HeldEntry | null = null;
      for (const entry of entries) {
        if (entry.state === "running" || this.inFlight.has(entry.id)) {
          busy = true;
          continue;
        }
        if (now >= entry.expiresAt) {
          this.endHeldInTick(entry, "expired", undefined);
          continue;
        }
        const record = this.deps.store.get(entry.id);
        const moved = generation !== null && record !== null && generation !== record.paneGeneration;
        // A move that only names the harness of the held send's own profile (a launch window's shell to
        // omp, a session id that resolves) is the same program: the hold waits on and takes the new
        // generation, as an in-flight run does ({@link checkGeneration}). Any other agent ends it.
        const sameProgram = moved && namesProfile(heldProfile(record), agentOfGeneration(generation));
        const otherAgent = moved && !sameProgram && agentOfGeneration(generation) !== agentOfGeneration(record.paneGeneration);
        if (record === null || otherAgent || watch.missing >= MISSING_POLLS) {
          this.endHeldInTick(entry, "refused", "pane_gone");
          continue;
        }
        if (sameProgram) {
          // The entry names the agent too: a release after the launch window ran out reads the pane with
          // that agent's profile, and never takes the blind road into a pane that runs an agent now.
          this.deps.store.moveHeld(entry.id, generation);
          holds.setHarness(entry.id, agentOfGeneration(generation));
        }
        next ??= entry;
      }
      if (next === null) {
        this.watches.delete(`${session}\u0000${paneId}`);
        continue;
      }
      const read = generation === null ? undefined : surfaceOf(paneId);
      // Collie's own probe characters are never a draft (probe-marker.ts, live check W1 2026-10-26): an
      // idle box whose whole text is probe characters reads as an empty box here, and the release's run
      // takes them out before any key of the send. While a probe character an earlier send typed into a
      // starting box has not shown yet, the box is not free: a release would only meet it still starting.
      const nextRecord = this.deps.store.get(next.id);
      const profile = nextRecord === null ? null : heldProfile(nextRecord);
      const probe = probeCharOf(profile === null ? null : { profile });
      const box = read === undefined ? null : (boxOf?.(paneId) ?? null);
      const residue = read !== undefined && box !== null && read.turn === "idle" && read.modal === "none" && read.composer === "draft" ? probeResidue(box, probe) : 0;
      const surface: Surface | undefined = read === undefined || residue === 0 ? read : { ...read, composer: "empty" };
      const unseen = residue === 0 && this.pendingOn(paneId) > 0;
      // What holds each held request now, as this poll reads it: a turn, something open at the box, or a
      // draft. A cause written at hold time goes stale (a /plan held for a turn showed `turn_running` on an
      // idle pane whose box held a returned draft, omp gang tester 14, 2026-10-25).
      const cause = surface === undefined ? null : causeOf(surface);
      if (cause !== null) for (const entry of entries) if (entry.state === "held" && entry.cause !== cause) holds.setCause(entry.id, cause);
      const free = surface !== undefined && isFree(surface) && !unseen;
      // A free read clears a draft cause on a request no draft holds (live check W3): only a marked send is
      // held over a draft, and its own rule reads that cause.
      if (free) for (const entry of entries) if (entry.state === "held" && entry.draftHolds !== true && entry.cause === "draft_present") holds.setCause(entry.id, "not_free");
      if (free) {
        watch.freeReads += 1;
        watch.freeSince ??= now;
      } else {
        if (surface?.turn === "running") {
          watch.sawRunning = true;
          watch.pollSawRunning = true;
        }
        watch.freeReads = 0;
        watch.freeSince = null;
      }
      // A command whose Enter could steer a turn goes on two free polls only after a running turn a poll
      // itself read (review Q1). When only its own hold read the turn (the turn ended between two polls,
      // or the bridge restarted), the two free polls must also span DRAFT_LEFT_MS (turnEnded), so a turn
      // the screen dropped for one poll is not taken for its end. With no turn read since the last
      // release it takes the quiet rule like every other request (omp gang 2026-10-25: before this, such
      // a command never left an idle pane and held every later send for its ten minutes).
      const afterTurn = (next.waitsForTurn === true ? watch.pollSawRunning : watch.sawRunning) && watch.freeReads >= FREE_POLLS;
      const turnEnded = next.waitsForTurn === true && watch.sawRunning && watch.freeReads >= FREE_POLLS && watch.freeSince !== null && now - watch.freeSince >= DRAFT_LEFT_MS;
      const quiet = watch.freeReads >= QUIET_FREE_POLLS && watch.freeSince !== null && now - watch.freeSince >= QUIET_FREE_MS;
      // A box hold whose cause cleared: no turn read and no release since it was made.
      const cleared = watch.cleared === true && !watch.sawRunning && next.waitsForTurn !== true && next.draftHolds !== true && watch.freeReads >= CLEARED_FREE_POLLS;
      // A draft that left the box: two reads in a row of an empty box and an idle pane, at least
      // DRAFT_LEFT_MS apart, so a submitted draft has drawn its turn before anything is typed.
      // Only a marked request: another held send keeps its own release rules, whatever its label says.
      const draftLeft = next.draftHolds === true && holds.get(next.id)?.cause === "draft_present" && watch.freeReads >= FREE_POLLS && watch.freeSince !== null && now - watch.freeSince >= DRAFT_LEFT_MS;
      // A draft that may be the placeholder (M78 spec 06): a marked request held over a draft, on a read
      // with no styling, where the profile's placeholder may be any text, or on any read where it may wear
      // any style (issue 854). Once two polls read the same box
      // text at least DRAFT_LEFT_MS apart (nobody is typing), the request goes, and its run probes the box
      // once: the placeholder sends it, a draft puts it back. The same text is never probed twice after a
      // proven draft, and only after PLACEHOLDER_RETRY_MS after a failed probe.
      const plainDraft =
        next.draftHolds === true &&
        holds.get(next.id)?.cause === "draft_present" &&
        surface !== undefined &&
        surface.turn === "idle" &&
        surface.modal === "none" &&
        surface.composer === "draft" &&
        box !== null &&
        box !== "" &&
        ((profile?.idle.placeholders.anyText === true && unstyledOf?.(paneId) === true) || profile?.idle.placeholders.anyStyle === true)
          ? box
          : null;
      if (plainDraft === null) watch.plainDraft = null;
      else if (watch.plainDraft?.box !== plainDraft) watch.plainDraft = { box: plainDraft, since: now };
      const tried = watch.placeholderTried;
      const untried = tried === undefined || tried.box !== plainDraft || (tried.failed && now - tried.at >= PLACEHOLDER_RETRY_MS);
      const placeholder = plainDraft !== null && watch.plainDraft != null && now - watch.plainDraft.since >= DRAFT_LEFT_MS && untried;
      if (busy || !(afterTurn || turnEnded || quiet || draftLeft || cleared || placeholder)) continue;
      if (this.deps.releaseCheck?.(next.id, session, paneId) === false) {
        this.endHeldInTick(next, "refused", "pane_gone");
        continue;
      }
      started.push(this.releaseQuietly(next.id));
    }
    return started;
  }

  /**
   * The pane's part reported the end of its turn (M99 spec 03), or that the box holds no draft any more
   * (spec 05, decision of 2026-11-13): the oldest held request of that pane
   * goes now, as the poll's release would take it (its run reads the road and the turn again). Null when
   * nothing waits or one already goes out. The poll's own rules ({@link tickHolds}) stay as they are.
   */
  releaseOnTurnEnd(session: string, paneId: string): Promise<SendAnswer | null> | null {
    const waiting = this.deps.holds?.waiting(session, paneId) ?? [];
    if (waiting.some((entry) => entry.state === "running" || this.inFlight.has(entry.id))) return null;
    const next = waiting.find((entry) => entry.state === "held");
    return next === undefined ? null : this.releaseQuietly(next.id);
  }

  /** {@link release} for the poll: a throw is a warning in the journal, never an unhandled rejection. */
  private async releaseQuietly(id: string): Promise<SendAnswer | null> {
    try {
      return await this.release(id);
    } catch (err) {
      console.warn(`[send] release of ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Whether the last end of a hold in the poll failed to write, so the warning is given once per run of failures. */
  private endWriteFailed = false;

  /**
   * {@link endHeld} for the poll. The request settles first, so a write that throws (a full disk) leaves
   * the row held and the next poll tries again; it must not stop the poll for the other held requests.
   * The warning is given once for a run of failures, not once per entry per poll.
   */
  private endHeldInTick(entry: HeldEntry, outcome: "expired" | "refused", reason: SendReason | undefined): void {
    try {
      this.endHeld(entry, outcome, reason);
      this.endWriteFailed = false;
    } catch (err) {
      if (this.endWriteFailed) return;
      this.endWriteFailed = true;
      console.warn(`[surface] a held request could not be ended, the poll goes on: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * A held request ends without a run: `expired`, `cancelled`, or `refused(pane_gone)`. Its receipt is
   * the held one with the new outcome; the counters take it. A cancel leaves no file; the others keep
   * the text for a Resend.
   */
  private endHeld(entry: HeldEntry, outcome: "expired" | "cancelled" | "refused", reason: SendReason | undefined): SendReceipt | null {
    const holds = this.deps.holds!;
    const record = this.deps.store.get(entry.id);
    const held = record?.receipt;
    let receipt: SendReceipt | null = null;
    // The request settles BEFORE its row changes, so a crash between the two writes leaves a settled
    // request with a row still held, which `reconcileHolds` finishes on start. The other order left a
    // request `held` with no row, and nothing ever looked at it again.
    if (record !== null && held !== undefined && record.phase === "held") {
      const { reason: _none, queued: _never, detail: _noDetail, saw: _noSaw, ...rest } = held;
      receipt = reason === undefined ? { ...rest, outcome } : { ...rest, outcome, reason };
      if (outcome === "refused" && reason === "pane_gone") receipt = { ...receipt, detail: HELD_PANE_GONE };
      this.deps.store.settle(entry.id, receipt);
    }
    if (outcome === "cancelled") holds.remove(entry.id);
    else holds.end(entry.id, outcome, reason);
    if (receipt === null || held === undefined) return null;
    const ledger = this.deps.ledger;
    try {
      ledger?.send(
        { harness: held.harness === "" ? "-" : held.harness, version: held.version ?? "-", profileId: held.profileId ?? "-", status: held.profileStatus ?? "-" },
        { outcome, reason, probed: false },
      );
    } catch (err) {
      console.warn(`[surface] counters failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return receipt;
  }

  /**
   * Deliver now (M99 spec 05, decision of 2026-11-13): the person hands ONE WalkyTalky message, held for
   * their draft, to the agent by data at once, and the draft stays in the box. Only a request held now,
   * on this pane, marked (`draftHolds`) and held for the draft (`draft_present`) is run; it is run by the
   * hold queue's own release, so it goes at most once: the release flips it to running in the same step
   * as this check, and a second tap, the part's "no draft" word or the poll then find it not held. The
   * run takes the data road only, never while a turn runs or a question is open; a miss leaves it held
   * for the draft as before. `unknown`: the part took it and gave no word, so it may have arrived, and
   * nothing sends it again.
   */
  async deliverOverDraft(session: string, paneId: string, id: string): Promise<OverDraftAnswer> {
    const entry = this.deps.holds?.get(id) ?? null;
    if (entry === null || entry.session !== session || entry.paneId !== paneId) return { result: "not-held" };
    // A second ask while a run of this request goes (a retry after a lost answer, a second device): its
    // answer is that run's end, read when it ends. The run is bounded by its own deadline.
    const running = this.inFlight.get(id);
    if (running !== undefined) return this.endOfRun(id, running);
    if (entry.state === "running") return { result: "going" };
    if (entry.state !== "held" || entry.draftHolds !== true || entry.cause !== "draft_present") return { result: "not-held" };
    this.overDraftMisses.delete(id);
    let answer: SendAnswer | null;
    let miss: OverDraftMiss | undefined;
    try {
      answer = await this.release(id, true);
    } finally {
      // Kept for a second ask that waited on this run (`endOfRun`); the next Deliver now writes it afresh.
      miss = this.overDraftMisses.get(id);
    }
    if (answer === null) return { result: "going" };
    const outcome = answer.receipt?.outcome;
    if (outcome === "sent") return { result: "sent" };
    if (outcome === "unknown") return { result: "unknown" };
    // Back in its place with no miss named: another send held the pane's lock.
    if (outcome === "held") return { result: miss ?? "busy" };
    return { result: "ended", outcome: outcome ?? "unknown" };
  }

  /**
   * What a run that was already going when a Deliver now came ended in: `went` or `went-unknown` as it ended,
   * else a miss (`not-taken` when no miss was named, the request still held), else `ended`. Nothing is run.
   */
  private async endOfRun(id: string, running: Promise<SendAnswer>): Promise<OverDraftAnswer> {
    const answer = await running.catch(() => null);
    const outcome = answer?.receipt?.outcome;
    if (outcome === "sent") return { result: "went" };
    if (outcome === undefined || outcome === "unknown") return { result: "went-unknown" };
    if (outcome === "held") return { result: this.overDraftMisses.get(id) ?? "not-taken" };
    return { result: "ended", outcome };
  }

  /**
   * The person's Cancel on a queued row (`DELETE /api/send/<id>`): a held request ends `cancelled` and
   * leaves no file; an ended row is dismissed (its receipt stays); a request going out now is refused
   * `busy`, and one that already went out is refused `busy` with its stored receipt. Null when the pane
   * holds no such request.
   */
  cancelHeld(session: string, paneId: string, id: string): HeldCancelAnswer | null {
    // Discard on an unconfirmed queued card (ADR 0122): the card goes, and nothing is pressed.
    if (this.queuedSends.dismissUnconfirmed(session, paneId, id)) return { result: "dismissed" };
    const entry = this.deps.holds?.get(id) ?? null;
    if (entry === null) {
      // No row any more: the request may have gone out a moment ago. Its own receipt says what happened.
      const record = this.deps.store.get(id);
      if (record === null || record.session !== session || record.paneId !== paneId) return null;
      if (record.phase === "settled" && record.receipt !== undefined) return { result: "refused", reason: "busy", receipt: record.receipt };
      return record.phase === "held" ? null : { result: "refused", reason: "busy" };
    }
    if (entry.session !== session || entry.paneId !== paneId) return null;
    if (entry.state === "running" || this.inFlight.has(id)) return { result: "refused", reason: "busy" };
    if (entry.state === "ended") {
      this.deps.holds!.remove(id);
      return { result: "dismissed" };
    }
    const receipt = this.endHeld(entry, "cancelled", undefined);
    return receipt === null ? { result: "cancelled" } : { result: "cancelled", receipt };
  }

  /**
   * What a Resend sends again (`POST /api/send` with `resendOf`): the stored text and mode of an ended
   * row on this pane, unmasked, never the row the phone shows. Null when there is no such row, or when it
   * may not be sent again: the pane is gone, the text may have reached the agent (`unknown`), or it
   * still stands in the box (`typed_not_submitted`, which takes Submit or Discard).
   */
  resendSource(session: string, paneId: string, id: string): { text: string; mode: SendMode } | null {
    const entry = this.deps.holds?.get(id) ?? null;
    if (entry === null || entry.session !== session || entry.paneId !== paneId || entry.state !== "ended") return null;
    if (entry.outcome === "unknown" || entry.outcome === "typed_not_submitted" || entry.reason === "pane_gone") return null;
    return { text: entry.text, mode: entry.mode };
  }

  /** An ended row goes once its Resend was taken. False when there is no such ended row. */
  dismissHeld(session: string, paneId: string, id: string): boolean {
    const entry = this.deps.holds?.get(id) ?? null;
    if (entry === null || entry.session !== session || entry.paneId !== paneId || entry.state !== "ended") return false;
    return this.deps.holds!.remove(id);
  }

  /**
   * After a start (M56 spec 15): the hold queue and the request files agree again. A request that was
   * going out when the bridge stopped has been settled `unknown(crash)` by `RequestStore.recover`: its
   * row ends with that outcome, the text kept. One that had not started yet goes back to waiting.
   * Rows whose request file is gone are dropped. Returns how many rows changed.
   */
  static reconcileHolds(holds: HoldStore, store: RequestStore): number {
    let changed = 0;
    for (const entry of holds.list()) {
      if (entry.state === "ended") continue;
      const record = store.get(entry.id);
      if (record === null) {
        holds.remove(entry.id);
        changed++;
        continue;
      }
      if (record.phase === "held") {
        if (entry.state === "running") {
          holds.putBack(entry.id);
          changed++;
        }
        continue;
      }
      const outcome = record.receipt?.outcome;
      if (outcome === "sent" || outcome === "effective" || outcome === "cancelled") holds.remove(entry.id);
      // The request settled and the bridge stopped before the row followed ({@link endHeld} settles
      // first): the row ends with the request's own word. "crash" is the reason only for a request that
      // has none, as when the run itself died.
      else holds.end(entry.id, outcome ?? "unknown", record.receipt?.reason ?? (outcome === undefined || outcome === "unknown" ? "crash" : undefined));
      changed++;
    }
    return changed;
  }

  /**
   * On start, before the first poll (issue 740). A held request whose budget ran out while the bridge was
   * down ends `expired` at its own `expiresAt`, not at the first poll: replayed, it ended with a fresh end
   * time, so its "Not sent" card stood for another {@link HOLD_ENDED_KEEP_MS} after every restart. Its
   * request settles `expired` and the counters take it, as {@link endHeld} does. The row stays only for
   * what is left of that window, so a person who has not seen the card yet still does; a row whose end
   * (now or earlier, `expired`) is older than the window goes outright, text and all. Returns the ids of
   * both, for the one log line on start.
   */
  static expireHoldsOnStart(holds: HoldStore, store: RequestStore, now: number, ledger?: SendLedger): HoldsOnStart {
    const ended: string[] = [];
    const dropped: string[] = [];
    for (const entry of holds.list()) {
      if (entry.state === "held" && now >= entry.expiresAt) {
        SendProtocol.settleExpired(store, entry.id, ledger);
        if (now - entry.expiresAt > HOLD_ENDED_KEEP_MS) {
          if (holds.remove(entry.id)) dropped.push(entry.id);
          continue;
        }
        if (holds.end(entry.id, "expired", undefined, entry.expiresAt) !== null) ended.push(entry.id);
        continue;
      }
      if (entry.state !== "ended" || entry.outcome !== "expired") continue;
      if (now - (entry.endedAt ?? entry.heldAt) <= HOLD_ENDED_KEEP_MS) continue;
      if (holds.remove(entry.id)) dropped.push(entry.id);
    }
    return { ended, dropped };
  }

  /** The request of a held row whose budget ran out settles `expired`, and the counters take it ({@link expireHoldsOnStart}). */
  private static settleExpired(store: RequestStore, id: string, ledger: SendLedger | undefined): void {
    const record = store.get(id);
    const held = record?.receipt;
    if (record === null || held === undefined || record.phase !== "held") return;
    const { reason: _none, queued: _never, detail: _noDetail, saw: _noSaw, ...rest } = held;
    store.settle(id, { ...rest, outcome: "expired" });
    try {
      ledger?.send(
        { harness: held.harness === "" ? "-" : held.harness, version: held.version ?? "-", profileId: held.profileId ?? "-", status: held.profileStatus ?? "-" },
        { outcome: "expired", reason: undefined, probed: false },
      );
    } catch (err) {
      console.warn(`[surface] counters failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * After a start, once the sessions are known: held requests of a session that no longer exists go,
   * text and all. A request still held settles `refused(pane_gone)`. Returns how many rows went.
   */
  static dropHoldsOutside(holds: HoldStore, store: RequestStore, sessions: ReadonlySet<string>): number {
    let dropped = 0;
    for (const entry of holds.list()) {
      if (sessions.has(entry.session)) continue;
      const record = store.get(entry.id);
      if (record !== null && record.phase === "held" && record.receipt !== undefined) {
        const { reason: _none, queued: _never, ...rest } = record.receipt;
        store.settle(entry.id, { ...rest, outcome: "refused", reason: "pane_gone" });
      }
      if (holds.remove(entry.id)) dropped++;
    }
    return dropped;
  }

  /**
   * After a crash: one fresh read of the pane (read, report), never a key. Null when the pane cannot
   * be read inside S0's bound. The request's own bound is long past, so the read gets a fresh one.
   */
  private async lookAfterCrash(request: SendRequest, record: SendRecord, target: SendTarget): Promise<Snap | null> {
    const match = await this.deps.profile(target.harness, target.paneId);
    const until = this.now() + BOUNDS.s0.ms;
    const state: RunState = { ...this.bareState(request, record, target, match), deadline: until };
    try {
      return await this.readNow(state, "crash", until);
    } catch (err) {
      if (err instanceof Ended || err instanceof StepLate) return null;
      throw err;
    }
  }

  /**
   * The write-ahead mark (M102 spec 16): before the first key of a run, once, the request's file says it
   * started, so a restart answers it `interrupted`, never types it again. A failed write never stops the key.
   */
  private firstKey(state: RunState): void {
    if (this.started.has(state)) return;
    this.started.add(state);
    try {
      this.deps.store.markStarted(state.record.id);
    } catch {
      /* the record keeps `accepted`: a restart answers `crash`, which also never types it again */
    }
  }

  /**
   * The receipt a request that never settled gets after a restart (RequestStore.recover): `interrupted`
   * when its first key had left (M102 spec 16), else `crash`.
   */
  static crashReceipt(record: SendRecord): SendReceipt {
    return {
      requestId: record.id,
      session: record.session,
      paneId: record.paneId,
      paneGeneration: record.paneGeneration,
      harness: "-",
      version: null,
      profileId: null,
      profileStatus: null,
      textHash: record.textHash,
      textLength: record.textLength,
      s0: null,
      s1: null,
      s2: null,
      gapsMs: {},
      keys: [],
      outcome: "unknown",
      reason: crashReason(record),
    };
  }

  private bareState(request: SendRequest, record: SendRecord, target: SendTarget, match: PaneProfileMatch | null): RunState {
    const at = this.now();
    return {
      request,
      record,
      target,
      match,
      lockKey: `${target.session}\u0000${target.paneId}`,
      // A held request's release is bounded from its start, not from the accept (M56 spec 15). A steer
      // also gets the pause its profile names before the steer key (M69).
      deadline: (record.runAt ?? record.acceptedAt) + LOCK_BOUND_MS + (request.when === "steer" ? (match?.profile.keys.steerDelayMs ?? 0) : 0),
      marks: { s0: null, s1: null, s2: null },
      gaps: {},
      keys: [],
      probed: false,
      overrode: false,
      manual: false,
      blind: false,
      starting: false,
      startingNamed: false,
      generation: record.paneGeneration,
      command: request.mode === "command",
      whole: null,
      noticeKey: false,
      heldOther: false,
      tailOnly: false,
      queued: false,
      streamed: false,
      belowMoved: false,
      settledFrom: null,
      witnessed: false,
      runsInTurn: false,
      previousRead: null,
      lastRead: null,
      stepStart: at,
      phase: "s0",
      steer: false,
      steered: false,
      reread: false,
      caretMoved: false,
      ghost: null,
      placeholderProbe: null,
      placeholderFailed: false,
      enterUnconfirmed: null,
    };
  }

  /**
   * The receipt of a run. A refusal also keeps its line and the words of the Surface it was refused
   * on (`note`): the sentence the phone got, cut short, and four words. Never a row, never the text.
   */
  private receiptOf(state: RunState, outcome: SendOutcome, reason: SendReason | undefined, cap?: SendCap, note?: EndNote): SendReceipt {
    const { record, target, match } = state;
    const base: SendReceipt = {
      requestId: record.id,
      session: target.session,
      paneId: target.paneId,
      paneGeneration: record.paneGeneration,
      harness: target.harness,
      version: match?.version ?? null,
      profileId: match?.profile.id ?? null,
      profileStatus: match?.status ?? null,
      textHash: record.textHash,
      textLength: record.textLength,
      s0: mark(state.marks.s0),
      s1: mark(state.marks.s1),
      s2: mark(state.marks.s2),
      gapsMs: { ...state.gaps },
      keys: [...state.keys],
      outcome,
    };
    const receipt: ReceiptDraft = { ...base };
    if (match?.binary !== undefined) receipt.binary = match.binary;
    if (reason !== undefined) receipt.reason = reason;
    if (cap !== undefined) receipt.cap = cap;
    // A command the harness ran at once in the turn waits for nothing, so it is never `queued`.
    const queued = !state.runsInTurn && (labelFromWitness(state.match) ? state.witnessed : state.queued);
    if (queued && (outcome === "sent" || outcome === "effective")) receipt.queued = true;
    if ((outcome === "refused" || outcome === "typed_not_submitted") && note !== undefined) {
      const detail = reason === "write_failed" && outcome === "refused" ? WRITE_FAILED : note.detail ?? (outcome === "typed_not_submitted" && reason !== undefined ? typedDetail(reason) : undefined) ?? reason;
      if (detail !== undefined) receipt.detail = detail.slice(0, RECEIPT_DETAIL_MAX);
      const saw = note.surface ?? state.lastRead?.surface ?? state.marks.s0?.surface;
      if (saw !== undefined) receipt.saw = withInk(surfaceWords(saw), saw, [state.lastRead, state.marks.s0]);
    }
    // The part's word on a data send that may have arrived (runData): the receipt says what it said.
    if (outcome === "unknown" && note?.keepDetail === true && note.detail !== undefined) receipt.detail = note.detail.slice(0, RECEIPT_DETAIL_MAX);
    // Whatever the end, a box that showed only the end of the text was compared by those rows alone.
    if (state.tailOnly && receipt.detail === undefined) receipt.detail = TAIL_ONLY;
    // A send that found its own earlier text in the box pressed only the submit key: the receipt says why no text went.
    if (state.finishedOwn === true && receipt.detail === undefined) receipt.detail = FINISHED_OWN;
    if (state.blind) receipt.saw = BLIND_SAW;
    if (state.shellForeground === true) receipt.foreground = "shell";
    // The person's word, beside what Collie saw: the outcome stays whatever the run ended as (M102 spec 01).
    if (state.overrode) receipt.word = "override";
    if (state.draftSeen === true) receipt.draftSeen = true;
    if (state.textAlreadyTyped === true) receipt.textAlreadyTyped = true;
    if (outcome === "typed_not_submitted" && state.marks.s0?.frame?.emptyOnly === true) receipt.terminalOnly = true;
    if (outcome === "refused" && note?.menuSign !== undefined) receipt.menuSign = note.menuSign;
    else if (state.pastSign !== undefined) receipt.menuSign = { kind: state.pastSign.kind, row: state.pastSign.row };
    // The agent's own word may still settle an `unknown` (M102 spec 13): its window, when one is open.
    if (outcome === "unknown") {
      const until = this.awaitingEventUntil(state);
      if (until !== null) receipt.awaitingEventUntil = until;
    }
    return receipt;
  }

  /**
   * Until when a prompt event may settle this run's `unknown` (M102 spec 13), or null: only when its
   * text went out with the submit key (the receipt is open, {@link openSend}), the profile names a
   * prompt event (profile data, `edges.events`), and this pane's hooks send prompt edges
   * ({@link SendDeps.promptEdges}). Which harness has one is never decided here.
   */
  private awaitingEventUntil(state: RunState): number | null {
    if (!namesPromptEvent(state.match?.profile ?? null)) return null;
    if (this.deps.promptEdges?.(state.target.paneId) !== true) return null;
    const entry = this.openSends.find((open) => open.id === state.record.id);
    return entry === undefined ? null : entry.at + receiptWindowMs(entry);
  }

  private async prepare(target: SendTarget): Promise<SendAnswer> {
    const match = await this.deps.profile(target.harness, target.paneId);
    const state = this.bareState({ id: "prepare", text: "", mode: "prepare" }, prepareRecord(target, this.now()), target, match);
    try {
      const snap = await this.stableRead(state, "prepare");
      // A pane with no profile offers nothing: its next tap is a plain send, typed blind.
      return { surface: snap.surface, rowsHash: snap.rowsHash, offers: match === null ? [] : prepareOffers(snap) };
    } catch (err) {
      if (err instanceof Ended) return answerWith({ offers: ["keys"] }, { ...err.extra, detail: err.extra.detail ?? err.message });
      throw err;
    }
  }

  /**
   * One run of the steps. `release` marks the run of a held request (M56 spec 15): a refusal that means
   * "not yet" sends it back to its place in the queue instead of ending it.
   */
  private async run(request: SendRequest, record: SendRecord, named: SendTarget, release = false, overDraft = false): Promise<SendAnswer> {
    let target = named;
    let own = await this.deps.profile(target.harness, target.paneId);
    // A pane where a harness is starting is that harness's pane in waiting: its shell is not the place
    // for the text, and its input box is not there yet (the launch window).
    const starting = await this.startingOf(target, own);
    // A launch window for another harness than the one the pane's program names: two candidates, so the
    // program's name goes and the pane reads as the multiplexer named it, as before #793.
    if (target.muxHarness !== undefined && starting !== null && starting !== target.harness) {
      target = { session: target.session, paneId: target.paneId, harness: target.muxHarness };
      own = null;
    }
    const expected = own !== null || starting === null ? null : await this.deps.profile(starting, target.paneId);
    const match = own ?? expected;
    const state: RunState = {
      // ADR 0203: a text that starts with an unreserved mention lead is a message, and a text that ends on a
      // file mention gets the space its profile's `mention.end` asks for.
      ...this.bareState(withMentionEnd(mentionAsMessage(request, match), match), record, target, match),
      released: release,
      overDraft,
      starting: own === null ? expected !== null : starting !== null,
      startingNamed: own !== null && starting !== null,
    };
    // The bound starts once the profile is known (#594): the profile waits for the binary's version,
    // and a slow or hanging `--version` used to spend the whole bound before S0, so every send ended
    // `unknown(bound)` with nothing read and nothing typed. The wait is measured as `profile`, never counted.
    const waited = this.now() - (record.runAt ?? record.acceptedAt);
    if (waited > 0) {
      state.gaps.profile = waited;
      state.deadline += waited;
    }
    const { locks } = this.deps;
    if (!locks.acquire(state.lockKey, record.id, state.deadline, this.now())) {
      const busy = new Ended("refused", "busy", { detail: ANOTHER_SEND });
      return release ? this.backToQueue(state, busy) : this.settle(state, busy);
    }
    try {
      // A send from an agent view: the screen it was built from, the switch and the trick, read again
      // under the lock, right before anything is read or typed (agent views SECURITY rule 6).
      const moved = state.request.view?.check() ?? null;
      if (moved !== null) throw new Ended("refused", "stale_view", { detail: moved });
      // The data road, when the pick says so (bridge/surface/path.ts). It answers, or hands back null
      // when nothing reached the part: then the screen road below runs the send, once.
      const byData = await this.runData(state, release);
      if (byData !== null) return byData;
      // A Deliver now never takes the screen road, whatever `runData` answers: another agent's words are
      // never typed over the person's draft. It goes back to its place, held for the draft.
      if (state.overDraft === true) return this.overDraftMiss(state, "not-taken");
      await this.steps(state);
      const note: EndNote = { framed: true };
      if (state.heldOther && record.mode === "submit") note.detail = HELD_OTHER;
      else if (state.tailOnly) note.detail = TAIL_ONLY;
      if (state.noticeKey) note.cause = NOTICE_KEY;
      const answer = this.settle(state, new Ended(record.mode === "discard" ? "discarded" : state.steered ? "steered" : "sent", undefined, note));
      if (state.blind && answer.receipt?.outcome === "sent") this.noteBlindSent(state);
      return answer;
    } catch (thrown) {
      if (!(thrown instanceof Ended)) throw thrown;
      // A WalkyTalky message left typed takes its own text out of the box again (takeMailBack).
      const err = thrown.outcome === "typed_not_submitted" && state.request.draftHolds === true ? await this.takeMailBack(state, thrown) : thrown;
      // A released send that met a box still starting waits for it, whatever its probe left: the
      // character is counted as pending, and the hold goes once the box shows it (tickHolds).
      if (release && err.outcome === "refused" && state.startWait === true) return this.backToQueue(state, err);
      if (release && err.outcome === "refused" && err.reason !== undefined && ((NOT_YET.has(err.reason) && state.keys.length === 0) || cleanProbe(state, err))) return this.backToQueue(state, err);
      // A marked send's placeholder probe proved a draft, or could not tell (M78 spec 06): back to its place.
      if (release && err.outcome === "refused" && err.reason === "draft_present" && state.placeholderProbe !== null) return this.backToQueue(state, err);
      if (!release && this.holdsEnd(state, err)) return this.hold(state, err);
      return this.settle(state, err);
    } finally {
      locks.release(state.lockKey, record.id);
    }
  }

  /**
   * One send by the data road (M99 spec 03), under the pane lock, or null for the screen road. A turn
   * the part reports running holds the send as the screen road would (the same queue, card, Cancel
   * and Dismiss); a release that meets a running turn goes back to its place. The part's `sent` is the
   * receipt `sent` with no key; `failed` or no word is `unknown(no_evidence)`: it may have arrived, and
   * nothing sends it again. A send no part took goes to the screen road, once, its record saying so.
   */
  private async runData(state: RunState, release: boolean): Promise<SendAnswer | null> {
    const data = this.deps.data;
    const { request, target, record } = state;
    // A Deliver now runs on the data road or not at all: a miss leaves the message held for the draft, as it was.
    const over = state.overDraft === true;
    if (data === undefined) return over ? this.overDraftMiss(state, "not-linked") : null;
    const address = { session: target.session, paneId: target.paneId };
    const pick = pickSendPath({
      enabled: data.enabled(),
      part: data.door.partOf(address),
      request: { mode: request.mode, text: request.text, when: request.when, fromView: request.view !== undefined, mail: request.draftHolds === true, secret: request.secret === true },
    });
    if (pick.path === "screen") return over ? this.overDraftMiss(state, "not-linked") : null;
    // Another agent process writes this pane's hooks: the part may not run the agent (a background job
    // whose viewer holds the pane). The screen road types into the pane the person sees; a Deliver now
    // stays held for the draft, as for a pane with no part.
    if (data.door.shadowed?.(address) === true) return over ? this.overDraftMiss(state, "not-linked") : null;
    // A request whose data try the agent answered "did not enter" runs on the screen road from then on.
    if (this.droppedByData.has(record.id)) return null;
    const mail = request.draftHolds === true;
    if (over) {
      // Never while a turn runs or a question is open (a dialog), and never on a turn nobody reported:
      // the message keeps waiting for the draft, its try not counted. A `running` word of any age is
      // busy here: a Deliver now never goes on it, and an old one says why as before (M100 spec 05).
      const turn = data.door.turnOf(address, { anyAge: true });
      if (turn === null) return this.overDraftMiss(state, "not-linked");
      if (turn === "running" || data.door.askOpen(address)) return this.overDraftMiss(state, "busy");
    }
    // A draft holds a WalkyTalky message by data too (spec 05, decision of 2026-11-13): another agent's
    // words never go in over the person's draft. The part says whether the box holds one; a part that
    // cannot say, or has not said yet, leaves it unknown, and unknown takes the screen road, which reads
    // the box itself. Unknown is never taken for "no draft", and an old "present" is unknown too (M100
    // spec 05: its "no draft" may have been lost). A phone send (spec 03) is not asked.
    // A Deliver now does not ask: the person chose to deliver over the draft, and the draft is never read.
    const draft = mail && !over ? data.door.draftOf(address) : false;
    if (draft === null) return null;
    const turn = data.door.turnOf(address);
    // A part that has not reported a turn since it bound (a bridge restart, a reload mid turn) leaves
    // the turn unknown: the screen road reads it and runs the send, as today. So does a `running` word
    // grown old (M100 spec 05): its `turn.end` may have been lost, and the screen holds a turn it sees.
    if (turn === null) return null;
    if (turn === "running") {
      const end = new Ended("refused", "turn_running");
      if (release) return this.backToQueue(state, end);
      return this.holdsEnd(state, end) ? this.hold(state, end) : this.settle(state, end);
    }
    if (draft) return this.dataDraftHold(state, release);
    // A message tried by data before, sent back by its part over a draft, goes under a new command id:
    // the queue and the part keep every id they saw, and the part submitted nothing under the old one.
    const commandId = this.deps.store.get(record.id)?.path === undefined ? record.id : retryCommandId(record.id, this.now(), ++this.dataRetries);
    this.deps.store.markPath(record.id, "data");
    // A WalkyTalky delivery goes as `mail`: the text is the envelope the screen road would type (spec 05).
    const command = { id: commandId, kind: mail ? ("mail" as const) : ("prompt" as const), text: request.text };
    // The same hash receipt as the screen road (M102 spec 13): the agent's prompt event settles a data
    // send that may have arrived. It closes again when nothing was submitted by data.
    this.openSend(state);
    const result = await sendByData(data.door, address, over ? { ...command, overDraft: true } : command, data.limits);
    if (result.kind === "screen" || result.kind === "draft") this.closeOpen(record.id);
    // Nothing reached the part: a Deliver now leaves the message where it was, and never takes the screen.
    if (result.kind === "screen" && over) return this.overDraftMiss(state, "not-taken");
    if (result.kind === "screen") {
      this.deps.store.markPath(record.id, "screen");
      // The part took it and the agent answered "did not enter": nothing was submitted by data, so the
      // screen road runs it once, with its own checks (a dialog refused, a running turn held there).
      if (result.why === "dropped") {
        // Bounded: a request held and then cancelled never settles here, so the oldest id goes past the cap.
        if (this.droppedByData.size >= DROPPED_KEEP) this.droppedByData.delete(this.droppedByData.values().next().value ?? "");
        this.droppedByData.add(record.id);
        console.log(`[send] ${record.id} data road dropped on ${target.paneId}: the screen road runs it`);
      }
      return null;
    }
    // A part too old to know `overDraft` read the draft and submitted nothing: still held, for the draft.
    if (result.kind === "draft" && over) return this.overDraftMiss(state, "not-taken");
    // The part found a draft in the box as it was about to submit, and submitted nothing: held again.
    if (result.kind === "draft") return this.dataDraftHold(state, release);
    if (result.kind === "sent") return this.settle(state, new Ended("sent", undefined, { framed: false }));
    // A `failed` carries the part's word into the receipt and the phone's card; no word stays as it was.
    if (result.why === "failed") return this.settle(state, new Ended("unknown", "no_evidence", { framed: false, detail: partFailedDetail(result.reason ?? null, result.detail ?? null), keepDetail: true }));
    return this.settle(state, new Ended("unknown", "no_evidence", { framed: false }));
  }

  /**
   * A WalkyTalky message held by data over the person's draft (spec 05, decision of 2026-11-13): the
   * screen road's own `draft_present` hold, with its mark, Cancel and Drop, and nothing typed. A
   * release that meets the draft again goes back to its place without counting a try: the message's own
   * clock bounds the wait. It goes when the part says the draft is gone, at the turn's end, or on the
   * poll's release; each of those runs this road again, which asks the part's draft state first.
   */
  /**
   * A Deliver now that did not go (spec 05, Deliver now): the message goes back to its place, held for the
   * draft as before, its try not counted, and the reason is kept for {@link deliverOverDraft}'s answer.
   */
  private overDraftMiss(state: RunState, why: OverDraftMiss): SendAnswer {
    this.overDraftMisses.set(state.record.id, why);
    return this.backToQueue(state, new Ended("refused", "draft_present", { detail: "The box holds a draft." }));
  }

  private dataDraftHold(state: RunState, release: boolean): SendAnswer {
    const end = new Ended("refused", "draft_present", { detail: "The box holds a draft." });
    if (release) return this.backToQueue(state, end);
    if (this.deps.holds === undefined || state.request.view !== undefined || state.request.when === "steer" || !HOLDABLE.has(state.request.mode)) return this.settle(state, end);
    return this.hold(state, end);
  }

  /**
   * The target with the harness its foreground program runs ({@link SendDeps.paneHarness}), for a pane
   * the multiplexer names no agent on; else the target as it came. A name with no profile, or a throw,
   * keeps the target as it came: the blind road and its refusal stay for a pane nothing can name.
   */
  private async namedTarget(target: SendTarget): Promise<SendTarget> {
    if (this.deps.paneHarness === undefined || (target.harness !== "" && target.harness !== MUX_SHELL_AGENT)) return target;
    try {
      const harness = await this.deps.paneHarness(target.paneId);
      if (harness === null || harness === "" || harness === MUX_SHELL_AGENT) return target;
      return { ...target, harness, muxHarness: target.harness };
    } catch (err) {
      console.warn(`[send] the pane's program read failed: ${err instanceof Error ? err.message : String(err)}`);
      return target;
    }
  }

  /** The harness starting in the pane ({@link SendDeps.starting}), or null. A throw reads as null. */
  private async startingOf(target: SendTarget, own: ProfileMatch | null): Promise<string | null> {
    if (this.deps.starting === undefined) return null;
    try {
      // A harness named from the pane's program is not the multiplexer's word: the launch window reads
      // that pane as one with no profile of its own, so an agent still starting there is waited for.
      const harness = await this.deps.starting(target.paneId, own === null || target.muxHarness !== undefined ? null : target.harness);
      return harness === null || harness === "" ? null : harness;
    } catch (err) {
      console.warn(`[send] the starting read failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Tell {@link SendDeps.framed} the starting harness's box is on screen. Never throws, and never changes the answer. */
  private noteFramed(state: RunState): void {
    const harness = state.startingNamed ? state.target.harness : state.match?.profile.id;
    if (harness === undefined) return;
    try {
      this.deps.framed?.(state.target.paneId, harness);
    } catch (err) {
      console.warn(`[send] the framed note failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Tell {@link SendDeps.deaf} the starting harness's box showed no probe. True when the pane is
   * starting: this run's window, or one the dependency keeps or opens again. Never throws.
   */
  private noteDeaf(state: RunState): boolean {
    const harness = state.startingNamed || !state.starting ? state.target.harness : state.match?.profile.id;
    if (harness === undefined || harness === "" || this.deps.deaf === undefined) return state.starting;
    try {
      return this.deps.deaf(state.target.paneId, harness, state.probeAt) > 0 || state.starting;
    } catch (err) {
      console.warn(`[send] the deaf note failed: ${err instanceof Error ? err.message : String(err)}`);
      return state.starting;
    }
  }

  /**
   * A probe character this run typed into the box of a harness that is starting stays where Collie did
   * not take it out (no Backspace followed it): the pane counts it as pending ({@link SendDeps.deaf}),
   * so no later send types another before it shows, and a release waits for it in its place. Only on a
   * starting pane; never throws.
   */
  private notePending(state: RunState): void {
    if (!state.starting) return;
    this.noteDeaf(state);
    if (state.released === true) state.startWait = true;
  }

  /** The probe characters pending on the run's pane ({@link SendDeps.pending}). A throw reads as 0. */
  private pendingOf(state: RunState): number {
    return this.pendingOn(state.target.paneId);
  }

  private pendingOn(paneId: string): number {
    if (this.deps.pending === undefined) return 0;
    try {
      return this.deps.pending(paneId);
    } catch (err) {
      console.warn(`[send] the pending read failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  }

  /**
   * How many of Collie's own probe characters an idle box holds when they are its whole text
   * (probe-marker.ts), else 0. Only a request that would act on the box counts them: a send, a
   * command, Add to it, Replace and Discard. A box with any other text in it is never counted.
   */
  private residueOf(state: RunState, s0: Snap): number {
    const { frame, surface } = s0;
    if (frame === null || frame.scrolled === true || state.manual || s0.notice !== null) return 0;
    if (surface.turn !== "idle" || surface.modal !== "none" || surface.composer !== "draft") return 0;
    const { mode } = state.request;
    if (mode !== "send" && mode !== "command" && mode !== "append" && mode !== "replace" && mode !== "discard") return 0;
    return probeResidue(boxText(frame), probeCharOf(state.match));
  }

  /**
   * Takes Collie's own probe characters out of a box the draft probe just proved: one Backspace each,
   * then reads until the box reads empty. The read is where the request goes on from; a box that does
   * not empty ends `probe_failed`, saying what may remain, and no other key follows.
   */
  private async removeResidue(state: RunState, markers: number): Promise<Snap> {
    const probe = probeCharOf(state.match);
    const left = (snap: Snap | null): Ended => new Ended("refused", "probe_failed", sawNote(snap, { detail: residueLeft(probe), framed: true, offers: ["keys"] }));
    this.stretch(state, BOUNDS.probe.ms);
    try {
      await this.keysThroughGate(state, Array.from({ length: markers }, () => "Backspace"), "refused");
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") throw left(state.lastRead);
      throw err;
    }
    const back = await this.poll(state, "probe", { reads: BOUNDS.probe.reads, ms: BOUNDS.probe.ms }, (snap) =>
      snap.frame !== null && snap.surface.modal === "none" && boxText(snap.frame) === "" ? "pass" : "wait",
    );
    if (back.verdict !== "pass" || back.snap === null) throw left(back.snap);
    return back.snap;
  }

  /** Tell {@link SendDeps.blindSent} a blind send went out. Never throws, and never changes the answer. */
  private noteBlindSent(state: RunState): void {
    try {
      // A sign-in code never reaches the shell-line record (sent.ts).
      if (isSecretSend(state)) return;
      this.deps.blindSent?.({ session: state.target.session, paneId: state.target.paneId, text: state.request.text });
    } catch (err) {
      console.warn(`[send] the blind-send note failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private settle(state: RunState, end: Ended): SendAnswer {
    this.droppedByData.delete(state.record.id);
    const outcome = this.settleOpen(state, end.outcome);
    if (outcome === "refused" && end.reason === "write_failed" && end.extra.detail !== undefined) {
      console.warn(`[send] ${state.record.id} write_failed on ${state.target.paneId}: ${end.extra.detail}`);
    }
    const receipt = this.receiptOf(state, outcome, outcome === "effective" ? undefined : end.reason, end.extra.cap, end.extra);
    this.deps.store.settle(state.record.id, receipt);
    this.noteLeftTyped(state, receipt.outcome);
    // A send the harness holds for after the turn: a card until the journal or the box closes it (ADR 0122).
    // A steer is kept too, with no card of its own: a Stop may give it back together with the queue. So is a
    // send that started a turn: a Stop early in it gives the prompt back to the box (queued.ts, SUBMITTED).
    const submitted = (receipt.outcome === "sent" || receipt.outcome === "effective") && receipt.queued !== true;
    // A sign-in code is not kept for a queued or returned card: the field is not a turn's input box.
    if (!isSecretSend(state) && ((receipt.outcome === "sent" && receipt.queued === true) || receipt.outcome === "steered" || submitted)) {
      this.queuedSends.add({
        id: state.record.id,
        session: state.target.session,
        paneId: state.target.paneId,
        generation: state.generation,
        text: state.request.text,
        collapse: state.match?.profile.collapse.pattern ?? null,
        at: this.now(),
        steer: receipt.outcome === "steered",
        submitted,
      });
    }
    this.count(state, receipt, end.extra.surface);
    const framed = end.extra.framed ?? (state.marks.s0?.frame ?? null) !== null;
    return answerWith({ receipt, offers: receipt.terminalOnly === true ? [] : end.extra.offers ?? offersOf(outcome, receipt.reason, framed, end.extra.surface) }, end.extra);
  }

  /**
   * Keeps or forgets the text a send left typed in the box (2026-11-13). A `typed_not_submitted` of a
   * send, a command or a Replace that someone asked for now (not a release from the hold queue, not a
   * WalkyTalky message, not a view's send, not a steer) is remembered with the pane's generation. Any
   * other end that pressed a submit or clear key (sent, steered, discarded, unknown) forgets it; a
   * refusal leaves it, because a refusal typed nothing that stayed. An `unknown` whose text write was not
   * confirmed and did not show ({@link RunState.writeUnseen}) pressed no key after the write and may
   * land late: it is remembered too, so a confirmed resend of the same text finds it and never types it
   * a second time (M100 spec 03).
   */
  private noteLeftTyped(state: RunState, outcome: SendOutcome): void {
    const key = state.lockKey;
    if (outcome === "typed_not_submitted" || (outcome === "unknown" && state.writeUnseen === true)) {
      if (!ownTextKind(state)) {
        this.leftTyped.delete(key);
        return;
      }
      this.leftTyped.set(key, { generation: state.generation, text: sendLines(state.request.text).join("\n"), at: this.now() });
      return;
    }
    if (outcome !== "refused" && outcome !== "held") this.leftTyped.delete(key);
  }

  /**
   * Whether this send finishes a text an earlier send typed and left in the box, instead of being
   * refused as a draft (2026-11-13). Memory alone never decides it: the earlier send must have left
   * this exact text on this pane, in this generation, inside {@link LEFT_TYPED_MS}, AND the settled
   * S0 read must show it: a frame that is the conversation's (no other screen, no notice over it, not
   * scrolled), no modal, the composer a draft, and the box holding exactly the text ({@link boxHolds},
   * the rule S1 uses). A box that may show its placeholder as a draft (an unstyled read,
   * `idle.placeholders.anyText`) is left to the probe as before. Text a person typed in the terminal
   * was never remembered, and text edited there no longer matches, so both refuse `draft_present`.
   */
  private finishesOwnText(state: RunState, s0: Snap, lines: readonly string[]): boolean {
    if (s0.otherScreen !== null || s0.notice !== null || popupTakesEnter(s0, lines) || s0.surface.modal !== "none") return false;
    return this.ownTextInBox(state, s0, lines);
  }

  /**
   * Whether the box S0 read holds exactly the text an earlier send of this request's text typed and left
   * there ({@link finishesOwnText} without its no-popup, no-notice, no-modal rule): the person's override
   * reads it so it never types the same text a second time after it (a Submit refused for a popup, then
   * Send anyway with a new id).
   */
  private ownTextInBox(state: RunState, s0: Snap, lines: readonly string[]): boolean {
    const { request } = state;
    if (request.mode !== "send" && request.mode !== "command") return false;
    if (!ownTextKind(state)) return false;
    const { frame, surface } = s0;
    if (frame === null || frame.scrolled === true) return false;
    if (surface.composer !== "draft" || mayHoldPlaceholder(state.match, s0)) return false;
    // In memory since this bridge started; after a restart, the request files (leftInStore).
    const left = this.leftTyped.get(state.lockKey) ?? this.leftInStore(state);
    if (left === null || left.generation !== state.generation || left.text !== lines.join("\n")) return false;
    if (this.now() - left.at > LEFT_TYPED_MS) return false;
    if (state.command) return commandBoxMatches(boxText(frame), "", lines, collapseOf(state.match));
    const whole = this.deps.mux.pasteBlock !== undefined ? wholePaste(state.match, lines, this.deps.imageFile) : uploadAlone(state.match, lines, this.deps.imageFile);
    return boxHolds(frame, "", whole?.lines ?? lines, collapseOf(state.match), whole) === "all";
  }

  /**
   * The text an earlier send left typed, read back from the request files after a bridge restart or crash
   * (2026-11-13): the newest settled request on this pane that did not end refused or held, inside
   * {@link LEFT_TYPED_MS}. It counts only when it is a send, a command or a Replace that ended
   * `typed_not_submitted`, or `unknown(crash)` before its submit key went out, in this pane generation, and
   * its salted text hash is this request's text's. The files keep no text, so the text is this request's
   * own, and the S0 read must still show it in the box ({@link finishesOwnText}). Read only on that path:
   * a draft in the box that reads exactly as this request's text.
   */
  private leftInStore(state: RunState): LeftTyped | null {
    const since = this.now() - LEFT_TYPED_MS;
    const { session, paneId } = state.target;
    const ended = this.deps.store
      .list()
      .filter((record) => record.id !== state.record.id && record.session === session && record.paneId === paneId && record.acceptedAt >= since && record.receipt !== undefined)
      .filter((record) => record.receipt!.outcome !== "refused" && record.receipt!.outcome !== "held");
    const last = ended.at(-1);
    if (last === undefined || last.paneGeneration !== state.generation) return null;
    if (last.mode !== "send" && last.mode !== "command" && last.mode !== "replace") return null;
    const { outcome, reason } = last.receipt!;
    const typed = outcome === "typed_not_submitted" || (outcome === "unknown" && reason === "crash" && last.submitSentAt === undefined);
    if (!typed || last.textHash !== this.deps.store.hashText(state.request.text)) return null;
    return { generation: last.paneGeneration, text: sendLines(state.request.text).join("\n"), at: last.acceptedAt };
  }

  /**
   * A WalkyTalky message (`draftHolds`) that stopped before its submit key takes its own text out of the
   * box again (2026-11-13): another agent's words must not sit in the person's input box, where every
   * later delivery is held behind them as a draft and a person's Enter would send them as their own.
   * Only text the read proves is the message's: a fresh read must show the box, the conversation's,
   * with no modal and no cue, holding exactly the typed text, unfolded (a collapsed paste is left). Then
   * Backspace goes, as many as the box shows characters, and each later read must show what is left as
   * the start of the typed text and shorter than before. Any other read stops it at once, with what it
   * did so far. A dialog that ended the send (`modal_cue`) gets no key. An empty box ends the send
   * `refused` (`changed`): nothing of it stayed, and the message waits in the inbox.
   * A box Collie sends into only while it is empty (`emptyOnly`) gets no key: its text may be edited there,
   * and the comparison ignores white space.
   */
  private async takeMailBack(state: RunState, end: Ended): Promise<Ended> {
    if (end.reason === "modal_cue" || state.match === null || state.marks.s0?.frame?.emptyOnly === true) return end;
    const typed = wsFree(sendLines(state.request.text).join(""));
    const key = state.match.profile.keys.clear.key;
    this.stretch(state, CLEAR_BOUND.ms);
    const until = Math.min(this.now() + CLEAR_BOUND.ms, state.deadline);
    let before: number | null = null;
    for (let i = 0; i < CLEAR_BOUND.reads; i++) {
      let snap: Snap | null;
      try {
        snap = await this.read(state, "clear", until);
      } catch (err) {
        if (err instanceof StepLate || err instanceof Ended) return end;
        throw err;
      }
      const frame = snap?.frame ?? null;
      if (snap === null || frame === null || frame.scrolled === true || snap.otherScreen !== null || snap.surface.modal !== "none" || snap.cueStrength !== "none") return end;
      const shown = wsFree(boxText(frame));
      if (shown.length === 0) return before === null ? end : new Ended("refused", "changed", sawNote(snap, { framed: true, detail: MAIL_TAKEN_BACK }));
      // The first read: exactly the typed text. Each later one: what is left of it, shorter than before.
      if (before === null ? shown !== typed : !typed.startsWith(shown) || shown.length >= before) return end;
      before = shown.length;
      try {
        await this.keysThroughGate(state, Array.from({ length: [...boxText(frame)].length }, () => key), "typed_not_submitted");
      } catch (err) {
        // Backspaces not confirmed in time may still land: the box is no longer what `end` says.
        if (err instanceof Ended) return err.outcome === "unknown" ? err : end;
        throw err;
      }
      await this.sleep(FIRST_GAP_MS);
    }
    return end;
  }

  /** The counters key of a request: harness, binary version, profile id and status, `-` where there is none. */
  private keyOf(state: RunState): CounterKey {
    const { target, match } = state;
    return { harness: match?.profile.id ?? (target.harness === "" ? "-" : target.harness), version: match?.version ?? "-", profileId: match?.profile.id ?? "-", status: match?.status ?? "-" };
  }

  /**
   * The blanked shape of the last read of a send that a report may list (`refused`, `typed_not_submitted`,
   * `unknown`), into the bridge's ring. The rows are blanked before they are kept; the raw rows are not.
   * Never throws: a failure is one fixed log line, with no text of the screen in it.
   */
  private keepSilhouette(state: RunState, receipt: SendReceipt): void {
    const { silhouettes } = this.deps;
    if (silhouettes === undefined || !SILHOUETTE_OUTCOMES.has(receipt.outcome)) return;
    const snap = state.lastRead ?? state.marks.s0;
    if (snap === null) return;
    try {
      const answer = silhouetteAnswer(snap.rows, readerOfSnap(snap, state.match), "refusal");
      const { session, paneId } = state.target;
      silhouettes.push({ session, paneId, generation: this.deps.generation(paneId), requestId: receipt.requestId, answer });
    } catch {
      console.warn("[send] the shape capture of a refused send could not be built");
    }
  }

  /**
   * The shape Collie kept of one of `requestIds` on this pane (Report a problem, ADR 0123), or null. An
   * entry of an older generation of the pane is dropped on the way.
   */
  reportSilhouette(session: string, paneId: string, requestIds: readonly string[]): SilhouetteAnswer | null {
    return this.deps.silhouettes?.of(session, paneId, this.deps.generation(paneId), requestIds) ?? null;
  }

  /**
   * The shape of the pane's screen now, for a report with no kept capture: one styled read, the pane's
   * profile, its frame, cues and menu sign. A read the multiplexer marks partial says so in the account.
   * Null when the read fails.
   */
  async silhouetteNow(paneId: string, harness: string): Promise<SilhouetteAnswer | null> {
    const grid = await this.deps.mux.readGrid(paneId, { scope: "viewport", lines: SEND_READ_LINES, styling: "preserve" });
    if (!grid.ok) return null;
    const rows = readRows(grid.value.text);
    const match = await this.deps.profile(harness, paneId).catch(() => null);
    const idle = match?.profile.idle ?? null;
    const frame = idle === null ? null : inputFrameOf(rows, idle);
    const cues = readCuesFor(rows, frame, idle);
    const texts = rows.map((row) => rowText(row).trimEnd());
    const sign = menuSign(texts, frame === null ? null : { top: frame.top, skip: new Set(Array.from({ length: frame.interior.last - frame.interior.first + 1 }, (_, i) => frame.interior.first + i)) });
    const source: ReaderSource = {
      unstyled: grid.value.unstyled === true || readIsUnstyled(rows),
      partial: grid.value.partial === true,
      frame,
      cues: cues.cues,
      strength: cues.strength,
      sign,
      profile: profileOfMatch(match),
    };
    return silhouetteAnswer(rows, source, "report");
  }

  /**
   * One settled request into the counters, and an example into the examples folder: a probed send
   * that went out, or a refusal whose modal read `unreadable` or `unknown` (`refusedOn`, the answer's
   * Surface, else the last read's). Never throws and never waits on anything: a counter is not a verdict.
   */
  private count(state: RunState, receipt: SendReceipt, refusedOn?: Surface): void {
    this.keepSilhouette(state, receipt);
    const { ledger } = this.deps;
    if (ledger === undefined) return;
    try {
      const key = this.keyOf(state);
      const probed = receipt.keys.includes("probe");
      ledger.send(key, { outcome: receipt.outcome, reason: receipt.reason, probed, released: state.released === true });
      const s0 = state.marks.s0;
      if (probed && s0 !== null && (receipt.outcome === "sent" || receipt.outcome === "effective")) {
        const win = bottomWindow(s0.plainRaw);
        ledger.example({
          requestId: receipt.requestId,
          ...key,
          outcome: receipt.outcome,
          cluster: s0.plainRaw.slice(win.first, win.end),
          frame: s0.rowsHash,
          textLength: receipt.textLength,
        });
      }
      if (receipt.outcome === "refused") this.refusalExample(state, receipt, key, refusedOn);
    } catch (err) {
      console.warn(`[surface] counters failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * A refusal over a screen Collie could not read, kept as a negative example: the last read's bottom
   * cluster, and each cue of its framed read with its row. The ledger masks every row the same way as
   * a sent example's. Refusals keep their own cap, one per frame hash and reason a day.
   */
  private refusalExample(state: RunState, receipt: SendReceipt, key: CounterKey, refusedOn: Surface | undefined): void {
    const snap = state.lastRead ?? state.marks.s0;
    if (snap === null) return;
    const modal = (refusedOn ?? snap.surface).modal;
    if (modal !== "unreadable" && modal !== "unknown") return;
    const win = bottomWindow(snap.plainRaw);
    this.deps.ledger?.example({
      requestId: receipt.requestId,
      ...key,
      outcome: "refused",
      reason: receipt.reason ?? "-",
      modal,
      cues: snap.cues.map((cue) => ({
        kind: cue.kind,
        at: cue.row >= win.first && cue.row < win.end ? cue.row - win.first : null,
        row: snap.texts[cue.row] ?? "",
      })),
      cluster: snap.plainRaw.slice(win.first, win.end),
      frame: snap.rowsHash,
      textLength: receipt.textLength,
    });
  }

  // ── The steps ──

  private async steps(state: RunState): Promise<void> {
    const { request, match } = state;
    const profile = match?.profile ?? null;
    const lines = sendLines(request.text);
    const leads = profile?.reservedLeads ?? GENERIC_LEADS;
    const writes = request.mode === "send" || request.mode === "command" || request.mode === "append" || request.mode === "replace";

    if (writes) {
      const refusal = textRefusal(request, match);
      if (refusal !== null) throw refusal;
    }
    // A steer (M69): who asked, and whether it is a message to a pane that can be steered at all.
    // Nothing is read or typed for these refusals.
    if (request.when === "steer") {
      if (request.fromPhone !== true) throw new Ended("refused", "steer_not_allowed", { detail: STEER_NOT_ALLOWED });
      if (request.mode !== "send") throw new Ended("refused", "steer_unsupported", { detail: STEER_MESSAGE_ONLY });
      // No profile, no steer key, or a version Collie may not trust with a turn: the same answer on an
      // idle and a running turn, before any read, so a pane that cannot steer always says so.
      if (!steerTrusted(match)) throw new Ended("refused", "steer_unsupported", { detail: STEER_UNSUPPORTED });
    }
    // Submit and Discard name the text the box holds: a command's text may stand there with its lead read as a mode marker.
    // A Replace whose text starts with a reserved lead empties the box and then sends a command, so it is one from here on.
    if ((request.mode === "submit" || request.mode === "discard" || request.mode === "replace") && reservedLead(lines[0] ?? "", leads) !== null) state.command = true;
    // A draft that went as one paste is read the way the send read it.
    // A lone upload path is one paste on every multiplexer, so its image form is read without `pasteBlock` too (uploadAlone).
    if ((request.mode === "submit" || request.mode === "discard") && !state.command) {
      state.whole = this.deps.mux.pasteBlock !== undefined ? wholePaste(match, lines, this.deps.imageFile) : uploadAlone(match, lines, this.deps.imageFile);
    }
    const { whole } = state;
    // On a box at its scroll height the text Collie typed is compared by the rows in view (boxHolds).
    const holds = (frame: Frame): boolean => {
      if (state.command) return commandBoxMatches(boxText(frame), "", lines, collapseOf(match));
      const held = boxHolds(frame, "", whole?.lines ?? lines, collapseOf(match), whole);
      state.tailOnly = held === "tail";
      return held !== null;
    };

    // A send with a view's head goes only where S0 can prove the session free (rule 5): never blind.
    if (match === null && request.view?.head === true) throw new Ended("refused", "not_free", { detail: VIEW_NO_PROFILE });
    if (match === null && (request.mode === "send" || request.mode === "command")) {
      await this.blindSend(state, lines);
      return;
    }

    this.begin(state);
    let s0 = await this.settledS0(state);
    state.marks.s0 = s0;
    // A suggestion the profile's own colour already marks (issue 854): the run knows its words and colour as
    // if a probe had proven them, so the text Collie types that starts it compares without its rest.
    this.knownSuggestion(state, s0);
    // The launch window: a harness is starting in the pane, and its box is not on screen yet. No probe
    // either, for the probe would be typed into the shell. A dialog the pane's own profile lifts is the
    // harness up and asking: it keeps its own path. A box on screen is not yet a box that reads keys
    // (omp draws its box long before it reads one): the window ends once the probe shows in it.
    if (state.starting && s0.frame === null && (!state.startingNamed || askOf(s0.surface.modal) === null)) {
      throw new Ended("refused", "probe_failed", { surface: s0.surface, framed: false, detail: notStartedDetail(match) });
    }
    this.atS0(state, s0);
    // The person's override on a screen that is not free (M102 spec 12): refused only for a moved screen
    // or a menu, typed with no key on a reading that would have refused, else on as before.
    await this.overrideAtS0(state, s0, lines);
    this.offerDraftSeen(state, s0);
    // At most one of Collie's probe characters unaccounted for per pane (2026-10-26): while one an
    // earlier send typed into a starting box has not shown, a request that would type into the box
    // types no probe of its own. Once it shows, the residue rule below takes it out first.
    if (writes && this.pendingOf(state) > 0 && this.residueOf(state, s0) === 0) {
      if (state.released === true) state.startWait = true;
      throw new Ended("refused", "probe_failed", { surface: s0.surface, framed: s0.frame !== null, detail: pendingDetail(match, probeCharOf(match)) });
    }
    // The same text again onto the box an earlier send typed it into and left (2026-11-13): S0 read the box
    // holding exactly it, so this send presses only the submit key, as a Submit does. Nothing is typed.
    if (this.finishesOwnText(state, s0, lines)) {
      state.finishedOwn = true;
      if (!state.command) state.whole = this.deps.mux.pasteBlock !== undefined ? wholePaste(match, lines, this.deps.imageFile) : uploadAlone(match, lines, this.deps.imageFile);
      await this.submitTyped(state, s0, holds, lines);
      return;
    }
    // A box whose whole text is Collie's own probe characters (a box that was drawn before it read keys
    // kept them, probe-marker.ts) is proven like a draft, then emptied of exactly them.
    const residue = this.residueOf(state, s0) > 0;
    // A draft read is a reading until a probe proves it (the header, 2026-10-25). A stale frame gets one
    // more S0 read, and the run goes on from it or ends refused.
    if (residue || this.draftToProve(state, s0, holds)) {
      const started = this.now();
      const probeWrites = state.probeWriteMs;
      if (!residue && state.request.draftHolds === true && s0.frame !== null) state.placeholderProbe = boxText(s0.frame);
      let proven: Snap;
      try {
        proven = await this.proveDraft(state, s0);
      } catch (err) {
        // A marked send's placeholder probe that failed keeps the hold (M78 spec 06): it ends as a draft
        // still present, never as a refusal that would leave the message in the inbox.
        if (state.placeholderProbe !== null && err instanceof Ended && err.outcome === "refused" && err.reason === "probe_failed") {
          state.placeholderFailed = true;
          throw new Ended("refused", "draft_present", { surface: s0.surface, framed: true, detail: PLACEHOLDER_UNPROVEN });
        }
        throw err;
      } finally {
        // The proof is its own gap, on a refusal too: S0's gap stays the time of its two reads, and the
        // proof's own writes stay in it, out of the send probe's `probeWrite`.
        const spent = this.now() - started;
        state.gaps.proof = spent;
        state.stepStart += spent;
        state.probeWriteMs = probeWrites;
      }
      if (proven !== s0) {
        s0 = proven;
        state.marks.s0 = s0;
        this.atS0(state, s0);
      }
    }
    const markers = this.residueOf(state, s0);
    if (markers > 0) {
      s0 = await this.removeResidue(state, markers);
      state.marks.s0 = s0;
      this.atS0(state, s0);
      // A Discard is for what Collie typed: the box held only Collie's probe characters, and they are out.
      if (request.mode === "discard") return;
    }

    switch (request.mode) {
      case "submit": {
        // A returned card's Send goes only on an idle turn: a busy one means the text may be on its way.
        if (request.returnedCard === true && s0.surface.turn !== "idle") throw new Ended("refused", "not_free", { surface: s0.surface, detail: RETURNED_BUSY });
        await this.submitTyped(state, s0, holds, lines);
        return;
      }
      case "discard": {
        const located = this.typedBox(state, s0, holds, lines);
        if (s0.frame === null && located === null) throw new Ended("refused", "not_free", { surface: s0.surface, detail: BOX_CHANGED });
        this.lap(state, "s0");
        // The length of the text Collie typed sizes the clear of a box that hides its head; a box that
        // held another text has no length Collie knows.
        if (located === null) await this.clear(state, s0, state.heldOther ? null : [...lines.join("\n")].length);
        else await this.clearBare(state, located);
        this.lap(state, "clear");
        return;
      }
      case "replace": {
        const frame = this.draftFrame(state, s0);
        // A draft the clear would refuse is refused here, before the probe types anything.
        if (boxText(frame).length > 0) clearLength(s0, frame, null);
        // The box would end up holding one of the notice's keys alone, which answers the notice.
        if (this.answersNotice(state, s0)) throw noticeRefusal(s0);
        // S0 ends with its two reads. The box is emptied after the probe, below.
        this.lap(state, "s0");
        break;
      }
      case "append": {
        const frame = this.draftFrame(state, s0);
        // Add to it on a box the person emptied since the phone saw its draft: the key would stand
        // alone in the box, and the notice would take it.
        if (boxText(frame).trim().length === 0 && this.answersNotice(state, s0)) throw noticeRefusal(s0);
        break;
      }
      case "send":
      case "command":
        this.gateSend(state, s0);
        if (request.when === "steer") this.gateSteer(state, s0);
        break;
      case "prepare":
        return;
    }
    if (request.mode !== "replace") this.lap(state, "s0");

    // Replace probes over the draft it is about to empty (Brief 5, 2026-11-20): the draft is the person's,
    // so it goes only once every check that can still refuse before a write has passed. A probe that ran
    // after the clear could fail (a dialog that opens in a running turn) and leave the box empty and the
    // text not typed. So the probe goes after the draft, as Add to it's does, and the clear follows it.
    const clears = request.mode === "replace" && s0.frame !== null && boxText(s0.frame).length > 0;
    const prefix = request.mode === "append" && s0.frame !== null ? boxText(s0.frame) : "";
    const text = lines.join("");
    // A manual send (the person confirmed a screen that is not free) is always probed, and so is any
    // send into a running turn (a send, Add to it, Replace): a dialog can open at any moment of a turn.
    // A notice's digit is never probed: S0 proved the box empty, and no key but the digit may reach a box under the notice.
    state.probed =
      !state.noticeKey &&
      // After a second S0 read of a stale box the box is proven by the probe again, whatever the profile says.
      // So is a box of a harness that is starting: it may be drawn and still read no keys.
      (state.reread ||
      state.starting ||
      state.queued ||
      s0.frame === null ||
      match === null ||
      match.status !== "verified" ||
      // A probe the profile calls provisional (no live send passed on a version inside its range) is never skipped.
      match.profile.probe.status !== "verified" ||
      (!isFree(s0.surface) && request.mode !== "append" && request.mode !== "replace") ||
      ([...text].length >= 1 && [...text].length <= SHORT_TEXT));
    let landing: Landing | null = null;
    try {
      if (state.probed) {
        const probed = await this.probe(state, s0, clears && s0.frame !== null ? boxText(s0.frame) : prefix);
        landing = probed.landing;
        // A late probe's second chance went from a fresh S0 (the header): the request goes on from it.
        if (probed.base !== s0) {
          s0 = probed.base;
          state.marks.s0 = s0;
        }
      }
    } finally {
      // Lapped on a failed probe too, so its receipt says where the time went.
      this.lapProbe(state);
    }
    // The probe showed in the box and went again: the starting harness reads keys, its window ends.
    if (state.starting && state.probed) this.noteFramed(state);
    if (clears) {
      // The draft is the person's (or one a refusal left there): Collie knows only what the box shows.
      // Emptying the box is its own step with its own bound.
      s0 = await this.clear(state, s0, null);
      state.marks.s0 = s0;
      this.lap(state, "clear");
    }

    if (!state.command && !state.noticeKey) {
      // A lone upload path is one paste on every multiplexer (the write per line), so the harness may attach it there too (uploadAlone).
      state.whole = this.deps.mux.pasteBlock !== undefined ? wholePaste(match, lines, this.deps.imageFile) : uploadAlone(match, lines, this.deps.imageFile);
    }
    // A text that is the placeholder's own words reads as the placeholder once typed: from here the box is read as it shows.
    if (state.ghost !== null && wsFree(lines.join("")) === wsFree(state.ghost.text)) state.ghost = null;
    await this.write(state, lines, s0);
    this.lap(state, "write");

    if (state.noticeKey) {
      await this.awaitNoticeAnswer(state);
      this.lap(state, "s2");
      return;
    }

    // A harness that swallows a submit key sent too soon after the text names its pause in the
    // profile (`paste.settleMs`, #507): the blind send's 350 ms is the same pause with no profile
    // to name it. The pause sits before S1, so the read Enter is minted on is taken after it.
    const settleMs = state.match?.profile.paste?.settleMs;
    // A steer waits the profile's own pause before the steer key too (Codex reads a quick Enter as part
    // of a paste, M69); the longer of the two pauses, once.
    const steerDelayMs = state.steer ? (state.match?.profile.keys.steerDelayMs ?? 0) : 0;
    const pauseMs = Math.max(settleMs ?? 0, steerDelayMs);
    if (pauseMs > 0) await this.sleep(pauseMs);

    const s1 = await this.awaitTyped(state, s0, landing, prefix, state.whole?.lines ?? lines);
    state.marks.s1 = s1;
    this.lapS1(state);
    this.checkGeneration(state, "typed_not_submitted");

    // A steer whose turn ended while the text went in goes as the plain send S0's read put it on: a
    // steer is never held, and the keys of the queued path are what a plain send presses there.
    if (state.steer && s1.surface.turn !== "running") state.steer = false;
    await this.commit(state, s1);
    this.lap(state, "commit");
    if (state.steer) {
      await this.awaitSteered(state, s1, lines);
      this.lap(state, "s2");
      return;
    }
    await this.awaitSent(state, s0, landing, lines);
    this.lap(state, "s2");
    await this.lateWitness(state, lines);
  }

  /**
   * A send or a command on a pane with no profile (a bare shell, a program, an agent Collie has no
   * profile for): the text, a 350 ms pause, then Enter through the gate, the way the reply route sent
   * before the protocol. No profile means no box to prove free and no submit key to trust but Enter,
   * so nothing is probed and the person's first tap is the send. One read comes first, for one thing
   * only: a password prompt on the last rows (#103, ADR 0017, the phone's own detector) refuses the
   * send before any key, with the key pad offered, so a text is never typed into a prompt that does
   * not echo it. The phone shows its password-prompt notice beside that refusal. The lock, the receipt
   * and the request id still hold. `textRefusal` already turned away a text of more than one line. A
   * failed Enter leaves the text in the pane with only the key pad offered: no rows hash binds a Submit.
   */
  private async blindSend(state: RunState, lines: readonly string[]): Promise<void> {
    state.blind = true;
    this.begin(state);
    const until = Math.min(this.now() + BOUNDS.s0.ms, state.deadline);
    let snap: Snap | null;
    try {
      snap = await this.read(state, "s0", until);
    } catch (err) {
      if (err instanceof StepLate) throw new Ended("refused", "bound", { detail: `The screen did not read inside ${String(BOUNDS.s0.ms)} ms.` });
      throw err;
    }
    if (snap === null) throw this.noRead(state);
    state.marks.s0 = snap;
    this.checkGeneration(state, "refused");
    // No profile, no sign-in field to read: a sign-in code is never typed blind (2026-11-17).
    if (state.request.secret === true) throw new Ended("refused", "no_secret_field", { surface: snap.surface, framed: false, detail: NO_SECRET_FIELD });
    if (noEchoPromptIn(snap.texts) !== null) {
      throw new Ended("refused", "not_free", { surface: snap.surface, framed: false, offers: ["keys"], detail: NO_ECHO_REFUSAL });
    }
    // A pane whose last rows look like an agent's (an input box, a dialog, a footer a profile names) is
    // no shell to type into blind: the agent may be starting, or one Collie has no name for here.
    // No text and no Enter where a menu shows (M102 spec 12; the invariant suite's blind-road case), for
    // every send on this road but the person's override, which goes in with no key (below). By what stands in the foreground: a
    // shell reads no sign (it waits at its prompt, nothing asks), a program or an unknown one the anchored
    // sign (live at the bottom, not old output above a prompt), or the whole window where an agent's rows
    // show (a full-screen program draws its status under a dialog). The refusal names the sign, never its text.
    const road = blindRoadSign(snap.rows, snap.surface);
    const sign = await this.blindMenuSign(state, snap, road !== null);
    if (sign !== null) {
      // Here the sign is a guess with no reader behind it (wrong on about one idle screen in six), so it
      // must not be a wall (2026-11-25): the person's override, on the rows they saw after the card showed
      // them this refusal, takes the override road, the text with NO key, Enter included. They answer or
      // send with the Keys pad. Every other send here is refused as before, the first tap included.
      // Two guards (counsel, 2026-11-25, from a live run): only where the screen shows an agent's input box
      // or footer (`road` frame or footer; a strong cue alone, such as a `[y/N]` line, is no agent screen
      // here), for on a plain program the sign is most often real; and never at a row of one-key items
      // (`single-key`), for a program that reads one key acts on the first byte of the paste, no Enter.
      // There no override passes, so the refusal carries no rows hash to bind one to.
      const past = (road === "frame" || road === "footer") && sign.kind !== "single-key";
      if (!past || !overrideAsked(state.request)) throw overrideRefusal("menu_open", snap, MENU_OPEN, sign, past);
      if (!this.rowsSeen(state, snap)) throw overrideRefusal("stale_surface", snap, OVERRIDE_MOVED);
      state.pastSign = sign;
      await this.typeOverride(state, snap, lines);
    }
    // An agent that died hard leaves its box or footer on screen, and its shell's prompt comes back on the
    // box's prompt row, not under it (2026-12-04). Where the send is the person's own from the paired device
    // and the multiplexer's live foreground read names the shell itself, the rows are a leftover and the
    // pane is a shell: the send goes on as a shell send (the text, the pause, a second fresh read, Enter).
    // Any other caller, no read, a failed or late one, any other process, a read that may trail
    // (`foregroundLive`), a cue or a menu sign: the refusal below, as before.
    // The person's override never asks for the proof: Send anyway says the text goes in with no key, so it
    // takes the override road below in every case, as before.
    const deadRows = road !== null && !overrideAsked(state.request) && (await this.deadAgentRows(state, snap, road));
    if (deadRows) state.shellForeground = true;
    if (road !== null && !deadRows) {
      // The person's override: on the rows they saw, the text with no key.
      if (overrideAsked(state.request)) {
        if (!this.rowsSeen(state, snap)) throw overrideRefusal("stale_surface", snap, OVERRIDE_MOVED);
        await this.typeOverride(state, snap, lines);
      }
      const note: EndNote = { surface: snap.surface, framed: false, offers: ["keys"], detail: BLIND_ROAD_REFUSAL };
      if (state.request.fromPhone === true) note.rowsHash = snap.rowsHash;
      throw new Ended("refused", "not_free", note);
    }
    this.lap(state, "s0");
    // A write not confirmed in time that showed on the screen (unconfirmedWrite): a blind pane has no
    // box to prove the whole text in, so Enter waits for the person.
    const wrote = await this.write(state, lines, snap);
    if (wrote !== "written") throw new Ended("typed_not_submitted", "changed", { framed: false, offers: ["keys"], detail: wrote.detail });
    this.lap(state, "write");
    await this.sleep(BLIND_SETTLE_MS);
    // The dead agent's shell send reads the foreground once more, fresh, right before Enter: a program
    // that took the pane while Collie typed (an agent started at the desk) would take Enter as its first
    // prompt. Anything but the shell: no Enter, the text stays typed.
    if (state.shellForeground === true && (await this.foregroundOf(state.target.paneId, { fresh: true })) !== "shell") {
      throw new Ended("typed_not_submitted", "changed", { framed: false, offers: ["keys"], detail: PANE_CHANGED });
    }
    state.phase = "commit";
    this.guard(state);
    const { gate, store } = this.deps;
    const { paneId } = state.target;
    this.firstKey(state);
    store.markSubmitSent(state.record.id);
    const token = gate.mint(paneId, GENERIC_SUBMIT, gate.revision(paneId));
    const result = await this.within(state, gate.commit(token));
    // Enter left and the multiplexer did not confirm it: it may still land, and a blind pane has no box
    // to read, so the send is `unknown`, never `typed_not_submitted` (a Resend could deliver it twice).
    if (!result.ok && result.reason === "mux" && result.refusal.reason === "unconfirmed") {
      state.keys.push(...GENERIC_SUBMIT);
      throw new Ended("unknown", "no_evidence", { framed: false, offers: ["keys"], detail: result.refusal.detail });
    }
    if (!result.ok) {
      const reason: SendReason = result.reason === "mux" ? "submit_failed" : result.reason;
      throw new Ended("typed_not_submitted", reason, { framed: false, offers: ["keys"], detail: result.reason === "mux" ? result.refusal.detail : result.detail });
    }
    state.keys.push(...GENERIC_SUBMIT);
    this.lap(state, "commit");
  }

  /** What every S0 read is held to before the mode's own rule: a held request's answer box, the manual Send's turn rule, the pane's generation. */
  private atS0(state: RunState, s0: Snap): void {
    this.requireEmptyBox(state, s0);

    if (s0.frame?.emptyOnly === true && (s0.otherScreen !== null || s0.surface.modal !== "none")) throw notFree(state, s0);
    if (s0.frame?.coveredAbove === true) {
      throw new Ended("refused", "not_free", { surface: s0.surface, framed: true, rowsHash: s0.rowsHash, detail: OCCUPIED_ABOVE });
    }
    // A held request is a message for the agent, in every mode a release runs (a send, a command, a
    // Replace): a box that answers the agent's question would take it as the answer. It waits. So does
    // every request that is no person's own send from the phone (a walky talky message, a hook, the
    // CLI): only the person answers the agent's question.
    // A send with a view's head goes only to a free session: no turn, no dialog, no answer box (rule 5).
    if (state.request.view?.head === true) {
      if (answersQuestion(state.match, s0) || s0.surface.modal !== "none") throw new Ended("refused", "not_free", { surface: s0.surface, detail: VIEW_AT_QUESTION });
      if (s0.surface.turn !== "idle") throw new Ended("refused", "busy", { surface: s0.surface, detail: VIEW_IN_TURN });
      // The person's own draft is theirs: a view send neither joins it nor probes it (review 9, rule 5).
      if (s0.surface.composer === "draft") throw new Ended("refused", "draft_present", { surface: s0.surface, detail: VIEW_AT_DRAFT });
    }
    if (answersQuestion(state.match, s0)) {
      if (state.released === true || state.request.fromPhone !== true) {
        state.answerWait = true;
        throw new Ended("refused", "not_free", { surface: s0.surface, detail: state.released === true ? ANSWER_BOX : ANSWER_BOX_PERSON });
      }
      // A command the box would take as the answer, never run.
      const leads = state.match?.profile.reservedLeads ?? GENERIC_LEADS;
      const lead = reservedLead(sendLines(state.request.text)[0] ?? "", leads);
      if (state.request.mode === "command" || (state.request.mode === "replace" && lead !== null)) {
        throw new Ended("refused", "not_free", { surface: s0.surface, detail: ANSWER_BOX_COMMAND });
      }
    }
    // A sign-in field the phone did not name: the text is a secret all the same, so its record keeps no line.
    // So is a screen that names one (`field: "secret"`) where no layout read the field (fail closed).
    if (s0.frame?.secret !== undefined || s0.surface.field === "secret") {
      state.secretField = true;
      if (state.request.secret !== true) this.deps.store.forgetLine(state.record.id);
    }
    // A sign-in code goes only into the sign-in field the reader knows (2026-11-17, second review): with
    // none on the screen (it closed, or the read is stale) the code would land in the agent's box and reach
    // the model. Refused before any key; its record keeps no line (the accept took none for a secret).
    if (state.request.secret === true && state.secretField !== true) throw new Ended("refused", "no_secret_field", { surface: s0.surface, detail: NO_SECRET_FIELD });
    // A box whose line break submits it takes one line: a second line would go out as a second message.
    if (s0.frame?.newlineSubmits === true && sendLines(state.request.text).length > 1) {
      throw new Ended("refused", "multiline", { surface: s0.surface, detail: NEWLINE_SUBMITS });
    }
    state.manual = takesManualSend(s0.surface);
    // The person's override meets the manual turn rule in `overrideAtS0`: a turn that would refuse it is
    // typed there with no key (M102 spec 12), a turn that queues it still takes the queue key here.
    if (state.manual && overrideAsked(state.request)) {
      if (steeringTurn(state, s0) === "queue") state.queued = true;
    } else if (state.manual) this.gateSteeringTurn(state, s0);
    this.checkGeneration(state, "refused");
  }

  /**
   * Whether this request would act on the draft S0 reads in an idle box (the header, 2026-10-25): a send
   * or command it would refuse `draft_present`, an Add to it, a Replace, a Discard of a box that holds
   * the text, and a returned card's Submit. A notice over the box keeps its own refusal, which presses
   * nothing; a running turn keeps its rules.
   */
  private draftToProve(state: RunState, s0: Snap, holds: (frame: Frame) => boolean): boolean {
    const { frame, surface } = s0;
    if (state.reread || state.manual || frame === null) return false;
    // A box that may show its placeholder as a draft (M78 spec 06) is proven under a notice too, for a
    // send or a command: the probe character and its Backspace are none of the notice's keys.
    const mayShowPlaceholder = mayShowSuggestion(state.match, s0) && (state.request.mode === "send" || state.request.mode === "command");
    if (s0.notice !== null && !mayShowPlaceholder) return false;
    // A box at its scroll height shows a slice of its draft, so a probe there cannot be compared; its
    // own rules refuse or bound the clear before any key (TALL_DRAFT, LONG_DRAFT).
    if (frame.scrolled === true) return false;
    // A marked send (walky talky) is held over a draft, never refused, and nobody tapped it: a person may
    // be typing in that box right now, and a probe there could land between their keys. It waits as before,
    // except where the draft may be the placeholder (M78 spec 06): one probe decides, and the hold queue
    // asks for it only once the box text held still between two polls (tickHolds).
    if (state.request.draftHolds === true && !mayShowPlaceholder) return false;
    if (surface.turn !== "idle" || surface.modal !== "none" || surface.composer !== "draft" || boxText(frame).length === 0) return false;
    switch (state.request.mode) {
      case "send":
      case "command":
      case "append":
      case "replace":
        return true;
      case "discard":
        return holds(frame);
      case "submit":
        return state.request.returnedCard === true && holds(frame);
      default:
        return false;
    }
  }

  /**
   * The draft's probe (the header): the read after the probe and its Backspace when the probe landed in
   * its box (the gate's revision moved, so the run goes on from that read), or the second S0 read from
   * which the request goes on. A frame that stays stale ends `probe_failed` with the cause
   * `stale_screen`. The request's bound grows by each step it adds.
   */
  private async proveDraft(state: RunState, s0: Snap): Promise<Snap> {
    const probe = probeCharOf(state.match);
    const before = countIn(s0.texts, probe);
    // A box of Collie's own probe characters only: they showed late, so a failed proof is `late_keys` (#623).
    const late = s0.frame !== null && probeResidue(boxText(s0.frame), probe) > 0;
    // The probe, then its Backspace, each with the probe's own bound.
    this.stretch(state, 2 * BOUNDS.probe.ms);
    const first = await this.draftProbe(state, s0, probe);
    if (first.landing === "live") return first.snap;
    if (first.landing === "ghost") return this.ghostProven(state, s0, first.snap);
    // A marked send probes once per hold check (M78 spec 06): no second S0 read and no second probe.
    if (state.placeholderProbe !== null) {
      if (first.landing === "nowhere") this.notePending(state);
      throw new Ended("refused", "probe_failed", { surface: s0.surface, framed: true, detail: PLACEHOLDER_UNPROVEN });
    }
    state.reread = true;
    // The second S0 read, a second probe, and the send's own probe that the second read forces.
    this.stretch(state, REREAD_GAP_MS + BOUNDS.s0.ms + 3 * BOUNDS.probe.ms);
    this.guard(state);
    await this.sleep(REREAD_GAP_MS);
    let fresh = await this.stableRead(state, "s0");
    // A probe that showed nowhere may show now that the screen drew again: it is taken back first.
    if (first.landing === "nowhere") {
      if (countIn(fresh.texts, probe) !== before + 1) throw this.staleScreen(state, fresh, probe, late);
      fresh = await this.takeBack(state, before, probe);
    }
    const { frame } = fresh;
    if (frame === null || fresh.surface.composer !== "draft" || boxText(frame).length === 0) return fresh;
    // The same rows again: nothing mended the screen, and a second probe would only say so twice.
    if (s0.frame !== null && frameImageKey(fresh.texts, frame.top, frame.bottom) === frameImageKey(s0.texts, s0.frame.top, s0.frame.bottom)) {
      throw this.staleScreen(state, fresh, null, late);
    }
    const again = await this.draftProbe(state, fresh, probe);
    if (again.landing === "live") return again.snap;
    if (again.landing === "ghost") return this.ghostProven(state, fresh, again.snap);
    throw this.staleScreen(state, state.lastRead ?? fresh, again.landing === "nowhere" ? probe : null, late);
  }

  /**
   * The S0 box of a profile whose suggestion may wear any style, when it reads as the placeholder by the
   * profile's own colour (`idle.placeholders.fg`, issue 854): the run keeps its words and colour as a
   * proven suggestion ({@link RunState.ghost}), so {@link suggestionTailView} reads a typed start of it.
   */
  private knownSuggestion(state: RunState, s0: Snap): void {
    const frame = s0.frame;
    if (!anyStyle(state.match) || state.ghost !== null || frame === null || frame.scrolled === true || !frame.placeholder || frame.interior.text.length === 0) return;
    const ink = inkOf(s0);
    if (ink !== null && state.match?.profile.idle.placeholders.fg?.includes(ink) === true) state.ghost = { text: frame.interior.text, ink };
  }

  /** Tells the bridge's Surface of a suggestion a probe proved on a styled read ({@link SendDeps.suggestion}). */
  private noteSuggestion(state: RunState, ghost: ProvenGhost): void {
    if (ghost.ink === null) return;
    try {
      this.deps.suggestion?.(state.target.paneId, { text: ghost.text, ink: ghost.ink });
    } catch (err) {
      console.warn(`[send] suggestion note failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * The draft the probe proved a placeholder (M78 spec 06): from here a read with no styling that shows
   * its text shows the empty box, this read included, and the request goes on from it.
   */
  private ghostProven(state: RunState, read: Snap, back: Snap): Snap {
    state.ghost = { text: read.frame!.interior.text, ink: inkOf(read) };
    this.noteSuggestion(state, state.ghost);
    // A marked send whose probe proved the placeholder is a send into an empty box from here on.
    state.placeholderProbe = null;
    const view = ghostView(state.ghost, back);
    state.lastRead = view;
    return view;
  }

  /**
   * One probe of a box that reads a draft: the read that shows the box as it was, when the character
   * landed in the box after the draft and one Backspace gave the box back; `away` when it stood elsewhere on the screen and one Backspace
   * took it back; `nowhere` when no read showed it (no key follows). A probe that changed the box some
   * other way, or opened something, fails as the send's own probe does.
   *
   * On a read with no styling, where the profile says its placeholder may be any text
   * (`idle.placeholders.anyText`), a character that landed at the start of the box ({@link landsAtStart})
   * proves the draft a placeholder (M78 spec 06): one Backspace, then the read that shows no probe
   * character and the box as it was, or empty, is `ghost`. A styled read never takes that path: its
   * attribute or colour already told the placeholder from a draft. A profile whose suggestion may wear
   * any style (`idle.placeholders.anyStyle`, issue 854) takes the strict rule on every read instead: the
   * probe alone in the box ({@link suggestionWent}), then the very same text back, in the same colour. Both writes are the probe's
   * ({@link SendProtocol.probeWrite}): a slow multiplexer's key press after a raw write stays outside
   * the read bound, and the request's bound grows by it.
   */
  private async draftProbe(
    state: RunState,
    s0: Snap,
    probe: string,
  ): Promise<{ readonly landing: "live" | "ghost"; readonly snap: Snap } | { readonly landing: "away" | "nowhere" }> {
    const frame = s0.frame!;
    const draft = boxText(frame);
    const before = countIn(s0.texts, probe);
    const ghostable = mayShowSuggestion(state.match, s0);
    // A suggestion in any style (issue 854) is proven by the strict rule on every read: the probe made the
    // whole text go, and Backspace brings the same text back.
    const strict = anyStyle(state.match);
    const failed = (detail: string, snap: Snap | null): Ended => new Ended("refused", "probe_failed", sawNote(snap, { detail, framed: true }));
    state.probeAt = this.now();
    // A probe write not confirmed in time is read like any other: the probe's reads decide where it went.
    await this.probeWrite(state, async () => {
      await this.writeText(state, probe, false);
    });
    state.keys.push("probe");
    let away = false;
    let ghost = false;
    const typed = await this.poll(state, "probe", { reads: BOUNDS.probe.reads - 1, ms: BOUNDS.probe.ms }, (snap) => {
      if (snap.frame === null) return "wait";
      if (probeBoxPasses(s0, snap, draft, probe)) return "pass";
      if (ghostable && (strict ? suggestionWent(s0, snap, draft, probe) : landsAtStart(s0, snap, draft, probe))) {
        ghost = true;
        return "pass";
      }
      if (boxText(snap.frame) !== draft || modalAtBox(snap) || cueAppeared(s0, snap)) return "fail";
      if (countIn(snap.texts, probe) !== before + 1) return "wait";
      away = true;
      return "fail";
    });
    if (typed.verdict === "wait") return { landing: "nowhere" };
    if (typed.verdict === "fail" && away) {
      await this.takeBack(state, before, probe);
      return { landing: "away" };
    }
    if (typed.verdict === "fail") {
      const moved = await this.caretToEnd(state, s0, typed.snap, draft, probe);
      if (moved !== null) return this.draftProbe(state, moved, probe);
      throw await this.probeCleanup(state, s0, typed.snap, probe, "The probe character changed more than the box.");
    }
    try {
      await this.probeWrite(state, () => this.keysThroughGate(state, ["Backspace"], "refused"));
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") throw failed(`Backspace after the probe was refused: ${err.extra.detail ?? err.message}`, typed.snap);
      throw err;
    }
    // A draft's box gives back the draft; a placeholder's gives back the placeholder, or nothing while it draws again.
    const given = (snap: Snap): boolean => {
      if (snap.frame === null) return false;
      const box = boxText(snap.frame);
      if (!ghost) return box === draft;
      if (countIn(snap.texts, probe) !== before || modalAtBox(snap)) return false;
      // The suggestion comes back in the colour it went in, on a styled read.
      return strict ? box === draft && inkOf(snap) === inkOf(s0) : box === draft || box === "";
    };
    const back = await this.pollLate(state, BOUNDS.probe, (snap) => (given(snap) ? "pass" : "wait"));
    if (back.verdict !== "pass" || back.snap === null) throw failed("Backspace did not give the box back as it was.", back.snap);
    return { landing: ghost ? "ghost" : "live", snap: back.snap };
  }

  /**
   * Add to it and Replace over a draft whose cursor stands inside it (issue 985): the probe landed there,
   * and both the text and the Backspaces of the clear would land there too. One Backspace takes the probe
   * out, and once the box reads as it was, the profile's own keys (`keys.draftEnd`) take the cursor to the
   * end of its line and over the line break, once per row of the box: a draft has no more lines than that.
   * At the end of the draft they do nothing.
   *
   * This proves nothing: the caller probes again from the read this returns, and that probe must land after
   * the draft like any other. Null, with no key pressed, when the probe did not land inside the draft, for
   * every other mode, on a profile with no such keys, and the second time: the refusal is then the same as
   * before.
   */
  private async caretToEnd(state: RunState, s0: Snap, typed: Snap | null, draft: string, probe: string): Promise<Snap | null> {
    const { mode } = state.request;
    const { frame } = s0;
    const draftEnd = state.match?.profile.keys.draftEnd;
    if (state.caretMoved || typed === null || frame === null || draftEnd === undefined) return null;
    if (mode !== "append" && mode !== "replace") return null;
    if (!landsInside(s0, typed, draft, probe)) return null;
    state.caretMoved = true;
    // This Backspace's reads and the second probe with its own.
    this.stretch(state, 3 * BOUNDS.probe.ms);
    try {
      await this.probeWrite(state, () => this.keysThroughGate(state, ["Backspace"], "refused"));
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") {
        throw new Ended(
          "refused",
          "probe_failed",
          sawNote(typed, { detail: `Backspace after the probe was refused: ${err.extra.detail ?? err.message}. ${probeMayRemain(probe)}`, framed: true }),
        );
      }
      throw err;
    }
    const back = await this.pollLate(state, BOUNDS.probe, (snap) =>
      snap.frame !== null &&
      snap.otherScreen === null &&
      !modalAtBox(snap) &&
      !framedCueGrew(s0, snap) &&
      belowKept(s0, snap) &&
      boxText(snap.frame) === boxText(frame)
        ? "pass"
        : "wait",
    );
    if (back.verdict !== "pass" || back.snap === null) {
      throw new Ended("refused", "probe_failed", sawNote(back.snap, { detail: `Backspace did not give the box back as it was. ${probeMayRemain(probe)}`, framed: true }));
    }
    const rows = Math.max(1, frame.interior.last - frame.interior.prompt + 1);
    const keys = Array.from({ length: rows }, () => draftEnd).flat();
    for (let i = 0; i < keys.length; i += CLEAR_BATCH) {
      const batch = keys.slice(i, i + CLEAR_BATCH);
      await this.probeWrite(state, () => this.keysThroughGate(state, batch, "refused"));
    }
    return back.snap;
  }

  /**
   * One Backspace for a probe character that stands outside the box (the live editor of a stale
   * screen), then reads until the screen holds as many of it as S0 did. The read is the answer; a
   * character that stays ends `probe_failed`, saying it may remain.
   */
  private async takeBack(state: RunState, before: number, probe: string): Promise<Snap> {
    const left = (snap: Snap | null): Ended =>
      new Ended("refused", "probe_failed", sawNote(snap, { detail: `${STALE_SCREEN} ${probeMayRemain(probe)}`, framed: true, offers: ["keys"], cause: STALE_CAUSE }));
    try {
      await this.keysThroughGate(state, ["Backspace"], "refused");
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") throw left(state.lastRead);
      throw err;
    }
    const back = await this.poll(state, "probe", { reads: BOUNDS.probe.reads, ms: BOUNDS.probe.ms }, (snap) => (countIn(snap.texts, probe) === before ? "pass" : "wait"));
    if (back.verdict !== "pass" || back.snap === null) throw left(back.snap);
    return back.snap;
  }

  /**
   * The refusal of a box that does not take keys (the header): `probe_failed`, the cause `stale_screen`,
   * the key pad as the offer, nothing deleted. `probe` names a probe character that showed nowhere and
   * may still stand in the live editor. The bridge's Surface is told which box rows were proven stale.
   * `late`: the box held only Collie's probe characters, so the cause is `late_keys` and the detail says
   * to wait (#623); everything else is the same.
   */
  private staleScreen(state: RunState, snap: Snap, probe: string | null, late = false): Ended {
    const { frame } = snap;
    if (frame !== null) {
      try {
        this.deps.staleFrame?.(state.target.paneId, frameImageKey(snap.texts, frame.top, frame.bottom));
      } catch (err) {
        console.warn(`[send] stale frame note failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (probe !== null) this.notePending(state);
    const head = late ? LATE_KEYS : STALE_SCREEN;
    const detail = probe === null ? head : `${head} ${probeMayRemain(probe)}`;
    return new Ended("refused", "probe_failed", sawNote(snap, { detail, framed: true, offers: ["keys"], cause: late ? LATE_CAUSE : STALE_CAUSE }));
  }

  /**
   * The S0 rule for a plain send: free goes ahead; a draft is refused with the offers; unknown(no-match)
   * needs the person's rows hash. A running turn with no modal over a found box: an empty box goes
   * ahead when the harness queues (the receipt says `queued`), a draft is refused with its offers, and
   * a harness that does not queue, or a command, is refused `turn_running`.
   */
  private gateSend(state: RunState, s0: Snap): void {
    const { surface } = s0;
    // A box that another screen of the harness owns (`idle.volatile.below.otherScreens`: Claude Code's agent
    // view, opened from the agents panel, issue 879) is never the conversation's: nothing is typed into it.
    if (s0.otherScreen !== null) throw notFree(state, s0);
    if (isFree(surface)) {
      // On an empty box a key the notice above it printed answers the notice: the manual Send. Only a
      // whole-text key is typed as the answer, with no Enter. A longer send whose first line is a key
      // takes the ordinary typed path once confirmed: if the notice took that line, S1 does not find
      // the whole text in the box, and no Enter follows.
      const answer = this.noticeAnswer(state, s0);
      if (answer !== null) {
        state.manual = true;
        this.gateSteeringTurn(state, s0);
        this.gateManual(state, s0, NOTICE_KEY_DETAIL, NOTICE_KEY);
        state.noticeKey = answer === "whole";
      }
      return;
    }
    if (surface.turn === "running" && surface.modal === "none" && s0.frame !== null && (surface.composer === "empty" || surface.composer === "draft")) {
      this.gateTurn(state, s0, s0.frame);
      if (surface.composer === "draft") {
        state.queued = false;
        throw draftRefusal(state, s0);
      }
      // In a turn the key would answer the notice before the harness queues it, so no commit is offered.
      if (this.answersNotice(state, s0)) {
        state.queued = false;
        throw noticeRefusal(s0);
      }
      return;
    }
    if (surface.turn === "idle" && surface.modal === "none" && surface.composer === "draft") {
      throw draftRefusal(state, s0);
    }
    if (takesManualSend(surface)) {
      const short = shortPaneDetail(state.target.harness, s0, state.match?.profile ?? null);
      if (short === null) this.gateManual(state, s0, MANUAL_DETAIL);
      else this.gateManual(state, s0, short, SHORT_PANE);
      return;
    }
    throw notFree(state, s0);
  }

  /**
   * The blind road's menu sign on `snap`, by the pane's foreground ({@link SendDeps.paneForeground}):
   * none on a shell; on a program or an unknown foreground the anchored sign, or the whole window when
   * `agentRows` (blindRoadSign: a profile's frame, cue or footer shows, so a full-screen program draws there).
   */
  private async blindMenuSign(state: RunState, snap: Snap, agentRows: boolean): Promise<MenuSign | null> {
    const foreground = await this.foregroundOf(state.target.paneId);
    if (foreground === "shell") return null;
    return agentRows ? menuSignOf(snap) : menuSign(snap.texts, menuBoxOf(snap), { anchor: ANCHOR_ROWS });
  }

  /**
   * Whether the blind road's `road` sign on `snap` is what a dead agent left ({@link leftByDeadAgent}) on a
   * pane whose shell stands in the foreground: the same `shell` the menu sign reads ({@link foregroundOf},
   * `paneForegroundOf`), and only from a live read ({@link SendDeps.foregroundLive}). Only the person's own
   * send from the paired device (`fromPhone`, set by the route alone) reads it; for every other caller
   * (WalkyTalky, a hook, the CLI, a held release) it is false before any read, so that caller is refused
   * exactly as before the proof existed (counsel, 2026-12-04).
   *
   * The race: an agent started at the desk between that read and Enter takes the text and Enter as its
   * first prompt. The send reads the foreground a second time, fresh (no kept answer), after the text and
   * BLIND_SETTLE_MS and right before Enter ({@link blindSend}): what stays is the time of that one read and
   * the key press, not the 0.5 to 2 s from the first read. An agent the bridge started (the launch, a
   * `launch` window) or whose process a read saw (a `process` window) keeps the pane in the launch window,
   * and a send there never reaches this road.
   */
  private async deadAgentRows(state: RunState, snap: Snap, road: "frame" | "cue" | "footer"): Promise<boolean> {
    if (state.request.fromPhone !== true) return false;
    if (this.deps.foregroundLive !== true || !leftByDeadAgent(road, snap.rows, snap.surface)) return false;
    return (await this.foregroundOf(state.target.paneId)) === "shell";
  }

  /** What stands in the pane's foreground ({@link SendDeps.paneForeground}); absent or a throw: `unknown`. */
  private async foregroundOf(paneId: string, ask?: ForegroundAsk): Promise<PaneForeground> {
    if (this.deps.paneForeground === undefined) return "unknown";
    try {
      return await (ask === undefined ? this.deps.paneForeground(paneId) : this.deps.paneForeground(paneId, ask));
    } catch (err) {
      console.warn(`[send] the pane's foreground read failed: ${err instanceof Error ? err.message : String(err)}`);
      return "unknown";
    }
  }

  /**
   * The person's override at S0 (M102 spec 12, ADR 0142 rule 1), on a screen S0 does not read free. Does
   * nothing for any other request, on a sign-in field (the secret path keeps it) and on a question or
   * permission the reader read (hard stop 6a: the refusal of the steps stands, and the card answers it).
   * Else it refuses a screen that moved since the person looked and a screen that shows the generic menu
   * sign, both with the rows now; the manual Send and a turn the harness queues into then go on as before,
   * and every other reading takes the override road ({@link typeOverride}), which ends the run.
   */
  private async overrideAtS0(state: RunState, s0: Snap, lines: readonly string[]): Promise<void> {
    if (!overrideAsked(state.request) || isFree(s0.surface)) return;
    if (state.secretField === true || askOf(s0.surface.modal) !== null) return;
    if (!this.rowsSeen(state, s0)) throw overrideRefusal("stale_surface", s0, OVERRIDE_MOVED);
    const sign = menuSignOf(s0, state.match?.profile.idle.runningRows);
    if (sign !== null) throw overrideRefusal("menu_open", s0, MENU_OPEN, sign);
    // A match by the loose compare alone (a ticking clock or spinner moved, or a digit) presses no key: the
    // manual Send's commit would press Enter, so the text goes in on the override road instead.
    if (!this.reaches(state, s0) && !this.looseOnly(state, s0)) return;
    await this.typeOverride(state, s0, lines);
  }

  /**
   * Whether an override on this reading takes the override road: every reading the steps would refuse.
   * Not the manual Send, which keeps its probe and commit, and not a running turn over an empty box that
   * the harness queues into ({@link turnRefusal} lets it through), which goes in as a plain send does.
   */
  private reaches(state: RunState, s0: Snap): boolean {
    const { surface, frame } = s0;
    // The manual Send keeps its road, unless its own turn rule would refuse: the running signs of a turn
    // on a screen S0 could not read (a harness that does not queue). The override types there, no key.
    if (takesManualSend(surface)) return steeringTurn(state, s0) instanceof Ended;
    if (surface.turn === "running" && surface.modal === "none" && frame !== null && surface.composer === "empty") return turnRefusal(state, s0, frame) !== null;
    return true;
  }

  /**
   * The override road (M102 spec 12, decision 3): no probe, the text in one piece (the multiplexer's own
   * whole-text paste, else its bracketed paste, else typed), and no key at all, Enter included. It ends
   * `typed_not_submitted(override)` with only the key pad offered: the person presses Enter there. A text
   * of more than one line goes only where the multiplexer pastes it whole: elsewhere a line break could
   * submit it. A text that would leave one of a notice's keys alone in the box is refused, as today.
   */
  private async typeOverride(state: RunState, snap: Snap, lines: readonly string[]): Promise<never> {
    // The text is in the box already, left there by an earlier send of it: nothing is typed again, and the
    // person presses Enter on the key pad as after any override (the receipt says `textAlreadyTyped`).
    if (this.ownTextInBox(state, snap, lines)) {
      this.lap(state, "s0");
      state.overrode = true;
      state.textAlreadyTyped = true;
      throw new Ended("typed_not_submitted", "override", { surface: snap.surface, framed: snap.frame !== null, offers: ["keys"], detail: OVERRIDE_ALREADY_TYPED });
    }
    if (this.answersNotice(state, snap)) throw noticeRefusal(snap);
    const { mux } = this.deps;
    if (lines.length > 1 && mux.pasteBlock === undefined) throw new Ended("refused", "multiline", { surface: snap.surface, framed: snap.frame !== null, offers: ["keys"], detail: OVERRIDE_ONE_LINE });
    // The rows were checked on `snap`; the pane is read once more right before the first byte, so a screen
    // that moved since (a program that printed, a menu that opened) types nothing (counsel, 2026-11-25).
    // The loose compare, as `rowsSeen`: a clock, a spinner or a turn streaming above a found box is no move.
    const again = await this.read(state, "s0");
    if (again === null) throw this.noRead(state);
    if (again.rowsHash !== snap.rowsHash && again.looseHash !== snap.looseHash) throw overrideRefusal("stale_surface", again, OVERRIDE_MOVED);
    this.lap(state, "s0");
    state.overrode = true;
    // Text Collie may not read was in the box: the person's text goes after it, and the receipt says so.
    if (snap.surface.composer === "draft") state.draftSeen = true;
    state.phase = "write";
    this.guard(state);
    const { paneId } = state.target;
    const text = lines.join("\n");
    this.firstKey(state);
    // Called on the mux, never torn off it: an adapter's method reads its own `this`.
    const write = mux.pasteBlock !== undefined ? mux.pasteBlock(paneId, text) : mux.pasteText !== undefined ? mux.pasteText(paneId, text) : mux.typeText(paneId, text);
    const ack = await this.within(state, write);
    this.deps.gate.noteWrite(paneId);
    const unconfirmed = writeAck(ack);
    if (unconfirmed !== null) await this.unconfirmedWrite(state, snap, text, unconfirmed);
    this.lap(state, "write");
    throw new Ended("typed_not_submitted", "override", { surface: snap.surface, framed: snap.frame !== null, offers: ["keys"], detail: OVERRIDE_TYPED });
  }

  /** A rows hash a read handed out, with its loose and clock forms ({@link Snap.looseHash}, {@link Snap.clockHash}); the oldest goes past {@link ISSUED_MAX}. */
  private noteIssued(exact: string, forms: { readonly loose: string; readonly clock: string; readonly draft: string | null }): void {
    this.issued.delete(exact);
    this.issued.set(exact, forms);
    if (this.issued.size <= ISSUED_MAX) return;
    const oldest = this.issued.keys().next();
    if (oldest.done !== true) this.issued.delete(oldest.value);
  }

  /**
   * Whether `snap` shows the rows the person saw: the hash they tapped with is its rows hash, or, for the
   * person's override, a hash this bridge handed out for a read whose loose rows are the same. After a
   * bridge restart nothing is remembered, and the exact hash alone decides.
   */
  private rowsSeen(state: RunState, snap: Snap): boolean {
    const seen = state.request.rowsHash;
    if (seen === undefined) return false;
    if (seen === snap.rowsHash) return true;
    return overrideAsked(state.request) && this.issued.get(seen)?.loose === snap.looseHash;
  }

  /**
   * Whether the person's hash matches `snap` only by the loose compare (digits and spinner glyphs masked):
   * then no key may follow (2026-11-17, second review). A road that presses a key needs the exact hash.
   */
  private looseOnly(state: RunState, snap: Snap): boolean {
    return state.request.rowsHash !== snap.rowsHash && !this.clockSeen(state, snap) && this.rowsSeen(state, snap);
  }

  /**
   * Whether the person's rows differ from `snap` only in a clock that ticked between the two taps (ADR
   * 0199): the hash they tapped with is one this bridge handed out for a read whose clock form
   * ({@link Snap.clockHash}) is this one's. A bare number, a word or a draft that changed still moves the
   * screen. After a bridge restart nothing is remembered, and the exact hash alone decides.
   */
  private clockSeen(state: RunState, snap: Snap): boolean {
    const seen = state.request.rowsHash;
    if (seen === undefined || seen === snap.rowsHash) return false;
    return this.issued.get(seen)?.clock === snap.clockHash;
  }

  /**
   * An offer is a yes to one draft (ADR 0166). Add to it and Replace answer the `draft_present` refusal
   * that showed the person a draft, and they act on that draft and on no other. So at S0, before any key
   * (the draft's probe included), a box that holds a draft must hold the one the offer showed: the rows
   * hash the request carries is S0's own, or a hash this bridge handed out for a read whose box held the
   * same text (a turn that streams above the box moves the rows, not the draft). Anything else is the
   * same refusal again, over the draft as it is now and with its hash, so the phone shows the offer again
   * over it. A request with no hash is refused the same way: Submit and Discard need the hash wherever
   * the box holds a text the request does not name, and a draft is always such a text here. After a
   * bridge restart nothing is remembered, and the exact hash alone decides.
   *
   * Only a box whose draft the steps would act on is checked: an empty box is a plain send of the text
   * (the draft went out or was deleted at the desk), a box of Collie's own probe characters is emptied
   * of them first, and a box that is not free keeps its own refusal ({@link draftFrame}).
   */
  private offerDraftSeen(state: RunState, s0: Snap): void {
    const { request } = state;
    if (request.mode !== "append" && request.mode !== "replace") return;
    const { frame, surface } = s0;
    if (frame === null || surface.turn === "unknown" || surface.modal !== "none" || surface.composer !== "draft") return;
    const box = boxText(frame);
    if (box.length === 0 || this.residueOf(state, s0) > 0) return;
    const seen = request.rowsHash;
    if (seen !== undefined && (seen === s0.rowsHash || this.issued.get(seen)?.draft === shortHash(box))) return;
    throw draftRefusal(state, s0);
  }

  /** The manual Send: the first tap is refused `unconfirmed` with the rows hash, the commit goes ahead
   *  on the same rows, and the cap may ask for one more confirm. */
  private gateManual(state: RunState, s0: Snap, unconfirmed: string, cause?: SendCause): void {
    const { surface } = s0;
    // A notice's key answers a screen Collie reads, as the cap below says: the multiplexer's word does not decide it.
    if (cause !== NOTICE_KEY) this.gateBlocked(state, s0);
    if (state.request.rowsHash === undefined) {
      const note: EndNote = { surface, rowsHash: s0.rowsHash, detail: unconfirmed };
      if (cause !== undefined) note.cause = cause;
      throw new Ended("refused", "unconfirmed", note);
    }
    // The commit presses the submit key, so the rows must be the exact ones the person saw: a dialog that
    // changed only in its digits ("Delete 3 files?" to "Delete 312 files?") is a moved screen here. Only a
    // clock that ticked between the two taps outside the box is no move (ADR 0199, {@link clockSeen}).
    if (state.request.rowsHash !== s0.rowsHash && !this.clockSeen(state, s0)) {
      throw new Ended("refused", "stale_surface", { surface, rowsHash: s0.rowsHash, detail: "The screen moved since you looked." });
    }
    // The cap counts sends typed past a screen Collie cannot read; a notice's digit is no such screen.
    if (cause !== NOTICE_KEY) this.gateCap(state, s0);
    // The person's word (M102 spec 01): the commit passed the rows check and the cap. Nothing else sets it.
    if (state.request.override === true && state.request.fromPhone === true) state.overrode = true;
  }

  /**
   * The multiplexer's `blocked` (ADR 0199 point 3): a send Collie cannot prove on the screen (the
   * manual Send, a Submit or Discard confirmed on the rows hash) is refused `agent_blocked` before any
   * key, on either tap. The agent waits on the person, and Enter may answer it. The key pad is the one
   * offer, and the refusal is never held. Collie's own reading decides every other send. A throw reads
   * as no report.
   */
  private gateBlocked(state: RunState, s0: Snap): void {
    let status: AgentStatus | undefined;
    try {
      status = this.deps.muxStatus?.(state.target.paneId);
    } catch {
      status = undefined;
    }
    if (status === "blocked") throw new Ended("refused", "agent_blocked", { surface: s0.surface, offers: ["keys"], detail: MUX_BLOCKED });
  }

  /**
   * Whether S0 shows a notice the profile names over the found box (`idle.notices`) and the send would
   * leave one of the keys it printed alone in the box: its whole text, trimmed, is that key, or its
   * first line is. The lines are written one at a time, so the first line stands alone in the box until
   * the newline key follows it, long enough for the notice to take it. A letter matches in either case
   * (Claude Code lowercases the box before it matches a lettered key). The harness reads such a box as
   * the answer to the notice, so the send takes the manual Send even on a free screen.
   */
  private answersNotice(state: RunState, s0: Snap): boolean {
    return this.noticeAnswer(state, s0) !== null;
  }

  /** How a send answers the notice S0 shows: `whole` text, `first` line only, or null for neither. */
  private noticeAnswer(state: RunState, s0: Snap): "whole" | "first" | null {
    if (s0.notice === null) return null;
    const keys = new Set(s0.notice.keys.map((key) => key.key.toLowerCase()));
    if (keys.has(state.request.text.trim().toLowerCase())) return "whole";
    const first = sendLines(state.request.text)[0] ?? "";
    return keys.has(first.trim().toLowerCase()) ? "first" : null;
  }

  /**
   * The cap (M56 spec 09): after N manual sends on one harness and version inside 24 hours, the manual
   * Send takes one more confirm. The refusal names the count and the version, files the frame hash for
   * the lab, and offers the commit again; the next commit carries `capAck`. It only adds a tap: the
   * manual Send and the key pad stay, and the counters never change a verdict.
   */
  private gateCap(state: RunState, s0: Snap): void {
    const { ledger } = this.deps;
    if (ledger === undefined) return;
    const key = this.keyOf(state);
    try {
      const cap = ledger.capState(key.harness, key.version);
      if (cap.reached && state.request.capAck !== true) {
        ledger.inbox({ harness: key.harness, version: key.version, profileId: key.profileId, status: key.status, frame: s0.rowsHash, count: cap.count });
        throw new Ended("refused", "unconfirmed", {
          surface: s0.surface,
          rowsHash: s0.rowsHash,
          cap: { count: cap.count, limit: cap.limit, harness: key.harness, version: key.version },
          detail: `You typed past a screen Collie cannot read ${String(cap.count)} times on ${key.version === "-" ? key.harness : `${key.harness} ${key.version}`} in the last day. Check the screen, then confirm once more to type.`,
        });
      }
      ledger.noteManual(key);
    } catch (err) {
      if (err instanceof Ended) throw err;
      console.warn(`[surface] cap failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Submit and Discard after `typed_not_submitted`: the box the text went into. A framed box that holds
   * the text goes ahead as it always did. Anything else (a framed box that shows other text, or a pane
   * with no frame) goes ahead on the rows hash the person saw with that answer, and only while the rows
   * still hash the same: the person read the screen and chose. With no frame the text is looked up in
   * the bottom window, so S2 and the clear know the box; null when it stands nowhere there, or with a
   * frame.
   */
  /**
   * The submit key onto text that is already in the box (a Submit, or a send that finishes its own
   * earlier text, {@link finishesOwnText}): the box proven by {@link typedBox} on S0, no popup and no
   * command list pointing elsewhere at a command, then the commit bound to S0's revision, S2 and the
   * late witness. Nothing is typed.
   */
  private async submitTyped(state: RunState, s0: Snap, holds: (frame: Frame) => boolean, lines: readonly string[]): Promise<void> {
    const { match } = state;
    const located = this.typedBox(state, s0, holds, lines);
    // A popup first, as at the end of the typing: the command key is Enter, and Enter acts on the popup. A popup is no command list.
    if (state.command && popupTakesEnter(s0, lines)) {
      throw new Ended("refused", "not_free", { surface: s0.surface, framed: true, rowsHash: s0.rowsHash, detail: POPUP_AT_ENTER });
    }
    // Enter on a command whose list points at another one runs that one: the person picks it with the keys or discards the text.
    if (state.command && listPointsElsewhere(s0, "", lines, collapseOf(match), match?.profile.idle.volatile.below.commandList)) {
      throw new Ended("refused", "not_free", { surface: s0.surface, framed: true, rowsHash: s0.rowsHash, detail: SUBMIT_ELSEWHERE });
    }
    this.lap(state, "s0");
    state.marks.s1 = s0;
    await this.commit(state, s0);
    this.lap(state, "commit");
    if (s0.frame !== null) await this.awaitSent(state, s0, null, lines);
    else await this.awaitBareEmpty(state, located);
    this.lap(state, "s2");
    await this.lateWitness(state, lines);
  }

  private typedBox(state: RunState, s0: Snap, holds: (frame: Frame) => boolean, lines: readonly string[]): Located | null {
    const { surface, frame } = s0;
    if (frame !== null) {
      if (holds(this.draftFrame(state, s0))) return null;
      state.heldOther = true;
    }
    if (frame === null && !takesManualSend(surface) && !isFree(surface)) throw new Ended("refused", "not_free", { surface, detail: "The input box is not free." });
    this.gateBlocked(state, s0);
    const hash = state.request.rowsHash;
    if (hash === undefined) throw new Ended("refused", "not_free", { surface, detail: BOX_CHANGED });
    // A framed box is never clock-marked, so a clock that ticked above or under it is no move (ADR 0199). With
    // no frame the draft stands somewhere in the rows a clock mark could hide: the exact hash alone.
    if (hash !== s0.rowsHash && !(frame !== null && this.clockSeen(state, s0))) {
      throw new Ended("refused", "stale_surface", { surface, rowsHash: s0.rowsHash, offers: ["submit", "discard", "keys"], detail: "The screen moved since you looked. Check it, then tap Submit or Discard again." });
    }
    if (frame !== null) return null;
    const found = locateText(s0.plain, lines.join(""), true) ?? (state.command ? locateText(s0.plain, withoutLead(lines).join(""), true) : null);
    if (found?.partial === true) state.heldOther = true;
    return found;
  }

  /**
   * The frame of a box that may hold a draft (append, replace, submit, discard), or a refusal. While
   * the turn runs the box is open on a harness that queues (what goes in waits for the turn's end);
   * on one that does not, the turn is the refusal.
   */
  private draftFrame(state: RunState, s0: Snap): Frame {
    const { surface, frame } = s0;
    if (frame === null || surface.turn === "unknown" || surface.modal !== "none" || (surface.composer !== "draft" && surface.composer !== "empty")) {
      throw new Ended("refused", "not_free", { surface, detail: "The input box is not free." });
    }
    if (surface.turn === "running") this.gateTurn(state, s0, frame);
    return frame;
  }

  /** The manual path's turn rule at S0 ({@link steeringTurn}): a refusal ends the send, a queued send takes the queue key. */
  private gateSteeringTurn(state: RunState, s0: Snap): void {
    const verdict = steeringTurn(state, s0);
    if (verdict instanceof Ended) throw verdict;
    if (verdict === "queue") state.queued = true;
  }

  /**
   * The turn rule again on the S1 read that passed (PR 491, 2026-10-18). S0 read no turn, but one may
   * start in the few hundred milliseconds before the commit key, and the S1 compare lets that through
   * where the turn draws only in the band over the box. So the read the commit is bound to meets the
   * rule S0 applies to a running turn: {@link turnRefusal} when the Surface reads the turn running over
   * a found box, else the running-sign rule of a manual send ({@link steeringTurn}). A send the rule
   * refuses or would hold gets no commit key: it ends `typed_not_submitted` with its text in the box
   * ({@link TURN_STARTED}), and nothing is held or typed again. A send the rule allows goes ahead as
   * before; on a harness whose Enter does not queue it takes the queue key, as at S0, so Enter never
   * steers the turn, and a command the harness runs at once in a turn takes the command keys, as at
   * S0. The rule's cue part reads S0's rows, as in aboveMovedInTurn: what may stand at the
   * box once the text is typed is the S1 compare's to say (a command's own list under the box is no
   * dialog). A send S0 already put on the queued path met the rule there and skips this.
   */
  private turnAtS1(state: RunState, s0: Snap, s1: Snap): void {
    if (state.queued) return;
    // The box as S0 read it: what goes out is the text plus what the box held then (Add to it).
    const frame = s1.surface.turn === "running" && s1.frame !== null ? s0.frame : null;
    const verdict = frame !== null ? (turnRefusal(state, s0, frame, "below") ?? "queue") : state.manual ? steeringTurn(state, s1) : null;
    if (verdict === null) return;
    if (verdict instanceof Ended) {
      state.marks.s1 = s1;
      throw new Ended("typed_not_submitted", "changed", sawNote(s1, { framed: s0.frame !== null, rowsHash: s1.rowsHash, detail: TURN_STARTED }));
    }
    if (state.match?.profile.keys.enterWhileRunning !== "queues") state.streamed = true;
  }

  /**
   * The steer's rule at S0, after the send's own gate let it through (M69; the profile's trust was
   * checked before S0): on a turn S0 read running over a found box (the queued path) the send steers;
   * anywhere else (an idle turn, the manual path) it goes as the plain send it is.
   */
  private gateSteer(state: RunState, s0: Snap): void {
    state.steer = state.queued && !state.manual && !state.runsInTurn && !state.noticeKey && s0.surface.turn === "running" && s0.frame !== null;
  }

  /** Anything that goes into a turn S0 read as running (a send, Add to it, Replace, Submit, Discard) meets {@link turnRefusal}, then is queued. */
  private gateTurn(state: RunState, s0: Snap, frame: Frame): void {
    const refusal = turnRefusal(state, s0, frame);
    if (refusal !== null) throw refusal;
    state.queued = true;
  }

  /** Whether the rows above the box only scrolled and grew since the read before this one ({@link aboveScrolled}). */
  private bandScrolled(state: RunState, snap: Snap): boolean {
    const before = state.lastRead === snap ? state.previousRead : state.lastRead;
    return before !== null && aboveScrolled(before, snap);
  }

  /** The outside compare of a read in a turn: {@link turnOutsideUnchanged}, and the rows above only scrolled. */
  private turnOutside(state: RunState, s0: Snap, snap: Snap): boolean {
    return turnOutsideUnchanged(s0, snap) && this.bandScrolled(state, snap);
  }

  /**
   * The amended rule of S1 (ARCHITECTURE.md, Send Protocol, 2026-10-16): on a harness that takes a
   * message in a turn (its Enter queues, or its profile names a queue key, which commitKeys then
   * presses), a send may see the rows ABOVE the box move while Collie types. Since 2026-11-15 a command
   * may too, at its probe, when the turn rule lets that command into a turn (the harness queues
   * commands, `keys.commandWhileRunning`, or runs it at once); a command the turn rule refuses still
   * fails the compare. Only the probe asks this for a command; its S1 then reads it on the turn path. All
   * else must hold: the frame is there, the rows under the box keep their count, the cue read inside
   * the frame is the same, and the Surface claims no modal. When the rows above moved under these
   * terms, the send takes the queued path from there and this returns true. Movement under the box, a
   * changed cue inside the frame, a missing frame or a modal claim return false, and the caller
   * refuses or ends as before.
   */
  private aboveMovedInTurn(state: RunState, s0: Snap, snap: Snap): boolean {
    // (The rows above may only scroll and grow from read to read: bandScrolled.)
    if (state.queued || state.manual || !queuesInTurn(state.match)) return false;
    const { mode } = state.request;
    // A command meets the same turn rule a command S0 read in a turn meets (turnRefusal, below): it goes
    // in where the harness queues commands or runs that one at once, and never where it would wait.
    if (mode !== "send" && mode !== "append" && mode !== "replace" && mode !== "command") return false;
    if (s0.frame === null || snap.frame === null || aboveUnchanged(s0, snap)) return false;
    if (snap.cueStrength !== s0.cueStrength || framedCueGrew(s0, snap) || !belowKept(s0, snap) || modalAtBox(snap)) return false;
    if (!this.bandScrolled(state, snap)) return false;
    // The text is in the box now: only something open under the box stops it, never the turn's answer above.
    if (snap.belowCues === "strong" || turnRefusal(state, s0, s0.frame, "below") !== null) return false;
    state.streamed = true;
    return true;
  }

  /**
   * The pane still holds the program the send reads it as. A move that only names the harness whose
   * profile the send reads with (the multiplexer naming the agent a launch window read, a session id
   * that resolves) is that same program, and the send goes on from it. Any other move ends it: another
   * harness, a shell again, the pane gone, or a pane with no profile to name (gang three, 2026-10-26).
   */
  private checkGeneration(state: RunState, outcome: "refused" | "typed_not_submitted"): void {
    const now = this.deps.generation(state.target.paneId);
    if (now === state.generation) return;
    if (now !== null && namesProfile(state.match?.profile, agentOfGeneration(now))) {
      state.generation = now;
      return;
    }
    throw new Ended(outcome, outcome === "refused" ? "pane_gone" : "changed", { detail: "The pane holds another program now." });
  }

  /**
   * The end of a step that got no read to decide on. A partial read says the multiplexer may have left
   * rows out, and ends `probe_failed` with nothing typed; any other missing read is a pane that could
   * not be read.
   */
  private noRead(state: RunState): Ended {
    if (state.partialRead === true) return new Ended("refused", "probe_failed", { detail: PARTIAL_READ });
    return new Ended("refused", "pane_gone", { detail: "The pane could not be read." });
  }

  private begin(state: RunState): void {
    state.stepStart = this.now();
  }

  private lap(state: RunState, step: SendStep): void {
    const now = this.now();
    state.gaps[step] = now - state.stepStart;
    state.stepStart = now;
  }

  /**
   * The probe's gap, which leaves out its writes: those are `probeWrite`, the multiplexer's cost of the
   * probe character and its Backspace ({@link SendProtocol.probeWrite}).
   */
  private lapProbe(state: RunState): void {
    const now = this.now();
    const writes = state.probeWriteMs ?? 0;
    state.gaps.probe = now - state.stepStart - writes;
    if (writes > 0) state.gaps.probeWrite = writes;
    state.stepStart = now;
  }

  /**
   * One of the probe's two writes, timed apart from its reads. The multiplexer's write cost is no part
   * of the probe's read bound: on herdr-core 0.1.14 a key press right after a raw write is answered
   * about three seconds after that write (measured on a private hc session, 2026-10-30), and the workshop
   * receipt of that day ended "could not confirm" for it. It is `gapsMs.probeWrite`, and the request's
   * bound grows by a write that went in, so S1 and S2 keep theirs.
   */
  private async probeWrite(state: RunState, write: () => Promise<void>): Promise<void> {
    const from = this.now();
    try {
      await write();
    } finally {
      state.probeWriteMs = (state.probeWriteMs ?? 0) + (this.now() - from);
    }
    this.stretch(state, this.now() - from);
  }

  /**
   * S1's gap, and a command's `commandSettle` beside it: S1 ends at the first of its two agreeing reads,
   * and the wait for the second is the settle's (the cost of the rule, apart from the reads S1 needed).
   */
  private lapS1(state: RunState): void {
    const from = state.settledFrom;
    if (from === null) {
      this.lap(state, "s1");
      return;
    }
    state.gaps.s1 = from - state.stepStart;
    state.stepStart = from;
    this.lap(state, "commandSettle");
  }

  /** Ends the request when its bound passed or another request took the lock after it. */
  private guard(state: RunState): void {
    const now = this.now();
    if (now > state.deadline) throw new Ended("unknown", "bound", { detail: boundDetail(state, now) });
    if (!this.deps.locks.owns(state.lockKey, state.record.id, now) && state.record.id !== "prepare") {
      throw new Ended("unknown", "lost_lock", { detail: "The send lost its lock." });
    }
  }

  /**
   * A promise that loses to the request's deadline, or to a step's own end (`until`) when that comes
   * first. The request's deadline ends the request `unknown`; a step's end throws StepLate for the step.
   */
  private async within<T>(state: RunState, work: Promise<T>, until = state.deadline): Promise<T> {
    const end = Math.min(until, state.deadline);
    // The request's bound wins when both have passed: the request ends, not just the step.
    const lateError = (): Error =>
      this.now() < state.deadline && until < state.deadline ? new StepLate() : new Ended("unknown", "bound", { detail: "The multiplexer did not answer inside the bound." });
    const left = end - this.now();
    if (left <= 0) throw lateError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(lateError()), left);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** One read, cut at the step's end (`until`) or the request's bound, whichever comes first. */
  private async read(state: RunState, step: string, until = state.deadline): Promise<Snap | null> {
    state.phase = step;
    this.guard(state);
    return this.readNow(state, step, until);
  }

  /** A read without the lock check, for a look after a crash. */
  private async readNow(state: RunState, step: string, until = state.deadline): Promise<Snap | null> {
    const { paneId, harness } = state.target;
    const grid = await this.within(state, this.deps.mux.readGrid(paneId, { scope: "viewport", lines: SEND_READ_LINES, styling: "preserve" }), until);
    const gateRevision = this.deps.gate.noteRead(paneId);
    state.partialRead = false;
    if (!grid.ok) return null;
    // The multiplexer says rows may be missing: no step decides on a screen that may lack rows.
    if (grid.value.partial === true) {
      state.partialRead = true;
      return null;
    }
    const rows = readRows(grid.value.text);
    const own = state.match?.profile.idle ?? null;
    // Once the text is typed, S0's rows and closing edge are known: only new rows or a key row can be a dialog's,
    // and a box the typed text made look like a dialog is still known by the text and S0's bottom edge.
    const s0 = step === "s1" || step === "s2" ? state.marks.s0 : null;
    const freeS0 = s0?.frame != null && s0.surface.modal === "none";
    const stood = freeS0 ? s0.texts.slice(0, s0.frame!.top) : undefined;
    const edge = freeS0 ? s0.texts[s0.frame!.bottom]! : null;
    const idle = own !== null && edge !== null ? (typedIdle(rows, own, state.typedText ?? state.request.text, edge) ?? own) : own;
    // The frame the Surface reads too (inputFrameOf): a box scrolled past its prompt row over a dialog is none.
    const frame = idle === null ? null : inputFrameOf(rows, idle, stood);
    const blocks = readerBlocks(rows, harness);
    const ask =
      this.deps.asks === undefined
        ? liftAsk(blocks, grid.value.revision)
        : this.deps.asks.publish(paneId, this.deps.generation(paneId) ?? "gone", liftDialog(blocks), askLifetimeOf(state.match));
    const folded = surfaceOfScreen({ seq: 0, source: "screen", at: this.now(), revision: grid.value.revision, rows, ask }, idle, stood).surface;
    const surface = this.deps.surfaceSeam === undefined ? folded : this.deps.surfaceSeam(folded, paneId);
    const texts = rows.map((row) => rowText(row).trimEnd());
    const plainRaw = rows.map(plainOf);
    const signs = (idle?.runningRows ?? []).map((source) => new RegExp(source, "u"));
    const plain = plainRaw.map((row) => steadyRow(row, signs));
    const above = { ticks: idle?.volatile.above.ticks === true, snow: idle?.volatile.above.snow === true };
    // The rows a person checks, with the rows above the box read as the compares read them: a counter that
    // ticked or a flake that fell over the box between the look and the tap is no screen the person did not see.
    // The chrome rows under the box (an agents panel whose timers tick each second) are no screen the person
    // must see again either; they exist only on a framed read whose walk accepted them (chromeRows).
    const chrome = chromeRows(frame, idle?.volatile.below.footerRows);
    const checked = (frame === null ? plain : plain.map((row, i) => (i < frame.top ? aboveRow(row, above) : row))).map((row, i) => (chrome.has(i) ? "" : row));
    const win = bottomWindow(texts);
    this.deps.ring.push({ requestId: state.record.id, step, at: this.now(), rows: ringRows(texts, frame) });
    const framed = readCuesFor(rows, frame, idle);
    // The frameless reads never see a row the profile names as a footer row (the frame found it), nor
    // the typed command's own list over or under the box (ownCommandList): Enter there picks that command.
    const ownList = ownCommandList(texts, frame, idle, rows);
    // The transcript's echo of a sent prompt above the box (`idle.promptEchoes`) is no pointed list either:
    // a long prompt wraps into rows aligned under its glyph (withoutPromptEchoes).
    // The box's typeahead popup (`volatile.below.popups`) is no dialog either: the profile's submit key ignores it.
    const popup = popupAt(texts, frame, idle);
    const bare = withoutPopup(withoutPromptEchoes(withoutNamedRows(withoutCommandList(rows, ownList), frame), frame, idle), popup);
    // A notice over the box (`idle.notices`) is left out of every read as well: its keys act only on a
    // box holding one of its digits, so its key row is no prompt that holds the keys.
    const notice = noticeOver(texts, frame, idle);
    const underBox = readBelow(
      texts,
      frame,
      (idle?.volatile.below.hints ?? []).map((source) => new RegExp(source, "u")),
      frame === null ? null : (staleListUnder(texts, frame.bottom, frame.interior.text, idle?.volatile.below.commandList) ?? (ownList?.side === "under" ? ownList : null)),
      popup,
      chrome,
    );
    const read: Snap = {
      revision: grid.value.revision,
      gateRevision,
      rows,
      texts,
      plain,
      plainRaw,
      frame,
      ...above,
      surface,
      cueStrength: framed.strength,
      cuesUnderBox: frame !== null && framed.cues.length > 0 && framed.cues.every((cue) => cue.row > frame.bottom),
      cues: framed.cues,
      // The box's own rows are cut out first: they hold the person's text, which may look like a list.
      // A harness that draws its dialogs in the box's place (`idle.dialogsInBox`) keeps them in.
      // A box with a blank top edge has no rule between it and the transcript, and that transcript
      // echoes each prompt behind the prompt glyph (Codex: `› the prompt`, its answer indented under
      // it), which reads as a pointer list with no anchor. There only the rows under the box count.
      bareCues:
        frame !== null && idle?.dialogsInBox === true
          ? framed.strength
          : frame !== null && idle?.frame.top.blank === true
            ? readCues(bare.slice(frame.bottom + 1), null, null).strength
            : // The notice stands above the box's interior, so its rows keep their index in this read.
              readCues(frame === null ? bare : [...bare.slice(0, frame.interior.first), ...bare.slice(frame.interior.last + 1)], null, notice).strength,
      belowCues: frame === null ? "none" : readCues(bare.slice(frame.bottom + 1), null, null).strength,
      notice,
      below: underBox.count,
      belowRows: underBox,
      belowLosesText: idle?.volatile.below.losesText === true,
      belowLosesRows: idle?.volatile.below.losesRows === true,
      chrome,
      otherScreen: otherScreenOf(texts, frame, idle?.volatile.below.otherScreens ?? []),
      popup,
      commandList: frame === null ? null : commandListAt(texts, frame, idle?.volatile.below.commandList, rows),
      listAnyText: frame === null ? null : commandListAnyText(texts, frame, idle?.volatile.below.commandList, rows),
      ownList,
      hash: shortHash(texts.join("\n")),
      // A running row's timer is masked (steadyRow): a ticking timer is not a screen the person did not see.
      rowsHash: shortHash(checked.slice(win.first, win.end).join("\n")),
      looseHash: shortHash(checked.slice(frame === null ? win.first : Math.max(win.first, Math.min(frame.top, win.end)), win.end).map(looseRow).join("\n")),
      clockHash: shortHash(clockRows(checked.slice(win.first, win.end), frame, win.first).join("\n")),
    };
    const viewed = secretView(state.request.text, suggestionTailView(state.ghost, state.request.text, ghostView(state.ghost, read)));
    const snap = completionTailView(state.match, state.request.text, viewed);
    // The box as this read shows it: offerDraftSeen holds a later view against it.
    this.noteIssued(read.rowsHash, { loose: read.looseHash, clock: read.clockHash, draft: snap.frame === null ? null : shortHash(boxText(snap.frame)) });
    state.previousRead = state.lastRead;
    state.lastRead = snap;
    return snap;
  }

  /**
   * S0: two reads in separate mux calls inside S0's bound (2 reads, 4000 ms); the box (or the bottom
   * window, with no frame) must be identical. Nothing is written before S0 passes, so a slow S0 is a
   * refusal (`bound`), never an unknown.
   */
  private async stableRead(state: RunState, step: string): Promise<Snap> {
    const until = Math.min(this.now() + BOUNDS.s0.ms, state.deadline);
    const late = (): Ended => new Ended("refused", "bound", { detail: `The screen did not read twice inside ${String(BOUNDS.s0.ms)} ms.` });
    const readInBound = async (): Promise<Snap | null> => {
      try {
        const snap = await this.read(state, step, until);
        if (this.now() > until) throw late();
        return snap;
      } catch (err) {
        if (err instanceof StepLate) throw late();
        throw err;
      }
    };
    // A read the multiplexer marks partial is no read (readNow), and the contract says the protocol waits
    // for a whole one (`MuxGrid.partial`): S0 takes one more read in its place, once, inside its bound.
    let spare = 1;
    const wholeInBound = async (): Promise<Snap | null> => {
      const snap = await readInBound();
      if (snap !== null || state.partialRead !== true || spare === 0) return snap;
      spare--;
      // No time left for it: the partial read stands, and S0 ends on it (noRead says so).
      if (this.now() + S0_GAP_MS > until) return null;
      await this.sleep(S0_GAP_MS);
      return readInBound();
    };
    const first = await wholeInBound();
    if (first === null) throw this.noRead(state);
    if (this.now() + S0_GAP_MS > until) throw late();
    await this.sleep(S0_GAP_MS);
    const second = await wholeInBound();
    if (second === null) throw this.noRead(state);
    if (belowMovedAlone(first, second)) state.belowMoved = true;
    // With a frame only the box is compared: the volatile rows around it (a spinner, a timer, a token
    // count, a statusline) move on their own while a turn runs. A box that holds no draft compares
    // by its two edges alone: its placeholder may appear, go or change between the reads (Claude
    // Code's "Press up to edit queued messages" going as the queue is taken, a prompt suggestion
    // painted in the placeholder's own colour) without the box having moved. With no frame the
    // bottom window is compared with its running rows masked, for the same reason, and with each clock run
    // as a fixed mark (ADR 0199): a clock that ticked between the two reads is no screen that moved.
    const key = (snap: Snap): string => {
      if (snap.frame !== null && boxText(snap.frame) === "") return `${snap.plain[snap.frame.top] ?? ""}\n${snap.plain[snap.frame.bottom] ?? ""}`;
      if (snap.frame !== null) return snap.plain.slice(snap.frame.top, snap.frame.bottom + 1).join("\n");
      const win = bottomWindow(snap.plain);
      return snap.plain.slice(win.first, win.end).map(clockMarked).join("\n");
    };
    if ((first.frame === null) !== (second.frame === null) || key(first) !== key(second)) {
      const moved = new Ended("refused", "not_free", { surface: second.surface, detail: "The input box moved between two reads." });
      if (inFlux(first, second)) moved.extra.inFlux = true;
      throw moved;
    }
    return second;
  }

  /**
   * S0 with one more read when the screen's geometry is in flux (2026-10-26, omp gang three 02-desync):
   * the two reads differ in grid size (a resize landed between them), or the read is torn (cut inside the
   * box). Such a read is a frame on its way, not a box that is not free, so it is no reason yet to hold
   * the send or refuse it `not_free`. After {@link SETTLE_MS} S0 reads again, once, and that read is
   * judged by every rule as before. It runs before any key; the read in flux and the pause are
   * `gapsMs.settle`, so `s0` stays the time of the reads that were judged.
   */
  private async settledS0(state: RunState): Promise<Snap> {
    try {
      const s0 = await this.stableRead(state, "s0");
      if (s0.surface.reason !== "torn" || state.keys.length > 0) return s0;
    } catch (err) {
      if (!(err instanceof Ended) || err.extra.inFlux !== true || state.keys.length > 0) throw err;
    }
    this.stretch(state, SETTLE_MS + BOUNDS.s0.ms);
    this.guard(state);
    await this.sleep(SETTLE_MS);
    this.lap(state, "settle");
    return this.stableRead(state, "s0");
  }

  /**
   * Reads until the test passes or fails, inside the step's (reads, ms) bound. Null when the bound ran out.
   * A test that answers `again` waits like `wait`, but its next read comes `againMs` later instead of the
   * doubling gap (the second of a command's two agreeing S1 reads).
   */
  private async poll(
    state: RunState,
    step: string,
    bound: { readonly reads: number; readonly ms: number; readonly firstGapMs?: number },
    test: (snap: Snap) => Verdict | "again",
    againMs = FIRST_GAP_MS,
  ): Promise<{ snap: Snap | null; verdict: Verdict; reads: number }> {
    const until = Math.min(this.now() + bound.ms, state.deadline);
    let gap = bound.firstGapMs ?? FIRST_GAP_MS;
    let again = false;
    let last: Snap | null = null;
    let reads = 0;
    while (reads < bound.reads) {
      const left = until - this.now();
      if (left <= 0) break;
      await this.sleep(Math.min(again ? againMs : gap, left));
      // A step whose end is the request's bound, woken a hair past it (a timer fires late), ends as its
      // own bound would: its outcome (`no_evidence`, `typed_not_submitted`) says more than `bound` (#594).
      if (this.now() > state.deadline) break;
      gap *= 2;
      reads++;
      let snap: Snap | null;
      try {
        snap = await this.read(state, step, until);
      } catch (err) {
        // The step's own bound cut the read short: the step ran out, like a read that came back late.
        if (err instanceof StepLate) break;
        throw err;
      }
      if (snap === null) continue;
      last = snap;
      const verdict = test(snap);
      again = verdict === "again";
      if (verdict !== "wait" && verdict !== "again") return { snap, verdict, reads };
    }
    return { snap: last, verdict: "wait", reads };
  }

  /** A probe step's poll that reads on for {@link LATE_READS} before it gives up. */
  private async pollLate(state: RunState, bound: { readonly reads: number; readonly ms: number }, test: (snap: Snap) => Verdict): Promise<{ snap: Snap | null; verdict: Verdict; reads: number }> {
    const first = await this.poll(state, "probe", bound, test);
    if (first.verdict !== "wait") return first;
    this.stretch(state, LATE_READS.ms);
    const late = await this.poll(state, "probe", LATE_READS, test);
    return { snap: late.snap ?? first.snap, verdict: late.verdict, reads: first.reads + late.reads };
  }

  /**
   * Writes text into the pane: a bracketed paste where both sides allow it, else typed. Noted on the gate.
   * A write the multiplexer took and did not confirm in time (`unconfirmed`) may still land: it is no
   * refusal, and the multiplexer's sentence comes back for the caller's read to decide on.
   */
  private async writeText(state: RunState, text: string, allowPaste: boolean): Promise<string | null> {
    this.guard(state);
    const { mux } = this.deps;
    const paste = allowPaste && state.match?.profile.paste?.bracketed === true && mux.pasteText !== undefined;
    this.firstKey(state);
    const ack = await this.within(state, paste ? mux.pasteText!(state.target.paneId, text) : mux.typeText(state.target.paneId, text));
    this.deps.gate.noteWrite(state.target.paneId);
    return writeAck(ack);
  }

  /**
   * After a text write the multiplexer did not confirm (`unconfirmed`, {@link writeAck}): the screen
   * decides, never the time-out. Reads inside {@link UNCONFIRMED_WRITE} until the text shows (the box
   * no longer reads as `base` did, or with no frame a read holds more of the text's first characters
   * than `base`). When it shows, the run goes on: the caller's S1 proves the whole text before any
   * submit key, as for any write, or ends `typed_not_submitted` with what stands in the box. When no
   * read shows it, the run ends `unknown(no_evidence)` with the multiplexer's sentence, never a
   * refusal: "not seen in 3.2 s" is a time-out too, and the text may still land after it. A refusal
   * would tell the phone that nothing was typed, and a retap would type the text twice; `unknown` keeps
   * the draft and makes the next tap with the same text ask "Send it again?" (M100 spec 03). The
   * request's bound grows by the wait, so S1 keeps its own.
   */
  private async unconfirmedWrite(state: RunState, base: Snap, text: string, detail: string): Promise<void> {
    this.stretch(state, UNCONFIRMED_WRITE.ms);
    const head = [...text.trim()].slice(0, UNCONFIRMED_HEAD).join("");
    const shows = (snap: Snap): Verdict => {
      if (base.frame !== null) {
        if (snap.frame === null) return "wait";
        return wsFree(boxText(snap.frame)) !== wsFree(boxText(base.frame)) ? "pass" : "wait";
      }
      return head.length > 0 && countIn(snap.texts, head) > countIn(base.texts, head) ? "pass" : "wait";
    };
    const seen = await this.poll(state, "write", UNCONFIRMED_WRITE, shows);
    if (seen.verdict === "pass") return;
    state.writeUnseen = true;
    throw new Ended("unknown", "no_evidence", { detail });
  }

  /**
   * Keys through the gate on the newest revision. `outcome` is what a refusal turns into. Keys the
   * multiplexer took and did not confirm in time (`unconfirmed`) may still land: they are counted as
   * sent, never sent again, and the request ends `unknown` with the multiplexer's sentence, never a
   * refusal that would say nothing was pressed (M100 spec 03).
   */
  private async keysThroughGate(state: RunState, keys: readonly string[], outcome: "typed_not_submitted" | "refused" | "unknown"): Promise<void> {
    this.guard(state);
    const { gate } = this.deps;
    this.firstKey(state);
    const token = gate.mint(state.target.paneId, keys, gate.revision(state.target.paneId));
    const result = await this.within(state, gate.commit(token));
    if (result.ok) {
      state.keys.push(...keys);
      return;
    }
    if (result.reason === "mux" && result.refusal.reason === "unconfirmed") {
      state.keys.push(...keys);
      throw new Ended("unknown", "no_evidence", { detail: result.refusal.detail });
    }
    const reason: SendReason = result.reason === "mux" ? (outcome === "refused" ? "write_failed" : "submit_failed") : result.reason;
    throw new Ended(outcome === "refused" ? "refused" : outcome, outcome === "unknown" ? "no_evidence" : reason, {
      detail: result.reason === "mux" ? result.refusal.detail : result.detail,
    });
  }

  /**
   * The probe: the character, then Backspace; the box must take exactly it and give it back. A manual
   * send lets the rows under the box and the rest of the box change (see the header).
   */
  private async probe(state: RunState, s0: Snap, prefix: string, again = false): Promise<{ readonly landing: Landing | null; readonly base: Snap }> {
    const probe = probeCharOf(state.match);
    const failed = (detail: string, snap: Snap | null): Ended => new Ended("refused", "probe_failed", sawNote(snap, { detail, framed: s0.frame !== null }));
    // Reads are shared across the two halves: the character may take two, Backspace gets the rest. The
    // bound counts the time in the two polls only; the writes are timed apart ({@link probeWrite}).
    const budget = { reads: BOUNDS.probe.reads, ms: BOUNDS.probe.ms };

    state.probeAt = this.now();
    // A probe write not confirmed in time is read like any other: the probe's reads decide where it went.
    await this.probeWrite(state, async () => {
      await this.writeText(state, probe, false);
    });
    state.keys.push("probe");
    let landing: Landing | null = null;
    let frameless = 0;
    // The first read that shows the probe where it belongs but a cue, a modal claim or another count of
    // rows under the box is one frame (M100 spec 03): it waits for one more read, which must pass the
    // whole test. A second such read fails as before; a lifted ask or a box that went away fails at once.
    const strike = oneStrike(s0);
    // A message probe on a harness that takes a message during a turn: only the box and the rows under
    // it decide, as at S1 (2026-10-17). Commands and manual sends keep the full compare below.
    const boxOnly = s0.frame !== null && !state.command && !state.manual && queuesInTurn(state.match);
    const typedFrom = this.now();
    const judge = (snap: Snap): Verdict => {
      if (s0.frame !== null) {
        // Queued: the Surface's claim of a modal over a found box fails, and so do two reads in a row
        // with no box. One read with no box may be torn, and its Surface claims nothing to trust.
        frameless = snap.frame === null ? frameless + 1 : 0;
        const inTurn = state.queued || state.streamed;
        if (inTurn && frameless >= FRAMELESS_READS) return "fail";
        if (inTurn && modalAtBox(snap)) return strike(snap);
        if (snap.frame === null) return "wait";
        if (boxText(snap.frame) === boxText(s0.frame)) return "wait";
        // The probe stands in the box as it should: only what is around the box failed the read.
        const holdsProbe = wsFree(boxText(snap.frame)) === wsFree(prefix) + probe;
        const inBox = holdsProbe && snap.otherScreen === null;
        if (boxOnly) {
          if (!probeBoxPasses(s0, snap, prefix, probe)) return inBox ? strike(snap) : "fail";
          // The rows above moved on a harness that queues in a turn: the commit takes its queue key.
          if (!state.queued && !aboveUnchanged(s0, snap)) state.streamed = true;
          return "pass";
        }
        // The probe character opens no popup, so a command in a turn is held to the full compare too.
        const outside = inTurn
          ? this.turnOutside(state, s0, snap)
          : state.manual
            ? manualOutsideUnchanged(s0, snap)
            : outsideUnchanged(s0, snap, aboveLosesText(state)) || this.aboveMovedInTurn(state, s0, snap);
        if (!holdsProbe || (snap.frame?.ruled === true && snap.otherScreen !== null)) return "fail";
        if (outside) return "pass";
        // A cue or another count of rows under the box may be one frame; rows above that moved are not.
        return inBox && (cueAppeared(s0, snap) || !belowKept(s0, snap)) ? strike(snap) : "fail";
      }
      if (snap.plain.join("\n") === s0.plain.join("\n")) return "wait";
      landing = probeLanding(s0.plain, snap.plain, probe, { freeBelow: state.manual });
      if (landing === null) return "fail";
      return cueAppeared(s0, snap) ? strike(snap) : "pass";
    };
    const shows = (snap: Snap): Verdict => strike.settle(judge(snap));
    // The bound ended on the read that waited for one more (the strike, or the first clean read after
    // it): the strike's read failed, and fails the probe as before.
    const struckEnd = (got: { snap: Snap | null; verdict: Verdict; reads: number }): { snap: Snap | null; verdict: Verdict; reads: number } =>
      got.verdict === "wait" && strike.holding() ? { ...got, verdict: "fail" } : got;
    let typed = await this.poll(state, "probe", { reads: budget.reads - 1, ms: budget.ms }, shows);
    // The strike took one of this half's reads: the clean reads it still owes come out of the probe's
    // time left, never past it. A probe with no strike reads exactly as before.
    if (typed.verdict === "wait" && strike.holding()) {
      const owed = await this.poll(state, "probe", { reads: strike.owed(), ms: budget.ms - (this.now() - typedFrom) }, shows);
      typed = { snap: owed.snap ?? typed.snap, verdict: owed.verdict, reads: typed.reads + owed.reads };
    }
    typed = struckEnd(typed);
    let shownLate = false;
    if (!again && this.lateWindowOpens(state, s0, typed, probe)) {
      // The late-probe window (the header): a busy agent draws a typed key seconds late (#623).
      const window = s0.surface.turn === "idle" && typed.snap !== null ? LATE_PROBE : LATE_READS;
      this.stretch(state, window.ms);
      const late = struckEnd(await this.poll(state, "probe", window, shows));
      typed = { snap: late.snap ?? typed.snap, verdict: late.verdict, reads: typed.reads + late.reads };
      shownLate = late.verdict !== "wait";
    }
    const spent = this.now() - typedFrom;
    // A box on screen that showed no probe at all, on a pane where its harness is starting: the box is
    // drawn but reads no keys yet. The character waits in the terminal and shows later, where the next
    // send takes it out (residueOf). No Backspace now: it would wait too, and land in what comes next.
    if (typed.verdict === "wait" && s0.frame !== null && (typed.snap === null || countIn(typed.snap.texts, probe) === countIn(s0.texts, probe)) && this.noteDeaf(state)) {
      if (state.released === true) state.startWait = true;
      throw new Ended("refused", "probe_failed", sawNote(typed.snap, { detail: deafDetail(state.match, probe), framed: true }));
    }
    if (typed.verdict !== "pass") {
      const moved = typed.verdict === "fail" ? await this.caretToEnd(state, s0, typed.snap, prefix, probe) : null;
      if (moved !== null) {
        if (boxOnly && !state.queued && !aboveUnchanged(s0, moved)) state.streamed = true;
        return this.probe(state, moved, prefix, again);
      }
      const screen = boxOnly ? (typed.snap?.otherScreen ?? null) : null;
      const why =
        typed.verdict === "wait" ? "The probe character did not show in the box." : screen !== null ? probeOtherScreen(screen) : "The probe character changed more than the box.";
      const ended = await this.probeCleanup(state, s0, typed.snap, probe, why);
      // A late probe that came with a repaint of the whole screen (the header): S0's rows are stale, so
      // the probe goes once more from a fresh S0. Once per send, and only after the window showed it.
      if (shownLate && typed.verdict === "fail" && screen === null && ended.extra.probeClean === true) {
        const fresh = await this.lateBaseline(state, s0);
        if (fresh !== null) return this.probe(state, fresh, prefix, true);
      }
      throw ended;
    }

    try {
      await this.probeWrite(state, () => this.keysThroughGate(state, ["Backspace"], "refused"));
    } catch (err) {
      // The probe character is in the box and its Backspace was refused: no other key follows.
      if (err instanceof Ended && err.outcome === "refused") throw failed(`Backspace after the probe was refused: ${err.extra.detail ?? err.message}`, typed.snap);
      throw err;
    }
    const readsLeft = Math.max(1, budget.reads - typed.reads);
    const backReads = Math.max(readsLeft, typed.reads);
    const remainingMs = Math.max(0, budget.ms - spent);
    // Give Backspace at least as many reads and at least as much time as the probe glyph took to show.
    const backMs = Math.max(PROBE_BACK_FLOOR_MS, remainingMs, spent);
    const extraMs = Math.max(0, backMs - remainingMs);
    if (extraMs > 0) this.stretch(state, extraMs);
    const gone = (snap: Snap): Verdict => {
      if (s0.frame !== null) {
        if (snap.frame === null) return "wait";
        if (snap.frame.ruled === true && snap.otherScreen !== null) return "fail";
        return boxText(snap.frame) === boxText(s0.frame) ? "pass" : "wait";
      }
      return snap.plain.join("\n") === s0.plain.join("\n") ? "pass" : "wait";
    };
    const back = await this.pollLate(state, { reads: backReads, ms: backMs }, gone);
    if (back.verdict !== "pass") {
      // The decision stands (refused, nothing sent); only the words follow what the reads prove.
      const unproven = state.starting || back.snap === null || (s0.frame !== null && back.snap.frame === null);
      throw failed(unproven ? unconfirmedClean(probe) : "Backspace did not give the box back as it was.", back.snap);
    }
    return { landing, base: s0 };
  }

  private requireEmptyBox(state: RunState, snap: Snap): void {
    const reason = emptyBoxRefusal(snap.frame, state.request.mode);
    if (reason !== null) {
      throw new Ended("refused", reason, { surface: snap.surface, framed: true, rowsHash: snap.rowsHash });
    }
  }

  /**
   * The fresh S0 a late probe's second chance goes from (the header): the same S0 read, and it must
   * show the turn idle, no modal, the box as S0 had it (empty, or the draft it held), no cue S0 did not
   * have and no more rows under the box. Null when it does not, or when it does not read twice alike:
   * the first probe's refusal stands then. The request's bound grows by an S0 and a probe.
   */
  private async lateBaseline(state: RunState, s0: Snap): Promise<Snap | null> {
    if (s0.frame === null) return null;
    this.stretch(state, BOUNDS.s0.ms + BOUNDS.probe.ms);
    let fresh: Snap;
    try {
      fresh = await this.stableRead(state, "s0");
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") return null;
      throw err;
    }
    this.requireEmptyBox(state, fresh);
    if (fresh.frame === null || fresh.surface.turn !== "idle" || fresh.surface.modal !== "none") return null;
    if (boxText(fresh.frame) !== boxText(s0.frame)) return null;
    if (cueAppeared(s0, fresh) || belowCount(s0, fresh) > s0.below) return null;
    return fresh;
  }

  /**
   * Whether the late window opens ({@link LATE_PROBE}, the header; {@link LATE_READS}): the probe's reads
   * saw no character on the screen, or none of them came back in time. In a running turn it opens for a
   * harness that takes a message during one. A probe that showed somewhere (it failed, or went elsewhere)
   * keeps its path.
   */
  private lateWindowOpens(state: RunState, s0: Snap, typed: { readonly snap: Snap | null; readonly verdict: Verdict }, probe: string): boolean {
    if (typed.verdict !== "wait") return false;
    const inTurn = s0.surface.turn !== "idle" || state.queued || state.streamed;
    if (inTurn && !queuesInTurn(state.match)) return false;
    if (typed.snap === null) return true;
    return countIn(typed.snap.texts, probe) === countIn(s0.texts, probe);
  }

  /**
   * After a failed probe: when the read shows the probe character exactly once and it stands in the
   * box (the frame's interior, or with no frame a row that reads as at S0 once the character is cut),
   * one Backspace goes through the gate and one more read says whether the box is clean again. Any
   * other screen gets no key at all. The reason stays `probe_failed` either way; the detail says
   * what is true now.
   */
  private async probeCleanup(state: RunState, s0: Snap, snap: Snap | null, probe: string, why: string): Promise<Ended> {
    const failed = (detail: string, look: Snap | null): Ended =>
      new Ended("refused", "probe_failed", sawNote(look, { detail: `${why} ${detail}`, framed: s0.frame !== null }));
    if (snap === null || !probeInBox(s0, snap, probe)) {
      this.notePending(state);
      return failed(probeMayRemain(probe), snap);
    }
    try {
      await this.keysThroughGate(state, ["Backspace"], "refused");
    } catch (err) {
      if (err instanceof Ended && err.outcome === "refused") {
        this.notePending(state);
        return failed(probeMayRemain(probe), snap);
      }
      throw err;
    }
    await this.sleep(FIRST_GAP_MS);
    let look: Snap | null = null;
    try {
      look = await this.read(state, "probe");
    } catch (err) {
      if (!(err instanceof StepLate)) throw err;
    }
    if (look !== null && countIn(look.texts, probe) === countIn(s0.texts, probe)) {
      // The probe went in and out again, and the box still holds text Collie did not type: a real
      // draft, which a probe has just proven (2026-10-26, omp gang three 02-desync h 21 and 23: a stale
      // row painted over the live box row while the live editor held a draft). It is refused with the
      // draft's offers, never held: a hold would type its text later, after the person's next choice.
      // Another screen's own box (the agents screen) is not the conversation's: its text is no draft there.
      if (probeOnly(state) && look.frame !== null && look.otherScreen === null && look.surface.modal === "none" && look.surface.composer === "draft") return draftRefusal(state, look);
      const clean = failed(PROBE_REMOVED, look);
      clean.extra.probeClean = true;
      return clean;
    }
    return failed(probeMayRemain(probe), look ?? snap);
  }

  /**
   * The write: each line in one write, the profile's newline key between lines. A text that goes as
   * ONE paste (`state.whole`, {@link wholePaste}) is one `pasteBlock` instead. A long dictation typed
   * line by line grows the box past the screen, and a box whose top is off screen can never be proven,
   * so the send ended `typed_not_submitted` and Submit and Discard could not find the box either. One
   * paste is what the harness folds into its collapse form (`[Pasted text #N +M lines]`), one row,
   * which S1 matches (boxMatches); a short one lands literally.
   */
  private async write(state: RunState, lines: readonly string[], base: Snap): Promise<"written" | { readonly detail: string }> {
    state.phase = "write";
    // A send from an agent view (review 9 R4): the screen, the switch and the gate, read once more right
    // before the first key, since S0's reads and settles may have waited while the agent redrew.
    const moved = state.request.view?.check() ?? null;
    if (moved !== null) throw new Ended("refused", "stale_view", { detail: moved });
    const { mux } = this.deps;
    if (state.whole !== null && mux.pasteBlock !== undefined) {
      this.guard(state);
      this.firstKey(state);
      // Called on the mux, never torn off it: an adapter's method reads its own `this`.
      const ack = await this.within(state, mux.pasteBlock(state.target.paneId, lines.join("\n")));
      this.deps.gate.noteWrite(state.target.paneId);
      const unconfirmed = writeAck(ack);
      if (unconfirmed === null) return "written";
      await this.unconfirmedWrite(state, base, lines.join("\n"), unconfirmed);
      return { detail: unconfirmed };
    }
    const newline = state.match?.profile.keys.newline ?? null;
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        if (newline === null) throw new Ended("typed_not_submitted", "changed");
        await this.keysThroughGate(state, newline, "typed_not_submitted");
      }
      const line = lines[i]!;
      if (line.length === 0) continue;
      let unconfirmed: string | null;
      try {
        unconfirmed = await this.writeText(state, line, true);
      } catch (err) {
        // Nothing of the text is in the box when the first write fails; after that, part of it is.
        if (err instanceof Ended && i > 0) throw new Ended("typed_not_submitted", "changed", err.extra);
        throw err;
      }
      if (unconfirmed === null) continue;
      // A write not confirmed in time may still land (writeAck): no line follows it. Once part of the
      // text is in the box, it is typed, not submitted; S1 reads what stands there after the last line.
      if (i === 0) await this.unconfirmedWrite(state, base, line, unconfirmed);
      if (i < lines.length - 1) throw new Ended("typed_not_submitted", "changed", { detail: unconfirmed });
      return { detail: unconfirmed };
    }
    return "written";
  }

  /**
   * S1: the box holds exactly the text, and nothing else moved. A `command` lets the rows under the box
   * move and lets a cue show there (its own popup), and takes the box with the lead cut or read as a
   * mode marker (a shell line's `!` as `! `); the transcript above must still stand still. A manual
   * send lets the rows under the box and the rest of the box move, and the transcript above lose
   * text but not gain any; a cue that grows still fails it.
   */
  private async awaitTyped(state: RunState, s0: Snap, landing: Landing | null, prefix: string, lines: readonly string[]): Promise<Snap> {
    const collapse = collapseOf(state.match);
    const { command, manual } = state;
    state.typedText = prefix + lines.join("\n");
    let why: SendReason = "mismatch";
    // The other screen that owns the box, when a read showed one (typedBoxVerdict): the detail names it.
    let otherScreen: string | null = null;
    // The last read showed the command typed and the harness's command list pointing at another one.
    let elsewhere = false;
    // The last read showed a command typed and a typeahead popup open under the box.
    let popupOpen = false;
    let earlier: Snap | null = null;
    // One read that shows a cue is one frame, not yet a dialog (M100 spec 03): after it, two reads in a
    // row must be clean and pass the whole test against S0 for Enter to go. A second cue read ends S1 as
    // before, and so does a lifted ask or a box that went away, at once.
    const strike = oneStrike(s0);
    // A message into a framed box on a harness that takes one in a turn: only the box and what is under
    // it decide (2026-10-17 decision). Where Enter would steer or interrupt a turn and no queue key
    // exists, rows above that moved may be a turn Collie did not see, so the full compare stays.
    const boxOnly = s0.frame !== null && !command && !manual && queuesInTurn(state.match);
    const judge = (snap: Snap): Verdict => {
      if (belowMovedAlone(earlier, snap)) state.belowMoved = true;
      earlier = snap;
      const occupiedAbove = snap.frame?.coveredAbove === true;
      const ownAttachedList = occupiedAbove && snap.otherScreen === null &&
        state.request.mode === "command" && s0.frame !== null && isFree(s0.surface) &&
        snap.commandList?.side === "above" && snap.commandList.pointed === prefix + lines.join("");
      if (occupiedAbove && !ownAttachedList) {
        why = "modal_cue";
        elsewhere = popupOpen = false;
        return "wait";
      }
      if (boxOnly) {
        const verdict = typedBoxVerdict(s0, snap, prefix, lines, collapse, state.whole);
        if (verdict === "other_screen") {
          // Not the conversation's box: it does not come back by itself, and Enter there starts a new session.
          why = "changed";
          otherScreen = snap.otherScreen;
          return "fail";
        }
        if (verdict !== "pass") {
          if (verdict !== "wait") why = verdict;
          return verdict === "modal_cue" ? strike(snap) : "wait";
        }
        // The rows above moved on a harness that queues in a turn: the commit takes its queue key.
        if (!state.queued && queuesInTurn(state.match) && !aboveUnchanged(s0, snap)) state.streamed = true;
        state.tailOnly = snap.frame !== null && boxHolds(snap.frame, prefix, lines, collapse, state.whole) === "tail";
        return "pass";
      }
      // A command commits with the command key, and Enter acts on an open popup (the profile's `submitIgnores`
      // is its submit key's only). The popup's rows are no cue, so this is where the refusal stands. It comes
      // first: a popup is no command list, and rows that read as both are the popup (the receipt says so).
      popupOpen = command && popupTakesEnter(snap, lines);
      if (popupOpen) {
        elsewhere = false;
        why = "modal_cue";
        return "wait";
      }
      // A command whose list under the box points at another command: Enter would run that one. The list
      // may still be catching up with the paste, so the read waits; when no read passes, the text stays.
      elsewhere = command && listPointsElsewhere(snap, prefix, lines, collapse, state.match?.profile.idle.volatile.below.commandList);
      if (elsewhere) {
        why = "modal_cue";
        return "wait";
      }
      // In a turn: the cue read inside the frame and the Surface's claim only (framedCueGrew says why).
      // A frameless cue that grew while the rows above moved is the turn's own list (aboveMovedInTurn).
      // A command: its own popup accounts for cues under the box, and its own attached list for
      // an unreadable modal. An independent modal or cue inside the frame still stops it (spec 15: a
      // permission dialog drawn under the box after the write got the Enter).
      const cueGrew = command
        ? commandCueGrew(s0, snap, ownAttachedList)
        : state.queued || state.streamed
          ? framedCueGrew(s0, snap) || modalAtBox(snap)
          : cueAppeared(s0, snap) && !this.aboveMovedInTurn(state, s0, snap);
      if (cueGrew) {
        why = "modal_cue";
        return strike(snap);
      }
      if (s0.frame !== null) {
        if (snap.frame === null) return "wait";
        const held = command ? (commandBoxMatches(boxText(snap.frame), prefix, lines, collapse) ? "all" : null) : boxHolds(snap.frame, prefix, lines, collapse, state.whole);
        if (held === null) {
          why = "mismatch";
          return "wait";
        }
        state.tailOnly = held === "tail";
        const inTurn = state.queued || state.streamed;
        // A command in a turn: its popup may fill the rows under the box, so only the rows above count.
        const outside = inTurn
          ? command
            ? this.bandScrolled(state, snap)
            : this.turnOutside(state, s0, snap)
          : manual
            ? aboveLostOnly(s0, snap)
            : command
              ? // A profile whose rows above lose text once the box holds a character (Codex hides its
                // welcome picture) loses them for a command too, as the probe allows (outsideUnchanged).
                aboveUnchanged(s0, snap, ownListScroll(s0, snap)) || (aboveLosesText(state) && aboveLostOnly(s0, snap, SCROLLBACK_SLACK))
              : outsideUnchanged(s0, snap, aboveLosesText(state)) || this.aboveMovedInTurn(state, s0, snap);
        if (!outside) {
          why = "changed";
          return "wait";
        }
        return "pass";
      }
      if (landing === null) return "fail";
      if (command) {
        // No frame: the landing row with the text in it stands in the read; a popup may move the rest.
        if (flat(snap.plain).includes(flat([landing.probed.slice(0, landing.index) + lines.join("") + afterProbe(landing)]))) return "pass";
        why = "mismatch";
        return "wait";
      }
      if (manual) {
        if (typedOnLanding(s0.plain, snap.plain, landing, lines.join(""))) return "pass";
        why = "mismatch";
        return "wait";
      }
      const predicted = flat(predictedRows(s0.plain, landing, lines.join("")));
      const actual = flat(snap.plain);
      const typedTail = flat([lines.join(""), afterProbe(landing), ...s0.plain.slice(landing.row + 1)]);
      if (predicted.endsWith(actual) && actual.length >= typedTail.length) return "pass";
      why = "mismatch";
      return "wait";
    };
    // A command on a harness with a command list (2026-10-26): Enter never goes out on the first read
    // that passes. A list the harness draws after that read (omp 18.6.1 under load drew `❯ ↻ loop` under
    // `/tmp/x`, and Enter ran /loop) would get the Enter. The read that passes is held as a candidate; the
    // next read, at least COMMAND_SETTLE_MS later, must pass the same test and agree with it on the rows
    // under the box (settleKey). A list there that points elsewhere makes the test wait, and S1 ends with the
    // list notice as before; rows that keep moving make each read a new candidate, and S1's bound then ends
    // with LIST_MOVING.
    const settles = commandSettles(state);
    let candidate: { key: string; at: number } | null = null;
    // The last read passed and waits for the read that agrees with it.
    let pending = false;
    const test = (snap: Snap): Verdict | "again" => {
      const verdict = strike.settle(judge(snap));
      pending = settles && verdict === "pass";
      if (!pending) {
        candidate = null;
        return verdict;
      }
      const key = settleKey(snap);
      const at = this.now();
      if (candidate !== null && candidate.key === key && at - candidate.at >= COMMAND_SETTLE_MS) {
        state.settledFrom = candidate.at;
        pending = false;
        return "pass";
      }
      if (candidate?.key !== key) candidate = { key, at };
      return "again";
    };
    let result = await this.poll(state, "s1", BOUNDS.s1, test, COMMAND_SETTLE_MS);
    const arriving = (snap: Snap | null): boolean => snap !== null && snap.frame !== null && snap.frame.scrolled !== true && stillArriving(boxText(snap.frame), prefix, lines);
    if (result.verdict === "wait" && !command && why === "mismatch" && state.match?.profile.paste?.drawnLate === true && arriving(result.snap)) {
      this.stretch(state, LATE_TYPED.ms);
      result = await this.poll(state, "s1", LATE_TYPED, (snap) => {
        const verdict = test(snap);
        if (verdict !== "pass") return verdict === "wait" && why === "mismatch" && !arriving(snap) ? "fail" : verdict;
        if (snap.frame !== null && provenWhole(boxText(snap.frame), prefix, lines, collapse)) return "pass";
        why = "mismatch";
        return "fail";
      }, COMMAND_SETTLE_MS);
    }
    if (result.verdict === "pass" && result.snap !== null) {
      this.turnAtS1(state, s0, result.snap);
      return result.snap;
    }
    // The bound ended on the strike's read or on the first clean read after it: it ends as the cue read it was.
    if (strike.holding()) why = "modal_cue";
    // S1's bound ran out on a read that passed but had no agreeing read after it: the rows under the box
    // moved, or no read was left. Enter is never pressed on a list that has not held still.
    const unsettled: boolean = pending; // set inside the poll's callback
    if (unsettled) {
      why = "changed";
      elsewhere = false;
      popupOpen = false;
    }
    // A dialog that took the box's place leaves no frame to claim it at: the last read's Surface says
    // so when it reads an ask or an unreadable dialog (a screen it cannot read is `unknown`, not one).
    const endedOn = (): SendReason => why; // set inside the poll's callback, so read through a closure
    const dialogUp = result.snap !== null && result.snap.surface.modal !== "none" && result.snap.surface.modal !== "unknown";
    // Another screen's box keeps its own word (`changed`, the detail names the screen): the Surface reads it unreadable too.
    const ownedElsewhere: boolean = otherScreen !== null; // set inside the poll's callback
    if (boxOnly && endedOn() === "changed" && dialogUp && !ownedElsewhere) why = "modal_cue";
    // A steer names what stood in the way of its key (counsel on the Edge 5 candidate): a dialog, or
    // a box it could not find or a modal it could not tell. The text that is no longer in the box
    // keeps its own word (`mismatch`), and so does a box that is there under no modal.
    if (state.steer && endedOn() !== "mismatch") why = steerBlocked(result.snap, endedOn());
    state.marks.s1 = result.snap;
    // The rows hash binds a later Submit or Discard to the screen this answer saw.
    const note: EndNote = { framed: s0.frame !== null };
    if (result.snap !== null) note.rowsHash = result.snap.rowsHash;
    const screen: string | null = otherScreen; // set inside the poll's callback
    if (screen !== null) note.detail = otherScreenDetail(screen);
    const pointedElsewhere: boolean = elsewhere; // set inside the poll's callback
    if (pointedElsewhere) note.detail = LIST_ELSEWHERE;
    const popupAtEnter: boolean = popupOpen; // set inside the poll's callback
    if (popupAtEnter) note.detail = POPUP_AT_ENTER;
    if (unsettled) note.detail = LIST_MOVING;
    const last = result.snap;
    if (note.detail === undefined && why === "modal_cue" && last?.frame?.coveredAbove === true) note.detail = OCCUPIED_ABOVE;
    if (note.detail === undefined && why === "modal_cue" && last !== null && last.frame !== null && cuesInsideFrame(last, last.frame) && boxHolds(last.frame, prefix, lines, collapse, state.whole) !== null) note.detail = BOX_UNREADABLE_DRAFT;
    throw new Ended("typed_not_submitted", why, sawNote(result.snap, note));
  }

  /**
   * After a notice's digit: the notice must go and the box must empty inside {@link BOUNDS.notice}, the
   * harness answering the notice with the digit. No key follows the digit either way: Enter on a box the
   * notice did not take would send the digit to the agent as a message.
   */
  private async awaitNoticeAnswer(state: RunState): Promise<void> {
    const result = await this.poll(state, "s2", BOUNDS.notice, (snap) => (snap.notice === null && snap.frame !== null && boxText(snap.frame).length === 0 ? "pass" : "wait"));
    state.marks.s2 = result.snap;
    if (result.verdict === "pass") return;
    const frame = result.snap?.frame ?? null;
    const detail = frame !== null && boxText(frame).length > 0 ? NOTICE_DIGIT_LEFT : NOTICE_NOT_TAKEN;
    throw new Ended("typed_not_submitted", "mismatch", sawNote(result.snap, { framed: true, offers: ["keys"], detail, cause: NOTICE_KEY }));
  }

  /**
   * Commit: `submit-sent` on disk, then the submit keys through the gate on S1's revision. The token is
   * minted after the write and `openSend`, right before the commit: a slow disk write must not spend the
   * token's 150 ms lifetime. `submit-sent` is still on disk before the key goes out.
   */
  private async commit(state: RunState, s1: Snap): Promise<void> {
    state.phase = "commit";
    this.guard(state);
    const keys = commitKeys(state);
    const { gate, store } = this.deps;
    this.firstKey(state);
    store.markSubmitSent(state.record.id);
    this.openSend(state);
    const token = gate.mint(state.target.paneId, keys, s1.gateRevision);
    const result = await this.within(state, gate.commit(token));
    // The multiplexer took the keys and did not confirm them in time: they may still land (MuxRefusal
    // `unconfirmed`). That is no fact about the box, so it is never `typed_not_submitted`, and nothing
    // sends them again. S2 reads as after any submit key, and its read decides ({@link awaitSent}).
    if (!result.ok && result.reason === "mux" && result.refusal.reason === "unconfirmed") {
      state.enterUnconfirmed = result.refusal.detail;
      state.keys.push(...keys);
      return;
    }
    if (!result.ok) {
      const reason: SendReason = result.reason === "mux" ? "submit_failed" : result.reason;
      throw new Ended("typed_not_submitted", reason, { framed: s1.frame !== null, rowsHash: s1.rowsHash, detail: result.reason === "mux" ? result.refusal.detail : result.detail });
    }
    state.keys.push(...keys);
  }

  /**
   * S2: the box emptied or a running sign showed. Anything else after the bound is `unknown`. A
   * `command` also passes when the box went away or no longer holds the text: a command may open its
   * own screen (a picker, a panel) in the box's place. So does a send into a box that answers the
   * agent's question (`idle.frame.answers`) once two reads in a row show no box: it closes on its answer.
   */
  private async awaitSent(state: RunState, s0: Snap, landing: Landing | null, lines: readonly string[]): Promise<void> {
    const { command, manual } = state;
    // The queued path: S0 read the turn running, or the rows above moved while Collie typed.
    const queued = state.queued || state.streamed;
    let dialog = false;
    let frameless = 0;
    // A send that S0 read as idle may still have gone into a turn (its first second reads idle): the
    // harness's own queued row with the text is the witness, and the receipt then says `queued`.
    const s1Frame = state.marks.s1?.frame ?? null;
    const sentText = s1Frame === null ? lines.join("") : boxText(s1Frame);
    let witnessed = false;
    // A sign-in code (M102 spec 05): the agent checks it with its server before it draws the next
    // screen, so the field gone is not yet the evidence. The send is proven by a read with no field
    // that stands as the read before it did, and no new error row of the profile's (`idle.signInErrors`);
    // a new one ends it refused, with the agent's words. New means more of them than S1 read: an earlier
    // try's error may still stand in the scrollback.
    const idle = state.match?.profile.idle;
    const code = isSecretSend(state) && s0.frame?.secret !== undefined && idle !== undefined;
    const errorsBefore = code ? signInRejections(state.marks.s1?.texts ?? s0.texts, idle).length : 0;
    // Set by the read test, so an object: a `let` set in a closure stays narrowed to null after it.
    const rejected: CodeRejection = { words: null };
    let fieldGone: string | null = null;
    const codeTest = (snap: Snap): Verdict => {
      const said = idle === undefined ? [] : signInRejections(snap.texts, idle);
      if (said.length > errorsBefore) {
        rejected.words = said[said.length - 1]!;
        return "fail";
      }
      // The field still up (it may hold the code while the agent checks it), or gone with the agent's own
      // word that it still checks (`idle.signInPending`, a spinner two reads may catch on one glyph). A box
      // with no field, the agent's own composer back (pi), is the field gone as surely as no box.
      if (snap.frame?.secret !== undefined || (idle !== undefined && signInPending(snap.texts, idle))) {
        fieldGone = null;
        return "wait";
      }
      const now = flat(snap.plain);
      const settled = fieldGone === now;
      fieldGone = now;
      return settled ? "pass" : "wait";
    };
    const test = (snap: Snap): Verdict => {
      if (code) return codeTest(snap);
      if (!command && !witnessed && (labelFromWitness(state.match) || (!state.queued && enterQueues(state.match)))) witnessed = showsQueued(snap, state.match?.profile.keys.queuedRow, sentText);
      if (s0.frame !== null) {
        // Queued behind a running turn: a dialog that opened as the Enter went out may have taken it.
        // The Surface claiming a modal, or two reads in a row with no box, end the request on their
        // own. A grown cue does not: the queued row itself reads as one (framedCueGrew says why).
        frameless = snap.frame === null ? frameless + 1 : 0;
        if (queued && (frameless >= FRAMELESS_READS || modalAtBox(snap))) {
          dialog = true;
          return "fail";
        }
        // A box that answers the agent's question closes when it takes the answer: the dialog it came from
        // returns (a note), the next question opens or the composer comes back. S1 read the text in it and
        // the submit key went out, so the box gone on two reads in a row (one may be torn) is the evidence.
        if (snap.frame === null) return command || (s1Frame?.answers === true && frameless >= FRAMELESS_READS) ? "pass" : "wait";
        // A command's own screen drawn where the box stood ({@link screenInBox}) took the box as surely as no frame.
        if (command && screenInBox(snap, state)) return "pass";
        // Queued: the running sign showed before Enter, so only the box letting go of the text is
        // evidence that the harness took it.
        if (queued) return boxText(snap.frame).length === 0 ? "pass" : "wait";
        if (command && !wsFree(boxText(snap.frame)).includes(wsFree(withoutLead(lines).join("")))) return "pass";
        // Submit keys the multiplexer did not confirm: only the box letting go of the text says they
        // landed. A running sign beside the text still in the box may be a turn of its own.
        if (state.enterUnconfirmed !== null) return boxText(snap.frame).length === 0 ? "pass" : "wait";
        return boxText(snap.frame).length === 0 || runningSign(snap.rows, snap.frame, state.match?.profile.idle.runningRows, state.match?.profile.idle.volatile.below.commandList) ? "pass" : "wait";
      }
      if (landing === null) return "wait";
      if (command) return flat(snap.plain).includes(flat([landing.probed.slice(0, landing.index) + lines.join("") + afterProbe(landing)])) ? "wait" : "pass";
      // No frame: the landing row, found at its S0 distance from the last non-blank row, reads as it
      // did at S0 again, and the typed text no longer stands there. The rows under it may change (a
      // status row counting tokens does, live on pi 0.87.1); a popup that moves the rows does not pass.
      const actual = flat(snap.plain);
      const typedTail = flat([lines.join(""), afterProbe(landing), ...s0.plain.slice(landing.row + 1)]);
      const row = lastFilled(snap.plain) - (lastFilled(s0.plain) - landing.row);
      const boxBack = row >= 0 && wsFree(snap.plain[row] ?? "") === wsFree(s0.plain[landing.row] ?? "");
      if (!actual.endsWith(typedTail) && boxBack) return "pass";
      // A manual send: the rows under the box may differ from S0's (a hint row that came back, a
      // running row), so the empty box is looked for by what it read at S0, not by its distance.
      return manual && emptyBoxBack(s0.plain, snap.plain, landing, lines.join("")) ? "pass" : "wait";
    };
    let result = await this.poll(state, "s2", BOUNDS.s2, test);
    // A command's own screen (a picker, a panel) may be slow to draw: a machine under load took more
    // than S2's whole bound to open one, and the box stood unchanged until it did. That screen is the
    // evidence, so a command that found nothing gets one more S2 bound with the same test (still cut
    // by the request's deadline). Only a command waits: a send that left its text in the box has no
    // screen to wait for. A box that never changes still ends `no_evidence`.
    if (command && result.verdict === "wait") result = await this.poll(state, "s2", BOUNDS.s2, test);
    // Submit keys the multiplexer did not confirm may land late (herdr-core holds a terminal's keys
    // behind a slow read for seconds): a box that still holds the text gets one more S2 bound before
    // the send is called typed, not submitted, so a late Enter is not taken for one that never came.
    if (!command && state.enterUnconfirmed !== null && result.verdict === "wait") {
      this.stretch(state, BOUNDS.s2.ms);
      result = await this.poll(state, "s2", BOUNDS.s2, test);
    }
    // A code: the agent's own check may take longer than S2's bound. The send stays open for the
    // profile's `idle.signInSettleMs`, read about every half second.
    const settleMs = code ? (idle?.signInSettleMs ?? 0) : 0;
    if (code && result.verdict === "wait" && settleMs > 0) {
      this.stretch(state, settleMs);
      const until = this.now() + settleMs;
      // One read per poll, so the gap stays even (a poll doubles its gap between its own reads).
      for (let reads = 0; result.verdict === "wait" && this.now() < until && reads < Math.ceil(settleMs / CODE_SETTLE_GAP_MS); reads++) {
        const next = await this.poll(state, "s2", { reads: 1, ms: Math.min(CODE_SETTLE_GAP_MS * 2, until - this.now()), firstGapMs: CODE_SETTLE_GAP_MS }, test);
        result = next.snap === null ? { ...next, snap: result.snap } : next;
      }
    }
    state.marks.s2 = result.snap;
    // The agent's words go into the receipt and the phone: never when they hold the code or a run of
    // it, and never longer than a receipt's detail (rejectionDetail). A report prints the plain
    // sentence instead, since the words are a screen row (web/src/lib/report/body.ts).
    if (rejected.words !== null) {
      const detail = rejectionDetail(rejected.words, state.request.text, RECEIPT_DETAIL_MAX);
      throw new Ended("refused", "code_rejected", detail === null ? { framed: false, detail: CODE_REJECTED_PLAIN } : { framed: false, detail });
    }
    if (witnessed && result.verdict === "pass") {
      state.witnessed = true;
      state.queued = true;
    }
    if (dialog) throw new Ended("unknown", "dialog_after_enter", sawNote(result.snap, { offers: ["keys"], detail: DIALOG_AFTER_ENTER }));
    // In a turn: a dialog that drew in the gap before Enter takes the Enter (its first option) and
    // closes, so S2 sees the box again, still holding the text. That is no missing evidence.
    const lastFrame = result.snap?.frame ?? null;
    if (result.verdict !== "pass" && queued && lastFrame !== null && wsFree(boxText(lastFrame)) === wsFree(sentText) && wsFree(sentText).length > 0) {
      throw new Ended("unknown", "dialog_after_enter", sawNote(result.snap, { offers: ["keys"], detail: ENTER_MISSED_BOX }));
    }
    if (result.verdict !== "pass" && state.enterUnconfirmed !== null) {
      // The submit keys were not confirmed (commit). The last read still shows the conversation's box,
      // no dialog over it, holding the whole text S1 proved: the keys did not land, and the text is
      // typed, not submitted (the leftover rule keeps it for the next send). Any other read proves
      // neither, and the send is `unknown`: a Resend could deliver it twice.
      const last = result.snap;
      const box = last?.frame ?? null;
      if (last !== null && box !== null && last.otherScreen === null && last.surface.modal === "none" && wsFree(sentText).length > 0 && wsFree(boxText(box)) === wsFree(sentText)) {
        throw new Ended("typed_not_submitted", "submit_failed", sawNote(last, { framed: true, rowsHash: last.rowsHash, detail: state.enterUnconfirmed }));
      }
      throw new Ended("unknown", "no_evidence", sawNote(last, { detail: state.enterUnconfirmed }));
    }
    if (result.verdict !== "pass") throw new Ended("unknown", "no_evidence", { detail: "The submit key went out, but the box did not show it was taken." });
  }

  /**
   * After the steer key (M69): reads at {@link STEER_READS_MS} after it, each asked in order: a dialog
   * at the box (or two reads with no box) ends `unknown(dialog_after_enter)`; the profile's queued row
   * with the text, new since S1, says the harness queued it (the receipt says `sent`, `queued`); one of
   * the profile's steer witnesses says `steered` (a transcript or marker witness only on a read whose
   * box let the text go, see {@link steerWitnessed}). With neither after the last read, the text still in
   * the box is `typed_not_submitted`, anything else `unknown(no_evidence)`.
   */
  private async awaitSteered(state: RunState, s1: Snap, lines: readonly string[]): Promise<void> {
    const keys = state.match?.profile.keys;
    const witnesses = keys?.steerWitness ?? [];
    // The text as the person wrote it, and as the box held it (a long paste may stand as its chip).
    const boxed = s1.frame === null ? "" : boxText(s1.frame);
    const texts = [...new Set([lines.join(""), boxed].filter((text) => wsFree(text).length > 0))];
    const queuedIn = (snap: Snap): boolean => texts.some((text) => showsQueued(snap, keys?.queuedRow, text));
    const queuedBefore = queuedIn(s1);
    const keyAt = this.now();
    let last: Snap | null = null;
    let frameless = 0;
    for (const after of STEER_READS_MS) {
      if (keyAt + after > state.deadline) break;
      const wait = keyAt + after - this.now();
      if (wait > 0) await this.sleep(wait);
      let snap: Snap | null;
      try {
        snap = await this.read(state, "s2");
      } catch (err) {
        if (err instanceof StepLate) break;
        throw err;
      }
      if (snap === null) continue;
      last = snap;
      state.marks.s2 = snap;
      frameless = snap.frame === null ? frameless + 1 : 0;
      if (frameless >= FRAMELESS_READS || modalAtBox(snap)) throw new Ended("unknown", "dialog_after_enter", sawNote(snap, { offers: ["keys"], detail: DIALOG_AFTER_ENTER }));
      const queuedNow = queuedIn(snap);
      if (queuedNow && !queuedBefore) {
        state.witnessed = true;
        state.queued = true;
        return;
      }
      // The box let the text go: found, and it reads empty or holds other text than the one typed.
      const frame = snap.frame;
      const letGo = frame !== null && !texts.some((text) => wsFree(boxText(frame)) === wsFree(text));
      if (texts.some((text) => witnesses.some((witness) => steerWitnessed(s1, snap, witness, text, queuedNow, letGo)))) {
        state.steered = true;
        return;
      }
    }
    const lastFrame = last?.frame ?? null;
    if (lastFrame !== null && wsFree(boxed).length > 0 && wsFree(boxText(lastFrame)) === wsFree(boxed)) {
      throw new Ended("typed_not_submitted", "submit_failed", sawNote(last, { framed: true, rowsHash: last!.rowsHash, detail: STEER_NOT_TAKEN }));
    }
    throw new Ended("unknown", "no_evidence", { detail: STEER_NO_EVIDENCE });
  }

  /**
   * The late witness: a send that went in on a harness that takes a message in a turn, with no witness
   * yet (on a harness whose Enter queues: whose receipt would not say `queued`), gets one more read
   * {@link LATE_WITNESS_MS} after S2, outside S2's timing. The harness's
   * queued row with the text there makes the receipt say `queued`. Nothing else on that read counts:
   * a dialog, a read that fails or comes too late, or the request's bound changes no outcome; only the
   * label stays off. A command, a pane with no box at S2 and a receipt that says `queued` already skip it.
   */
  private async lateWitness(state: RunState, lines: readonly string[]): Promise<void> {
    const queuedRow = state.match?.profile.keys.queuedRow;
    const fromWitness = labelFromWitness(state.match);
    if (queuedRow === undefined || state.command || state.witnessed || !queuesInTurn(state.match) || (!fromWitness && state.queued)) return;
    if ((state.marks.s2?.frame ?? null) === null) return;
    // Only where a turn may run: the rows above moved while Collie typed, a spinner showed before
    // Enter above the box or under it, or the rows under the box changed between two reads with the
    // same box text (S0's two, or two S1 reads). A truly idle send skips the read.
    const { s0, s1 } = state.marks;
    const maybeTurn = state.queued || state.streamed || spinnerAbove(s0) || spinnerAbove(s1) || state.belowMoved || runningBelow(s0) || runningBelow(s1);
    if (!maybeTurn) return;
    const s1Frame = state.marks.s1?.frame ?? null;
    const sentText = s1Frame === null ? lines.join("") : boxText(s1Frame);
    if (state.deadline - this.now() <= LATE_WITNESS_MS * 2) return;
    try {
      await this.sleep(LATE_WITNESS_MS);
      const snap = await this.readNow(state, "witness", Math.min(state.deadline, this.now() + LATE_WITNESS_MS * 2));
      if (snap !== null && showsQueued(snap, queuedRow, sentText)) {
        state.witnessed = true;
        state.queued = true;
      }
    } catch {
      // A late read that fails is only a missing witness: the send already went in.
    }
  }

  /**
   * S2 of a Submit on a pane with no frame: the box found at S0 reads empty again (its head alone) and
   * nothing from there down holds the text. With no box found there is no evidence: `unknown`.
   */
  private async awaitBareEmpty(state: RunState, located: Located | null): Promise<void> {
    const result = located === null ? null : await this.poll(state, "s2", BOUNDS.s2, (snap) => (emptiedTo(located.head, snap.plain, located.text) ? "pass" : "wait"));
    state.marks.s2 = result?.snap ?? null;
    if (result?.verdict !== "pass") throw new Ended("unknown", "no_evidence", { detail: "The submit key went out, but the box did not show it was taken." });
  }

  /**
   * Discard on a pane with no frame: the clear key as many times as the text has characters plus the
   * profile's slack, in one batch through the gate, then reads until the box found at S0 reads empty.
   */
  private async clearBare(state: RunState, located: Located): Promise<void> {
    const clearKey = state.match?.profile.keys.clear ?? GENERIC_CLEAR;
    const count = Math.min(CLEAR_BATCH, [...located.text].length + clearKey.slack);
    await this.keysThroughGate(state, Array.from({ length: count }, () => clearKey.key), "unknown");
    const result = await this.poll(state, "clear", CLEAR_BOUND, (snap) => (emptiedTo(located.head, snap.plain, located.text) ? "pass" : "wait"));
    if (result.verdict !== "pass") throw new Ended("unknown", "no_evidence", { detail: "The box did not empty inside the bound." });
  }

  /**
   * Empties a framed box with the profile's clear key, in batches of {@link CLEAR_BATCH} with a read
   * between. Never Escape. The keys are counted before the first one goes (omp gang, 2026-10-25: six
   * rounds of 256 left most of a long draft in the box, or most of it gone and the rest kept):
   *  - a box that shows its whole draft takes what it shows plus the key's slack, counted again on
   *    every read, as before;
   *  - a box at its scroll height ({@link Frame.scrolled}) hides the head of its draft. It takes the
   *    length of the text Collie typed there (`known`, a Discard of its own send) plus the slack. With
   *    no such length (a Replace of the person's draft, a Discard of a box that held another text) it
   *    is refused `draft_present` before any key: a clear that stopped half way would leave half a draft;
   *  - a draft longer than {@link CLEAR_MAX_CHARS} is refused the same way.
   * The bound is one read per batch plus {@link CLEAR_SPARE_READS}, never under the S2 bound it borrowed
   * before, at {@link CLEAR_READ_MS} each; the request's own bound grows by what that adds. A batch
   * goes only after a read showed the box changed since the last one, so a late redraw costs a read,
   * never a second batch. A box that went away, a cue, or the bound end it `unknown(no_evidence)`.
   */
  private async clear(state: RunState, from: Snap, known: number | null): Promise<Snap> {
    const clearKey = state.match?.profile.keys.clear ?? GENERIC_CLEAR;
    const gone = (): Ended => new Ended("unknown", "no_evidence", { detail: "The box went away while it was being emptied." });
    const late = (): Ended => new Ended("unknown", "no_evidence", { detail: "The box did not empty inside the bound." });
    if (from.frame === null || from.cueStrength !== "none") throw gone();
    const shown = [...boxText(from.frame)].length;
    if (shown === 0) return from;
    const length = clearLength(from, from.frame, known);
    let budget = length + clearKey.slack;
    // The profile's one stroke key (`keys.clearAll`) is pressed at most once, after reads showed the box
    // unchanged since the last batch, never on a box that reads empty.
    const clearAll = state.match?.profile.keys.clearAll;
    let allPressed = false;
    let unchanged = 0;
    const reads = Math.max(CLEAR_BOUND.reads, Math.ceil(budget / CLEAR_BATCH) + CLEAR_SPARE_READS) + (clearAll === undefined ? 0 : CLEAR_ALL_READS) + CLEAR_SETTLE.reads;
    const ms = (reads - CLEAR_SETTLE.reads) * CLEAR_READ_MS + CLEAR_SETTLE.reads * CLEAR_SETTLE.gapMs;
    this.stretch(state, ms - CLEAR_BOUND.ms);
    const until = Math.min(this.now() + ms, state.deadline);
    let snap = from;
    // The box as the last batch left it; null before the first batch.
    let pressedAt: string | null = null;
    // The text the clear started on, and whether a suggestion that showed once it went was probed (issue 854).
    const cleared = boxText(from.frame);
    let suggestionProbed = false;
    let waits = 0;
    for (let read = 0; read < reads; read++) {
      if (this.now() > until) throw late();
      // Halfway through a batch the box can show the start of its draft under the harness's own list of matching
      // commands ("/re" over `❯ /recap`), which reads as a menu, or no box at all for one redraw. The keys that
      // finish the clear are already on their way, so this looks again and presses nothing.
      if (snap.frame === null || snap.cueStrength !== "none") {
        if (pressedAt === null || waits >= CLEAR_SETTLE.reads) throw gone();
        waits += 1;
        snap = (await this.clearLook(state, until, CLEAR_SETTLE.gapMs, late)) ?? snap;
        continue;
      }
      let text = boxText(snap.frame);
      // A box whose draft went shows the harness's suggestion again where it may wear any style (omp, issue
      // 854): text that is no start of the text being cleared, after a batch. One probe proves it, once;
      // a box it does not prove is cleared on as before. Not on a box at its scroll height: it shows
      // another part of its draft after each batch.
      if (pressedAt !== null && text.length > 0 && !cleared.startsWith(text) && !suggestionProbed && from.frame.scrolled !== true && snap.frame.scrolled !== true && anyStyle(state.match) && snap.surface.modal === "none") {
        suggestionProbed = true;
        this.stretch(state, 2 * BOUNDS.probe.ms);
        const probed = await this.draftProbe(state, snap, probeCharOf(state.match));
        if (probed.landing === "ghost") return this.ghostProven(state, snap, probed.snap);
        if (probed.landing === "live") snap = probed.snap;
        if (snap.frame === null) throw gone();
        text = boxText(snap.frame);
      }
      const left = [...text].length;
      if (left === 0) return snap;
      unchanged = text === pressedAt ? unchanged + 1 : 0;
      if (clearAll !== undefined && !allPressed && unchanged >= CLEAR_ALL_AFTER) {
        // `left` is above 0 here: this very read showed a draft the Backspace batches did not move.
        allPressed = true;
        await this.keysThroughGate(state, [clearAll.key], "unknown");
        pressedAt = null;
      } else if (text !== pressedAt) {
        // A box that shows its whole draft is pressed for what it shows; one at its scroll height for
        // what is left of the length counted before the first key.
        const want = snap.frame.scrolled === true ? budget : Math.min(budget, left + clearKey.slack);
        if (want <= 0) {
          // The whole length went out, and a busy machine may show the box halfway through it: the reads that are
          // left decide, not this one.
          // Backspace has no key left (its length plus slack went out) and the box still shows text: the
          // stroke key may follow once a few more reads show the box as it is, so a late redraw is no cause.
          pressedAt = text;
        } else {
          const count = Math.min(CLEAR_BATCH, want);
          await this.keysThroughGate(state, Array.from({ length: count }, () => clearKey.key), "unknown");
          budget -= count;
          pressedAt = text;
        }
      }
      const next = await this.clearLook(state, until, budget <= 0 && read > 0 ? CLEAR_SETTLE.gapMs : FIRST_GAP_MS, late);
      if (next === null) throw new Ended("unknown", "no_evidence", { detail: "The pane could not be read while it was being emptied." });
      snap = next;
    }
    if (snap.frame !== null && boxText(snap.frame).length === 0) return snap;
    throw late();
  }

  /** The next look of a clear, `gapMs` from now; null when the pane could not be read. */
  private async clearLook(state: RunState, until: number, gapMs: number, late: () => Ended): Promise<Snap | null> {
    await this.sleep(gapMs);
    try {
      return await this.read(state, "clear", until);
    } catch (err) {
      if (err instanceof StepLate) throw late();
      throw err;
    }
  }

  /**
   * The request's bound grows by `ms` (a clear of a long draft needs more than the S2 bound it
   * borrows), and the pane's lock with it, so no other send takes the pane while the keys go.
   */
  private stretch(state: RunState, ms: number): void {
    if (ms <= 0) return;
    state.deadline += ms;
    this.deps.locks.acquire(state.lockKey, state.record.id, state.deadline, this.now());
  }
}

/**
 * Whether a request is a command for the draft offers: mode `command`, or a submit whose first line
 * carries a reserved lead. One rule for a fresh refusal ({@link draftRefusal}) and a replayed one.
 */
/**
 * How many characters a clear of `frame` takes, or the refusal before any key ({@link SendProtocol.clear}):
 * a box at its scroll height with no length Collie knows (TALL_DRAFT), or a draft past
 * {@link CLEAR_MAX_CHARS} (LONG_DRAFT). A Replace asks it at S0 too, before its probe.
 */
function clearLength(from: Snap, frame: Frame, known: number | null): number {
  const shown = [...boxText(frame)].length;
  const scrolled = frame.scrolled === true;
  if (scrolled && known === null) throw new Ended("refused", "draft_present", sawNote(from, { framed: true, offers: ["keys"], detail: TALL_DRAFT }));
  const length = scrolled && known !== null ? Math.max(known, shown) : shown;
  if (length > CLEAR_MAX_CHARS) throw new Ended("refused", "draft_present", sawNote(from, { framed: true, offers: ["keys"], detail: LONG_DRAFT }));
  return length;
}

function draftCommand(request: SendRequest, match: ProfileMatch | null): boolean {
  const leads = match?.profile.reservedLeads ?? GENERIC_LEADS;
  return request.mode === "command" || (request.mode === "submit" && reservedLead(sendLines(request.text)[0] ?? "", leads) !== null);
}

/**
 * The `draft_present` refusal of a send or a command at a box that holds a draft. A framed draft is
 * offered Add, Replace and Cancel, but a command only Replace and Cancel: Add would put the command
 * after the draft's words, and "old draft /model" is a message nobody means.
 */
function draftRefusal(state: RunState, s0: Snap): Ended {
  const framed = s0.frame !== null;
  // A Replace whose text is a command answers a command's offer, which has no Add to it.
  const command = draftCommand(state.request, state.match) || (state.request.mode === "replace" && state.command);
  const offers = offersFor("refused", "draft_present", framed, command);
  // The rows hash binds Add to it and Replace to this draft (ADR 0166, offerDraftSeen), and the draft's
  // text from the same read lets the phone show what Replace would delete.
  const note: EndNote = { surface: s0.surface, framed, rowsHash: s0.rowsHash, offers, detail: "The box already holds a draft." };
  const shown = draftShown(s0, probeCharOf(state.match));
  if (shown !== null) {
    note.draftText = shown.text;
    if (shown.cut) note.draftCut = true;
  }
  return new Ended("refused", "draft_present", note);
}

/** The most characters (code points) of a draft an offer carries ({@link draftShown}). */
export const DRAFT_TEXT_MAX = 2000;

/** A prompt row in shell mode: a bare `!` stands where the prompt mark was (Claude Code, Cursor). */
const SHELL_MARK = /^\s*!(?=\s|$)/u;

/**
 * The draft as the offer shows it (ADR 0166): the box's own text in this read, as Add to it would go after
 * it and Replace would delete it. The frame's read already leaves out the prompt mark, the border, a
 * placeholder and the profile's ghost text, and joins the box's rows into one line the way the protocol
 * compares them; Collie's own probe characters come out here. Its first {@link DRAFT_TEXT_MAX}
 * characters at most, so the start of the draft shows. Null where the read does not hold the whole text
 * (a box at its scroll height shows only a slice), on a sign-in field (its content is never sent), and on
 * an empty box. The route masks it like every other text it sends (`maskedAnswer`).
 *
 * A box in shell mode keeps its `!` ({@link SHELL_MARK}). There the mark says what Enter does: the phone
 * submits a draft that holds the very text of a send (web/src/lib/same-draft.ts), and a message must not
 * match a shell command it only looks like (2026-12-23).
 */
function draftShown(snap: Snap, probe: string): { readonly text: string; readonly cut: boolean } | null {
  const { frame } = snap;
  if (frame === null || frame.placeholder || frame.scrolled === true) return null;
  if (frame.secret !== undefined || snap.surface.field === "secret") return null;
  const words = boxText(frame).split(probe).join("").trim();
  if (words.length === 0) return null;
  const text = SHELL_MARK.test(snap.texts[frame.interior.prompt] ?? "") && !words.startsWith("!") ? `! ${words}` : words;
  const points = [...text];
  if (points.length <= DRAFT_TEXT_MAX) return { text, cut: false };
  return { text: points.slice(0, DRAFT_TEXT_MAX).join(""), cut: true };
}

/**
 * The rules a text meets before any read: a plain send may not start with a reserved lead (it has the
 * command route), and a text of more than one line needs a profile's newline key. Null when it passes.
 * A Replace may start with one: it is the draft offer's answer to a command refused `draft_present`
 * (a typed `/model`, the belt's Model), the box is emptied first, and the text goes out as a command.
 */
function textRefusal(request: SendRequest, match: ProfileMatch | null): Ended | null {
  // One head, one door (agent views SECURITY rule 2): the view's head is typed only by the view's own send.
  if (request.view?.head !== true && hasViewHead(request.text)) return new Ended("refused", "bad_head", { detail: BAD_HEAD });
  const lines = sendLines(request.text);
  const leads = match?.profile.reservedLeads ?? GENERIC_LEADS;
  const notes = match?.profile.reservedLeadNotes;
  const anyLead = reservedLead(lines[0] ?? "", leads);
  // A lead the profile gives a note has no command route: no mode may type it (it would be rewritten in the box).
  const note = anyLead === null ? undefined : notes?.[anyLead];
  if (note !== undefined) return new Ended("refused", "reserved_lead", { detail: note });
  const lead = request.mode === "command" || request.mode === "replace" ? null : anyLead;
  if (lead !== null) return new Ended("refused", "reserved_lead", { detail: LEAD_ROUTES.get(lead) ?? `A text that starts with ${lead} has its own route.` });
  // A chip token typed as text may expand to a pasted body the harness still holds (the profile says so).
  if (match?.profile.collapse.refuseLiteral === true && lines.some((line) => new RegExp(match.profile.collapse.pattern, "u").test(line))) {
    return new Ended("refused", "reserved_lead", { detail: CHIP_TOKEN });
  }
  if (lines.length > 1 && match === null) return new Ended("refused", "multiline", { detail: "This harness has no profile, so its newline key is unknown; send one line at a time." });
  return null;
}

/**
 * What a `prepare` offers, by the shared rules: nothing on a free screen (the next tap is a plain
 * send), the commit tap where the manual Send is open, the draft's three offers on a framed draft, and
 * the key pad everywhere else.
 */
function prepareOffers(snap: Snap): SendOffer[] {
  if (emptyBoxRefusal(snap.frame, "send") !== null) return [];
  const { surface } = snap;
  if (isFree(surface)) return [];
  if (takesManualSend(surface)) return ["commit", "keys"];
  if (surface.turn === "idle" && surface.modal === "none" && surface.composer === "draft") return offersFor("refused", "draft_present", snap.frame !== null);
  return ["keys"];
}

function collapseOf(match: ProfileMatch | null): RegExp | null {
  return match === null ? null : new RegExp(match.profile.collapse.pattern, "uy");
}

function prepareRecord(target: SendTarget, at: number): SendRecord {
  return {
    id: "prepare",
    session: target.session,
    paneId: target.paneId,
    paneGeneration: "-",
    surfaceRevision: 0,
    mode: "prepare",
    textHash: "-",
    textLength: 0,
    acceptedAt: at,
    phase: "accepted",
  };
}
