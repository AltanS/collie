# CLAUDE.md — working agreement for this repo

**Collie** (repo `AltanS/collie`) — a phone web UI for the AI agents running in your terminal,
served over Tailscale. A mobile-first PWA (Vite + React + TS + Tailwind v4 + shadcn) plus a Bun/TS
bridge that mirrors ONE multiplexer per install — Herdr, tmux or zellij — letting you monitor and
reply to agents from a phone. Herdr is one adapter among the three, not the product: it is the
default, it is the only one that talks over a Unix socket, and its plugin route stays supported —
plugin id `herdr.collie` (manifest: `herdr-plugin.toml`). Orientation:
[`README.md`](./README.md) · [`ARCHITECTURE.md`](./ARCHITECTURE.md) · the UI's visual
language [`DESIGN.md`](./DESIGN.md) · verified API [`HERDR_API.md`](./HERDR_API.md) ·
decisions [`.adr/`](./.adr/) · adding a harness
[`HARNESS_CONTRIBUTING.md`](./HARNESS_CONTRIBUTING.md) · adding a multiplexer
[`MUX_CONTRIBUTING.md`](./MUX_CONTRIBUTING.md).

## Decision records — read before reopening a settled question

[`.adr/`](./.adr/) holds the decisions whose reasoning would otherwise live only in a PR thread —
specifically the ones that **close off an option someone will reasonably propose again**. If you're
about to argue *why not* rather than *how*, check there first; if the answer isn't there and the
decision is that shape, add one (numbering, format and the topic map: [`.adr/README.md`](./.adr/README.md)).

Rules elsewhere in this file stay short and normative and link to the ADR for the argument. Don't
restate an ADR's reasoning here, and never edit an ADR into agreement with the present: write the
next one, and the superseded ADR becomes a stub (its file and number stay, its body stays in git
history) that points at the live rule. `bun scripts/check-adr.ts` holds the record rules, and
`bun run test` runs it.

## Versioning — MANDATORY

Collie is **SemVer**ed, and the version is **enforced**, so it never silently drifts.

**The version lives in three files that must always agree, plus a matching CHANGELOG entry:**
`herdr-plugin.toml` (canonical — Herdr reads it) · `package.json` · `web/package.json` ·
newest *numbered* `## [x.y.z]` heading in `CHANGELOG.md`. `## [Unreleased]` is not numbered and is
not part of that agreement. The Collie mod for Claude Code carries the same plain version in
`inside/claude/.claude-plugin/plugin.json` (never an `-edge.N`): `scripts/check-version.sh` holds it,
and the release commit bumps it with the three.

**Two kinds of commit. A functional commit records; only the release commit bumps.** Never bump a
version because you fixed something; the version moves once, when the release is cut.

**Before committing any functional change** (anything under `bridge/`, `cli/`, `web/src/`,
`web/public/`, `scripts/`, `systemd/`, or the manifest / package files, minus the tests and hooks
carved out below), you MUST, **in the same
commit**, add **one bullet** to `CHANGELOG.md` at the end of the `## [Unreleased]` list so the
list stays in landing order. **Style: a group, a bold lead, then the detail.** The bullet sits
under one of five level-3 headings, in this order and only where there is content: `### Added`,
`### Changed`, `### Fixed`, `### Packaging`, `### Docs`. It opens with a short bold lead sentence, present tense,
about ten words, the period inside the `**`, and the detail follows in the same bullet:
`- **The lead sentence.** The detail follows here.` End with the thanks and the issue or PR it
answers where one exists (`Thanks @handle (#147).`), and with **no commit hash**: the hash does not
exist yet, and the release commit adds it. The lead is what the GitHub Release page prints, so
write it as the sentence an operator reads there. Do not touch the three version files.

**Write every bullet for a person who has not read the code.** Crisp and short, but with context:
the bold lead says the result a person sees, and the detail says in one or two sentences why it
matters to them. A new concept gets one plain sentence of what it is and why a person would want it
the first time it appears (what a trick is, before any bullet that uses the word), and later bullets
build on it. Never a bare term the reader has not met, never a file, function, wire field, test or
milestone name. (Altan, 2026-11-18, after the 1.29.0 section shipped at about 410 lines and opened
with "a trick can let a session's own agent draw one screen", before it said what a trick is.)

**A release needs something to ship.** Before you cut one, read `git log --oneline <last tag>..HEAD`.
If the range holds only docs, tests and chores, do not release: the docs go out with the next real
release or on the docs line (below), and the site's docs sync follows either. A docs-only release makes every self-updating lane
and crew member update for nothing. Never offer a release as "put the docs live"; name it as a
release. 1.14.2 was cut this way on 2026-09-28.

**Cutting a release is one `chore(release): x.y.z` commit** that does all of this and nothing else:

1. **Pick the axis** from the *sum* of the Unreleased entries — what the operator has to do, not how
   visible any one change is:
   - **PATCH** (`0.2.0 → 0.2.1`): nothing to learn. Bug fixes, internal refactors, and small
     additions that build on an existing verb or screen and change nothing about how you already
     use Collie: a QR printed beside the pairing code, an extra column in `devices list`, a new
     flag with a safe default. **An experimental feature never rides in a PATCH.** An update to a
     feature that is still experimental, one that is off until switched on in Settings, Experiments,
     or that its docs mark as an experiment, such as tricks and Asks, goes to Edge first, as a build
     of the next minor (`x.(y+1).0-edge.N`), never into a Stable patch. An update that only adds or
     polishes reaches Stable with the next minor. One that breaks or renames gets a Stable minor after
     some days on Edge with no trouble report. The number follows the content: a feature or a break is
     a minor, a patch is for fixes only (Altan, 2026-11-23). A fix still must not break a trick that
     works today without saying so in the changelog. The phone folds a patch-only delta into its weekly
     update digest (`DIGEST_PATCH_WINDOW_MS` in `bridge/update.ts`); the in-app band shows it at once.

     **An urgent patch keeps the daily cadence.** A patch the operator must take today, data loss, a
     security fix, a broken update path, may carry ONE line directly under the release heading in
     `CHANGELOG.md`, above the first `###` group, in the same bold-lead style as a bullet:
     `**Urgent.** <one sentence, present tense, why this must reach operators today.>` The release
     job copies that line into the `collie-release.json` sidecar and onto the release page, and the
     phone then keeps the daily digest window for that release instead of folding it into the weekly
     patch one. **The axis stays patch**: urgency changes the delivery, never the number. Use it
     rarely, at most one release in a quarter in normal operation, and a release that is merely good
     is not urgent ([ADR 0046](./.adr/0046-an-urgent-patch-keeps-the-daily-cadence.md)).

     **Write the sentence for the operator, not for the diff.** Name the impact, never the code path.
     No version numbers, no links, no backticks, under 140 characters, ending in a period. The
     release fails if the line is nearly right, so copy the shape of one of these:

     - `**Urgent.** A pane closed from the phone can delete the wrong pane.`
     - `**Urgent.** A paired device stays paired after you revoke it.`
     - `**Urgent.** Updating from 1.9.0 leaves the service stopped.`

   - **MINOR** (`0.2.0 → 0.3.0`): something to learn, or worth hearing about today. A new verb,
     a new page, a new crew capability, a changed default, anything that earns its own section
     in `docs/`. An update to an experimental feature is a minor too (see the PATCH rule), and so is
     one that leaves Experiments or changes a surface that is not experimental. The phone nudges
     within a day.
   - **MAJOR** (`0.2.0 → 1.0.0`): the operator must change something. A config key renamed or
     removed, a contract broken, a workflow that used to work and now does not.

   The person cutting the release decides. When in doubt, pick patch.
2. **Bump** all three version files to that number.
3. **Rename `## [Unreleased]` to `## [x.y.z] - YYYY-MM-DD`**, using the release date. The four
   `###` group headings and their bullets come along as they are; within a group the bullets stay
   in landing order, oldest first, because each was appended to the end. **Append each
   line's short commit hash** in the link format
   `([abc1234](https://github.com/AltanS/collie/commit/abc1234))`. Clean up the section: merge
   or reorder lines as needed, and delete entries for changes reverted before release.

   **Then rewrite the section for its reader, not for its history.** The Unreleased list is a log in
   landing order; the release section is a summary. Write it for a person on the previous Stable
   release: a fix or a reshape of something only an Edge build had folds into that feature's bullet,
   because a Stable reader never saw the broken state. Merge related bullets into one per feature,
   put a feature's intro bullet before its details, and lead each group with what matters most to
   operators. A minor release lands at about 25 to 35 bullets, a patch at a handful. The style rule
   above holds for every bullet.
3b. **Show the operator a preview of the release notes, and wait for a yes.** Build the release page
   body from the new section with `scripts/release-notes.ts` (the same code `release.yml` runs),
   render it together with the section, serve it where the operator can open it on the phone, and
   give the URL. The tag waits for the operator's explicit yes to the text. A green CI, a review or
   a counsel verdict is not that yes. Text fixes go into the release commit, and the preview is
   built again.
4. **Re-create an empty `## [Unreleased]` heading above it.**
5. **Bump `flake.lock` if it is to move at all** — in this commit and no other. The input is
   pinned by revision, so a bump is two edits: the `rev` in `flake.nix`, then `nix flake lock` to
   re-record it. The lock pins the toolchain the published binary is built with (*Build / run* →
   the flake), so a lock that moved in a feature commit describes a build nothing records. This is
   the only commit allowed to touch it, and `scripts/check-flake-lock.sh` refuses the others.
   Leaving it alone is the ordinary case; a release does not owe the lock a bump.
