// ── THE ERROR CODE CATALOGUE — one file, one place the wire's refusals are named ────────────────
//
// Collie's web app speaks the operator's language (web/src/lib/i18n/). The bridge does not: an
// `{ ok: false, error: "…" }` body is English prose written on the host, and it lands on the phone
// screen verbatim. This file is how that stops being the end of the story.
//
// THE RULE: an error body the phone can display carries a STABLE MACHINE CODE beside its sentence.
// The sentence is unchanged and stays the fallback — a client with no translation for a code still
// says something true, and an older client that ignores `code` behaves exactly as it does today.
// Nothing here renames a field, removes one, or moves a status code.
//
// THE SENTENCE AND THE CODE CANNOT DRIFT, because they are not written in two places: a handler
// names a code and {@link apiError} renders the sentence from THIS table. A handler cannot ship a
// code with different words than the catalogue says it has, because it never writes the words.
//
// TEMPLATES, NOT CONCATENATION. `{name}` marks a slot filled from the `detail` object — the same
// convention `web/src/lib/i18n/` uses, for the same reason: the translated sentence needs those
// values too, so they travel as NAMED FIELDS beside the code rather than baked into a string the
// client would have to re-parse. `{ maxBytes: 10485760 }` is usable; "max 10 MB" is not.
//
// A TEMPLATE THAT IS ONLY `{reason}` is not a mistake. Several refusals are the multiplexer's own
// words passed through (`herdr` said "no such pane"), and Collie must keep sending them byte for
// byte. The code says WHAT FAILED — which is the part a translator can act on — and `detail.reason`
// carries the untranslatable remainder.
//
// THE CLIENT MIRROR is `web/src/lib/api-error-codes.ts`. The two trees are type-checked separately
// (web/tsconfig.json includes only `src`), so the union is restated there rather than imported —
// the same arrangement `bridge/json.ts` / `web/src/lib/json.ts` already uses. They are held
// identical by `bridge/error-codes.test.ts`, which reads both files off disk and compares the sets.
// Adding a code here without adding it there fails that test.
//
// WHAT IS DELIBERATELY NOT IN HERE:
//   • Plain-text refusals (`text("bad body", 400)`, a 403 gate reason, a 405). They are not JSON, so
//     there is no field to add one to — coding them would mean changing the response shape, which is
//     exactly what this change promised not to do.
//   • Crew-link errors (`bridge/crew/`). That surface is versioned separately (CREW_PROTOCOL.md) and
//     is guarded at commit time (ADR 0025); it keeps today's bodies in this release.
//   • Push notification titles. Same rule, different surface: `bridge/push-titles.ts` is their catalogue.

import { renderTemplate } from "./template.ts";

/** The values a sentence may need interpolated — named, so a translated sentence can use them too. */
export type ApiErrorDetail = Readonly<Record<string, string | number>>;

/**
 * Every code the bridge can put on an error body, mapped to the English sentence it ships with.
 *
 * The sentences are byte-for-byte what the handlers said before codes existed. Changing one is a
 * user-visible change; adding a code is not.
 */