6. **Run `scripts/check-version.sh`** — it must print `✓`.
7. **For a minor or major release, run `make win-rehearse LOCAL=collie` from the workspace root
   before the tag.** Windows is a supported host
   ([ADR 0075](./.adr/0075-windows-is-a-supported-host.md)), and this rehearsal installs, updates
   and rolls back a Windows build on the test VM, which no CI job can do. It resets the VM's disk
   and takes 13 to 16 minutes, and it ships the commits of `LOCAL`, so commit the release first.
   Read its table: a failed step holds the tag, and so does an unavailable VM. **A patch release
   skips the rehearsal** (Altan, 2026-10-18). Every release, patch included, still needs a green
   `windows.yml` run on the release commit. That workflow no longer runs on a push to `main` (nightly,
   `release-*` pushes and by hand only), so start it: `gh workflow run windows.yml --ref main`. Then run the browser leg (step 8), then tag and push
   (the paragraph after it).

   A missing Windows zip stops the release from the first of two moments: once an earlier stable
   release (not a draft, not a prerelease) has carried one, or on 2026-11-15
   (`WINDOWS_ASSET_MANDATORY_FROM` in `scripts/windows-asset.ts`). It also stops the release
   whenever the releases API does not answer. For a Linux hotfix while the Windows job is broken, set the
   repository variable `COLLIE_WINDOWS_ASSET_OVERRIDE` to `optional` (Settings > Secrets and
   variables > Actions > Variables) before the tag, and delete it right after the release: the run
   warns loudly while it is set. To move the date instead, change that one constant in a commit.
8. **Run the browser leg on the release head before the tag.** In `web/`, with `COLLIE_RIG_KEY_FILE`
   set: `bunx playwright test -c e2e/rig/playwright.config.ts` (*Browser tests*; the prerequisites are
   in `web/e2e/rig/README.md`). It starts a scratch bridge and Herdr with real Claude Code, pi and omp,
   and takes about 5 minutes. Then run the crew leg, `bunx playwright test -c e2e/rig/crew.config.ts`:
   a lead and a member, about 4 minutes. All forty-eight cases (thirty-nine solo, nine on the crew leg)
   must pass on the first tap. A failed case holds the tag, and so does a case that was not reached.

   **Every tag, a patch tag too, also runs the legs on herdr-core** (M79, replay, no model turn on
   recorded versions): the solo leg on the core, `make browser-leg DIR=<release worktree>
   MUX=herdr-core` (about 30 minutes; that target also runs the crew leg after it, with both machines
   on the core), and the crew leg with its member on the core, `make browser-leg-crew DIR=<release
   worktree> MUX=herdr,herdr-core` (the lead on Herdr, the member on the core, about 4 minutes). The
   same rule holds: every core case passes on the first tap, and a case that failed or was not reached
   holds the tag. **On the core a red Claude case cascades:** Claude's recordings replay as one ordered
   session, so after the first red Claude case every later Claude case fails on a recording mismatch,
   and only the first one says anything about the core. The limits that remain are in `HC_API.md`
   ("What stays an upstream ask") and in the rig README ("On herdr-core").

**A PR from a fork is the exception: leave all four files alone.** Bump nothing, add no CHANGELOG
line — send the functional commits only. The version is the maintainer's to pick, because it depends
on what else lands in the same release and on which axis the *sum* of those changes sits; a bump
guessed at PR time collides with the `chore(release):` commit that actually cuts the release, and two
PRs both guessing `0.26.1` conflict with each other. `scripts/check-version.sh` stays green either
way — all four files simply keep the version they already agree on. The pre-commit hook may object
locally; `SKIP_VERSION_CHECK=1 git commit …` is the intended escape hatch here. If you'd like a
CHANGELOG line in your words, put it in the PR description and it'll be used. (Maintainer side: the
Unreleased line is yours to write on merge — cherry-pick the functional commits with `-x`, then add
the line in a follow-up `docs(changelog):` commit or by amending the merge. When a fork PR does carry
a release commit, drop that one — authorship is preserved and `main` stays unreleased until you cut
it.)

Doc-only changes (`*.md`) need neither a bump nor a CHANGELOG line, and neither do **tests**
(`*.test.ts`, `*.test.tsx`, `*.test.sh`) or **the git hooks** (`scripts/git-hooks/`). Both ship
nothing: a test is not in the binary and not in `web/dist`, and a hook runs on a developer's machine
at commit time and is not in the release tarball at all. No operator can see either change, so there
is nothing to record. Touch one of them *and* the code under it and the ordinary rule is back — the
source file is what the line is about. This is enforced two ways, but **you are the first line — do
it as part of the change, not after**:

**A docs change reaches colliepwa.dev with the next release, or sooner on the docs line.** Collie's
`release.yml` tells the website on every tag, and the website re-quotes `docs/*.md` at the newest
published release. A doc-only fix that sits on `main` waits for that release. To publish it sooner,
put it on the docs line: a branch `docs/<newest tag>` (for example `docs/v1.24.1`) that the site
quotes in place of the tag. Run `bun scripts/docs-line.ts <commit>...` (add `--dry-run` to see the
result first). It cherry-picks the commits with `-x` onto the branch and pushes it. Two guards hold,
in the script and again on the site: every path is under `docs/` or is `README.md`, and the tag is an
ancestor of the branch head. The human rule is yours: put only a docs commit that describes the
RELEASED version on the line. Docs for a feature that has not shipped stay on `main` until its
release, or the site describes something users cannot run. The site syncs within minutes of the push
and again in its daily run. When the next release is tagged, the site follows the new tag and
ignores the old branch; the script prints the command to delete it. Do not use
`gh workflow run sync-docs.yml -R AltanS/collie-website -f ref=main` any more: it quotes `main` for
one run, and the next cron reverts it.

- `scripts/check-version.sh` runs inside `collie build` (a release can't build while versions
  disagree).
- A **git pre-commit hook** (`scripts/git-hooks/pre-commit`, activate once with
  `scripts/install-hooks.sh`) blocks a functional commit that neither adds a line under
  `## [Unreleased]` nor bumps the version, blocks a commit whose staged `## [Unreleased]` bullets
  are not grouped under one of the five `###` headings or do not open with a bold lead, and blocks
  a release commit (version bumped) whose `## [Unreleased]` section still has lines in it. The same hook holds guard (D), which refuses a
  staged `flake.lock` that is not part of a release commit. Escape hatch for a single commit:
  `SKIP_VERSION_CHECK=1 git commit …` (every `SKIP_*` hatch is listed under *Linting* below).

**Publish every release you cut — tag it when you push it.** Cutting a release means the three
version files + the newest numbered `CHANGELOG.md` heading agree on `x.y.z`, and `## [Unreleased]`
is empty again (the release recipe above). A cut version that never gets a tag is not a release at
all: `.github/workflows/release.yml` triggers on
`push: tags: ["v*.*.*"]` and nothing else creates the GitHub Release the in-app update banner links
to, so an untagged version exists only as a CHANGELOG heading and nobody can install it. So when
that release lands and you push, **always push a matching annotated git tag with it** —
`git tag -a vX.Y.Z -m "Collie X.Y.Z" && git push origin vX.Y.Z` (or `git push --follow-tags` so the
tag ships *with* the release). One `v<x.y.z>` tag per shipped version on the remote.

**A release is published only from a commit whose CI run succeeded.** `release.yml` enforces it: its
first job, `gate`, looks up the `ci.yml` run for the tagged commit, waits while that run is still in
flight, and refuses the release when the run failed, was cancelled, or never existed. 1.5.5 was
published from a red commit because nothing joined the two workflows; now they are joined, and the
whole matrix waits behind the gate.

**Push `main` first, watch CI, then push the tag.** That is the recipe:

```
git push origin main
gh run watch                 # or: gh run list --commit "$(git rev-parse HEAD)"
git push origin vX.Y.Z
```

`git push --follow-tags` in one go still works, because the gate waits rather than races. The
two-step form is preferred anyway, because a red CI then costs nothing: no tag exists yet, so you fix
it on `main` and the release commit can still be amended before anything is public. Once the tag is
pushed and CI is red, that door is shut: the fix is a follow-up patch release with a new tag, never a
moved or re-pointed tag.

**This is why pushes are held while a release is being cut.** `ci.yml`'s concurrency group is
`ci-<ref>` with `cancel-in-progress`, so a second push to `main` cancels the release commit's run
mid-flight. The gate then sees `cancelled`, not `success`, and refuses. Re-running CI for that commit
and then re-running the Release workflow clears it, but the cheaper move is the old rule: hold the
push until the release is out.

**The GitHub Release page is built, not written.** `release.yml` runs
`scripts/release-notes.ts` over `CHANGELOG.md` and hands the result to `gh release create`. The
page opens with `## What changed`, the bold lead of every bullet in that version's section, one
line each, under its group's name, the groups in the order the section's `###` headings stand (a
patch may put `### Fixed` first; the in-app notes keep the fixed order); then a link to the section
itself for the commits and a compare link; then the by-hand verify recipe, the one block that sits in a `<details>`. It carries no update
commands (Altan, 2026-11-18): `docs/upgrading.md` keeps them, and the in-app update band shows its
own. An Edge build's page opens with one line that says it is an Edge build.

The compare link's other end is a **real tag, asked of git** (`git describe --tags` on the tagged
commit's parent), never derived from a CHANGELOG heading: betas 33 to 41 have headings and no tags,
so a derived link would 404. No previous tag means no compare line. GitHub's generated notes are no
longer appended either: that list only knew merged pull requests, and most of Collie's history
lands as direct commits or cherry-picks that keep the author, so it read as if almost nothing had
shipped. Nobody writes release notes by hand, and a bullet the script cannot read stops the release
rather than publishing an empty page. `scripts/release-notes.test.ts` pins the body's shape and
also reads this repo's own `CHANGELOG.md`, so a badly shaped bullet is red in CI on the commit that
wrote it; the pre-commit hook refuses one at commit time, and the tag-time failure is the backstop.

`scripts/check-tag.sh` checks this: with no arguments it asks whether the version the repo currently
claims has a tag; given a rev-list selector it asks the same of every `chore(release):` commit the
selector picks, reading the version from *that commit's* manifest. The **pre-push hook runs it over
the range being pushed and WARNS** — loudly, last, with the exact `git tag -a` command. It warns
rather than blocks because the tag may legitimately be cut after CI has looked at the release
commit; skip it once with `SKIP_TAG_CHECK=1 git push`. Nothing checks the remote, so the last step is
still yours.

**Betas 33 to 41 are unreachable on purpose. Do not back-fill them.** They were cut in the version
files and the CHANGELOG and never tagged — not even locally — which is the failure the guard above
exists to stop repeating. Their commits are superseded by the betas that followed, and a tag cut
today would claim a release nobody ever tested.