export const ERROR_CODES = {
  // ── Sending into a pane: POST /api/pane/:id/{reply,keys} → ActionResponse ──────────
  /** The text reached the pane but the submit keypress did not. Do NOT resend — it would duplicate. */
  "reply.not_submitted": "typed into the pane but not submitted — check the pane before resending",
  /** The multiplexer refused the reply. Nothing (or only what `textDelivered` says) landed. */
  "reply.send_failed": "{reason}",
  /** The multiplexer refused the key batch. */
  "keys.send_failed": "{reason}",
  "keys.terminal_draft": "There is already text in the terminal box. Open the terminal view to send or clear it.",
  /**
   * The keys left, and the multiplexer did not confirm them in time: they may still land. NOT a
   * failure, and the phone must not resend on it; the next read of the pane shows what happened.
   */
  "keys.unconfirmed": "the keys were not confirmed in time and may still arrive: check the pane before you send them again",
  /**
   * The screen moved between the client reading it and the write arriving, so the bound write was
   * refused (409). GRANDFATHERED SPELLING: this code was already on the wire before the catalogue
   * existed and `web/src/lib/dialog-guard.ts` + friends match it literally, so it keeps its
   * un-namespaced name. New codes are `surface.thing`; this one is not, and must not be renamed.
   */
  prompt_changed: "prompt changed",
  /** The pre-write re-read of the pane did not happen at all (502), so nothing could be verified. */
  "prompt.read_failed": "{mux} read failed: {detail}",

  // ── Reading a pane's screen: GET /api/pane/:id ─────────────────────────────────────
  /**
   * The pane has no terminal screen to read (409): a durable agent's conversation, whose adapter has
   * no `paneGrid`. Nothing failed. The request asks for a thing this pane does not have, so a client
   * reads the conversation with `GET /api/pane/:id/chat` instead. `detail.capability` names what is
   * missing.
   */
  "pane.no_screen": "this pane has no terminal screen",

  // ── Pane structure: POST /api/pane/:id/{close,rename,focus} → ActionResponse ───────
  "pane.close_failed": "{reason}",
  "pane.rename_failed": "{reason}",
  /** The multiplexer would not put this pane on the operator's screen (gone, or it cannot). */
  "pane.focus_failed": "{reason}",
  /**
   * A start in a new pane beside a pane (M110): the multiplexer refused the split or did not answer. Nothing
   * was made. `{reason}` is the multiplexer's own sentence ("no space for a new pane").
   */
  "pane.create_failed": "{reason}",

  // ── The seen mark: POST /api/pane/:id/seen (ADR 0201) ───────────────────────────────
  /** The body is not JSON, or its `seen` is not true or false (400). Nothing changed. */
  "seen.bad_body": "the body must be JSON with `seen` set to true or false",
  /** No agent pane has this id on this machine (404). Refresh the pane list. */
  "seen.not_found": "no agent session has this pane id",
  /** The pane is a shell or a trick's page (409): only an agent session has a seen mark. Do not offer the mark there. */
  "seen.not_agent": "this pane is a shell or a trick's page; only an agent session has a seen mark",
  /** The agent is not done or idle (409), so it has no finished turn to mark seen or unseen. */
  "seen.not_settled": "the agent has not finished a turn yet; only a done or idle session can be marked",

  // ── The order of the rows: POST /api/order (ADR 0202) ──────────────────────────────
  /** The body is not JSON, or a field is missing or of the wrong kind (400). Nothing moved. */
  "order.bad_body": "the body must be JSON with `requestId`, `level` (group, space, tab or pane), `id` and `before` (an id or null)",
  /** The row or the row it goes in front of is not in that list now (404). Read the list again. */
  "order.unknown_row": "that row is not in the list any more; read the list again",
  /** The same request id came with another request in the last ten minutes (409). */
  "order.id_reused": "this request id was used with another move in the last ten minutes; a new move takes a new id",
  /** The multiplexer refused the move (502). Nothing moved; `reason` is its own sentence. */
  "order.mux_failed": "{reason}",
  /** This machine keeps no order, so it has no order route (404). It announces no `order` either. */
  "order.unavailable": "this machine keeps no order of its rows, so it cannot move them",
  /** A crew member runs an older Collie that has no order route (409). */
  "order.member_too_old": "this crew member runs an older Collie that cannot move rows; update Collie on it",

  // ── Tab & space structure: POST /api/tab[/:id/…] , /api/workspace → CreateResponse ─
  "tab.create_failed": "{reason}",
  "tab.rename_failed": "{reason}",
  "tab.close_failed": "{reason}",
  /** The space would not take the name (gone, refused by the program, or the adapter cannot name a space). */
  "space.rename_failed": "{reason}",
  /** The create body named no space to create the tab in. */
  "tab.workspace_required": "workspaceId required",
  "workspace.create_failed": "{reason}",
  /**
   * The `command` the client named is in no row of the operator's `launchers.toml`. The rows ARE
   * the allowlist, so this is the whole of what a phone may start — nothing was created.
   */
  "launch.not_allowlisted": "command not allowlisted",
  /**
   * A launch named a `paneId` to open beside, and that pane is not in this session's current
   * snapshot — closed, or never existed. Nothing was created.
   */
  "launch.pane_unknown": "pane not found",
  /**
   * A launch named a `harness` id this host does not start (`bridge/harness-launch.ts`). The ids are
   * the list `GET /api/launchers` answered, so nothing a phone was shown is refused (ADR 0091).
   */
  "launch.unknown_harness": "unknown agent: {harness}",
  /**
   * A launch named a `command` this host does not hold and carried a `row` for it, and the call did
   * not come over the crew link from this machine's lead. Only the lead may carry a row (ADR 0127
   * point 3), so a phone still names rows and never sends a line. Nothing ran.
   */
  "launch.row_not_from_lead": "a row can only come from this machine's lead",
  /** A launch's `cwd` carries a control character, a `..` segment, or `~name`. A path with no leading `/` or `~` is a folder under home. */
  "launch.bad_folder": "the folder cannot be used: no .. and no control characters",
  /** A launch's folder is not a directory on the machine that runs it. Nothing was created. */
  "launch.folder_missing": "there is no folder {folder} on this machine",
  /**
   * The `place` object of a launch (M110, bridge/launch-place.ts) is not one this build reads: an unknown
   * key, kind or direction, a missing or a doubled anchor, a value that is not a string, or `place` beside
   * the legacy `paneId`. `{problem}` is a token (`unknown_key`, `no_anchor`, ...). Also a `tab` placement
   * in a space this machine does not have (`space_unknown`, 404). Nothing was created.
   */
  "launch.bad_place": "the place for this start cannot be used: {problem}",
  /**
   * The placement needs something this machine cannot do (409): a split with no `splitPane` on its
   * multiplexer (`detail.capability`), or a `tab` or `pane` placement for a start with no terminal
   * (`detail.reason: "no_terminal"`). Nothing was created.
   */
  "launch.place_unsupported": "this start cannot open in that place on this machine",
  /**
   * A launch with `place` toward a crew member that does not announce the placement version the body
   * needs (409, `detail.needs` and `detail.has`). The lead refuses it before it dials, so an older member
   * never turns a wanted split into a new tab or a new space. Nothing was created.
   */
  "launch.member_too_old": "that machine runs an older Collie that cannot place a start; update it and try again",

  // ── One-off runs and their history: POST /api/launch `{ run }`, /api/launch/recent/* (ADR 0095) ──
  /** A one-off run came with no paired device to attribute it to. Nothing ran. */
  "launch.no_device": "this request names no paired device",
  /** The operator turned one-off runs off on this machine (`[phone] run = false`). Nothing ran. */
  "launch.run_off": "running a one-off command from a phone is turned off on this machine",
  /** The line breaks the character rule, is empty, or is longer than {max} characters. Nothing ran. */
  "launch.bad_line": "the command cannot be run: {problem}",
  /** A one-off run never starts on a new branch. Nothing was created. */
  "launch.run_no_branch": "a one-off command cannot start on a new branch",
  /** No history entry has this line on this machine. */
  "launch.recent_unknown": "that command is not in this machine's history",
  /** `commands-recent.json` is there and is not a file this Collie may write over. */
  "launch.recent_unreadable": "commands-recent.json cannot be read; move it away to keep a history",

  // ── Rows added from a phone: POST /api/launchers/added, /remove, /rename (ADR 0094) ──────────
  // Each refusal is answered before the store is written: nothing was added, removed or renamed.
  /** The operator turned phone-added rows off on this machine (`[phone] adds = false`). */
  "launcher.adds_off": "adding launchers from a phone is turned off on this machine",
  /** The operator has not turned free lines on (`[phone] free_text`, off by default). */
  "launcher.free_text_off": "a command typed by hand is turned off on this machine",
  /** The line or the label breaks the character rule, is empty, or is too long. */
  "launcher.bad_text": "{field}: {problem}",
  /** A recipe named an agent Collie does not start, an option its table does not list, or two of one group. */
  "launcher.bad_recipe": "{reason}",
  /** The same line is already a row, in `launchers.toml` or added before. */
  "launcher.duplicate": "this command is already a launcher",
  /** This machine keeps at most {max} phone-added rows. */
  "launcher.added_full": "this machine already has {max} added launchers; remove one first",
  /** No added row has this id on this machine. */
  "launcher.unknown_row": "no such launcher",
  /** `launchers-added.json` is there and is not a file this Collie may write over. */
  "launcher.store_unreadable": "launchers-added.json cannot be read; move it away to add launchers",
  /** The write came with no device name, so the row could not be attributed. */
  "launcher.no_device": "this request names no paired device",

  // ── The new-space folder list: POST /api/folders/star (#289, M40/02) ───────────────
  /**
   * The folder is in neither list. Only a folder a space already opened in can be starred, so this
   * is a RACE GUARD: the sheet offers a star only on a row it read, and this is the tap that landed
   * after that row aged out of Recent on another device's create. Nothing was stored.
   */
  "folders.unknown": "{folder} is not in Recent, so it cannot be starred",
  /** Twelve favourites already. A star never drops one the operator chose, so nothing was stored. */
  "folders.favourites_full": "favourites are full ({max}); remove one first",

  // ── Worktrees: /api/worktree and its plan (ADR 0032, ADR 0093) ─────────────────────
  /** Creation refused. `{reason}` is Git's own sentence (`git worktree add`, bridge/worktree-add.ts). */
  "worktree.create_failed": "{reason}",
  /**
   * The checkout was made and could not be shown — the branch EXISTS and nothing displays it.
   * Distinct from `create_failed` because the recovery is opposite: the checkout stays, and the same
   * create again finds it and only opens it (M81).
   */
  "worktree.created_not_opened": "the worktree was created but could not be opened: {reason}",
  /** The request named no branch, or named one that is only whitespace. */
  "worktree.branch_required": "branch required",
  /** This space is not in a Git work tree, so it has no worktrees to show. */
  "worktree.not_a_repo": "{reason}",
  /**
   * The branch name would read as a flag or is one Git refuses (`bridge/worktree-branch.ts`). Checked
   * before the multiplexer is touched, so nothing was created (ADR 0089).
   */
  "worktree.invalid_branch": "invalid branch",
  /**
   * The starting point is not `{ kind: "default" }` or `{ kind: "ref", ref }`, the ref is one Git
   * refuses, or it names no commit in this repo. Checked before the multiplexer is touched, so
   * nothing was created (ADR 0089, amended).
   */
  "worktree.invalid_base": "invalid base",

  // ── A branch's own folder: POST /api/worktree with a parent (ADR 0093) ────────────────
  // Each is a refusal of the parent folder the phone named, checked on every use by
  // `bridge/worktree-folder.ts` before the multiplexer is touched. Nothing was created.
  /** Empty, too long, a control character, relative, or a `..` segment. */
  "worktree.folder_invalid": "the folder must be an absolute path with no ..",
  /** Nothing is there, or it is not a directory. */
  "worktree.folder_missing": "the folder does not exist",
  /** A link sits somewhere in the path below the home folder. */
  "worktree.folder_link": "the folder goes through a link",
  /** The folder is not inside the home folder. */
  "worktree.folder_outside_home": "the folder must be inside the home folder",
  /** A folder whose name starts with a dot, `.git` included, is on the path. */
  "worktree.folder_hidden": "the folder may not be or sit inside a hidden folder",
  /** The folder is inside the repository the branch is cut from. */
  "worktree.folder_in_repo": "the folder may not be inside the repository",
  /** The branch's folder already exists there. */
  "worktree.target_exists": "{path} already exists",

  // ── Attachment upload: POST /api/pane/:id/upload → UploadResponse ──────────────────
  /**
   * Refused on the declared Content-Length (413) or on the decoded size (200 + ok:false). The
   * number is the HOST's own `COLLIE_MAX_UPLOAD_MB`, so it is interpolated rather than written:
   * two members of one crew may answer this with two different sentences, both true.
   */
  "upload.too_large": "file too large (max {maxMb} MB)",
  /** The multipart body carried no `file` part. */
  "upload.no_file": "no file",
  /** Not an image Collie recognises and not a text type it accepts — it will not write bytes it cannot name. */
  "upload.bad_type": "unsupported type: {type}",
  /** The bytes arrived but the host write failed (disk full, permissions). */
  "upload.write_failed": "{reason}",

  // ── Speech to text: POST /api/stt (bridge/stt/http.ts) ─────────────────────────────
  "stt.unconfigured": "speech-to-text is not configured on this collie — run `collie stt setup`",
  "stt.too_large": "the recording is larger than 8 MiB",
  "stt.bad_format": "that is not an audio format Collie sends on",
  "stt.busy": "two recordings are already being transcribed — try again in a moment",
  "stt.unreadable": "the recording could not be read",
  "stt.empty": "the recording is empty",
  /** The provider itself failed. `detail.kind` is the SttError kind; the sentence is its own words. */
  "stt.provider_failed": "{reason}",
  /** The whistle provider takes 16 kHz mono 16-bit PCM WAV only, and the upload was not that (415). */
  "stt.wav_required": "the speech engine on this collie takes a 16 kHz mono 16-bit WAV recording only",

  // ── The Whistle model and the host engine: /api/stt/whistle, /api/stt/model/:sha256 (ADR 0096) ──
  /** The hash in the path is not the hash of the model this collie holds, or it holds none (404). */
  "stt.model_unknown": "this collie holds no speech model with that hash",
  /** Two copies of the model are already leaving this collie (503, `retry-after`). Try again in a moment. */
  "stt.model_busy": "two copies of the speech model are already being sent — try again in a moment",
  /** The host engine needs the model first (409). Nothing changed. */
  "stt.whistle_not_ready": "the Whistle model is not on this collie yet",
  /** The download could not even start (the folder could not be made, a symlink was in the way). */
  "stt.whistle_download_failed": "the Whistle model could not be downloaded: {reason}",

  // ── The host's speech provider: PUT /api/stt/host (bridge/stt/host-http.ts, ADR 0097) ──────────
  /** The removed Codex provider was asked for (400, ADR 0192). Nothing ran and nothing was written. */
  "stt.codex_removed": "the ChatGPT (Codex) speech provider was removed; choose Whistle or Off",
  /** Another change of the provider is still running (409). Nothing changed. */
  "stt.host_busy": "the speech provider is already being changed; try again in a moment",
  /** The provider was set up in a terminal, by the environment, or `stt.json` cannot be read (409). Nothing changed. */
  "stt.host_provider_locked": "this speech provider was set up on the host; change it there with `collie stt`",
  /** `stt.json` or the environment changed while the switch was checking (409). Nothing was written. */
  "stt.host_changed": "the speech settings on this collie changed while this was checked; nothing was written",

  // ── Device pairing: POST /api/pair, POST /api/devices/revoke ───────────────────────
  //
  // These sentences look like codes because they ARE the machine-readable reasons pairing has always
  // sent — `web/src/lib/api.ts` matches them against `PAIR_FAILURES` and `paired-devices.tsx` turns
  // the match into a translated line. The `code` field simply says the same thing in the same place
  // every other surface now says it, so a client can stop special-casing this route.
  "pairing.bad_request": "bad-request",
  "pairing.no_pending": "no-pending",
  "pairing.expired": "expired",
  "pairing.exhausted": "exhausted",
  "pairing.bad_code": "bad-code",
  "pairing.duplicate_label": "duplicate-label",
  /** Revoke named a label no device holds. */
  "device.unknown": "unknown device",

  // ── The prompt-cache watch list: /api/notifications/cache-watch (ADR 0042) ─────────
  /**
   * The `(host, session, paneId)` the request named is in no current snapshot — closed, renumbered,
   * or on a member that has stopped answering. Nothing was stored.
   */
  "cache.pane_unknown": "pane not found",
  /**
   * The pane names no harness session, so there is nothing to key a watch by. A RACE GUARD: the read
   * already answered `watchable: false` and the sheet already disabled its switch, so this is the tap
   * that landed after the harness dropped its session.
   */
  "cache.no_session": "this pane's agent names no session",

  // ── Addressing: the `(host, session)` a request named does not exist ───────────────
  "session.unknown": "unknown group: {session}",
  "host.unknown": "unknown host: {host}",

  // ── The crew overview: GET /api/crew ───────────────────────────────────────────────
  /**
   * This collie is not a lead with a crew, so it has no crew to report. Both refusals are this one
   * code on purpose: a solo instance and a peer differ in what they ARE, not in what the phone can
   * do about it — a peer is not a front door (ADR 0013), so neither has an overview to show.
   */
  "crew.not_lead": "this collie is not the lead of a crew",

  // ── Starting an update from the phone: POST /api/update (M15/05) ───────────────────
  /** The body carried no confirm. One tap plus one confirm is the contract; nothing moved. */
  "update.confirm_required": "an update needs an explicit confirm",
  /** A run is already going. THE DOUBLE-TAP ANSWER — the second POST names the run, never starts one. */
  "update.in_progress": "an update is already running ({state}); nothing was started",
  /** The preflight could not be produced at all. "We could not check" is not "nothing is red". */
  "update.preflight_unavailable": "the update preflight could not be run here",
  /** The server re-ran the preflight and it is red. The check's own id and words, not a generic line. */
  "update.preflight_red": "preflight is red on {check}: {reason}",
  /** A major crossing needs its own consent (ADR 0020), exactly as `update --major` does on the CLI. */
  "update.major_confirm_required": "{version} crosses a major — a major crossing needs its own confirm",
  /** The card consented to a version this collie would no longer install. A stale card, refused. */
  "update.target_mismatch": "this device asked for {asked}, but this collie would install {would}",
  /** Nothing newer to take. */
  "update.none_available": "there is no newer release to take",
  /**
   * A peers-only start where the only member behind runs a packaged install (ADR 0035). Its own
   * package manager owns it, so no run from here can move it — which is a different answer from
   * "the crew is level", and the operator is owed the difference.
   */
  "update.peers_packaged": "{name} is a packaged install, so its updates come from its own package manager",
  /**
   * A package manager owns this install's folder (ADR 0035). Its own preflight is GREEN, so nothing
   * else on this gate would stop the start — which is exactly why this refusal exists here and not
   * only in the client, whose disabled button this file's own contract calls a courtesy.
   */
  "update.packaged": "updates come from this machine's package manager — Collie does not replace its files",
  /**
   * The lead runs a development build (`<version>-dev+<sha>`). Such a build states no release, so no
   * member would ever take a turn from it (`crew/follow.ts`); refused before a leg is queued.
   */
  "update.dev_lead": "this machine runs a development build, so it cannot lead an update; deploy it from its checkout",
  /**
   * The bridge runs as its systemd unit and the user manager did not answer, twice. The only way out
   * of the unit's cgroup is a `systemd-run` handoff, and a runner left inside it would be stopped
   * with the service by its own restart (`updateLaunchRefusal`). Nothing was started or written.
   */
  "update.manager_unreachable":
    "the update could not start: the service manager did not answer; run `collie update` in a shell on this machine",
  /** The handoff itself failed — nothing was staged and nothing restarted. */
  "update.start_failed": "the update could not be started: {reason}",
  /**
   * A rollback POST without a request id (M60 spec 01). The id is the run's id and the receipt a
   * retry is answered with, so a body without one could start a second rollback on a dropped answer.
   */
  "update.request_id_required": "this action needs a request id; nothing was started",
  /** This install keeps no previous build on disk, so there is nothing to roll back to (M60 spec 01). */
  "update.rollback_unavailable": "there is no previous build on this machine to roll back to",
  /**
   * "Go back now" with nothing to go back to (M60 spec 01): the line is not Stable, or this machine
   * runs no Edge build ahead of every Stable release, or no Stable release is below it.
   */
  "update.back_unavailable": "there is no Stable release to go back to from this build",
  /** A release line switch whose body named no line (M60 spec 01). */
  "update.line_invalid": "the release line must be stable or edge; nothing was changed",

  // ── A durable program's history: POST /api/durable/conversation/:id/reopen (M53 spec 11) ───
  /** The program would not show the conversation again (unknown, refused, or it takes no reopen). */
  "durable.reopen_failed": "{reason}",

  // ── The anonymous install count: POST /api/telemetry (M86 spec 02) ───
  /** A telemetry switch whose body named no setting, or a word other than on or off. */
  "telemetry.setting_invalid": "the telemetry setting must be on or off; nothing was changed",
  /**
   * A telemetry switch without a request id. The id is the receipt a retry is answered with, so a
   * body without one could not be told from a second, different tap.
   */
  "telemetry.request_id_required": "this action needs a request id; nothing was changed",

  // ── Accounts: GET /api/accounts, POST /api/accounts[/remove], an `account` on a launch (M101) ───
  /** This machine offers no accounts: Windows, or no agent here that takes one. */
  "accounts.unavailable": "this machine offers no profiles",
  /** Another account of the same agent already has this label. */
  "accounts.label_taken": "another profile of this agent already has that name",
  /** The label is empty, too long, or holds a character that is not allowed. */
  "accounts.bad_label": "the name must be 1 to 24 characters, with letters or digits",
  /** The folder is not one an account may use. `reason` names the rule it failed. */
  "accounts.bad_folder": "that folder cannot hold a profile: {reason}",
  /** Another account, or the agent's default, already uses this folder. */
  "accounts.folder_taken": "another profile already uses that folder",
  /** The agent does not take this kind of account on this machine. */
  "accounts.kind_unsupported": "this agent cannot take that kind of profile here",
  /** The machine already keeps the most accounts it may. */
  "accounts.limit": "this machine already has {max} profiles; remove one first",
  /** The new folder or its links could not be made. Nothing was saved. */
  "accounts.link_failed": "the profile folder could not be set up: {reason}",
  /** The Default account cannot be removed. */
  "accounts.default": "the default profile cannot be removed",
  /** The account the request names is not one of this machine's, or not of that agent. */
  "accounts.unknown": "this machine has no such profile for that agent; nothing was started",
  /** The account list on disk is not one this build can write; nothing was changed. */
  "accounts.store_unreadable": "the profile list cannot be read; nothing was changed",

  // ── The bridge's local key: `<stateDir>/local-secret` on the loopback port (bridge/local-key.ts) ──
  /**
   * The local key reached a route not in `LOCAL_KEY_ROUTES`: every route that returns a screen or a
   * message, and every route nobody has marked yet. Only a caller holding the key gets this; a phone
   * never holds it.
   */
  "local.no_text": "the bridge's local key reads no screen or message text; read this as a paired device (a script sends COLLIE_TOKEN)",

  // ── The local API: `<stateDir>/api/sock`, one JSON line per request (M105 spec 03, bridge/api/) ──
  /** The request names no operation this bridge offers. */
  "api.unknown_op": "the local API has no such operation here; send hello to see the operations it offers",
  /** The operation needs a level the caller's grant does not hold. The local tier grants `read`, which holds `see`. */
  "api.denied": "the local API does not grant the right this operation needs; send hello to see the operations it offers",
  /** The connection named no live run token in `hello`: no token, an unknown one, or one whose run ended (M105 spec 05). */
  "api.no_run_token": "the local API answers a trick's own run in this release; send hello first, with the run token from the trick's facts",
  /** The line is not a request the socket reads; `reason` is one of the socket's own fixed phrases. */
  "api.bad_request": "the request cannot be read ({reason}); send one JSON object per line, as {\"op\": \"hello\"}",
  /** The session id is malformed, of another machine, or names no pane here now. */
  "api.session_unknown": "no session on this machine has that id; send sessions for the ids of now",
  /** The pane the id named now holds another session (its id was reused). */
  "api.session_replaced": "that session has ended and its pane now holds another one; send sessions for the ids of now",
  /** Too many `events` waits are open, on this connection or in all. */
  "api.too_many_waits": "too many waits are open (at most {perConnection} on one connection and {total} in all); let one end, or ask without wait",
  /** Too many requests are in flight on one connection, waits included. */
  "api.too_many_requests": "too many requests are in flight on this connection (at most {max}); wait for an answer before you send more",
  /** Too many screen reads are in progress on the whole socket; `retryMs` is how long to wait first. */
  "api.busy": "too many screens are being read now (at most {max} at once on this machine); try again in {retryMs} ms",
  /** Too many programs hold a connection to the local API. */
  "api.too_many_connections": "too many programs are connected to the local API (at most {max}); close one and connect again",
  /** One answer would be larger than the cap. */
  "api.answer_too_large": "the answer is larger than {maxBytes} bytes; ask for less",
  /** The socket is going away: the last trick was switched off, or the bridge stops. */
  "api.closing": "the local API is closing: it is on only while a trick is switched on; switch one on and connect again",
  /** The operation failed inside the bridge. */
  "api.failed": "the operation failed inside the bridge; try again, and read the bridge log if it fails again",
} as const;