**Update notice (user-facing).** The app's in-app update banner links to the newest release's GitHub
page and shows the command to run. Pushing a `v*` tag auto-creates that GitHub Release (with the
commands) via `.github/workflows/release.yml`. **On a Herdr-managed install, always express
user-facing update/restart instructions as Herdr plugin actions** — `herdr plugin action invoke
update --plugin herdr.collie` (or `restart`) — never `bin/collie …` / `systemctl … collie`, which
depend on the caller's cwd and the unit name; the Herdr action runs from anywhere. A **binary
install** (`scripts/install.sh`'s versioned layout) is not a Herdr plugin and has no such actions:
there the spelling is `collie update` / `collie restart`. A **packaged install** (a folder a package
manager owns — read-only, outside `$HOME`, or root-owned) takes neither: `collie update` REFUSES
there, so printing it is printing the command that fails. The spelling is the package manager's own
command where the resolved prefix names one, and the boundary sentence alone where it does not
([ADR 0035](./.adr/0035-a-packaged-install-is-not-ours-to-update.md)). A string that may be read
on more than one kind must come from the install kind (`cli/install-kind.ts`), never assume one —
and "which kinds are there" is now three answers, not two.

## Docs style (`docs/*.md`, published to colliepwa.dev)

The website re-quotes these pages, so they are read on a phone: the renderer scrolls a code block
instead of wrapping it, renders a `>` blockquote as a card, and silently drops raw HTML. Write every
page to be skimmed.

- **Commands before prose.** A section that has something to run opens with the command, then
  explains it.
- **One numbered step is one sentence and one command.** A step that needs a code block holds the
  block indented under it. Explanation past one sentence goes in a paragraph after the list, never
  inside the step.
- **A callout is a real blockquote** (`> **Note.**`, `> **Experimental.**`), never a bold sentence
  buried in a paragraph. The site renders the blockquote as a card; the bold sentence is lost.
  The site colours the card by its bold lead word: `Note.` blue; `Experimental.`, `Caution.`,
  `Warning.` amber; `Never`, `Danger.` red; else neutral. A callout needing severity opens with
  one of these words bold; the phrase may continue (`**Experimental in 1.0.**` keys experimental).
- **One idea per paragraph, about four lines at 80 columns.** A caveat still stays in the same
  sentence as the claim it qualifies. Split the material around it rather than let the paragraph
  grow.
- **A fact the reader needs now is stated inline**, the default, the path, the command, and the
  link comes after, for the rest. `see X for where that lives` is the shape to avoid.
- **Enumerable facts go in a table:** variables, flags, per-multiplexer differences.
- **A code line fits 90 columns, trailing comment included.** The renderer scrolls, it does not
  wrap, so a long comment goes on its own line above the value.
- **Every `##` opens with a one-line summary**, before any detail.
- **No raw HTML and no `<details>`.** The site drops both without a word. Tables and blockquotes are
  safe.

## Build / run (operational facts that are easy to forget)

- **Every verb is spelled `bin/collie <verb>`** and implemented once, in `cli/`.
  `scripts/collie-ctl.sh <verb>` is a bootstrap shim that compiles the binary when the checkout has
  none and `exec`s it — it implements nothing, and its path is frozen because Herdr <0.8.0 invokes
  the action set cached at install time
  ([ADR 0006](./.adr/0006-update-advances-the-checkout-herdr-installed.md)). Teach the binary; don't
  add logic to the shim.
- **`collie link` publishes `~/.local/bin/collie` as a SYMLINK to the checkout's binary** — never a
  copy, never a wrapper script, and never as a side effect of `build`/`update`
  ([ADR 0021](./.adr/0021-the-path-name-is-a-pointer-never-a-copy.md)). `unlink` removes that name
  only when it points at this checkout.
- **There are two checkout shapes, and `update` handles both.** `herdr plugin install` does not clone
  — it leaves a **detached, shallow** checkout, so `git pull` cannot run there; a linked clone sits on
  a branch. One predicate (`git symbolic-ref -q HEAD`) picks the strategy, and the same predicate
  stops `update` re-linking a managed checkout — a re-link re-registers the plugin as local and Herdr
  then refuses `herdr plugin install`, the operator's only other way to refresh
  ([ADR 0143](./.adr/0143-how-an-install-updates-and-what-a-release-offers-it.md)).
- **Frontend changes** (`web/`): rebuild with `bun run build` (root) or `cd web && bun run build`.
  The bridge serves `web/dist` **from disk at request time**, so on the deployment host
  a rebuild is **immediately live — no restart**.
- **Backend changes** (`bridge/*.ts`): Bun does **not** hot-reload the service — you must
  `systemctl --user restart collie`. Forgetting this is the #1 "my change didn't take" trap.
- `bun run build` (root) is now **one definition**: it runs `collie build`, which gates on
  `scripts/check-version.sh`, installs both trees, **typechecks both sides** (root tsc + web tsc),
  compiles `bin/collie`, builds web to `dist-staging`, and swaps both artifacts in **last** — a
  failed build never empties a live `web/dist` and never replaces the running binary. The binary is
  always renamed into place, never written through (the running service keeps its old inode until
  it restarts). Bare `cd web && bun run build` skips all of that; don't ship from it.
- **Typecheck, and the trap in it:** the ROOT `bun run typecheck` does **not** cover `web/`'s test
  files. Only `cd web && bun run typecheck` does. So a change to a shared type can leave the root
  check green while `bun run build` — and therefore `make deploy` — fails on stale test fixtures.
  Run **both**, every time: `bun run typecheck` at the root *and* `cd web && bun run typecheck`.
  This has shipped a broken tip to `origin/v1` once; it is not theoretical.
- **Size budget:** `scripts/check-size-budget.ts` fails when our own weight passes `scripts/size-budget.ts` (the CLI bundle,
  the terminal screens, the packages; with `--web web/dist` also the web first load and the service worker cache).
  Its own-bundle part runs in `bun test ./scripts`. To raise a budget, change `budget`, `measured` and `measuredOn` in that file, with the measured reason in the same commit.
- **Tests:** frontend `cd web && bun run test` (Vitest + jsdom + Testing Library + MSW); backend
  `bun run test` at the root, Bun's own runner over every pure-logic module in
  `bridge/` (access checks, state engine, config, journal adapters, notifications, uploads, …) plus
  `scripts/collie-cli.test.sh`, which drives every verb of the compiled binary in a sandboxed HOME,
  and `scripts/collie-ctl.test.sh`, which pins the shim's delegation and bootstrap. Neither of these
  opens a browser, the browser tier is separate, see "Browser tests" below.
  **Before a commit or a push, run `bun run gate`, not the full suites.** The gate
  (`scripts/gate.ts`) runs both typechecks, the lint, a fixed list of guard tests that read source
  (host, mux-name, import, storage-key and similar rules, the list is `GUARD_*` in
  `scripts/test-sets.ts`) and the tests near your change: for bun, the test files named after a
  changed source file, for `web/`, `vitest --changed` against the merge base with `origin/main`. It
  takes about three minutes or less on an idle machine. The **pre-push hook**
  (`scripts/git-hooks/pre-push`) runs it, with escape hatches `SKIP_TYPECHECK=1`,
  `SKIP_LINT_CHECK=1` and `SKIP_TESTS=1` (see *Linting* → escape hatches). **The full suites run in
  CI on every push, and once more on the release head**; a worker does not run them locally. Run
  `bun run gate --full` if you want them here. A new rule test that scans source joins the guard
  list in the commit that adds it.
  Three file names carry a meaning. `*.quarantine.test.*` is a flaky test: no run includes it, and
  the non-blocking `quarantine` job in `ci.yml` runs only those files; fix it and give it its old
  name back. Its first line is `// quarantined: YYYY-MM-DD <reason>`, and after 14 days that job
  turns red (`scripts/check-quarantine.ts`) until it is fixed or deleted. `*.slow.test.*`
  is slow on purpose: a full run keeps it, the gate leaves it out. No test file passes 100 KB
  (`scripts/test-file-size.test.ts`, a ceiling per older file): add new cases in a new file next to it.
  **Frozen code** (`FROZEN_PATHS` in `scripts/test-sets.ts`: the plugin data path of `collie harness
  link`, the browser-leg rig and the harness lab tooling) keeps its tests in `bun run test` and in a
  full vitest run, but CI runs them only when one of those paths changes, and in the nightly run; the
  gate runs them only as near tests. The same nightly run (`ci.yml`, 02:15 UTC) runs the Bun-floor
  job, the durable example and the swap-server browser specs, which otherwise wake only on their own
  paths. The bits that genuinely need `Bun.serve` /
  `Bun.connect` (HTTP handlers, the socket client) stay out of the VITEST tier — Vitest-on-Node can't
  run them — so keep new backend logic pure/injectable enough for `bun test`, or exercise it through
  `web/`. Bun's own runner *can* run them, and the drill below is where that happens.
- **The integration lane, `integration/`.** One file today,
  `integration/crew-harness.test.ts`: two real bridges as child processes, over real pinned mutual
  TLS, through the real enrollment path. It is **not** in `bun run test` and **not** on the push
  path. `bun run test:crew` runs it, and CI gives it a job of its own. The reason is measured, not
  aesthetic: it was `bridge/crew/harness.test.ts` until 2026-10-01 and cost 58.3s of a 67.0s backend
  run, because it boots twenty child processes and a certificate cannot be re-pinned on a reload.
  Run it by hand when you touch the crew transport. Do not move it back under `bridge/`.
- **The frontend suite is two Vitest projects** (`web/vitest.config.ts`). `logic` is
  `src/lib/harness/**` under `environment: "node"` with no DOM setup: 44 files, 9,474 tests, ~6s.
  `dom` is everything else under jsdom. The boundary is ONE path with no exception list, because the
  first cut had two exceptions and a wrong `exclude` glob dropped both files from both projects and
  the run went green 18 tests short. `cd web && bunx vitest --project logic` is the fast inner loop.
- **`flake.nix` is the build environment, and `nix develop` is the reference.** It pins the five
  tools this tree is built and checked with — Bun, Node, git, tmux, zellij — at one nixpkgs
  revision, and `release.yml` builds every published payload inside it. Build and check through the
  flake where you can (`nix develop --command bun run build`, and the same for `lint`, `test` and
  both typechecks); a committed `.envrc` carries `use flake` for direnv users, and nobody is
  obliged to allow it. **Do not install a build tool by hand** to get past a version problem — move
  the pin, or say why you did not. Herdr is deliberately not pinned: it is the product's peer, not
  one of Collie's build tools.
- **`nix develop` is the reference, not a requirement.** A developer with no Nix works exactly as
  today — `bun run build`, `bun run lint`, `bun test`, unchanged. No script, hook or `bun run`
  target needs Nix to be installed.
- **Never touch `flake.lock` outside a `chore(release): x.y.z` commit.** It records which toolchain
  a published binary was built with, so a lock that moves in a feature commit means the binary a
  bisect builds is not the binary the release built, and nothing in the tree says when it changed.
  The release recipe (*Versioning*, step 5) is where it moves; `scripts/check-flake-lock.sh` refuses
  it anywhere else, with `SKIP_FLAKE_LOCK_CHECK=1` as its own hatch. The guard judges a change to the
  lock, so the first commit that adds it passes without a release commit. The pinned Bun must also stay
  at or above `MIN_BUN` in `cli/update-check.ts` — they are one fact, and
  `scripts/check-flake-bun.test.ts` fails when they drift apart.
- Service: `systemd --user` unit `collie` on the deployment host; logs `journalctl --user -u collie -f`.
- **Dependencies must be 7 days old to install** (`bunfig.toml` + `web/bunfig.toml`, mirrored in
  `.npmrc` for npm users) — a compromised release is usually pulled within hours. A brand-new
  version resolving to an older one is the rule working, not a bug; CI's `--frozen-lockfile` is
  unaffected.
- TS is strict on both sides, with `noUnusedLocals/Parameters` everywhere. **`web/` additionally**
  enforces `verbatimModuleSyntax` + `erasableSyntaxOnly` (use `import type`, no parameter-property
  shorthand there). The **bridge** tsconfig does not enable those two — bridge code uses
  parameter-property shorthand by convention; keep each side consistent with itself.

## Browser tests (Tiers 1-3)

A real browser engine opens the app. Vitest still covers every unit test; this layer sits above it and
tests nothing Vitest already covers. A spec lives here only when its claim needs an engine: first paint
before JS, real layout size or overflow, a service worker, a CSP, real view transitions. A claim jsdom
can check (a render, a state change, text, a handler, a request body) is a vitest test next to its
component, not a spec. On 2026-10-17 the specs that did not pass that test moved to vitest.

- **Tier 1** runs in CI, on every push, in Chromium. `cd web && bun run e2e` builds the web bundle,
  serves it, and drives Chromium at `phone` (390x844) and `tablet` (820x1180), declared as two
  projects in `web/playwright.config.ts`: `app-phone` and `app-tablet`. A third, `app-phone-webkit`,
  runs the same specs under WebKit, Safari's engine. It is NOT in the per-push job (`ci.yml` sets
  `E2E_WEBKIT=0`). It runs at every minor tag (`vX.Y.0` and its `-edge.N` builds) and by hand
  in `.github/workflows/webkit.yml`, a workflow of its own, so a release never waits on it. It has
  no nightly run and no run at a patch tag: start one with `gh workflow run webkit.yml --ref <tag>`. Off CI it is
  opt-in (`COLLIE_E2E_WEBKIT=1`), because Playwright's WebKit build cannot launch on Fedora; `make
  e2e-webkit` at the workspace root runs it inside an Ubuntu distrobox there. It exists because
  Safari disagrees with Chromium on geometry a unit test never sees (`web/e2e/belt.spec.ts` holds
  the first such case, 2026-09-14). The `app` target serves `web/dist` and answers every `/api/*`
  request from `web/e2e/fixtures/api.ts`; it never touches a live bridge. Cases live under
  `web/e2e/`: `smoke.spec.ts`, the layout and engine cases (`belt`, `changes`, `pane-glide`,
  `theme-first-paint`, `update-screen` and the rest), and `web/e2e/service-worker.spec.ts`, which
  builds two bundles under `web/e2e/.builds/` to prove an old shell picks up a new one. The
  design reference has no browser target any more: its card handles are tested in
  `web/src/playground/app.test.tsx`.
- **Tier 2** runs by hand, from the workspace root: `make e2e`. It drives the dev lane's lead,
  instance `next` on port 8788, reads only, and never restarts or rebuilds anything. Its cases live
  under `web/e2e/live/`, sharing the harness in `web/e2e/live/live.ts`. It never runs in CI:
  `web/e2e/live/playwright.config.ts` throws when `CI` is set, so a copied command cannot point a
  runner at somebody's machine.
- **Tier 3** is the VM lab: a real three-machine crew and a real update run. It is named here as the
  end state and is not built.
- **The browser leg** is a Playwright phone (Pixel 7) that taps a scratch bridge and a scratch Herdr
  running real Claude Code, pi and omp. It is not a tier of the CI suite and not the VM lab. It lives
  under `web/e2e/rig/` with its own config (`cd web && bunx playwright test -c
  e2e/rig/playwright.config.ts`, the provider key file named by `COLLIE_RIG_KEY_FILE`), it spends
  model turns (about 5 minutes and a few cents a run), and it never runs in CI. Beside it runs **the
  crew leg** (`-c e2e/rig/crew.config.ts`): the same phone against a lead and a member, for the walky
  talky cases that need a crew. It is **the gate before
  every release tag**, and **the proof for a change to a harness reader, the Surface, the Send
  Protocol or the ask code**: run it on the branch, and all forty-eight cases (thirty-nine solo, nine
  on the crew leg) pass on the first tap. Every tag also runs the solo leg on herdr-core
  (`make browser-leg DIR=... MUX=herdr-core`) and the crew leg with its member on the core
  (`make browser-leg-crew DIR=... MUX=herdr,herdr-core`), and a change to a harness reader, the Surface,
  the Send Protocol or the ask code runs both solo legs, Herdr and herdr-core. A
  unit test cannot show that a tap works on a real screen. `web/e2e/rig/nightly.ts` also runs it every
  night on `origin/main`, once for each main commit and set of agent versions. The README beside it
  (*When it runs*) has the rules and the cost.

**Fixtures.** Tier 1 imports the same fixture modules the vitest suite already uses,
`web/src/test/handlers.ts`, and feeds them to `page.route`. A
case never invents its own payload.

**The selector rule.** A case addresses a role and an accessible name, `getByRole` or `getByText`,
never a CSS class. No case adds a `data-testid` anywhere in `web/src`. The one exception is the
design reference: every card carries an explicit `data-state` handle, set by a `state` prop on `Card`
(`web/src/playground/layout.tsx`), never derived from its label.

**The locale rule.** A case that checks translated text pins the locale before the first
navigation, by writing the bare locale code into `collie:locale:v1` in `localStorage`
(`web/src/lib/i18n/index.ts`) from an `addInitScript`. There is no URL parameter and no
`Accept-Language` path. Assert against the string in `web/src/lib/i18n/messages/<code>.ts`, never
against English's absence.

**Adding a case.**
- Tier 1: first ask whether jsdom can check the claim; if so, write a vitest test instead. Otherwise add a `.spec.ts` under `web/e2e/`, call `installApiStub(page)` from
  `web/e2e/fixtures/api.ts` in a `beforeEach`, then `page.goto("/")`.
- Tier 2: add a `.spec.ts` under `web/e2e/live/`, import `test`/`expect`/`message` from
  `web/e2e/live/live.ts`. Read only: the suite pairs once first through `web/e2e/live/pair.ts`
  (`COLLIE_E2E_DEVICE_TOKEN` or `COLLIE_E2E_PAIR_CODE`), and a case never pairs itself. No "Take
  over", no update, no device revoke, no pane close or rename.

**Reading a failure.** A failed case leaves a screenshot and, on a retry, a trace
(`screenshot: "only-on-failure"`, `trace: "on-first-retry"` in `web/playwright.config.ts`); CI
uploads both under `if: failure()`. Open the HTML report (`playwright-report/`, `["html", { open:
"never" }]`) to see them together with the run log.

**Two prohibitions.** Never assert a pixel, no `toHaveScreenshot`, no baseline images, a screenshot
is evidence for a person, not a comparison. And never point Tier 2 at anything but the dev lane.

**The screen list** (`web/e2e/screens/list.ts`). A new route of `router.tsx` needs an entry there, or `src/screens-list.test.ts` fails and names it; `wide` is a person's look at the 1440x900 shot ("column" is the phone's column pulled wide, and when in doubt it is "column"), never derived by a test. Run it with `cd web && E2E_SET=screens bun run e2e --workers=4` (4 layout rules on every entry at 1440 and 390; its own set, in no other tier); add `SCREENS_SHOTS=<dir>` for the shots and `bun e2e/screens/sheet.ts <dir>` for contact sheets. The ceilings for column screens and waivers in the test only go down; a waiver that starts `FINDING:` is a defect to fix, and its removal lowers the ceiling.

The pre-push hook (`scripts/git-hooks/pre-push`) runs `bun run gate`, the typechecks, the lint and
the tests near the change. It does not run the browser suite, a browser download does not belong in
a hook that fires on every push. `cd web && bun run typecheck` covers `e2e/`; the root `bun run typecheck` does not.

## Linting — one linter, one config

- **oxlint is the linter and `bun run lint` is how you run it** — oxlint's own
  correctness/suspicious/perf catalog plus all 15 rules of the vendored
  [anti-slop](./tools/oxlint/README.md) plugin, at `error`. Don't add ESLint or biome
  ([ADR 0019](./.adr/0019-oxlint-and-vendored-anti-slop-are-the-lint-gate.md)).
- **One config, `.oxlintrc.json` at the root** — the editor, the PostToolUse hook, pre-commit and
  CI all shell out to it with no flags of their own. `web/` has no lint script;
  the root config already covers `web/src`. Only the **full-tree** run (CI) defines "passing".
- **`collie build` does NOT lint, and must not learn to.** `build` is the operator's path — a clean
  install and `update` both run it on the operator's machine — and oxlint's allocator SIGABRTs below
  roughly 7 GB of RAM, which bricked installs on ordinary boxes (1.0.0-beta.44). The mux-name check
  left with it; CI covers it through `scripts/check-mux-names.test.ts`.
- **A finding is fixed in the code, never suppressed and never cleared by downgrading a rule.**
  There are zero `oxlint-disable` comments in the tree and that is the policy. A `// SAFETY:`
  comment must state the invariant that makes the assertion sound — "safe, trust me" clears the
  rule and fails review.
- **Changing what's enforced goes through the rationale table in
  [ADR 0019](./.adr/0019-oxlint-and-vendored-anti-slop-are-the-lint-gate.md)**, which also holds the
  fix-shapes for the rules you'll trip most and the reasoning for the scoped `no-runtime-typeof`
  parse-boundary overrides. Per-rule reasons live as comments at the rule in `.oxlintrc.json`.
- **Don't edit `tools/oxlint/anti-slop/`** — it's a vendored copy, overwritten at the next
  re-vendor. Re-pinning upstream is the maintainer's deliberate act, and the diff gets a human
  read: vendored code is copied, not installed, so the 7-day dependency age gate never sees it.
- **`overrides.files` globs match the full path** — a glob must start with `**/` or it silently
  matches nothing. Verify any new one with a planted violation in-scope and a negative control out.

### Escape hatches (all of them, in one place)

Each guard has its own name on its own surface, so skipping one never disarms another. Use one for
a single command; never export one.

| variable | surface | skips |
| --- | --- | --- |
| `SKIP_VERSION_CHECK=1` | `git commit` (pre-commit hook) | the version-consistency + bump-on-change guard |
| `SKIP_LINT_CHECK=1` | `git commit` (pre-commit hook) | oxlint over the staged files |
| `SKIP_CREW_WIRE_CHECK=1` | `git commit` (pre-commit hook) | the crew-wire decision guard |
| `SKIP_FLAKE_LOCK_CHECK=1` | `git commit` (pre-commit hook) | the `flake.lock`-only-in-a-release guard |
| `SKIP_TYPECHECK=1` | `bun run build` / `collie build`, `bun run gate`, `git push` | both typecheck steps |
| `SKIP_LINT_CHECK=1` | `bun run gate`, `git push` (pre-push hook) | the lint step of the gate (also read by pre-commit, above) |
| `SKIP_TESTS=1` | `bun run gate`, `git push` (pre-push hook) | the guard tests and the near tests |
| `SKIP_TAG_CHECK=1` | `git push` (pre-push hook) | the untagged-release warning |

The pre-commit hook's four guards are **independent** — `SKIP_VERSION_CHECK=1` does not disarm the
lint guard, the crew-wire guard or the `flake.lock` guard.

## Frontend data layer (React Router, not TanStack)

- **The UI has a written design language — read [`DESIGN.md`](./DESIGN.md) before building a
  visual component.** Its first rule is the one that keeps getting broken: look in
  `web/src/components/ui/` for an existing primitive, and promote one the moment a second
  place needs the same visual idea. It also holds the no-shift rule, the radius and line
  tokens, the mono-vs-sans split, and the Tailwind v4 traps that each cost a day.
- **Before adding any recurring visual pattern, check `web/src/components/ui/` for the
  primitive; if none exists, the primitive comes first, in its own commit.** A pattern built at
  a call site first is one that never gets promoted — the alert family cost six components that way.
- **Check UI states in the design reference** (`web/design.html`, code in `web/src/playground/`,
  `cd web && bun run design`, README → "The design reference") before changing a banner, the mark,
  the boot splash, the idle lock, or the crew page. It renders every state at once, and its search
  field finds an entry by title, id or keyword. Never import its code from app code. The old address
  `playground.html` forwards to it; the folder keeps the name `playground/` because the website
  imports `@/playground/harness` and `@/playground/fixtures` by name.
- **The design reference holds only final states:** what the product ships, or what Altan approved.
  One entry per state, no option rounds, no "today" beside a proposal, no measuring or explainer
  pages. When a feature changes, its entry changes in the same branch; when it is gone, the entry
  goes too.
  - **Add an entry:** one row in `ENTRIES` (`web/src/playground/registry.tsx`) with an `id` (flat
    kebab-case, its address `design.html#<id>`), a `title`, a `group` (the product area), and
    `keywords`: the component names it
    mounts and the words a person types to find it ("walky", "worktree", "permission"). Then a file
    under `web/src/playground/sections/` exporting `DEF` (same id and title) and the section.
    `registry.test.ts` fails on a missing id, a repeated id or no keywords.
  - A card's label is a number and at most five words. Explanation goes in the report to Altan, not
    on the page. `reach` and `note` are optional and hidden by default (the page's Notes switch).
  - Links: `design.html#<id>` opens an entry, `#<id>/<card-handle>` scrolls to a card,
    `?q=<words>` carries a search. Both survive a cold load.
- **A pick round is a proposal, never a design reference entry.** When Altan picks between
  options, the feature branch declares the round: a file `web/src/pick/rounds/<id>.tsx` (default
  export a `PickRoundDef` from `web/src/pick/types.ts`: a title, numbered options of at most five
  words, the cases) and one line in `web/src/pick/rounds.ts`; `rounds.test.ts` holds the contract.
  The page that draws it (one case switch, phone frames, the Pick controls) is the maintainers'
  design app, outside this repo. After the pick, the chosen state becomes a design reference entry
  and the round's file and its line are deleted before the branch merges.
- Data flows through **React Router** (`createBrowserRouter`, data mode): route **loaders**
  (`web/src/lib/loaders.ts`) fetch the snapshot + pane; **polling is `useRevalidator()` on an
  adaptive interval** (`web/src/hooks/use-polling.ts`); mutations are direct `lib/api.ts` calls
  followed by `revalidator.revalidate()`. There is **no TanStack Query** — don't reintroduce it.
- Routes (`web/src/router.tsx`): `/`, `/space/:spaceId`, `/settings` (an INDEX of four sections:
  `/settings/appearance`, `/settings/device`, `/settings/alerts`, `/settings/system`), `/pane/:paneId`,
  `/pane/:paneId/history`, `/pane/:paneId/zoom` (the zoomed output, a child of the pane route,
  so the pane stays mounted under it), `/pane/:paneId/changes` and `/space/:spaceId/changes` (both matched as
  `changes/*`, so the commit view `…/changes/commit` and a folder or file of the tree `…/changes/files`
  share the screen's route; the tree's root is `…/changes` itself, ADR 0150). The router
  instance is module-scoped so it keeps its location.
- **Back goes up one level.** Navigate through `useNav()` (`web/src/hooks/use-nav.ts`): down is a
  push that records `from`, sideways is a replace, up steps back onto a legitimate parent or
  replaces onto the structural one, never a push. A new route gets its place in `ancestorsOf` and
  `parentChain` (`web/src/lib/nav.ts`). Sheets own no history
  ([ADR 0067](./.adr/0067-back-goes-up-one-level.md), DESIGN.md §12).
- **The idle lock pauses; it does not gate.** It only appears when Collie is left *open, visible and
  untouched* — a hidden page never locks, and returning to the foreground auto-resumes. It covers a
  still-mounted router (unmounting it ate in-progress composer drafts) and pauses polling through
  `lib/idle.ts`. Don't restore it as a security control or re-describe it as one
  ([ADR 0007](./.adr/0007-the-idle-lock-is-a-pause-not-a-gate.md)).
- **"Type into terminal" is armed by a named choice and dies with the pane view.** Long-pressing Send
  opens a menu; the hold never arms it alone. It disarms on a pane switch, a composer lock (gone pane,
  read-only, idle pause), a hidden page, and a failed batch — never persisted, never restored. Don't
  lift it, and don't add the reply guard's `composerReady` pre-flight to it; the reasoning for both
  sits in `web/src/components/send-mode-menu.tsx`'s header.
- **The phone moves the operator's terminal only on the "Show in terminal" tap** (`setFocus`, one
  row in the pane sheet). `MuxPane.focused` is a fact the snapshot reports, and the terminal never
  moves the phone in the other direction — that may not become a side effect of navigation
  ([ADR 0031](./.adr/0031-freshness-is-a-declared-promise.md)).