/** Every code the bridge can send. The client mirror restates this union verbatim. */
export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * The same set as a runtime list, so the drift guard can compare what the module EXPORTS against
 * what it reads out of the two source files — a regex that quietly stopped matching would otherwise
 * pass by comparing two empty sets.
 */
export const ERROR_CODE_LIST: readonly ErrorCode[] = Object.keys(ERROR_CODES).filter(
  // The membership test IS the narrowing: a key `Object.keys` reported is a key the table has, so
  // no assertion is needed to say so — the predicate is checked, not asserted.
  (key): key is ErrorCode => key in ERROR_CODES,
);

/**
 * THE STATUS OF A START'S REFUSAL (M110, ADR 0193). One table, one status per code: `launch()`, its checks, the
 * answer of a create and the crew lead's refusals before a dial all read it, and no call site writes one of
 * these statuses by hand. 400 is "fix the request", 404 "refresh the pane list", 409 "this machine cannot do
 * it", 504 "the outcome is unknown; read the list before you act". `pane.create_failed` is a 409, not the 200
 * its siblings `tab.create_failed` and `workspace.create_failed` keep: the code is new, the API is
 * experimental, and a program must never read a split that did not happen as a success.
 * `write_outcome_unknown` is the crew link's own code (bridge/crew/forward.ts), not one of this catalogue.
 */