- **The "Full reply" card is gated on an identity check, not a length check.** The pane view re-shows
  the newest journal turn only when the tail probe proves that turn IS the message on screen and the
  head probe shows its start is not. A failed tail probe means render nothing — don't relax it to "the
  newest journal turn", which would present a stale or still-streaming reply as the one you're reading
  (`web/src/lib/latest-reply.ts`). It **replaces** the rows it covers rather than sitting above them
  (`hideLeadingLines`), and that hiding is render-only, applied after every grammar has run over the
  whole screen — never trim the text a detector, guard or draft probe sees.
- **The operator's rows in `commands.toml` replace the shipped command catalog on the panes they
  address, never merge into it** ([ADR 0018](./.adr/0018-operator-command-rows-replace-the-catalog.md));
  the bridge re-reads the file behind an mtime check, so edits are live and need no restart.
- **That replace-law runs PER SURFACE, and the harness bar is the second surface** — a row with
  `bar = true` goes on the bar above the keys as well as into the palette, and the bar's
  replace-or-fall-back runs over the `bar = true` rows ALONE, so one bar row never blanks the Agent
  palette ([ADR 0043](./.adr/0043-operator-bar-rows-replace-the-bar-not-the-palette.md)).
  `web/src/lib/harness-bar.ts` is a VIEW of `agent-commands.ts`, never a second catalog: a command it
  spells that the catalog lacks is a failing test, and a row for a capture-sourced harness needs an
  `evidence` path that exists. `commandsFor` is unchanged.