export const LAUNCH_STATUS = {
  "launch.bad_place": 400,
  "launch.pane_unknown": 404,
  "launch.place_unsupported": 409,
  "launch.member_too_old": 409,
  "pane.create_failed": 409,
  write_outcome_unknown: 504,
} as const satisfies Partial<Record<ErrorCode | "write_outcome_unknown", number>>;

export type LaunchStatusCode = keyof typeof LAUNCH_STATUS;

/** The HTTP status of one start refusal in {@link LAUNCH_STATUS}. */
export function launchStatus(code: LaunchStatusCode): number {
  return LAUNCH_STATUS[code];
}

/** The status {@link LAUNCH_STATUS} gives a code, or `undefined` for a code it does not hold. */
export function launchStatusOf(code: string | undefined): number | undefined {
  if (code === undefined || !Object.hasOwn(LAUNCH_STATUS, code)) return undefined;
  return new Map<string, number>(Object.entries(LAUNCH_STATUS)).get(code);
}

/**
 * THE STATUS OF THE SEEN ROUTE'S REFUSAL (ADR 0201, X2 of the 1.32 set): one status per code, read by
 * `seenPane` and by nothing that writes a status by hand. 400 is "fix the request", 404 "refresh the pane
 * list", 409 "this row cannot take the mark now" (no finished turn) or ever (a shell, a trick's page). The body is `{ ok: false, code, error }`.
 */
export const SEEN_STATUS = {
  "seen.bad_body": 400,
  "seen.not_found": 404,
  "seen.not_agent": 409,
  "seen.not_settled": 409,
} as const satisfies Partial<Record<ErrorCode, number>>;

export type SeenStatusCode = keyof typeof SEEN_STATUS;

/**
 * THE STATUS OF A MOVE'S REFUSAL (ADR 0202, X2 of the 1.32 set), read by `orderRoute` and the crew lead. 400 is
 * "fix the request", 404 "read the list again", 409 "this id or this machine cannot", 502 "the multiplexer
 * said no; nothing moved". The body is `{ ok: false, code, error }`.
 */
export const ORDER_STATUS = {
  "order.bad_body": 400,
  "order.unknown_row": 404,
  "order.id_reused": 409,
  "order.member_too_old": 409,
  "order.unavailable": 404,
  "order.mux_failed": 502,
} as const satisfies Partial<Record<ErrorCode, number>>;

export type OrderStatusCode = keyof typeof ORDER_STATUS;

/**
 * THE REFUSALS OF A PERSON'S PARENT CHOICE: `POST /api/pane/<id>/parent` (ADR 0205). One family, `relation.*`, each
 * with its status and its sentence, read by bridge/pane-parent-route.ts and the crew lead. 400 is "fix the
 * request", 404 "read the list again", 409 "this row, this parent, this id or this machine cannot". The body is
 * `{ ok: false, code, error }`.
 *
 * NOT IN {@link ERROR_CODES} YET, ON PURPOSE: a code there must be in the web mirror (`api-error-codes.ts`), and the
 * web mirror needs a translated sentence for each code in every app catalog. This family ships before the app's
 * side, so the app shows these English sentences as they are (`describeApiError` falls back to `error`), and the
 * change that adds the app's own words moves this family into the catalogue. The wire does not change then.
 */