- **`keys.toml` is `commands.toml`'s sibling** — the operator's rows replace the Keys tray's shipped
  Ctrl presets on the panes they address (ADR 0018 again), and only those presets: the tray's
  keyboard is fixed. Both files share one reader (`bridge/operator-file.ts`) and one scope ladder
  (`web/src/lib/operator-scope.ts`); teach both, never one.
- **`quick-replies.toml` is the third on that contract** — the operator's groups replace the Quick
  dock's shipped phrases on the panes they address (ADR 0018 once more), shell panes included when
  a row is scoped to them. Same reader, same scope ladder: the three files differ in grammar and
  never in posture, so teach all three or none.
- **`theme.toml` is the operator's fourth file, and it is the one that ADDS rather than replaces** —
  its `[[font]]` rows put extra UI typefaces UNDER the shipped three in the Settings picker, and the
  bridge serves the files read-only from `<config-dir>/fonts` at `GET /api/fonts/<basename>`. Same
  reader, same mtime liveness; the opposite posture, because a font cannot fire an action and so
  shadows nothing ([ADR 0148](./.adr/0148-a-theme-names-words-never-drawings-and-the-device-choice-wins.md)). Don't dilute
  ADR 0018's replace-law to cover it.
- **`launchers.toml` is the operator's fifth file, and the only one whose rows CREATE a pane** — its
  rows are the allowlist `POST /api/launch` matches exactly, so the client names a row and never
  supplies a command line. Same reader, same mtime liveness; no scope ladder, because a row that
  makes its own pane has nothing to address. Do not add a second allowlist and do not let the client
  supply a command line. The New page may also name an agent by id (`harness`), which the bridge
  maps to ONE binary word in `bridge/harness-launch.ts` and reports per machine on `/api/launchers`;
  a launch with a `requestId` replays from `launch-receipts.json` instead of opening a second pane
  ([ADR 0145](./.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
  In a crew the lead's merged rows are the crew's: a launch of a lead row on a member carries the row
  over the crew link, accepted only when `caller.via === "crew"`, never from a phone-direct body, and
  a member's own row wins the same `command`; adds are answered on the lead and the deputy keeps a
  read-only copy ([ADR 0145](./.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
  Rows a phone adds live in `<stateDir>/launchers-added.json` under the operator's `[phone]` switches,
  never in `launchers.toml`; they are merged into the allowlist at read time, the operator's row wins
  a duplicate line, a recipe row is rebuilt from `bridge/launcher-recipes.ts` and a free line is
  re-checked at every read. The bridge never writes `launchers.toml`, and a revoke takes the device's
  rows with it ([ADR 0145](./.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
  The one exception to "never a command line" is a one-off `run`: a paired device, the operator's
  `[phone] run` switch and the same character rule, typed as a row is, never on a new branch, and
  recorded in `<stateDir>/commands-recent.json`, never as a row; its audit line keeps the command word
  and the length, not the line ([ADR 0145](./.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
- **Every user-facing string goes through `t()`/`tn()` from `@/lib/i18n`**, and a component that
  calls them subscribes via `useLocale()` so it re-renders on a locale (or lazy-dictionary) change.
  `messages/en.ts` is the source of truth; all twelve dictionary files change together, enforced by
  `tsc`. Not translated: terminal/agent output, quick replies, menu/dialog labels the screen printed,
  key caps, crew role names, push notification bodies, service-worker strings, crew-link errors, and
  the slash-command descriptions in `web/src/lib/agent-commands.ts` (another tool's vocabulary —
  deferred) ([ADR 0030](./.adr/0030-the-ui-is-translated-by-a-typed-dictionary-not-a-library.md)).
  A push TITLE is translated, through a code the bridge sends beside its English — never by the
  bridge itself ([ADR 0074](./.adr/0074-a-push-title-is-a-code-the-phone-translates.md)).
- **PWA** via `vite-plugin-pwa` (`web/vite.config.ts`): manifest + `sw.js`, registered manually
  from `virtual:pwa-register` in `main.tsx` (bundled = CSP-safe). Install/SW need a **secure
  context** — over plain HTTP they no-op silently (Chrome insecure-origin flag, or HTTPS, to test).
- **The app's UI typeface is a per-device SETTING, not the maker's choice** — System / Space Grotesk /
  Aldrich / Atkinson Hyperlegible Next (default since 2026-11-06), plus whatever the operator declared, applied pre-paint as a root class by
  `web/public/theme-init.js` and stored in `collie:design:v1` (`web/src/lib/design.ts`). CSS owns
  every stack; JavaScript only swaps a class name. What survives the reversal is the other half of
  the rule: **the chosen face never dresses agent-authored text** — `font-mono` and `font-content`
  are untouched by it ([ADR 0148](./.adr/0148-a-theme-names-words-never-drawings-and-the-device-choice-wins.md)).
- **An action with a default `prefix+` key needs its control to wear the key hint.** A control names its action
  with `{...shortcutTarget("<id>")}` (`lib/shortcuts/target.ts`), and the layer draws the key on it while the
  prefix waits. An action with no control goes in `NO_CONTROL_ACTIONS` (`lib/shortcuts/actions.ts`) with a reason;
  `hint-coverage.test.ts` fails with the action's name when it is in neither.
- **The bundled Nerd Font subsets stay lazy and out of the precache** — `unicode-range` per face,
  version in the filename, cached first-use by `sw.ts`. Don't add them to `globPatterns`, don't
  widen a range, don't move subsetting into the build; the reasoning for each sits at the line that
  would change (`web/src/index.css`, `web/vite.config.ts`, `scripts/build-nerd-font.sh`).

## Herdr socket gotchas (see HERDR_API.md for the full, verified contract)

- RPC is **one-shot**: one request per connection; the server closes after one reply. `id` must be
  a **string**. Only `events.subscribe` streams.
- `pane.send_keys` grammar is **`+`-joined, not tmux**: `ctrl+c` (NOT `C-c`), `shift+tab`, `Up`,
  `Tab`, `Escape`, `Enter`, `Backspace`. `PageUp`/`Home`/`End`/`Delete` are unsupported.
- **A long send to Claude is verified via its paste placeholder** — anything past Claude's paste
  threshold collapses in the input box to `[Pasted text #N +M lines]`; the guard accepts that token as
  send evidence only when it is consistent with the message just typed. Don't try to dodge the
  threshold by chunking sends ([ADR 0010](./.adr/0010-long-sends-are-verified-via-the-paste-placeholder.md)).
- **A password prompt is recognised so Collie can SAY what it is, never so it can send** — no
  automatic Enter, no relaxed verification, no secret channel; the remedy offered is the operator's
  own tap on "Type" ([ADR 0017](./.adr/0017-recognising-a-password-prompt-changes-what-collie-says.md)).
  Recognition does one thing on its own: it drops the stored draft and stops persisting keystrokes.
- Pane output is rendered as **React text nodes** (never `innerHTML`); the ANSI parser only derives
  colors/weights. Keep it that way — it's the XSS boundary. Strict CSP + same-origin gate stay.
- **Collie runs no terminal emulator** — `pane.read` returns Herdr's already-rendered grid, so the
  parser needs colour and nothing else. Don't add one on either side, and don't reach for
  `terminal session observe`/`control`: a stale mirror is a transport problem, cursor position is an
  upstream ask, and `control` resizes the *shared* PTY
  ([ADR 0008](./.adr/0008-collie-does-not-run-a-terminal-emulator.md)).
- **A table pans; the mirror around it keeps wrapping** — `lib/table-run.ts` groups a table's rows
  into a single scroller inside the wrapping `<pre>` (`ansi-output.tsx`). One scroller per table,
  never one per row. Each grammar anchors on a row nothing else prints — a markdown delimiter row,
  a `+---+` rule, a frame row carrying a **cross** — and then grows by agreement, so a menu, a
  chrome box or a rule beside a table is never claimed. `table-run.test.ts` gates it against every
  capture in `fixtures/panes`; the argument sits in `table-run.ts`'s header.
- **Never use a `dark:` variant inside the mirror `<pre>`** — it tracks the root theme, which is
  backwards in a surface that renders dark under every theme and inverts in light
  ([ADR 0002](./.adr/0002-invert-the-light-terminal-mirror.md)). Fails silently;
  `ansi-output.test.tsx` guards it.
- **The plan dialog's last row is a text input, and it is never a button** — its label is only a
  placeholder while the box is empty, and its digit merely focuses the field. While `❯` sits on it the
  terminal swallows every digit as a character, so no button on that dialog may be pressable; while it
  holds text, Collie must not type into it (the caret resets to position 0, so it would prepend). A
  long value **wraps** the row rather than windowing it, which re-flows the screen above — so nothing
  may read that row as one line, and no mid-flight identity may reach above the question.
  Feedback is sent as a verified sequence, never a keystroke — the ground truth for every state is
  [`PLAN_FEEDBACK_NOTES.md`](./web/src/lib/grammar/PLAN_FEEDBACK_NOTES.md); re-walk it before touching
  `harness/claude/prompt-select.ts` or `lib/prompt-action.ts`. A permission dialog's amend note is
  the same kind of field, found by position, modelled with the `free-text` purpose, and never typed
  into (same notes file, 2026-09-26 section).
- **AskUserQuestion's "Type something." field IS typed into, by one recipe** (`lib/answer-field.ts`,
  [ADR 0113](./.adr/0113-an-askuserquestion-answer-is-typed-into-its-field.md)), on a single
  question, a wizard step and a multi-select question. Its digit is sent only while the field is
  EMPTY: on a filled field it submits the held text. A filled field is reached by a verified
  `Up`/`Down` walk and cleared with `ctrl+u ctrl+k` rounds only while it holds exactly what the
  person saw. The ground truth is
  [`ASK_FIELD_NOTES.md`](./web/src/lib/grammar/ASK_FIELD_NOTES.md); re-walk it before touching the
  recipe. Other harnesses' free-text rows (Grok, pi, opencode) stay `free-text` and untyped.
- **The bridge resolves who started whom; clients only draw it.** Raw claims (`relationClaim`: the
  multiplexer's parent record, Collie's Herdr pane tags) cross the crew wire, and one resolver per answer
  (`bridge/pane-relation.ts`) puts `relation` and `quietWhenDone` on each row. A tag never silences a
  row; only a `mux` child is quiet when done, and a blocked child always alerts
  ([ADR 0204](./.adr/0204-the-bridge-resolves-who-started-whom.md)).
- **The phone parses what the phone draws; the bridge parses only what it must act on alone.** Every
  pane grammar is client-side, under `web/src/lib/harness/`. The bridge holds one,
  `extractClaudeSessionName`, and only because the bridge itself consumes it, for a label that must
  exist when no app is open. Do not move a grammar into the bridge and do not add a parsed field to
  `/api/snapshot` to save the client a walk: a styled row has no wire form, a peer one release behind
  sends nothing so the client needs the parse regardless, and the client already walks that tail once
  per poll. Need something new off the screen? Add a probe to `HarnessAdapter`
  ([HARNESS_CONTRIBUTING.md](./HARNESS_CONTRIBUTING.md) → *Which side parses a pane*).
- **A generically-detected menu emits only the keys the screen printed** — the footer's
  `<key> to <verb>` hints plus the arrows it advertised. Never synthesise a digit from a numbered row:
  in the `/model` picker a digit confirms *and* persists the user's default. The generic grammar
  (`harness/claude/menu.ts`) runs LAST, after every specific detector declines, and an unrecognised
  modal refuses composer typing via the adapter's `composerReady` pre-flight
  ([ADR 0009](./.adr/0009-a-generic-menu-is-driven-by-the-keys-it-names.md)).
- **A composed key queue never outlives its dock** — closing Keys discards it (guarded by a two-tap
  confirm on the drawer transition, not the ✕). Don't lift or persist it: a queue surviving into a
  later open would let Send fire a stale sequence into a pane that has moved on
  ([ADR 0005](./.adr/0005-a-composed-key-queue-never-outlives-its-dock.md)).
- **The Claude input box is found by its own frame, not by walking the rows under it** — the lowest
  bare bottom border, a `❯` line and a top border, then every row below labelled (statusline, popup
  or unknown) and no modal on screen. The statusline-run bound in `chrome.ts` bounds only what the
  view strips; it never guards the send. Size it up if a real statusline needs more rows; don't
  delete it, and don't credit it with protection it doesn't provide
  ([ADR 0004](./.adr/0004-the-statusline-run-is-bounded.md), amended by
  [ADR 0048](./.adr/0048-the-input-box-is-found-by-its-own-frame.md)). `chrome.test.ts` and
  `input-box-frame.test.ts` pin both halves.
- **The Herdr socket is never dialled across a machine boundary, and no Herdr vocabulary crosses a
  crew link** — the lead consumes a peer's Collie API, never its Herdr socket
  ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)).
- **How soon Collie sees an out-of-band change is DECLARED (`topologyLatency`), never measured**, and
  `refresh()` is on the floor of the port so the phone can ask for a look now
  ([ADR 0031](./.adr/0031-freshness-is-a-declared-promise.md)). Every mutating route refreshes before
  it answers; `POST /api/refresh` is a read because it mutates nothing.

## The journal (scrollback the mirror can't give you)

`bridge/journal/` reads the agent's own session log off disk, per harness (`claude` / `codex` / `pi`,
registered in `registry.ts`). Two other things touch the filesystem, and neither is an exception to
the rule below: `stt.json` in the state dir when the operator ran `collie stt setup`
([ADR 0029](./.adr/0029-speech-to-text-is-a-provider-seam-collie-owns.md)), and the operator's own
font files under `<config-dir>/fonts`, served read-only through `bridge/operator-fonts.ts`
([ADR 0148](./.adr/0148-a-theme-names-words-never-drawings-and-the-device-choice-wins.md)).

**The law is that a CLIENT-SUPPLIED value becomes a path in four places only: the journal, the
Changes view, the Files view, and a branch's folder** — in the journal it is a pane id, never a path.
A branch's folder (`bridge/worktree-folder.ts`,
[ADR 0145](./.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)) is a PARENT the phone names and a
child the bridge names after the branch; `resolveParentTarget` refuses a `..` as sent, a link below
home, a folder outside home, in a dotdir or in the repo, and a child that exists, and it runs at plan
and again at create. The bridge runs `git worktree add` itself since ADR 0126 and no Herdr `worktree.create` runs, so never give git a `path` that did not just pass it. The Changes view
(`bridge/changes.ts`, [ADR 0150](./.adr/0150-files-and-changes-read-under-a-root-the-bridge-picks.md)) is bounded by
a listed-paths rule: a diff is served only for a repo the bridge's own discovery returned and a path
git listed there, and an untracked read goes through `containedRealpath` too. Its git runs are
hardened against repo-driven code execution (fsmonitor, external diff, textconv, filter drivers);
don't drop a `-c` there without reading the module header. The Files view (`bridge/files-view.ts`,
[ADR 0150](./.adr/0150-files-and-changes-read-under-a-root-the-bridge-picks.md)) is bounded by the Changes root: the
root comes off the snapshot, never the request, and its real path must pass the same bound; the
client's path is relative, refused on its shape before any disk call, and its real path must sit
inside the root's through `containedRealpath`; `.git` and the bridge's state and config folders are
denied on top. The New page's folder browser (`bridge/folder-browse.ts`, #467) is the same place
with home as the root: folder names only, the same shape check, containment, deny list, refusal and
gate, and no new rule. It needs an authorised device (`device-read`), and its bytes go out as JSON, never as
a document, with one exception: `files/image` ([ADR 0150](./.adr/0150-files-and-changes-read-under-a-root-the-bridge-picks.md)) sends a
picture's raw bytes, typed by `sniffImageType` from the bytes alone (PNG, JPEG, GIF, WebP, AVIF; no
SVG), with `no-store` and a `default-src 'none'; sandbox` CSP, through the same `readFile` checks. `GET /api/fonts/<basename>` does not become a fourth such place: the request's name is **looked up** in the rows the operator's own
`theme.toml` declared and that row's path is taken, so a name nobody declared is refused before any path exists. The containment
rule in [`files.ts`](./bridge/journal/files.ts) then runs anyway, on both surfaces and as an
independent second check: **every** path about to be read goes through `containedRealpath` — after
symlink resolution, on the real paths, including paths derived from one already checked. Reuse that
function; don't write a third answer to the sentence in bold. Run
`bun scripts/journal-probe.ts` against real logs after touching an adapter; unit tests pin the
grammar, the probe catches on-disk format drift.

## Security posture (don't regress)

Loopback bind only · exactly one hardened front door — `tailscale serve` (never `funnel`) or a
conforming reverse proxy per docs/deployment.md Variant C (`COLLIE_SKIP_SERVE=1`) · same-origin gate ·
optional identity/device gates · strict CSP. A socket call can type into a real terminal — treat a
collie as remote shell access.

**The loopback gates fail closed, and the crew link is exempt by construction, never by relaxation.**
Host validation is on by default (`COLLIE_ALLOW_ANY_HOST=1` opts out), `COLLIE_TRUSTED_USER` rejects
an ABSENT `Tailscale-User-Login` as well as a wrong one (`COLLIE_TRUSTED_USER_OPTIONAL=1`), a
non-loopback bind refuses to start (`COLLIE_ALLOW_NON_LOOPBACK_BIND=1`), and a non-loopback TCP peer
is refused. **A collie in a crew is exempt from the bind refusal and `/crew/v1/*` from the peer
check** — a member is dialled across a machine boundary and that surface carries pinned mutual TLS
plus the crew secret ([ADR 0013](./.adr/0013-a-peer-listens-without-becoming-a-front-door.md)). The
exemption is granted by POSITION — the peer check sits after the federated dispatch in
`bridge/server.ts` — so no crew path is ever spelled there. The standby door is its own listener on
its own `COLLIE_STANDBY_HOST` and neither gate reaches it; don't route it through the front door's
`fetch` to share them.

**A harness part never calls a model and never reads a secret** (M99, [ADR 0140](./.adr/0140-a-part-inside-the-agent-dials-the-bridge.md)).
The code `collie harness link <harness>` puts inside an agent (`inside/claude/`, later the pi, omp and opencode
parts) dials the bridge's inside socket and does three things only: it submits the person's own words,
answers what the person tapped, and reports turns. It names no model API (`$.model` in a Claude mod),
spawns no process (`$.process`), writes no file, and reads no key, token, credential or `.env` (its
environment reads are the pane marker variables, `HOME` and `XDG_STATE_HOME`). The guard
(`inside/claude/guard.spec.ts`) fails the build on the model, the process and a file write; the
secret rule is held in review. A part that needs any of those is a new ADR, not a patch.

**The bridge makes four outbound calls of its own, and spawns no child for content unless
`stt.json` names a speech provider.** The four calls are the update check, the Whistle
model download: one file, fetched on a write device's tap or `collie stt whistle`, from a pinned
address, and kept only when its sha256 matches a pin in this release
([ADR 0096](./.adr/0096-speech-can-stay-on-the-phone.md)), and the math pack: the running
version's release manifest and the one asset it names, fetched on a write device's tap only, kept
only when the size and sha256 match, and unpacked in the bridge with no child, never under `web/dist`
([ADR 0132](./.adr/0132-the-math-engines-are-a-pack-the-host-downloads.md)), and the community theme
registry: one fixed file, `https://colliepwa.dev/themes/registry.json` (the operator's
`COLLIE_THEME_REGISTRY_URL` replaces it for a test against a staged site, https or tailnet http
only), fetched on a write device's tap only, never forwarded, refused past 1 MB or 500 entries, each entry kept only when `parseTheme`
passes it, and stored under `<stateDir>/themes` (M59 spec 06; the page itself keeps
`connect-src 'self'`, ADR 0106). A `durable` peer configured with `COLLIE_DURABLE_URL` makes a fifth, to the program's URL the
operator set, with the bearer token from `COLLIE_DURABLE_TOKEN`, and it is declined by setting
nothing ([ADR 0146](./.adr/0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md)). Speech-to-text (`bridge/stt/`, CLI
`cli/stt.ts`) is a registered provider seam, absent until `stt.json` names a provider. Then it may
hold a provider credential at 0600, open an operator-configured outbound path carrying microphone
audio, and on `local-cli` spawn the operator's named command as the bridge user, once per
dictation, argv only and never a shell (ADR 0029, addendum 2026-10-03). The `whistle` provider, the
default `collie stt setup` offers, spawns Collie's own binary instead, `_whistle-transcribe` with a
fixed argv, under the same bounds, and its audio stays on the host. Every one of these costs is
declined by doing nothing, and the local-engine configuration keeps the egress on loopback
([ADR 0029](./.adr/0029-speech-to-text-is-a-provider-seam-collie-owns.md)). **Speech uses no other
vendor's login**: the `codex` provider, which borrowed a ChatGPT token from the operator's `codex`
sign-in, is removed, a setting that still names it resolves to off, and no shipped file names its
endpoint ([ADR 0192](./.adr/0192-speech-uses-no-other-vendors-login.md)). Setup is a CLI act, never a
web form, for the reason pairing is, with one named exception that takes no key and no command:
Whistle may be set up from Settings (ADR 0096), where a write device may switch the host between
Whistle and Off. A provider set up with a key or a command, or named by the environment, is never
changed from the app.

**Two device gates guard writes, independently, and compose by AND.** `COLLIE_DEVICE_HEADER` trusts
a name a proxy injects; **pairing** (`bridge/pairing.ts`, `collie pair` / `collie devices`) requires a
bearer credential the device holds, and is always on, reads included
([ADR 0086](./.adr/0086-reads-need-the-pairing-token.md)). Every `/api/*` route except `/api/health`
and `/api/pair` needs a valid token, and an empty registry answers `403 device not paired`. The
header gate still covers writes only, with one exception: the Files view asks for both as a
`device-read` ([ADR 0150](./.adr/0150-files-and-changes-read-under-a-root-the-bridge-picks.md)). Neither applies to `/crew/v1/*`, which has its own two factors. The reasoning sits in
`bridge/pairing.ts`'s header; don't collapse the two gates into one.

**Collie manages exactly one front door: `tailscale serve`** — the CLI (`cli/serve.ts`) publishes it,
records the mapping in `tailscale-managed-handler`, and only ever tears down a mapping matching that
record.
Every other tunnel (NetBird, ZeroTier, Cloudflare Tunnel) is `COLLIE_SKIP_SERVE=1` + docs/deployment.md
Variant E: the operator owns the ingress, Collie publishes nothing. **Don't add a second managed front
door** — [ADR 0001](./.adr/0001-one-managed-front-door.md).

**The crew link (lead↔peer, `/crew/v1/*`) is specified in [`CREW_PROTOCOL.md`](./CREW_PROTOCOL.md)**
— two factors gate it (pinned mutual TLS + crew secret), and a peer publishes no front door
([ADR 0013](./.adr/0013-a-peer-listens-without-becoming-a-front-door.md)); the one exception is the
**deputy's standby door** — bound, never published, armed by silence and spent by the operator's
pairing credential ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)).