export const RELATION_REFUSALS = {
  /** The body is not JSON, or `requestId` or `parent` is missing or of the wrong kind (400). Nothing changed. */
  "relation.bad_body": { status: 400, error: "the body must be JSON with `requestId` and `parent` (a pane id, or null for no parent)" },
  /** The pane is not in this session now (404). Read the list again. */
  "relation.unknown_row": { status: 404, error: "that session is not in the list any more; read the list again" },
  /** The parent pane is not in this session now (404). Read the list again. */
  "relation.unknown_parent": { status: 404, error: "the session to put it under is not in the list any more; read the list again" },
  /** The parent is the pane itself (409). */
  "relation.self": { status: 409, error: "a session cannot go under itself" },
  /** The parent stands under the pane already (409): the move would make a loop. */
  "relation.cycle": { status: 409, error: "that session already sits under this one; move it out first" },
  /** The multiplexer recorded the pane's parent, or keeps the pane in its parent's tab (409). Its record stands. */
  "relation.recorded": { status: 409, error: "the terminal program started this session under its parent; Collie cannot move it" },
  /** The parent is in another space, session or machine (409). A session goes only under one of its own space. */
  "relation.other_space": { status: 409, error: "a session goes only under a session of the same space" },
  /** The same request id came with another request in the last ten minutes (409). */
  "relation.id_reused": { status: 409, error: "this request id was used with another request in the last ten minutes; a new request takes a new id" },
  /** This machine keeps no parents, so it has no route (404); it announces `paneRelation` below 2. Also a choice this machine could not keep (a store failure, a throw in the write). */
  "relation.unavailable": { status: 404, error: "this machine cannot keep a session under another one" },
  /** A crew member runs an older Collie that has no route (409). */
  "relation.member_too_old": { status: 409, error: "this crew member runs an older Collie that cannot put a session under another one; update Collie on it" },
} as const satisfies Record<string, { readonly status: number; readonly error: string }>;