**Touching the crew wire surface forces a protocol decision** — a commit staging one of the
wire-shape files in `bridge/crew/` must also stage `CREW_PROTOCOL.md` (additive-optional, §7.1) or
bump `CREW_PROTOCOL_VERSION` (not expressible that way). `scripts/check-crew-wire.sh` is guard C of
the pre-commit hook; a pure refactor takes the `SKIP_CREW_WIRE_CHECK=1` hatch
(the header of the script holds the reasoning).

**Code reaches a peer over the operator's own SSH, never over the crew link** — `crew add` installs
it and `crew update` levels it, both pushing the lead's own commit as a `git bundle` from a checkout
lead, while a lead with no commit sends Collie's own installer over the same ssh and the member
installs the lead's release tag; the link
carries runtime data and never becomes a distribution channel
([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md), and the update rules
in [ADR 0143](./.adr/0143-how-an-install-updates-and-what-a-release-offers-it.md): a peer may also
level ITSELF to the release its lead is running, fetching that public tag from GitHub over anonymous
HTTPS on its own decision, which adds no code, route or verb to the link; trick
code may cross the link only as inert data, held and never run until a person taps on the machine that
will run it, and a remote command on a member stays refused). How the operator
reached a member is remembered locally in `crew-ops.json`, which is never a wire field and never merged into the trust
store.