export type RelationRefusalCode = keyof typeof RELATION_REFUSALS;

/**
 * The error half of a response body: today's sentence, its stable code, and the named values the
 * sentence was built from.
 *
 * It is a FRAGMENT, not a whole body, because the three shapes that carry it disagree about the
 * rest — `ActionResponse` and friends lead with `ok: false`, a bare routing refusal has no `ok` at
 * all. Spreading one fragment into each keeps the three in agreement about the part that matters.
 */
export interface ApiErrorBody {
  error: string;
  code: ErrorCode;
  detail?: ApiErrorDetail;
}

/**
 * Build the error fragment for `code`, rendering its catalogued sentence with `detail`.
 *
 * `detail` is echoed on the wire as well as interpolated: the client needs the raw values to build
 * its own translated sentence, and re-parsing them out of English prose is not a thing anyone should
 * have to do.
 */
export function apiError(code: ErrorCode, detail?: ApiErrorDetail): ApiErrorBody {
  const body: ApiErrorBody = { error: renderTemplate(ERROR_CODES[code], detail), code };
  // Assigned, never conditionally spread: an error with nothing to interpolate must carry NO
  // `detail` key rather than an empty object a client would have to distinguish from a real one.
  if (detail !== undefined) body.detail = detail;
  return body;
}

