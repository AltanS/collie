# Crew protocol v2 — the lead↔peer contract

The wire contract for **crew federation**: several machines each running a full Collie, one of them
holding the phone-facing front door. Sibling to [`HERDR_API.md`](./HERDR_API.md), which documents the
contract *below* Collie (the Herdr socket); this documents the contract *between* Collies.

**Provenance convention**, mirroring `HERDR_API.md`:

- **Verified** — read first-hand out of this repo at the cited `file:line`. Existing behaviour.
- **Specified** — normative for v1. The protocol **is implemented** on the v1 line (`bridge/crew/`,
  `cli/`), so a requirement below is generally probeable — but only the spots carrying a **Verified**
  marker have been read back against the code. Nothing here records a full document-wide
  verification pass.

Unmarked prose is Specified. Where a rule extends existing behaviour, the existing behaviour is
cited so a reviewer can check the extension is faithful.

---

## 0. Version 2

**1.8.0 renames every name a machine reads on this link. Nothing else changes.** No route was added
or dropped, no body shape moved, no timeout moved, and no rule below was rewritten. 1.7.0 renamed
the word a person reads and kept the machine names ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md), which replaced ADR 0038);
this version finishes the rename ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md), which replaced ADR 0039).

| What | Version 1 | Version 2 |
|---|---|---|
| Path prefix | `/pack/v1/` | `/crew/v1/` |
| Headers | `X-Pack-*`, `x-pack-*` | `X-Crew-*`, `x-crew-*` |
| Version constant | `PACK_PROTOCOL_VERSION = 1` | `CREW_PROTOCOL_VERSION = 2` |
| Error codes and JSON field names | say pack | say crew |
| Signing context strings | `collie-pack-warrant-v1`, `collie-pack-dial-v1` | `collie-crew-warrant-v2`, `collie-crew-dial-v2` |

Three readings keep the body below correct as it stands:

- **The `v1` in the path is a path segment, and it does not move.** The protocol version travels in
  the `protocol` field of `hello` and in `X-Crew-Protocol`, never in the path.
- **Where the body prints the protocol version integer `1`, read `2` on a 1.8.0 build.** §7's window
  is exact in the same way it always was: a version talks only to its own version. The shape of that
  rule is unchanged, and only the integer moved.
- **Where the body says "v1" for the design line**, it means the line this document has described
  since 1.0, not the version integer.

### 0.1 Version 2 is the only version, and 1.8.0 is the floor

**A build speaks version 2 and nothing else.** §7's window is exact: a version talks only to its own
version, so there is no negotiation and nothing in between two machines.

**1.8.0 is the oldest build that speaks version 2.** That is where the number first shipped, and it is
a named constant on the operator's side too: `PROTOCOL_FLOOR_VERSION` in `cli/update-check.ts`, tied to
`CREW_PROTOCOL_VERSION` by a test so the two move together
([ADR 0143](./.adr/0143-how-an-install-updates-and-what-a-release-offers-it.md)).

**A member below the floor lands on §7's exact-match window, and it is told twice.** On the link, its
answers carry no crew protocol header, so the headerless ladder calls it `unreachable` for the first
minute and `incompatible` after that, with a reason that states the version this build speaks. On the
operator's own path, the lead's `collie update --check` walk reds the `version` check, naming both
versions and the remedy, which is to level that machine from its own terminal. The red blocks the crew
update rather than starting a roll that cannot finish (§7.1, ADR 0045).

**The overlap that carried the 1.7.0 roll was removed in 1.9.0.** 1.8.0 answered the old path prefix as
well as `/crew/v1/*`, fell back to it once as a member, read a crew id under either spelling, read two
`COLLIE_PACK_*` budget keys, renamed three state files on its first start and redirected the old census
route. All of it is gone. That was the plan ADR 0039 recorded when the rename shipped, and
`bridge/removal-schedule.test.ts` is now the tombstone that keeps those names out.

**A state directory that never saw 1.8.x is named, never adopted.** The one-time state-file rename went
with the overlap, so a collie that finds 1.7.0's `pack-trust.json` without `crew-trust.json` says so at
start, prints both hand edits, and stays solo. The canonical signed strings did not move, so a warrant
any 1.8.x lead minted still verifies (§18).

The rename table in §0 stays as the history of what moved. Everything below this section describes
version 2 and only version 2.

---

## 1. Vocabulary

| Term | Meaning |
|---|---|
| **collie** | One Collie instance — one server process on one machine. Every crew member runs a full one. |
| **lead** | The one collie that holds the managed front door. The phone talks to the lead and to nothing else. |
| **peer** | A collie with no front door, reached only by the lead over an authenticated crew link. |
| **crew** | The lead plus its enrolled peers. One lead per crew, always. |
| **member** | A collie enrolled in a crew — lead or peer. Identified by a **member id**. |
| **solo** | A crew of one: a lead with zero enrolled peers. Today's Collie, exactly. |
| **deputy** | The one peer the lead has named as eligible to take over. A deputy is a peer in every other respect. **At most one exists in a crew at any instant** (§18). |
| **warrant** | The short, lead-signed object that names the deputy: crew id, generation, deputy member id, deputy certificate fingerprint, issue and refresh times (§18). A *standing permission*, never a command. |

These are the shipped words. Earlier drafts said *alpha* for *lead* and *bridge* for *collie*; both
are dead. The vocabulary decision is
[ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md); the rename rules for operator-visible surfaces are in
[`CONTRIBUTING.md`](./CONTRIBUTING.md).

## 2. Shape of the thing

```
  phone ──HTTPS──▶ lead ── /api/*  (unchanged, today's handlers)
                    │
                    ├── pinned mTLS + crew secret ──▶ peer A  /crew/v1/*
                    └── pinned mTLS + crew secret ──▶ peer B  /crew/v1/*
```

The same shape with the operator's own path drawn in, because it is the one people get wrong — code
never rides the crew link:

```mermaid
graph TD
  phone["phone (PWA)"] -->|"HTTPS /api/*"| lead
  lead["lead collie (managed front door)"] -->|"/crew/v1/* : pinned mTLS + crew secret"| peerA["peer A collie (no front door)"]
  lead -->|"/crew/v1/*"| peerB["peer B collie (no front door)"]
  lead --- leadH["Herdr + agents, lead-local"]
  peerA --- peerAH["Herdr + agents, A-local"]
  peerB --- peerBH["Herdr + agents, B-local"]
  op["operator"] -.->|"ssh"| lead
  op -.->|"ssh"| peerA
  op -.->|"ssh: code rides here, never the crew link"| peerB
```

The lead is the only dialler: a peer never calls the lead except at `join`, `leave` and `promote`
(§8.6), and publishes nothing for the phone to reach ([ADR 0013](./.adr/0013-a-peer-listens-without-becoming-a-front-door.md)).
The dotted edges are `collie crew add` / `collie crew update`, which push a git bundle over the
operator's own ssh ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)); the crew link carries
runtime data and never Collie itself. Since 2026-11-10 (ADR 0144, rule 3) the code of a trick
may cross it **only as inert data**: held, never installed and never run, until a person taps on the
surface of the machine that will run it. A remote command on a member stays refused.

Three rules generate most of this document:

1. **The lead consumes a peer's *Collie* HTTP API.** The lead **never dials a peer's Herdr socket**,
   and no Herdr method name ever crosses a crew link. This is the mux-driver seam — a peer fronting
   something other than Herdr is invisible to this protocol. Argument:
   [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md).
2. **A peer publishes nothing.** No `tailscale serve`, never `tailscale funnel`, no PWA, no browser
   gates. A peer's crew listener is not a front door.
3. **Solo pays zero tax.** With zero peers enrolled, every observable byte is what it is today (§11).

### Why peers run a full Collie

The cheaper design is obvious and will be re-proposed: let the lead dial a *remote Herdr socket* over
a forwarded connection and skip the second Collie entirely. It does not work, for reasons that are
structural rather than aesthetic:

- **The journal is host-local by rule.** `bridge/journal/` reads the agent's own session log off the
  disk it was written to, and every path goes through `containedRealpath()`
  (`bridge/journal/files.ts:39`). A forwarded socket moves the terminal and strands the transcript.
- **Uploads are host-local by necessity.** `uploadPane()` writes into `<stateDir>/uploads` and returns
  the **absolute local path** to be typed at the agent (`bridge/server.ts:1075-1090`). Herdr on *that*
  machine must be able to open it. A file on the lead's disk is useless to an agent on the peer.
- **Audit is host-local by design.** `<stateDir>/audit.log` is the record of what happened on *these*
  terminals (`bridge/audit.ts:64-67`). A forwarded socket writes every peer's history into the lead's
  log and leaves the peer's own operator with nothing.
- **It welds Collie to Herdr.** The wire format would become Herdr method names, and the seam in rule
  1 would not exist.
- **The socket is a bigger gun than the API.** Collie's HTTP API is a narrow, gated, audited
  projection of the Herdr socket. The lead can do to a peer exactly what a phone plugged into that
  peer could do, and no more. A forwarded socket would remove that bound.

### The seven leaks a non-Herdr member must watch for

No member other than Herdr exercises rule 1 yet, so the seam is a promise, not a verified property.
These are the places a future non-Herdr member can leak Herdr's shape across the link:

1. **Session semantics.** A member's session names are opaque labels from the lead's side, not
   Herdr's primary-versus-named sessions or its `session.snapshot` shapes.
2. **Pane identity.** A member's pane id is not assumed re-derivable, session-scoped, numeric or
   stable across a member restart the way Herdr's happen to be.
3. **Status vocabulary.** The wire carries Collie's own `AgentStatus` type, never Herdr's status values.
4. **Journal assumed present.** `/history` may not exist on a member. A harness with no adapter has no
   journal, and across the link an absent journal is a capability answer, not an error.
5. **Keys assumed universal.** The `+`-joined `send_keys` grammar (`ctrl+c`, `shift+tab`) is Herdr's.
   A member may accept a different set, or none.
6. **`reachable` mis-read.** `SessionSummary.reachable` is this collie's link to its own multiplexer.
   It does not mean "the member is up", which is a lead-side fact.
7. **Paths assumed portable.** Upload paths, working directories and transcript locations mean
   something only on the machine that produced them. The lead never resolves a path derived from a
   member's filesystem.

---

## 3. Roles and modes

A collie runs in exactly one mode, decided by its enrollment state, not by a flag the operator
maintains by hand.

| Mode | Front door | Serves the PWA | Browser gates (`checkAccess`) | Crew listener |
|---|---|---|---|---|
| **solo** (lead, 0 peers) | yes | yes | yes | none — nothing is opened |
| **lead** (≥1 peer) | yes | yes | yes | none inbound; dials outbound |
| **peer** | none | **no** | n/a (no browser reaches it) | `/crew/v1/*` only |

In **peer mode the browser-facing surface is disabled**: `serveStatic()` (the SPA fallback,
`bridge/server.ts:386`), the `/auth` reserved placeholder (`:383`, `isReservedAuthPath()` `:1347`) and
the `/api/*` routes are not served to the crew listener. A peer answers `/crew/v1/*` and nothing else.

**There is no second port.** The crew surface is a path prefix on the collie's existing listener, with
its own admission path.

**The bind is `COLLIE_HOST`, and the operator owns it** *(amended 2026-08-08 — see below)*. The crew
listener answers on the one address `COLLIE_HOST` names (`bridge/config.ts` `host`, default
`127.0.0.1`); `Bun.serve` takes a single `hostname`, so there is exactly one bind, not a pair.
`join` does not touch it — reachability is the operator's to own here exactly as it is at §8.2 and
everywhere else in this design. The bind bounds only **which interface the listener answers on**; it
is **pinned mutual TLS + the crew-secret admission that actually gates** every request (§8.1). A
wider bind therefore widens *who can attempt* the gate, never *who passes* it.

Concretely: a peer reachable only over an overlay or a LAN must set `COLLIE_HOST` to that interface
— a loopback-only bind refuses the lead's dial. `COLLIE_HOST=0.0.0.0` (or `::`, or empty) binds all
interfaces; that is not a hole — the two factors still gate — but it is worth stating, so a peer on a
wildcard bind emits a loud one-line startup warning naming the effective bind, and `collie crew
status` shows the resolved bind so an operator can see it rather than infer it. Collie **warns, it
does not refuse to start** (ADR 0013's posture: a startup refusal it cannot justify is paternalism).

> **Amendment (2026-08-08, F3).** Earlier drafts of this section claimed a peer "binds loopback plus
> exactly the address the operator supplied at `join` time — nothing wildcard, no `0.0.0.0`". That
> dual-bind was never implemented and is not expressible (`Bun.serve` takes one `hostname`); the real
> bind is `COLLIE_HOST` alone, and nothing warned on a wildcard. The claim overstated a control — the
> exact failure ADR 0013 names — so it is corrected here to match the code, and the guardrail its
> intent wanted (the wildcard-bind warning + the `crew status` bind line) is now built.

The posture argument (front door vs. crew listener, and what an off-loopback bind costs) is
[ADR 0013](./.adr/0013-a-peer-listens-without-becoming-a-front-door.md), which amends ADR 0001 to
*one managed front door **per crew***; this document takes its conclusion as given.

---

## 4. Addressing — the host dimension

**Verified today:** session selection is one line. The bridge reads `?session=<name>` off the URL
(`bridge/server.ts:172`) and resolves it through the registry — absent or blank selects the primary,
unknown returns `undefined` and the caller 404s (`bridge/sessions.ts:154-157`). In the browser the
same value travels as the short `?s=` (`web/src/lib/session.ts:10,28-31`) and `withSession()` renames
it to `session=` on the wire (`web/src/lib/api.ts:70-77`).

**Specified:** a pane is addressed by the triple **`(host, session, paneId)`**.

- Browser URL: **`?h=<member-id>`**, alongside the existing `?s=<session>`.
- Wire (phone → lead): **`host=<member-id>`**, alongside `session=<name>`, exactly as `?s=`→`session=`.
- **Absent or blank `h` means the lead itself.** This is the whole backward-compatibility story: every
  URL, every bookmark, every link and every cache key that exists today keeps resolving unchanged, and
  a solo instance never emits the parameter (mirroring `sessionSearch()` returning `""` for the
  primary session, `web/src/lib/session.ts:28-31`).
- A **member id** is `[a-z0-9][a-z0-9-]{0,62}`, minted by the lead at enrollment. It is not a
  hostname, not an address, and carries no routing information.
- **A client-supplied host is only ever a registry key.** It selects among members the trust store
  already holds; it never builds a filesystem path and it never becomes an address the lead dials.
  This is the identical rule the session name has carried since multi-session shipped, and for the
  identical reason (`bridge/sessions.ts:17-20`). An unknown host is a **404**, matching
  `unknownSession()` (`bridge/server.ts:174-175`).
- `?h=` composes with `?s=`: the session named is a session **on that host**. A crew link never
  forwards its own `host=` — a peer has no peers.

The `(host, session, paneId)` triple is also the cache-key shape. Today's pane ETag cache is keyed by
the NUL-joined `(session, paneId)` pair precisely because pane ids collide across servers
(`web/src/lib/api.ts:201-203`); a second Collie is another such server, so the key widens by one
component and the reasoning is unchanged.

---

## 5. The peer surface — `/crew/v1/*`

A peer's crew routes are a **1:1 re-exposure of the routes the phone already calls**, dispatched into
the same handlers. There is no second handler set, no second semantic, and no Herdr vocabulary.

| Method | Path | Backs onto (Verified) | Lead treatment |
|---|---|---|---|
| `GET` | `/crew/v1/snapshot` | `GET /api/snapshot` (`bridge/server.ts:177`) | **merged** — the only merged route |
| `GET` | `/crew/v1/pane/:id` | `GET /api/pane/:id` (`:276`) | proxied byte-for-byte |
| `GET` | `/crew/v1/pane/:id/history` | `GET …/history` (`:277`) | proxied byte-for-byte |
| `GET` | `/crew/v1/pane/:id/chat` | `GET …/chat` | proxied byte-for-byte — additive-optional (§7.1), added 2026-09-30 (M41/08). The live half of `history`: the same session log on the member that owns the pane, asked "anything after this?" rather than "show me this". The query (`after`, `before`, `limit`) rides through untouched, and `if-none-match` is already forwarded (§6), so the peer answers its own 304 and the lead re-emits it. A `no-session` answer may carry `detail: "shared-folder"` (additive-optional, added 2026-10-19, #508): the member found another pane of the same harness in the pane's folder and would not guess which log is this pane's. The lead passes it through untouched (an `available: false` answer is not masked), and a phone or member that predates it reads the plain `no-session`. A read, so it is attempted against a stale member rather than refused (§10.3). A lead that predates it never calls it, and a peer that predates it answers **404** to a lead that does — which the phone must read as "update this member", never as an empty session |
| `GET` | `/crew/v1/pane/:id/changes` | `GET …/changes` | proxied byte-for-byte — additive-optional (§7.1). Read-only git over the folder of the pane's WORKSPACE on the machine that owns it (ADR 0065); the query (`depth`, `nested`, `repo`, `path`, and `view=commit` for the repo's last commit) rides through untouched. A lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does |
| `GET` | `/crew/v1/workspace/:id/changes` | `GET …/workspace/:id/changes` | proxied byte-for-byte — additive-optional (§7.1). The same list asked by workspace rather than by pane (ADR 0065), with the same query. A lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does |
| `GET` | `/crew/v1/pane/:id/files` | `GET …/files` | proxied byte-for-byte — additive-optional (§7.1), added 2026-10-05 (M45/03). One folder (`?dir=`) or one text file (`?path=`) under the same root the pane's Changes list reads, off **the member's own disk** (ADR 0083); the query rides through untouched. A READ for forwarding (attempted against a stale member, read budget, audited on neither side), but the member answers it only for a device its **own** device policy authorises, exactly as for a write (§12): `crewGate` takes its write branch for it. A lead that predates it never calls it, and a peer that predates it answers **404** to a lead that does, which the phone must read as "update this member", never as a missing file. A refused path is the member's own `404 { "error": "unknown-path" }`, told apart by its body. A listing row may carry `ignored: true` (additive-optional, added 2026-10-05): git says the entry is ignored in the repository that holds the folder, asked once per listing by the member over its own disk. A member that predates it, one with no repository there, and one whose git did not answer in time all send no field, and the phone then hides nothing for it. The phone hides flagged rows by default; it is a view filter, and an ignored file still reads |
| `GET` | `/crew/v1/workspace/:id/files` | `GET …/workspace/:id/files` | proxied byte-for-byte — additive-optional (§7.1), added 2026-10-05 (M45/03). The same Files view asked by workspace, with the same query, gate and 404 reading as the pane row above |
| `GET` | `/crew/v1/pane/:id/files/image` | `GET …/files/image` | proxied byte-for-byte — additive-optional (§7.1), added 2026-10-07 (ADR 0090). One picture (`?path=`) under the same root as the pane's Files read, as its own bytes, off **the member's own disk**; the member reads the type off the bytes (PNG, JPEG, GIF, WebP, AVIF) and answers `413` past 16 MiB and `415` for anything else. The same gate as the Files read (§12, `crewGate`'s write branch), a READ for forwarding, audited on neither side. The lead does not relay the member's cache or security headers: it sets `no-store`, `default-src 'none'; sandbox` and `inline` itself on whatever comes back. It does relay the plain-data `X-Collie-File-Size` and `X-Collie-File-Mtime` the member sends, the picture's version, so the phone can hold the picture in memory; a member that sends neither gets neither. A peer that predates it answers **404**, which the phone reads as "no picture" and shows the file's size instead |
| `GET` | `/crew/v1/workspace/:id/files/image` | `GET …/workspace/:id/files/image` | proxied byte-for-byte — additive-optional (§7.1), added 2026-10-07 (ADR 0090). The same picture asked by workspace, with the same query, gate, statuses and headers as the pane row above |
| `POST` | `/crew/v1/pane/:id/reply` | `POST …/reply` (`:279`) | forwarded. Two refusals of a text submit (`submit` true or absent, non-empty `text`), added 2026-10-16 (M56 compat), both a 200 with `ok: false`, `textDelivered: false` and `code: "reply.send_failed"`, and both before any read or key. The lead refuses it, without a peer call, when the member's last `hello` carried no `surfaceVersion` (§5), because that older build types blind and answers a bare `ok`. Since 2026-10-17 the lead's refusal also carries `send`, a Send Protocol answer the phone reads (`receipt.outcome: "refused"`, the phone's `requestId` when the body named one, `offers: ["keys"]` and a `detail` sentence), and the lead writes its own audit line for it (`action: "reply"`, `forwarded: "old_member"`). A member refuses it when the body names no `id`, because only a phone that predates the Send Protocol omits it and it never sends the `rowsHash` the second tap needs. Keys and `submit: false` text are untouched |
| `POST` | `/crew/v1/pane/:id/keys` | `POST …/keys` (`:280`) | forwarded |
| `POST` | `/crew/v1/pane/:id/upload` | `POST …/upload` (`:281`) | forwarded (§13) |
| `POST` | `/crew/v1/pane/:id/close` | `POST …/close` (`:282`) | forwarded |
| `POST` | `/crew/v1/pane/:id/rename` | `POST …/rename` (`:283`) | forwarded |
| `POST` | `/crew/v1/pane/:id/focus` | `POST …/focus` | forwarded — additive-optional (§7.1). Shows the pane on **the peer machine's** terminal; a lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does |
| `POST` | `/crew/v1/pane/:id/seen` | `POST …/seen` | forwarded — additive-optional (§7.1). Sets or clears **the peer machine's** shared seen mark (`{ seen: boolean }`, ADR 0003) in its own `activity.json` without moving `activeAt`; a WRITE refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12), audited `pane.seen` on both sides. A peer that predates it answers 404 and announces no `paneSeen` in its `hello`, so a client hides the row from `/api/config?host=` instead of from a failed tap; the answer is `{ ok, seen, changed }` and a refusal has the codes `seen.*` |
| `POST` | `/crew/v1/pane/:id/parent` | `POST …/parent` | forwarded, additive-optional (§7.1), added 2026-12-03 (ADR 0205). A person puts a pane of **the peer machine** under another pane of the same session and space, or makes it a root (`{ requestId, parent: <pane id> \| null }`), kept in that member's own `pane-parents.json` and never in its multiplexer, and answers a receipt `{ requestId, outcome, stored, relation? }`. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12), audited `pane.parent` on both sides. The receipt lives on the member, once per request id for ten minutes. The member's own status and `{ ok: false, code, error }` (`relation.*`) pass back unchanged. A member whose `hello` says `paneRelation` below `2` is refused by the lead before any dial with `409 relation.member_too_old`. |
| `POST` | `/crew/v1/pane/:id/answer` | `POST …/answer` | forwarded, additive-optional (§7.1), added 2026-10-12 (ADR 0100). A person's tap answers one open ask of a pane that carries asks as data, by `requestId`, `askId` and `revision`. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12). The answer receipt lives on **the member that owns the pane**, so a retry with the same request id replays there; the lead keeps no copy. A lead that predates it never calls it, and a peer that predates it answers 404, which the phone reads as "this answer did not land", never as taken |
| `POST` | `/crew/v1/pane/:id/send\|abort` | `POST …/send`, `POST …/abort` | forwarded, additive-optional (§7.1), added 2026-10-12 (ADR 0101). A send or a stop on a pane that takes guarded controls, by `requestId` and exactly one of `turnId` and `askId`: the turn the phone last showed, or an open ask. A stale name is refused with 409 and the current `turnId` and `askIds`, before anything reaches the durable agent. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12). The control receipt lives on **the member that owns the pane**, so a retry with the same request id replays there; the lead keeps no copy. A lead that predates them never calls them, and a peer that predates them answers 404, which the phone reads as stale, never as done |
| `POST` | `/crew/v1/pane/:id/clear` | `POST …/clear` | forwarded, additive-optional (§7.1), added 2026-10-24 (ADR 0116, the Clear paragraph). A Clear of the harness's input box on a pane with a screen, by `requestId` alone; the member that owns the pane reads the Surface, presses the profile's clear key as a person's tap, reads back, and answers `{ requestId, outcome: "cleared" \| "refused", reason? }`. A WRITE, dialled once on the forwarded-write budget: a timeout is `write_outcome_unknown`, never a second dial. The receipt lives on **the member that owns the pane**, so a retry with the same request id replays there. A lead that predates it never calls it, and a peer that predates it answers a bare 404, which the phone reads as `unsupported_build`, never as cleared |
| `POST` | `/crew/v1/pane/:id/dequeue` | `POST …/dequeue` | forwarded, additive-optional (§7.1), added 2026-11-22 (ADR 0122, the 2026-11-22 addendum). Edit on the chat's waiting card: a take-back of the agent's whole queue into the phone's composer, by `requestId`, plus `replay: true` when the phone asks by itself for an answer it lost (the member then answers a receipt it holds and starts nothing for an id it does not know: `unknown`, no key). The member that owns the pane reads the Surface and its own journal, presses the harness's dequeue key once as a person's tap inside its pane lock, proves the result from its journal, and answers `{ requestId, outcome: "taken" \| "in_box" \| "too_late" \| "unknown" \| "refused", reason?, texts?, leftover? }`; `texts` rides a `taken` answer only, `leftover` a `taken` or `too_late` whose clear left a rest in the agent's box, the person's own words, never logged on either side. A WRITE, dialled once on the forwarded-write budget: a timeout is `write_outcome_unknown`, never a second dial, because a second key on an idle box recalls the agent's last prompt. The receipt lives on **the member that owns the pane**, so a retry with the same request id replays there. The member's chat answer carries `dequeueQueued` only where it declares the key; a lead or phone that predates it shows no Edit, and a peer that predates it answers a bare 404, which the phone reads as `unsupported_build`. The chat answer's returned receipt cards (`queuedSends`) gain `whole: true` where the text is the member's own text, whole and unmasked; Edit on such a card shows only with it |
| `POST` | `/crew/v1/pane/:id/action` | `POST …/action` | forwarded, additive-optional (§7.1), added 2026-10-13 (M53 spec 07). A tap on one of the buttons a durable agent lists for a pane, by `requestId` and `actionId`, with the `turnId` the phone saw when it names one: a turn that moved is refused with 409 and the current `turnId` and `askIds`, before anything reaches the durable agent. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12). The control receipt lives on **the member that owns the pane**, so a retry with the same request id replays there; the lead keeps no copy. A lead that predates it never calls it, and a peer that predates it answers 404, which the phone reads as a refusal, never as done |
| `GET` | `/crew/v1/pane/:id/pins` | `GET …/pins` | forwarded, additive-optional (§7.1), added 2026-11-06 (M90). The pins of the session the pane runs, `{ pins }` newest first, each `{ id, itemId, kind, excerpt, textLength, anchor, tool?, ts?, pinnedAt }`: `excerpt` is the first 400 characters of a copy of a block's text the member made from its own journal, `anchor` the first 80, and the whole text is one request away, `GET …/pins?pin=<id>`, which answers `{ pin }` with its `text` or `404` `pin.not_found`. The copies live in the member's own `<stateDir>/pins/`, so the member that owns the pane is the only place they live. A READ for forwarding (attempted against a stale member, read budget, audited on neither side). The lead masks every `text`, `excerpt`, `anchor` and tool `input` again when its own `COLLIE_REDACT` is on (§9.1) and refuses a body that is not that shape, as for every text answer. Every refusal is JSON `{ error, code, message }` with `error` and `code` the same `pin.*` word (`pin.no_session` for a pane with no journal session, `pin.not_found`, `pin.item_not_found`, `pin.not_pinnable`, `pin.not_settled`, `pin.cap`), so the phone tells it from the plain 404 of a peer that predates the route, which it reads as "update this member", never as no pins |
| `POST` | `/crew/v1/pane/:id/pins` | `POST …/pins` | forwarded, additive-optional (§7.1), added 2026-11-06 (M90). `{ itemId }`, the id of a Chat block: the member finds the block in the pane's journal and keeps its own copy, answers `201 { pin }` (`200` with the pin it has when the block was already pinned: one pin per item id, never a duplicate or a refusal), or `404` `pin.item_not_found`, `409` `pin.not_pinnable` (an image, a compaction marker), `409` `pin.not_settled` (the block belongs to a turn the program is still writing: pin it when it settles), `409` `pin.cap` (100 pins a session), `409` `pin.no_session`. A WRITE on the write budget: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12). The lead records `pins` and the member `pin.add`, with no text in either line. A peer that predates it answers 404, which the phone reads as a pin that did not land |
| `DELETE` | `/crew/v1/pane/:id/pins?pin=<id>` | `DELETE …/pins?pin=<id>` | forwarded, additive-optional (§7.1), added 2026-11-06 (M90). Drops one pin from that member's file and answers `204`, also when the pin was already gone. A WRITE, gated and refused as the POST is; the member records `pin.remove`, the lead `pins`. A peer that predates it answers 404 |
| `DELETE` | `/crew/v1/pane/:id/held?request=<id>` | `DELETE …/held?request=<id>` | forwarded, additive-optional (§7.1), added 2026-11-07 (issue 740). The Cancel or Dismiss on a queued row of a pane on that member, whose hold queue keeps the row: the same answer as the member's own `DELETE /api/send/<id>?pane=<id>`. A held request ends `cancelled` and an ended row is dismissed, both `200` `{ result }`; a request going out now is `409` `{ result: "refused", reason, receipt? }`; a row the pane does not hold is `404`. A WRITE, gated and refused as the pins `DELETE` is; the member records `send-cancel` and the lead records `send-cancel` for the forward, neither with text. Only a `DELETE` ends a row: any other method at `…/held` is answered `405` and audited on neither side. A peer that predates it answers 404, which the phone reads as a row already gone |
| `POST` | `/crew/v1/pane/:id/arrived` | `POST …/arrived` | forwarded, additive-optional (§7.1), added 2026-11-16 (M102 spec 01). The person's "It arrived" on a send of a pane on that member whose receipt ended `unknown`, with the body `{ requestId }`: the member's store keeps the receipt and writes `word: "arrived"` beside its outcome, which stays `unknown`. `200` `{ word: "arrived" }`; an id the pane does not hold, or one of another pane, is `404`; a receipt that did not end `unknown`, or is already marked, is `409`. A WRITE, gated and refused as the pins `POST` is; the member records `send-arrived` and the lead records `send-arrived` for the forward, neither with text. A peer that predates it answers 404. The commit's `override: true` rides the `…/reply` body beside `rowsHash` (additive-optional): the member keeps it only on a request that names the phone's own request id, and a member that predates it ignores it |
| `POST` | `/crew/v1/pane/:id/clipboard` | `POST …/clipboard` | forwarded, additive-optional (§7.1), added 2026-12-04 (ADR 0206). The text of a copy a program in a pane of **the peer machine** made (OSC 52), by the copy's id from the pane's `clipboard` mark: `{ id }` answers `200 { text, lines, masked? }` (`lines` the number of lines of `text`, `masked: true` only when the secret mask changed it; the two fields added 2026-12-04, the counsel round of ADR 0206), an id that is not the pane's newest live copy `404 { error: "clipboard.gone" }`, a body with no id `400`. The member holds the copy in memory for ten minutes and cleans it as its screen text. A WRITE-gated read: refused by the member's own device gate like every pane write (§12), and the lead masks the `text` again as it masks a forwarded screen (§9.1), counts `lines` again over the text it sends, and keeps `masked: true` when the member set it. A member's `{ text }` alone, the shape of a build before the counting, reads the same way. A body with any other key, a `lines` that is no number or a `masked` that is not `true` is refused. The member audits `pane.clipboard` with the copy's id and size, never its text. A peer that predates it answers 404, which the phone reads as "gone" |
| `POST` | `/crew/v1/pane/:id/walky` | none: the lead's own call, beside `GET /api/pane/:id/walky` (`WALKY_PANE_ROUTE`) | forwarded, additive-optional (§7.1), added 2026-10-17 (M62). A walky talky message the LEAD routes to the member that owns the pane, `:id` the pane id or `all` for every agent pane there, with the lead's attestation in the body (§21). A WRITE on the write budget, refused before it is attempted when the member is not taking writes (§10.3). Never a phone's: the browser path answers only the GET on this path, and the member answers the POST only from its lead, through walky's own handler and never through the reply handler. It is not behind the member's device gate, because no phone stands behind it and the attestation is what admits it. Audited `walky.deliver` on both sides (§12). A peer that predates it answers 404, which the lead writes as `refused: older member` in the receipt |
| `POST` | `/crew/v1/tab` | `POST /api/tab` (`:218`) | forwarded |
| `POST` | `/crew/v1/tab/:id/rename\|close` | `TAB_ACTION_ROUTE` (`:102`, matched `:234`) | forwarded |
| `POST` | `/crew/v1/order` | `POST /api/order` | forwarded, additive-optional (§7.1), added 2026-12-02 (ADR 0202). Moves a group, a space, a tab or a pane of **the peer machine** in front of another row of the same list (`{ requestId, level, id, before }`), in its multiplexer where it can and in its own `order.json` elsewhere, and answers a receipt `{ requestId, outcome, via, order }`. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12), audited `order.move` on both sides. The receipt lives on the member, once per request id for ten minutes. A member that does not announce `order` in its `hello` is refused by the lead before any dial with `409 order.member_too_old`. |
| `POST` | `/crew/v1/space/:id/rename` | `POST /api/space/:id/rename` (`SPACE_ACTION_ROUTE`) | forwarded, additive-optional (§7.1), added 2026-10-13 (M53 spec 05). Renames a space on a durable agent that declares `renameSpace`; a member that predates it answers 404. |
| `GET` | `/crew/v1/durable/conversations` | `GET /api/durable/conversations` (`DURABLE_CONVERSATIONS_ROUTE`) | proxied byte-for-byte, additive-optional (§7.1), added 2026-10-13 (M53 spec 11). The conversation list of the durable agent **the member runs**, open and closed, with the phone's `after` and `limit` riding through. A READ: attempted against a stale member, read budget, audited on neither side. A member whose adapter has no durable agent history answers `{ available: false, reason: "unsupported" }`, and a peer that predates it answers 404, which the phone shows as a list it could not load |
| `GET` | `/crew/v1/durable/conversation/:id/items` | `GET /api/durable/conversation/:id/items` (`DURABLE_CONVERSATION_ROUTE`) | proxied, additive-optional (§7.1), added 2026-10-13 (M53 spec 11). One conversation's items, read from the member's durable agent and never from its log, as History `entries`. A READ like the row above, and the lead masks it again as a History answer (§9.1) |
| `POST` | `/crew/v1/durable/conversation/:id/reopen` | `POST /api/durable/conversation/:id/reopen` (`DURABLE_CONVERSATION_ROUTE`) | forwarded, additive-optional (§7.1), added 2026-10-13 (M53 spec 11). Asks the member's durable agent to show a closed conversation again. A WRITE: refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12); audited as `durable.reopen` on both sides. A peer that predates it answers 404, which the phone reads as a refusal |
| `POST` | `/crew/v1/workspace` | `POST /api/workspace` (`:225`) | forwarded |
| `GET` | `/crew/v1/worktree/plan` | `GET /api/worktree/plan` | forwarded, additive-optional (§7.1), added 2026-11-02 (ADR 0126 point 6). What a branch from a folder would be, answered by **the member's own** git and its own remembered choices; `cwd`, `branch` and `parent` ride through untouched. A READ: attempted against a stale member, read budget, audited on neither side. A peer that predates it answers 404 |
| `POST` | `/crew/v1/worktree` | `POST /api/worktree` | forwarded, additive-optional (§7.1), added 2026-11-02 (ADR 0126 point 6). A new branch in a new folder on **the member**, made with its git and opened as a space by its multiplexer, with the launch fields of `workspace`. The body, `requestId` included, rides through unchanged, and since ADR 0127 it may carry the lead's `row` exactly as `launch` does (same rule, same `X-Collie-Lead-Row: 1` header the lead adds when it set `row`, same `launch.row_not_from_lead` refusal without it), so a retry with the same id lands on the member's own receipt and is still one create. A WRITE on its own budget (85 s, `WORKTREE_WRITE_BUDGET_MS`), dialled once: a timeout is `write_outcome_unknown`. Refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12); audited `worktree.create` on both sides. A member that cannot open a space or has no git answers with its own refusal, which passes through unchanged. A peer that predates it answers 404 |
| `GET` | `/crew/v1/worktree/folder` | `GET /api/worktree/folder` | forwarded, additive-optional (§7.1), added 2026-11-13 (ADR 0093 note). The member's own "Worktree folder" setting: the stored string, its real path or the rule it breaks, and the folder the default falls back to. One value per machine, so the lead never answers for a member. A READ: attempted against a stale member, read budget, audited on neither side. A peer that predates it answers 404 |
| `POST` | `/crew/v1/worktree/folder/set` | `POST /api/worktree/folder/set` | forwarded, additive-optional (§7.1), added 2026-11-13 (ADR 0093 note). Saves or clears (`{ "dir": string \| null }`) the member's setting after the member runs the folder rule on it. A WRITE: audited on both sides as `worktree.folder` with the act and never the path. A peer that predates it answers 404 |
| `POST` | `/crew/v1/launch` | `POST /api/launch` | forwarded — additive-optional (§7.1). Runs an allowlisted `launchers.toml` row **on the peer**, from that peer's own rows; a lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does. Since ADR 0127 (M82) the body may also carry `row` (`command`, `label`, `cwd?`, `harness?`, `noPrompts`), additive-optional (§7.1): the lead sets it when the `command` is one of the lead's own merged rows, and the peer runs that row when its own list has no match (its own match wins and `row` is then ignored). A peer admits `row` only when BOTH hold: the call came over this link from its lead, AND it carries the request header `X-Collie-Lead-Row: 1` (§6, additive-optional, added 2026-11-03, M82 spec 07). The lead adds that header itself, after the forwarded-header allowlist and beside `X-Crew-Device`, and only on a forward where it set `row`; a phone's own header of that name is never forwarded. A body `row` without the header is refused, `launch.row_not_from_lead` (400), whoever calls: a phone-direct body, and the body a lead before 0127 forwards unchanged with the phone's own `row` in it. A peer that predates 0127 ignores `row` and answers `launch.not_allowlisted`, which the lead passes on. Since 1.19.0 (ADR 0091) the body may instead name `harness` (an id from that peer's own `harnesses` list) or `shell: true`, plus `cwd` and `requestId`, all optional and additive: the receipt lives on the peer that made the pane. Since 1.19.0 (ADR 0095) the body may instead name `run`, a one-off line the peer checks against its own `[phone] run` switch and character rule and types into a fresh shell; the answer may carry `noPrompts`, and a run that worked joins that peer's own `commands-recent.json`. A peer that predates them answers 400 to a body without `command`, which the phone never sends to it, because that peer's launchers answer carries no `harnesses` |  Since 2026-12-01 (M110) the body may carry `place` instead of the phone's `paneId` (a body with both is `400 launch.bad_place`), additive-optional with the `hello` field `launchPlace` (§5). The lead reads `place` with the member's own parser before any call and refuses, in this order, with the statuses of the member's own table (`LAUNCH_STATUS`): a `place` it cannot read, `400 launch.bad_place` (`detail.problem`); a body with `place` and no `requestId`, `400 launch.bad_place` with `problem: "no_request_id"`; a member whose current link has not answered a `hello` yet, the lead's `503 host_unreachable`; a member whose last `hello` carried no `launchPlace` of at least the version the body needs, `409 launch.member_too_old` with the flat `detail: { needs, has }` (two integers) and no machine name; a `pane` placement on a member whose last `mux` block does not hold `splitPane` as `true` (read fail closed, so a block from a build that predates the capability refuses it; with no `session` parameter the block read is the member's primary), `409 launch.place_unsupported` with `detail: { reason: "no_capability", capability: "splitPane" }`. The anchor is the member's to check. Each refusal writes the lead's own audit line (`action: "launch"`, `forwarded: "old_member"` or `"refused"`), and the same gate holds on the client path below. A body with no `place` is forwarded exactly as before. The member checks again on arrival, and its own refusals pass back unchanged |
| `GET` | `/crew/v1/launchers` | `GET /api/launchers` | forwarded — additive-optional (§7.1), same pairing as above. This is a READ crossing the link rather than a second copy of `config`'s `launchers` field, which is why that field was retired from `/api/config` in the same change. Since ADR 0127 (M82) the lead merges its own rows into the `items` it answers for a member (each marked `from: "lead"`; `launchers` stays the member's own rows, `adding` becomes the lead's), and evaluates each lead row where it would run (`not_found`, and `no_folder` for a pinned `cwd` the member lacks); the member's own row wins on the same `command`. Since 1.19.0 (ADR 0091) the answer may carry `harnesses: [{ id, label, found }]`, the agents that peer starts and whether each binary is on its login PATH; additive-optional, and its absence is how the phone tells an older peer apart. Since 1.19.0 (ADR 0094) it may also carry `adding` (that peer's `[phone]` switches, its `launchers.toml` path, its recipe table and the added rows it holds back), and each row may carry `source`, `id`, `kind`, `harness`, `noPrompts`, `addedBy`, `addedAt` and `addedAs`, all additive-optional. Since 1.19.0 (ADR 0095) it may also carry `recentRuns` (that peer's one-off command history) and `adding.run` (its `[phone] run` switch), additive-optional. Since ADR 0127 the lead may add `cwd=<path>`, once per pinned `cwd` of its own rows (at most 50, a folder under the lead's home written `~/...`), and the answer then carries `folders: { <path as asked>: boolean }`, whether each is a folder on that peer with `~` read as its home; answered to a crew caller only. Additive-optional: a lead that predates it sends no `cwd`, and a peer that predates it answers no `folders`, which the lead reads as no folder check. A forwarded query keeps a repeated key as every value, in order |
| `POST` | `/crew/v1/launchers/added` | none: answered on the lead | Not forwarded since ADR 0127 (M82, 2026-11-03), whatever `?host=` says: the lead answers a phone's add from its own store, so the row lands in the lead's own `launchers-added.json` and joins the crew's rows. Before 0127 (since 1.19.0, ADR 0094) it was a forwarded WRITE on that member's own store. A member keeps the rows it already holds and lists them as its own. A member now answers 404 to a lead of an older build that still forwards it, |
| `POST` | `/crew/v1/launchers/added/remove` | none: answered on the lead | Not forwarded since ADR 0127 (M82): removes one added row from the lead's store. A row a member's own store already holds is removed on that member itself, not through the lead. A member answers 404 to a lead of an older build that still forwards it |
| `POST` | `/crew/v1/launchers/added/rename` | none: answered on the lead | Not forwarded since ADR 0127 (M82): renames one added row on the lead. A row a member's own store already holds is renamed on that member itself, not through the lead. A member answers 404 to a lead of an older build that still forwards it |
| `POST` | `/crew/v1/launchers/added/forget-device` | none: the lead's own call | additive-optional (§7.1), since 1.19.0 (ADR 0094). `{ device }`: the lead revoked that device, so the member drops the rows it added THROUGH THE LINK, and audits each. The lead sends it best-effort to each reachable member when a label leaves its registry; the lead's browser path refuses the path, so no phone can send it. Unchanged by ADR 0127. Admitted by the link's two factors alone, because the revoked device is by definition one the member's device policy may no longer name. A peer that predates it answers 404, and its rows stay until removed from the phone |
| `POST` | `/crew/v1/launch/check` | `POST /api/launch/check` | forwarded, additive-optional (§7.1), since 1.19.0 (ADR 0095, amendment). A READ, attempted even against a member that is not taking writes (§10.3): `{ run }` answers `{ ok: true, noPrompts, problem? }` from that member's own character rule and no-prompts scan. Runs nothing, stores nothing, writes no audit line; a peer that predates it answers 404 |
| `POST` | `/crew/v1/launch/recent/remove` | `POST /api/launch/recent/remove` | forwarded, additive-optional (§7.1), since 1.19.0 (ADR 0095). A WRITE on that member's own `commands-recent.json`: `{ line }` removes one line from its one-off command history. Refused before it is attempted when the member is not taking writes (§10.3). Nothing is copied between machines; a peer that predates it answers 404 |
| `POST` | `/crew/v1/launch/recent/clear` | `POST /api/launch/recent/clear` | forwarded, additive-optional (§7.1), since 1.19.0 (ADR 0095). Clears that member's one-off command history, as above |
| `GET` | `/crew/v1/sent` | `GET /api/sent` | forwarded, additive-optional (§7.1), since 1.23.0 (ADR 0107). A READ, attempted even against a member that is not taking writes (§10.3): that member's own Sent record, `{ entries, more, off, machines }`, off its own `sent.jsonl`. The lead masks every `line` again before the phone reads it (§9.1). A lead answering `scope=all` asks each member this read with `scope=here`, 2 s each, and keeps no copy; a peer that predates it answers 404, which the lead reports as `old_version` |
| `POST` | `/crew/v1/sent/remove` | `POST /api/sent/remove` | forwarded, additive-optional (§7.1), since 1.23.0 (ADR 0107). A WRITE on that member's own `sent.jsonl`: `{ id, requestId }` removes every record of one line, and a missing id answers ok. Refused before it is attempted when the member is not taking writes (§10.3). Audited as `sent.remove` on both sides, with no text; a peer that predates it answers 404 |
| `POST` | `/crew/v1/sent/clear` | `POST /api/sent/clear` | forwarded, additive-optional (§7.1), since 1.23.0 (ADR 0107). Empties that member's `sent.jsonl`, as above, audited as `sent.clear` |
| `GET` | `/crew/v1/folders` | `GET /api/folders` | forwarded — additive-optional (§7.1), added 2026-09-27 (M40/02, #289). That member's own new-space folder list, `{ recent, favourites, home }` off its own `folders.json`: a folder exists on one machine, so the list is read where the folder is and the lead keeps no copy. A lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does, which the phone reads as "no list" and never as an error |
| `POST` | `/crew/v1/folders/star` | `POST /api/folders/star` | forwarded — additive-optional (§7.1), same pairing as above. A WRITE on that member's own `folders.json`, `{ folder, starred }`, refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12). Not audited on either side: it is a preference, like `notifications/prefs`, and touches no terminal |
| `POST` | `/crew/v1/walky/off` | `POST /api/walky/off` | forwarded — additive-optional (§7.1), added 2026-11-06 (M89). The phone's walky talky switch for one session, `{ pane, off }`: the flag lives on the member that owns the pane, which alone enforces it (§21), so the set lands there, `by: "operator"`. A WRITE, refused before it is attempted when the member is not taking writes (§10.3) and by the member's own device gate (§12); an idempotent set, so it carries no request id. Audited on both sides as `walky.off`. A peer that predates it answers 404, which the phone shows as a failed switch |
| `POST` | `/crew/v1/ask/:id` | `POST /api/ask/:id` (`ASK_ROUTE`) | forwarded, additive-optional (§7.1), added 2026-11-09 (M56 spec 12). A tap on the hook hold card of a member's pane: one Answer to an ask the member's own ask book minted, `{ pane, hash, optionId, origin: "person_tap", via? }`, the pane in the body. The member answers it through its own `/api/ask/:id`, with its own device gate (§12), its own hash check and its own receipt, and audits `ask`; the lead audits `ask` for the forward with the pane read from the body. A WRITE: refused before it is attempted when the member is not taking writes (§10.3), dialled once on the pane write budget, never retried. The member's answer reaches the phone unchanged. A forward whose outcome the lead cannot know (sent, no reply) is answered by the lead in the ask route's own shape, a `200` `{ receipt: { askId, outcome: "unknown", reason: "no_evidence" } }`, never `write_outcome_unknown`. A lead that predates it answers the phone `400` without a call, and a peer that predates it answers 404, which the phone shows as a refusal. *(Amended 2026-11-17, M102 spec 14: the same route also carries a tap on a **screen** card of a member's terminal pane, an Answer to a keys ask the member's ask book minted, when that member marks the pane `askRoute: true` in its snapshot (additive-optional, absent-means-closed). The route, the gate, the budget and the member's checks are unchanged: the member answers it exactly as its own phone's tap, through its ask book's id, hash and screen check, its key gate and its own `ask` audit line. No route is added. A member that predates the mark sends none, and the phone keeps the guarded `…/keys` route for its cards and says that the machine runs an older Collie.)* |
| any | `/crew/v1/client/<route>` | the same `/api/<route>` as `/crew/v1/<route>` (every row above) | forwarded, additive-optional (§7.1), added 2026-11-26 (M109 spec 04b, the client path). A WRITE of a client token whose `?host=` names this member, after the LEAD's rights table allowed it (ADR 0184): the same route, method, query and body as the plain row, with `X-Collie-Lead-Client` (§6) naming the client. The member runs the route on its lead's word: its own device gate (§12) is not asked, every other check of the route is (ids, hashes, the launcher allowlist). It is taken only from the member's own lead: any other admitted caller is `403` (admission admits no other caller there anyway). Without a label that reads, it is `400` before any route runs. Not kind-specific: every client the lead lets write takes it. A lead sends it only to a member whose last `hello` carried `clientForward`, and answers the client `409 owner.member_too_old` without a call otherwise. A peer that predates it answers `404 not found` from its router and acts on nothing. A client token's READ stays on the plain row |
| `POST` | `/crew/v1/client/pane/:id/message` | none on the plain path; on the client path only | forwarded, additive-optional (§7.1), added 2026-11-27 (M109 spec 04, client path version 2). A program's message to one agent session of this member, from a client token at level `send` on the lead (§21, "A program's message"). Body `{ id, session, text, subject? }`, or `{ off: true }` for the take-back. Only on the client path, so only from this member's own lead, and only with a label that has no `kind`: the plain path, an owner's label or any other caller is `403`. The lead sends it only to a member whose last `hello` carried `clientForward` 2 or more, and answers the client `409 send.member_too_old` without a call otherwise. A member that predates it answers `404`; the lead does not send it there |
| `GET` | `/crew/v1/folders/browse` | `GET /api/folders/browse` | proxied byte-for-byte — additive-optional (§7.1), added 2026-10-19 (#467). The New page's folder browser: the sub-folders of one folder under **the member's own home**, by name, with a `git` bit, off its own disk (`bridge/folder-browse.ts`, ADR 0083's bound with home as the root); `?path=` rides through untouched and the member resolves it by its own New page rule. A READ for forwarding (attempted against a stale member, read budget, audited on neither side, never masked: names only), answered only for a device the member's **own** device policy authorises, as the Files read is (§12, `crewGate`'s write branch). A refusal is the Files view's `404 { "error": "unknown-path" }`; a peer that predates it answers a plain 404, which the phone reads as "update this member" |
| `GET` | `/crew/v1/folders/complete` | `GET /api/folders/complete` | proxied byte-for-byte — additive-optional (§7.1), added 2026-11-25. The New page's Folder field completion while a person types: the text before the field's last `/` names one folder under **the member's own home**, and the answer is the NAMES of its sub-folders that start with the text after it, then those that contain it, at most 30, no `git` bit (`bridge/folder-browse.ts` `completeFolders`, the browser's bound and deny list, no walk up). `?path=` rides through untouched. A READ for forwarding exactly as `folders/browse` is (stale member attempted, read budget, audited on neither side, never masked), answered only for a device the member's **own** device policy authorises (§12, `crewGate`'s write branch). Every refusal past that gate, and a folder that does not exist, is `200 { "folders": [], "truncated": false }`; a peer that predates it answers a plain 404, which the phone reads as no list |
| `GET` | `/crew/v1/accounts` | `GET /api/accounts` | proxied byte-for-byte, additive-optional (§7.1), added 2026-11-16 (M101 spec 06). The member's own accounts list, `{ harnesses, accounts, found }`, for the account pick in New: accounts are per machine. A row may carry `panes` (additive-optional, added 2026-11-17, M101): the ids of that machine's own panes that run in the row's folder, at most 64, absent when none; the phone reads it only from its own machine, because the Change login row is not offered over the link. For a **GET only**: the lead forwards no other method on this path (`route_not_federated`) and the member dispatches none (404). A READ (attempted against a stale member, read budget, audited on neither side, never masked); the lead keeps nothing of the answer, which holds a sign-in email. A peer that predates it answers a plain 404 and a Windows member its own `404 accounts.unavailable`; the phone reads both as "no accounts here" and hides the pick. A start with an account rides `launch` with its `account` id unchanged, and the member resolves the id against its own list (`accounts.unknown` otherwise); a `launch` with `signIn: true` over the link is refused by the member, `400 bad body` |
| `POST` | `/crew/v1/accounts`, `/crew/v1/accounts/remove` | none: answered by the machine the phone talks to | Not forwarded (M101 spec 06): a member's accounts are added and removed on that machine only. The lead answers `?host=` with `501 route_not_federated`, and a member's surface answers 404 |
| `GET` | `/crew/v1/blobs/:hash` | `GET /api/blobs/:hash` | proxied byte-for-byte — additive-optional (§7.1). The image an agent's own journal named, off the disk that holds it; a lead that predates it never calls it, and a peer that predates it answers 404 to a lead that does |
| `GET` | `/crew/v1/project-picture/:version` | `GET /api/project-picture/:version` | proxied byte-for-byte, like a blob — additive-optional (§7.1). The picture a `collie.toml` on the member names, off the member's disk, by the version its pane carried (ADR 0160); a lead that predates it never calls it, and a peer that predates it answers 404 |
| `GET` | `/crew/v1/config` | `GET /api/config` (`:288`) | consumed by the lead, not proxied |
| `GET` | `/crew/v1/hello` | — (new) | consumed by the lead: liveness + version + member id |

`?session=` is accepted on every session-scoped crew route with today's exact semantics (absent →
primary). It is the peer's *own* session registry that resolves it.

`?sessions=all` is accepted on `GET /crew/v1/snapshot` alone, **OPTIONAL**, added 2026-09-08
(M22/06). It widens the answer's two pane lists to every session the answering member runs, each pane
tagged with the session it came from, which is the same body that member's own `/api/snapshot` serves
for `?sessions=all`. `all` is the only value with meaning, and anything else reads as absent. A member
that ignores the parameter is a **correct member** — its answer is then its primary session, exactly
as before — so `CREW_PROTOCOL_VERSION` does not move (§7.1). The lead sends it on every sweep and
narrows the cached body per request (`bridge/crew/merge.ts`), because the phone's poll cannot afford a
dial the lead's cache cannot already answer (§10.1). **Widening is a second dimension of ONE machine
and never travels as a host:** a crew request may still not name a `host=`, because a peer has no
peers (§4).

A widened answer still carries ONE `workspaces` and ONE `tabs` list, the primary session's, so the
cached body cannot answer a request about a member's other session with that session's spaces and
tabs *(added 2026-11-18, issue 785)*. When a phone's `?host=<member>&session=<name>` names a session
the member published that is reachable and not its primary, the lead notes it, and its next sweeps
also dial that member's `GET /crew/v1/snapshot?session=<name>` beside the widened one, on the same
per-call budget, and keep only that answer's two lists for the merge. Nothing new is on the wire:
`?session=` is the parameter every member already reads. The dial carries none of §20's follow headers
and no §21 ack, and its outcome never reaches the member's health. It runs only while a phone keeps
asking (15 s after the last request) and its lists serve for at most 60 s; a failed dial keeps the last
good lists within that age, else the merge serves the primary's lists as before. A member with one
session costs no second dial. Lead-local, so `CREW_PROTOCOL_VERSION` does not move.

**`hello`'s response body** is the one place both versions cross a link — the wire contract and the
answering build:

```json
{ "protocol": 2,
  "member": "peer-7f3a2c",
  "version": "1.0.0-alpha.11",
  "warrantGeneration": 3,
  "warrantRefreshedAt": 1755600000000 }
```

- `protocol` and `member` are **REQUIRED** (`bridge/crew/router.ts`, the `CREW_HELLO_PATH` branch; a
  reply missing either is `hello: malformed response body`, `bridge/crew/peer-client.ts`).
- `version` is **OPTIONAL**, added 2026-08-12: the answering build's own version string, exactly what
  `collie version` prints (`cli/context.ts`'s `collieVersion` — `1.0.0-alpha.11`, or
  `1.0.0-alpha.11+ab12cd3` when a build stamp is present). **An absent field means "a build older
  than this amendment", never an error** (§7.1). The request side gains nothing: the surface that
  renders skew already dials `hello` in both directions — `collie crew status` probes every member on
  a lead and probes the lead on a peer — so the field rides an exchange that already happens *there*.
  The lead's poll (§10.1) deliberately does **not** dial `hello` — it dials `snapshot`, and gains no
  version leg: N extra round trips per poll to re-learn a fact that changes only on restart would be
  §10.1's budget spent on nothing. **That road was taken on 2026-09-04, exactly as written here:**
  the same `version` string now also rides `snapshot`'s response as an additive-optional sibling of
  the body, per §7.1's class rule and with no second dial. It is registered in §19 ("The running
  version, in the same seat"), and it is the field the lead's ledger is actually kept current from —
  a probe fires only after a sweep has timed out (§10.4), so on a healthy crew `hello` is never
  dialled at all.

- `warrantGeneration` and `warrantRefreshedAt` are **OPTIONAL**, added 2026-08-20 (§18): the warrant
  this member holds, as a monotonic integer and an epoch-millisecond timestamp. **They are sent as a
  pair or not at all**, and **an absent pair means "this member holds no warrant, or is a build that
  does not know about warrants" — never "up to date"** (§7.1). A half-reported pair is exactly as
  unknown as an absent one. Both readings make the lead push the current warrant on its next sweep,
  which is the closed direction: a needless push costs one small body, where reading silence as
  currency costs a member that never receives the operator's designation at all. **The same pair
  rides `/crew/v1/snapshot`'s response**, beside the snapshot body rather than inside it — and
  §19's `updatePreflight` takes that same seat, for that same reason — that body
  is the one this collie serves its own browser, and a crew-only fact has no business in the
  browser's shape. `snapshot` is what the lead's poll already dials (§10.1), which is what makes the
  comparison cost no extra round trip.

- `warrantActiveGeneration` is **OPTIONAL**, added 2026-08-20 (§18.17): the warrant generation that
  member's **listener activated when it bound**, which is the second of §5's two phases and the only
  half the lead cannot observe. **An absent field means "nothing is active there, or this build cannot
  say" — never "armed"** (§7.1), and that reading leaves the lead on the lower bound in its own
  `crew-ops.json`, which is the pre-amendment behaviour unchanged. **It rides `/crew/v1/snapshot`'s
  response too**, beside the body rather than inside it, for the warrant pair's reason. It names no
  secret: one integer, and one the caller itself issued.

- `machineStats` is **OPTIONAL**, added 2026-10-05 (ADR 0084, §19 "The member's own load"): the
  answering machine's last host sample, `{ cpu, cores, memUsed, memTotal, load1?, rxBps?, txBps?,
  disks? }` (`disks` added later the same day: `[{ mount, used, total }]`, at most four, §19). It rides **`/crew/v1/snapshot`'s response only**, beside the body for the warrant pair's reason, and
  never `hello`. **Absent or malformed means "this member reported no load"**, never "idle" (§7.1).

- `mux` and `panes` are **OPTIONAL**, added in 1.25.0 (M76 spec 04, §19 "The member's multiplexer and
  its panes"): the registry name of the multiplexer the answering machine drives, and the count of
  agent panes it serves. They ride **`/crew/v1/snapshot`'s response**, beside the body for the warrant
  pair's reason. `mux` is the same name `hello`'s `mux` block carries. **An absent `mux` or `panes`
  means "this member did not say"**, never "no multiplexer" and never zero (§7.1). A member whose
  bridge has not read its multiplexer yet sends **no `panes`**, not `0`.

- `host` is **OPTIONAL**, added in 1.25.0 (M77 spec 01, §19 "The member's host name"): the machine's own
  host name, as the member reads it with `os.hostname()`, so the lead can tell which members run on one
  machine. It rides **`/crew/v1/snapshot`'s response** beside `mux` and `panes`. **An absent, blank or
  malformed `host` means "this member did not say"** (§7.1), never an empty name, and a member that did
  not say is its own machine in every grouping.

- `pairingDigest` is **OPTIONAL**, added 2026-08-20 (§18.14): a digest of the synced paired-device
  registry this member holds, and `null`/absent on every member that holds none — which is every peer
  that is not the deputy. **An absent field means "nothing synced here", never "up to date"** (§7.1),
  and both readings make the lead push, which is the closed direction for the same reason the warrant
  pair's is. **It rides `/crew/v1/snapshot`'s response too**, beside the body rather than inside it,
  because `snapshot` is what the lead's poll already dials. It names no secret: a hash over labels,
  token *hashes* and creation stamps — a digest of digests — and it is admissible here for `member`'s
  reason, being already knowable to anyone who has cleared both factors. The value is **opaque to its
  reader**, which only ever compares it for equality with its own.

- `pairingCollision` is **OPTIONAL**, added 2026-08-20 (§18.14): the labels this member's own paired
  devices share with the synced registry it holds. **Absent or empty means "no finding"** (§7.1), and
  it is re-derived from disk on every answer, so it appears while it is true and clears the moment the
  operator frees the name. It rides `/crew/v1/snapshot` too, beside `pairingDigest`. It names labels
  the operator chose and nothing else — no hash, no token, no count — and it is a **finding, never a
  refusal**: the sync it describes has already been applied, because a receiver that refused it would
  be holding a revoked credential live at its own standby door.

- `launchersDigest` is **OPTIONAL**, added 2026-11-03 (§18.14, ADR 0127 point 5): a digest of the copy
  of the lead's launcher rows this member holds, absent on every member that holds none, which is every
  peer that is not the deputy. It is read exactly as `pairingDigest` is: **absent means "nothing held
  here", never "up to date"**, it rides `/crew/v1/snapshot`'s response too, beside the body, and its
  value is opaque to its reader, which only compares it with its own.

- `mux` is **OPTIONAL**, added 2026-09-08 (M22/03): the block this member's own `/api/config`
  publishes about the multiplexer underneath it — its registry name, its capability answers, its
  refused key spellings, its adapter notes, its space capacity and its declared topology latency.
  **An absent field means "use the lead's answer", never "every capability present"** (§7.1). That
  reading is today's behaviour exactly: the phone reads the lead's `/api/config` once and applies it
  to every pane on every host, so a peer that publishes nothing keeps producing the answer it already
  gets. The lead caches what it learned beside the rest of that member's state and **replaces it on
  every successful hello**, never merging, so a restart or an adapter change cannot leave a stale key
  behind; the lead then answers `/api/config?host=<member>` from that cache and dials nobody. It
  rides `hello` rather than `snapshot` because it changes only when that member's bridge restarts,
  and `snapshot` is polled every 1500 ms (§10.1). `logoUrl` is deliberately **not** carried: the mark
  is a path, and a path only answers on the machine that serves it. It names no secret, and it is
  admissible here for `member`'s reason, being the same block that member already serves to every
  read client of its own front door.

- `sessions` is **OPTIONAL**, added 2026-10-13 (M55): one card per session on this member,
  `{ name, kind, mux, caps, where, state, experimental }`, sent only by a member that runs a durable
  agent beside (or as) its multiplexer. **Absent means "the `mux` block answers for every session"**
  (§7.1), which is how every lead read a member before the field existed, so an old lead ignores it and
  loses nothing it had. The lead replaces it on every successful hello, as it does `mux`, and answers
  `/api/config?host=<member>&session=<name>` from the card that names the session, else from `mux`. A
  card names no path and no secret. The member's snapshot already carries the same cards on its
  `sessions` entries, so the phone reads them without asking the lead.

- `surfaceVersion` is **OPTIONAL**, added 2026-10-16 (M56 spec 09): one positive integer, the version of
  the readers that make a Surface on that member (`SURFACE_VERSION`), so a lead can show which reader
  judged a member's panes. It is sent only by a build that computes a Surface. **Absent means "a build
  that computes no Surface"**, never version 0 (§7.1): an old lead ignores it and loses nothing, and a
  value that is not a positive whole number reads as absent and refuses no link. The lead replaces it
  on every successful hello, as it does `mux` and `sessions`. It names no secret. Since 2026-10-17 a
  sweep whose snapshot names another `version` than the member's last sweep did makes the lead ask
  `hello` once more, so a member that updates (or rolls back) while the lead is up is learned on the
  next sweep, not at the lead's next restart. No byte on this link moves for it: it is one more
  `hello`, on the same seam as the first.

- `clientForward` is **OPTIONAL**, added 2026-11-26 (M109 spec 04b): one positive integer, the version of
  the client path this member takes (`CLIENT_FORWARD_VERSION`, `2` since 2026-11-27: version 2 adds a
  program's message, `pane/:id/message`, §21; a lead sends a 04b write to a member at 1 or more and a
  program's message only to one at 2 or more, and answers `409 send.member_too_old` before any call
  otherwise). Sent by every build that serves the
  1:1 routes. **Absent means "an older build"** (§7.1): the lead then refuses a client token's write to
  that member before any call (`409 owner.member_too_old`) and forwards everything else as before. A value
  that is not a positive whole number reads as absent. The lead replaces it on every successful hello, as it
  does `surfaceVersion`. A new key in `X-Collie-Lead-Client` needs a new number.

- `launchPlace` is **OPTIONAL**, added 2026-12-01 (M110): one positive integer, the version of the `place`
  grammar this member's `POST /api/launch` reads (`LAUNCH_PLACE_VERSION`, `1`: a space, a tab beside a
  pane, a pane split right or down beside a pane). Sent by every build that serves
  the 1:1 routes. **Absent means "an older build"** (§7.1): the lead then refuses a `launch` whose body
  holds `place` before any call (`409 launch.member_too_old`), because an older member would read a wanted
  split as a new tab or a new space. A value that is not a positive whole number reads as absent. The lead
  replaces it on every successful hello, as it does `clientForward`. **Every later addition inside `place`
  (a key, a kind, a direction) raises the number**, so a lead never sends a body a member cannot read. The
  crew protocol's own version does not move for it. A member whose current link has not answered a `hello`
  yet is not read as an older build: the lead answers its own `503 host_unreachable` ("try again"), and
  `/api/config?host=` publishes the member's number capped at the lead's own, or no key.

- `suggestions` is **OPTIONAL**, added 2026-12-02 (ADR 0200): one positive integer, the version of the
  suggested-prompts list this member sends on its panes (`SUGGESTIONS_VERSION`, `1`: a pane's `suggestions`
  is a list of at most three `{ text, source }`, gated on the agent's status). Sent by every build that
  serves the 1:1 routes. **Absent means "an older build"** (§7.1): that member sends no list, and the lead
  publishes no `suggestions` for it in `/api/config?host=`. A value that is not a positive whole number
  reads as absent. The lead replaces it on every successful hello, as it does `launchPlace`. The crew
  protocol's own version does not move for it.

- `mention` is **OPTIONAL**, added 2026-12-02 (ADR 0203): one positive integer, the version of the file
  mention this member serves (`MENTION_VERSION`, `1`: a pane may carry `mention`, and the pane Files listing
  carries `cwdDir`). Sent by every build that serves the 1:1 routes. **Absent means "an older build"** (§7.1):
  that member sends neither, and the lead publishes no `mention` for it in `/api/config?host=`. A value that is
  not a positive whole number reads as absent. The lead replaces it on every successful hello, as it does
  `suggestions`. The crew protocol's own version does not move for it.

- `paneSeen` is **OPTIONAL**, added 2026-12-02 (ADR 0201): one positive integer, the version of the seen
  route this member serves (`PANE_SEEN_VERSION`, `1`: `POST /api/pane/:id/seen`, answering
  `{ok, seen, changed, requestId?}` and the refusals `seen.bad_body` 400, `seen.not_found` 404,
  `seen.not_settled` 409). Sent by every build that serves the 1:1 routes. **Absent means "an older build"**
  (§7.1): the lead publishes no `paneSeen` for it on `/api/config?host=`, so a phone hides its Mark seen
  row. A request that reaches such a member anyway answers its `404`. A value that is not a positive whole
  number reads as absent. The lead replaces it on every successful hello and publishes the member's number
  capped at its own. The crew protocol's own version does not move for it.

- `order` is **OPTIONAL**, added 2026-12-02 (ADR 0202): one positive integer, the version of the order route
  this member serves (`ORDER_VERSION`, `1`: `POST /api/order`, and its rows answered in that order, with
  `workspaceNumber` the position after the order). Sent by every build that serves the 1:1 routes AND can serve the
  order route, one predicate (a machine with no order store, a test harness, announces none, as its `/api/config`
  omits `order`, and answers `404 order.unavailable` to a move). **Absent means "an older build"** (§7.1): the lead publishes no `order` for it on `/api/config?host=`, so a client
  offers no move there, and the lead refuses a move to it before any dial (`409 order.member_too_old`). A
  value that is not a positive whole number reads as absent. The lead replaces it on every successful hello
  and publishes the member's number capped at its own. The crew protocol's own version does not move for it.

- `paneRelation` is **OPTIONAL**, added 2026-12-02 (ADR 0204): one positive integer, the version of the
  relation contract this member serves (`PANE_RELATION_VERSION`, `1`: its snapshot rows carry the raw
  `relationClaim` and their resolved `relation` and `quietWhenDone`, §7.1). `2` (ADR 0205, 2026-12-03): the
  member also serves `POST /crew/v1/pane/:id/parent` and its claims may carry `person`; a member with no
  store for that choice says `1`. Sent by every build that serves the 1:1 routes. **Absent means "an older build"**: the lead publishes no `paneRelation` for it on
  `/api/config?host=`, and its rows draw flat. A value that is not a positive whole number reads as absent.
  The lead replaces it on every successful hello and publishes the member's number capped at its own. The
  crew protocol's own version does not move for it.

`hello` gains nothing else. It is what an *admitted* member uses to confirm a link, so it must not
become a place to learn something an unadmitted caller wants; a version is admissible there for the
same reason `member` is — it is already knowable to anyone who has cleared both factors. A warrant
generation is admissible for the same reason, and it names no secret: an integer and a timestamp.

**Deliberately not on the crew surface**, because they are properties of the collie the phone talks to
rather than of a herd: `POST /api/subscribe` (`:303`), `POST /api/notifications/snooze` (`:318`),
`GET|POST /api/notifications/prefs` (`:340`), `POST /api/notifications/clear`,
`POST /api/update/check` (`:367`). Push subscriptions
live on the lead; notification policy is one crew-wide setting the lead owns; update checking is
per-machine and is the operator's business on each. A peer's own `/api/*` surface still has them for
its own operator, when that peer is being used directly.

**Which bridge sends a push for a peer's pane: the lead.** A peer in a crew mutes its own herd push
path (`herdPushGate`, `bridge/crew/notify.ts`), and the lead derives every alert for a peer's panes
from the snapshots it sweeps (`PeerNotifier`), then sends it to the subscriptions it holds. So the
ask push guard ([ADR 0146](./.adr/0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md)) runs where
the push is sent: on the lead, over each swept body, keyed on `(member id, toolCallId)`, with its
memory in the lead's state dir. A peer runs no guard for its own asks while it is in a crew. The
guard's hourly breaker counts per member, and its one summary push names the member id. A solo
collie runs the same guard over its own panes, under host `""`. The push for an ask says
"Permission needed in <pane>", where <pane> is the pane's push name, so nothing of the ask crosses
the push service. The one exception is words the durable agent chose for it: an ask's optional `push`
(`title` up to 60 characters, `line` up to 120) replaces the headline after the pane's push name and
the body. The lead cleans and cuts them again, because a member sent them, and masks them like every
push.

**No upload-read route exists on either surface.** `POST …/upload` stores a file and returns its
absolute local path (`bridge/server.ts:1090`); nothing serves it back over HTTP today (verified: the
pane route family `bridge/server.ts:93` has no read action for uploads). If one is ever added, it is a
proxied byte-for-byte read like the mirror, and it reads from the **owning peer's** disk.

**The membership routes are a separate, smaller table.** They are not re-exposed phone routes and
never will be — they carry no pane data, take no `?session=`, and are addressed to the collie rather
than to anything it fronts. They exist because three operator verbs are otherwise undeliverable:

| Method | Path | Sent by | Meaning |
|---|---|---|---|
| `POST` | `/crew/v1/enroll` | a joining machine | The exchange of §8.2. Admitted by the **token**, not by the two factors — the joining peer holds neither yet. |
| `POST` | `/crew/v1/secret` | the lead | Hands a peer the rotated crew secret (§8.4). Refused unless the caller is *this collie's own lead*: the secret is crew-wide, so any other admitted member accepting one could lock the lead out of its own crew. Authenticated by the **outgoing** secret and carrying the incoming one — there is no instant in which both are accepted. |
| `POST` | `/crew/v1/lead` | the member being promoted | "The member calling you is the lead now" (§14). The old lead demotes itself and answers with its roster (the only way the new lead can pin members it has never spoken to); a peer re-pins and keeps its id and the crew secret. A member may only claim leadership **for itself** — and a claim is **not self-authorising**: the lead demotes only against a live operator approval (§14). |
| `POST` | `/crew/v1/leave` | any member | The caller removes **itself** from this collie's roster (§8.4). The member id is the admitted one, never a body field, and a second call is still `200` — the operator's question has the same answer either way. |
| `POST` | `/crew/v1/walky` | any member | Added 2026-10-17 (§21). The caller hands its lead one walky talky message, signed by the caller's key, to deliver to the lead's panes and route on to the members it names. Answered only by a collie that leads (a peer answers 404), and only to a §8.6-signed caller: the message must name that member as its sender and its signer. Changes no roster. |
| `POST` | `/crew/v1/walky/who` | any member | Added in 1.29.0 (§21, M98). The caller asks its lead for the crew's agent panes, so a member's `collie walky who` lists what the lead's `send here` reaches. Body `{}`, signed per §8.6 like `walky`. Answered only by a collie that leads (a peer answers 404, so does a lead before 1.29.0), and only to a signed member of its roster. A read: it changes no roster and advances no floor. |
| `POST` | `/crew/v1/hill/media` | any member | Added in 1.29.0 (§22). The caller hands its lead one image of a Decision it is about to post: `{ sha256, b64 }`, at most 2 MB of PNG, JPEG or WebP. Signed per §8.6. Answered only by a collie that leads, and only to a signed member of its roster. The lead holds the image by member and hash for 15 minutes. Changes no roster and advances no floor. |
| `POST` | `/crew/v1/hill/post` | any member | Added in 1.29.0 (§22). The caller posts one Decision for one of its own sessions on its lead's Hill. Signed per §8.6; the poster's machine is the signer, never a body field. Answered only by a collie that leads. Changes no roster and advances no floor: the post's request id is its replay key. |
| `POST` | `/crew/v1/hill/op` | any member | Added in 1.29.0 (§22). The caller asks its lead for one Decision's status, withdraws one, or lists its own, for one of its own sessions. Signed per §8.6. Answered only by a collie that leads. Changes no roster and advances no floor. |
| `POST` | `/crew/v1/tricks/propose` | any member | Added in 1.29.0 (§24). The caller hands its lead a trick's files for the person to switch on, from one of its own sessions or its terminal. Signed per §8.6; the proposer's machine is the signer, never a body field. Answered only by a collie that leads. The lead keeps the files as inert data and installs nothing before the person's tap. Changes no roster and advances no floor. |
| `POST` | `/crew/v1/walky/outcomes` | the lead | Added 2026-10-18 (§21). The lead hands a member the receipts it learned for messages that member sent to another machine, so the sender sees how they ended. Answered only by a collie that has a lead, and only to its own lead: any other caller is the uniform 401. The member writes a receipt only for a message its own log holds and that it sent itself. Changes no roster. |
| `POST` | `/crew/v1/tricks/inputs` | the lead | Added in 1.29.0 (§23). The lead asks a member for the files a trick's `inputs` globs match in that member's agent sessions' folders, read through the member's Files view. Answered only by a collie that has a lead, and only to its own lead: any other caller is the uniform 401. Refused `403` with `code: "trick_reads_off"` while the member's trick reads are off. A read: changes no roster and writes nothing on the member. |
| `POST` | `/crew/v1/pairing` | the lead | Syncs the lead's paired-device registry — **hashes only** — to the **deputy and to nobody else** (§18.14). Refused unless the caller is *this collie's own lead* AND this collie holds a verified warrant naming **itself**. A label that collides with one of this machine's own paired devices refuses the sync with `code: "pairing_label_collision"`, naming the labels; it is never silently renamed. |
| `POST` | `/crew/v1/launchers-copy` | the lead | Added 2026-11-03 (§18.14, ADR 0127 point 5). Sends the lead's merged launcher rows to the **deputy and to nobody else**, as a read-only copy the deputy serves only once it leads. The same two role checks as `pairing`: the caller is *this collie's own lead*, and this collie holds a verified warrant naming **itself**. A deputy that `404`s it is a build before the route; the lead stops sending to it until the next connect. Changes no roster. |
| `POST` | `/crew/v1/takeover` | the deputy | The witness question, then the re-pin (§18.16). **Two-phase**, with `phase` additive-optional and **absent meaning `probe`** — the reading that changes nothing. It is the one route a caller admitted **as the deputy** may use, and like `warrant` it has two kinds of recipient: arriving at a collie that still believes it leads, a `probe` answers `lead_is_alive` (it *is* the lead, and it *is* answering) and a `commit` is a deposition (§18.12). |
| `POST` | `/crew/v1/warrant` | the lead | Delivers or refreshes the warrant naming the crew's deputy, with the deputy's certificate beside it (§18). Refused unless the caller is *this collie's own lead* — the same role check `secret` carries, for the same reason. A member that `404`s this route is a **pre-amendment build: not warrant-capable, and therefore not takeover-capable.** That is a closed reading and a named `crew status` finding, never an error. **It is also the one route with two kinds of recipient** — arriving at a collie that still believes it leads, a warrant it signed itself is a *deposition* rather than a push to store (§18.12), exactly as `/crew/v1/lead` is one fact arriving at two kinds of recipient. |

Everything except `enroll` sits behind the same two factors as the rest of the prefix, and each
carries a role check on top: *admitted* and *allowed to do this* are different questions.

**Which routes may be authenticated by a §8.6 signature** is a closed set — `leave`, `lead`, `hello`,
since 2026-08-20 `warrant` and `takeover`, since 2026-10-17 `walky` (§21), since 1.29.0 `walky/who` (§21), and
since 1.29.0 `hill/media`, `hill/post` and `hill/op` (§22) and `tricks/propose` (§24). It is exactly the routes that travel **peer → lead**, the one
direction where the transport cannot pin (§8.1), and `warrant` joined it for the delivery that
matters most: a new lead telling the old one that the crown has moved (§18.12). The proxy surface is
not on the list and must not be — those calls run lead → peer over a pinned handshake, and admitting a
signature there would mean hashing a request body on the security path, turning a streamed upload
(§13) into a buffered one. `enroll` is not on it either: at that instant the joiner is pinned by
nobody (§8.2).

**Reserved paths.** `/crew/v1/` must never collide with `/auth`, `/auth/*` (reserved for a fronting
proxy, `bridge/server.ts:1347`, matched `:383`) or `/cdn-cgi/`. It is also **denylisted in the service
worker's route table** (`web/src/lib/sw-routes.ts`) — a browser never issues a crew request, so a
browser must never be able to cache one.

**`/standby` joins that reserved set (added 2026-08-20, §18.15).** It is not a crew route and never
travels a crew link — it is the deputy's own second listener, on its own port — but it is reserved on
the front door and denylisted in the same service-worker table, and for a sharper reason than
hygiene: in the same-origin failover deployment the phone's first hit on the bad day is an installed
service worker minted from the **lead's** origin, so a precached app shell there is the difference
between reaching the takeover page and staring at the UI of the collie that just died.

---

## 6. Headers

Every request on a crew link, and every response:

| Header | Direction | Meaning |
|---|---|---|
| `Authorization: Bearer <crew-secret>` | request | The crew-wide shared secret (§8). Required on every request including `hello`. |
| `X-Crew-Protocol: 1` | both | Protocol version. Required on every request **and** every response (§7). |
| `X-Crew-Member: <member-id>` | both | Who is speaking. On a request, the lead's id; on a response, the peer's. Informational — identity is proven by the pinned certificate, never by this header. |
| `X-Crew-Device: <device-id>` | request | The operator's device identity, forwarded for the peer's audit trail (§12). Absent when the lead's device gate is off. Printable ASCII as itself, any other id in RFC 8187 form (§12). |
| `X-Collie-Lead-Row: 1` | request | **Optional**, added 2026-11-03 (ADR 0127, M82 spec 07). On `POST /crew/v1/launch` and `POST /crew/v1/worktree` only: the lead itself set the body's `row`. The lead ADDS it, after the forwarded-header allowlist and beside `X-Crew-Device`, and only on a forward where it carried one of its own rows; a phone's own `X-Collie-Lead-Row` is never forwarded. `1` is the only value with meaning. A peer takes a body `row` only with it (see the `launch` row in §5); absent, a body `row` is `launch.row_not_from_lead`. A lead that predates it never sends it, and a peer that predates it ignores it. |
| `X-Collie-Lead-Client: kind=owner; name=<name>; id=<id>; claims=<label>` | request | **Optional**, added 2026-11-26 (M109 spec 04b). On `/crew/v1/client/<route>` only (§5): the client token whose write the LEAD's rights table allowed, as the lead names it: its kind (only when it has one), its name, its public id and the program name it claims to be (only when it sent one). Never the token or its hash. Every value is in a small ASCII set, so the form needs no encoding; a member refuses a label with a missing, repeated or unknown key or a value outside its set (`400`). The lead ADDS it after the forwarded-header allowlist, like `X-Collie-Lead-Row`, so a phone's own header of this name never crosses; a member reads it on the client path and nowhere else. A lead that predates it never sends it, and a peer that predates it never reaches the route (`404`). |
| `X-Crew-Preflight: fresh` | request | **Optional**, added 2026-09-04 (§19). On `GET /crew/v1/snapshot` only: a REQUEST that the answering member re-run its own `collie update --check --local` before it answers. `fresh` is the only value with meaning; anything else reads as absent. A member that ignores it is a **correct member** — its answer is then simply older, and `asOf` says so. Honoured at most once per `PREFLIGHT_TTL_MS` per member. |
| `X-Crew-Lead-Release: <x.y.z>` | request | **Optional**, added 2026-09-04 (§20). On `GET /crew/v1/snapshot` only: the bare version the LEAD is itself running, sent only while that version is a strict release and the lead's own health gate has settled it. Absent means the lead is on a dev or prerelease build, or is mid-run — and absent means the receiving member does nothing. It is a statement about the sender and carries no ref, no URL and no command. *(Amended 2026-10-18, ADR 0110: an Edge build `x.y.z-edge.N` is stated too; see §20, "Two release lines".)* |
| `X-Crew-Lead-Line: <line>[;<step>]` | request | **Optional**, added 2026-10-18 (§20, ADR 0110). On `GET /crew/v1/snapshot` only, and only beside `X-Crew-Lead-Release`: the lead's release line, `stable` or `edge`, and, when the release it states is where its last run landed, that run's step, `rollback` or `switch`. Absent means `stable` with no step. It carries no ref, no URL and no command. |
| `X-Crew-Update-Turn: <member-name>;<run-id>` | request | **Optional**, added 2026-09-04 (§20). On `GET /crew/v1/snapshot` only: who may take that release now, and the id of the `UpdateRun` the operator confirmed on the lead. Sent to **at most one member at a time**. A member ignores a turn that does not name itself. Absent means it is not this member's turn. |
| `X-Collie-Reason: <code>` | response | **Optional**, added 2026-11-17 (M102 spec 14). On a refusal of the send, ask, hook or crew paths: one code of the list in `bridge/refusal.ts` (`no_pane`, `bad_body`, `link_timeout`, ...), the same code the answering bridge wrote in its own audit line. No text. A member's code reaches the phone through the lead, which passes it on only when it is a code of that list and drops any other value. A member that predates it sends none, and the lead then records the forward as before. |
| `X-Collie-By: lead\|member\|bridge\|hook` | response | **Optional**, added 2026-11-17 (M102 spec 14), beside `X-Collie-Reason` only: who refused. The lead never copies a member's value: it sets `member` itself on a member's refusal it passes on, and `lead` on its own. |
| `X-Collie-Member-Version: <version>` | response | **Optional**, added 2026-11-17 (M102 spec 14). Set by the lead, never by a member: the version that member last reported (`PeerState.version`), on a refused or failed write to it and on the lead's own refusals for that member's version (`host_incompatible`, the older member's text refusal, whose bodies also carry `memberVersion`). Absent when the member reported none. Informational only; nothing branches on it. |
| `X-Crew-Received-At` | response | Omitted deliberately. **A peer's clock is never trusted for freshness** — the lead stamps its own receipt time (§10). |

The crew surface carries **no `Origin` and no `Host` expectation**: `checkAccess()`
(`bridge/server.ts:1113-1151`) is a browser gate — same-origin comparison, optional
`Tailscale-User-Login`, optional device header — and a crew request satisfies none of its
preconditions. The crew admission path is **separate from `checkAccess()`, never a widening of it**.
Consequences, stated so nobody has to infer them:

- A request arriving on `/crew/v1/*` is admitted **only** by the two crew factors (§8). Browser
  credentials never admit one.
- A request arriving on `/api/*` is admitted **only** by `checkAccess()` / `guard()`
  (`bridge/server.ts:1180-1187`). **The crew secret never admits an `/api/*` request** — it is not a
  bypass of a gate the same request would otherwise have faced.
- A phone request for a peer-scoped resource passes the **lead's** gates first — `guard(req, cfg,
  "read"|"write")` exactly as today, including `deviceAuth()` (`:1216-1223`) — and *then* the crew
  link. **A crew link is never an authorisation upgrade.**

---

## 7. Version negotiation

`X-Crew-Protocol` is an **explicit integer on the wire, never inferred from the app version.** Lead
and peer are separately updated machines, so skew is the steady state, not an edge case.
`GET /api/config` reports a build id (`bridge/server.ts:288-300`) but that is a build, not a contract.

- **v1 window is exact: `1` talks to `1`.** There is no forward-compatible range until there is a
  version 2 to define one against; pretending otherwise ships an untested compatibility claim.
- A peer receiving an unknown or mismatched version **refuses with `409 Conflict`** and a body naming
  both sides — never a bare 4xx, never a partial answer:

  ```json
  { "error": "crew protocol mismatch",
    "code": "protocol_mismatch",
    "expected": 1,
    "received": 2 }
  ```

  (The `error`-string field matches today's `jsonError()` body, `bridge/server.ts:1244-1251`; `code`
  and the version fields are the crew additions.)
- The lead applies the same rule to a peer's **response** header: a reply with a version it cannot
  read is a mismatch, not a parse error.
- **A missing header and an unreadable one are two different findings, and the lead may not conflate
  them.** *(added 2026-09-08)* An unreadable or foreign header means the lead **learned** something:
  this peer names a grammar this build cannot speak, and that cannot resolve on its own. A missing
  header means the lead learned **nothing** about the peer's version. A process part way through a
  proxy in front of a peer that is restarting, a `502` from a reverse proxy, a `404` from a wrong
  path, and a solo collie that serves no crew route at all (§11) all answer with no header, and none
  of them is a skew. (A peer dialled DIRECTLY while it restarts refuses the connection, which was
  never on this path.)
  - A response with **no** `X-Crew-Protocol` is therefore `unreachable` (§10.2), with the HTTP status
    in the reason so the operator can tell a proxy from a peer.
  - The rule is **bounded by a DURATION, not by a count of answers**: once a member has been
    answering without a header for longer than the lead's patience window, sixty seconds, it falls
    back onto the incompatible ladder, so a permanent stranger is not dialled at the poll rate for
    ever. Any answer that names a version closes the window. The bound is lead-local, never on the
    wire, and moving it needs no protocol change. It is a duration because the gap between two
    answers is not fixed: the sweep runs between 1500 ms and 12 000 ms and the same client also
    carries `hello`, proxied reads and the warrant push, so a count would be tightest exactly when
    the operator is watching.
  - A bare `401` keeps its own branch and its own reason (§8.5). It is already `unreachable`, it
    already names the cause the operator can act on, and it opens no window.
  - **This rule is about a peer's RESPONSE.** The receiving side is unchanged: a REQUEST that
    arrives with no `X-Crew-Protocol` is still refused with `409` and `protocol_mismatch`
    (`bridge/crew/admission.ts`), because a caller that names no version has not met §7's
    exact-match window.
- **An incompatible peer is a distinct state from an unreachable one** (§10). It is not retried on the
  poll cadence, its sessions are shown from last-good state marked incompatible, and the reason string
  is surfaced verbatim in the UI and in `collie crew status`.

### 7.1 Version skew inside a protocol version

Two version numbers ride a crew link and they are **not the same kind of thing**. `X-Crew-Protocol`
is a *contract*: it says which grammar the bytes are in. A Collie build version (`1.0.0-alpha.11`) is
a *fact about a running process*: it says how new the code answering is. Lead and peer are separately
updated machines, so build skew is the steady state (§7), and this section is the class rule for it.

- **The protocol integer is the ONLY thing that refuses.** §7's exact-match window guards actual wire
  incompatibility, and `admission.ts` enforces it before a handler runs. **A build-version difference
  refuses nothing**: no route behaves differently, no response degrades, no code path branches on it.
  A crew that goes dark because two machines disagree on an alpha number has traded an annoyance for
  an outage.

  **One surface reads a build version as a refusal, and it is not the wire.** The lead's own
  preflight (`collie update --check`, which walks the members over the operator's ssh) reds the
  `version` check when a member's build is below the protocol floor, the oldest build that speaks
  this document's `CREW_PROTOCOL_VERSION` (`PROTOCOL_FLOOR_VERSION` in `cli/update-check.ts`,
  [ADR 0143](./.adr/0143-how-an-install-updates-and-what-a-release-offers-it.md)). That is a
  judgement about whether a crew update can finish, made before anything is started, and it changes
  no route, no response and no code path on the link. On the wire the rule above still stands whole:
  a build-version difference refuses nothing.

  The fork worth naming, because it will be re-proposed: *shouldn't a skewed member be refused, to be
  safe?* No. Refusing is only the safe move when the alternative is a **wrong answer**, and inside one
  protocol version there is no wrong answer to prevent — which is true only because of the next rule,
  and stops being true the moment that rule is broken.

- **Every addition inside a protocol version MUST be additive-optional, with absent-means-closed
  semantics.** A new field is optional on the wire; a member that does not send it is read as *not
  claiming the thing*, never as *claiming it permissively*. Concretely: an absent field never grants,
  never approves, never widens, and never makes an older member's silence read as consent. §14.6's
  approval field is one instance (no approval field ⇒ no live approval ⇒ refuse); `hello`'s `version`
  is another (absent ⇒ "older than this amendment", rendered as such); §18's `warrantGeneration` /
  `warrantRefreshedAt` are a third (an absent pair ⇒ "holds no warrant", which makes the lead *push*
  — never "already current"); and §18's `/crew/v1/warrant` route is a fourth (a `404` ⇒ the member
  cannot hold a warrant, which is the closed reading of every question that route answers); and
  §18.10's `lead_conflict` is a fifth, and the only one that is a **new answer on an existing route**
  rather than a new field. It is still additive in the sense that matters: `409` is a status this
  document already assigns to "we do not agree about who we are talking to", an older dialler renders
  an unexpected `409` as a refusal rather than as data, and it never turns a refusal into a grant. An addition that **cannot** be
  expressed this way is a version-2 change and takes `X-Crew-Protocol` with it — it does not get to
  ship inside `1` with a compatibility claim nobody tested.

  This is what makes a member running older code **behind, not incompatible**: it declines new
  optional fields, and declining is a closed reading, so there is nothing a newer member must refuse
  it over.

- **The error bodies the shared session routes serve gained optional `code` and `detail`** (added
  2026-08-24, `bridge/error-codes.ts`): a stable machine name for the refusal and the named values its
  sentence was built from, beside the English `error` that route always sent. The sentence is
  unchanged and stays the fallback, so a peer or a lead that ignores both fields behaves exactly as it
  does today, and a code a reader does not recognise reads as *no code* — which renders that same
  sentence. `CREW_PROTOCOL_VERSION` stays `1`.

- **A member's own preflight gained an optional `installKind`, and a peer's leg gained the
  `package-managed` state** (added 2026-09-06, M17 spec 02). Both are additive-optional with the
  closed reading this section requires. `installKind` (§19) names how that machine is installed;
  **absent means unknown, and unknown counts as NOT packaged**, so a member older than the field is
  driven exactly as it was before it existed, and a kind this build does not recognise reads as
  absent. `package-managed` is a sixth value of the peer-leg state `GET /api/update/check` reports;
  it is **terminal in the same sense `done` is** — the lead's turn queue never waits on it and a run
  completes with one present. A reader that does not know the value renders it as it renders any
  other unknown state, which is safe because the value is only ever **read**, never branched on to
  take an action: the action it stands for is "do nothing to that machine". `CREW_PROTOCOL_VERSION`
  stays `1`, no new route, no new verb and no new header.

- **A pane gained an optional `cache`** (added 2026-09-13, M28 spec 02). It carries a prompt-cache
  reading for that pane: a state word, the expiry, the TTL in seconds, the rule id, a confidence word
  and two timestamps. Additive-optional with the closed reading this section requires: **absent means
  nothing has been measured**, which the phone renders as nothing at all. A 1.8.x peer simply omits
  it, and a lead that predates it ignores it, so neither side refuses the other over it. Nothing in
  `bridge/crew/merge.ts` changes: `isPaneWire` checks `paneId`, `status` and `workspaceNumber`, and
  `untagPane` strips `host` with a rest spread and keeps every other key, so the field rides a peer's
  contribution for free.

  The number is **computed on the machine the pane lives on, with that machine's own rules**, which is
  why the chip is true where it is rendered even though a peer may hold its own `cache-rules.toml`
  override. The rule CATALOG behind it (`GET /api/cache-rules`) is deliberately **not** forwarded:
  quoting the lead's catalog for a peer's number would cite a page that peer never read, so the pane
  sheet says where the number was read instead. Forwarding it is a follow-up spec, not a bullet on
  this one. `CREW_PROTOCOL_VERSION` stays `1`, no new route, no new verb and no new header.

- **A pane's `cache` gained two optional keys, `coldReason` and `reset`** (added 2026-09-19, issue
  #236). `coldReason` is `observed`, `expired` or `reset`, and `reset` is `{ruleId, label, at}`: the
  action that dropped the cached prefix, pending or the cause of the last cold turn. Both ride a
  `cold` reading only. Additive-optional with the closed reading this section requires: **absent means
  no reason was named**, which renders the plain cold chip every build already draws. A pending reset
  is carried as `state: "cold"` rather than as a new state word, so a lead or a phone older than the
  keys shows it as cold and never as warm, and the cache watch, which warns only a `warm` or
  `expiring` pane, stays quiet on it on either side of the link. The label rides whole because the
  rule catalog is not forwarded (the bullet above). `CREW_PROTOCOL_VERSION` stays `1`, no new route,
  no new verb and no new header.

- **A member's snapshot answer gained an optional `machineStats`** (added 2026-10-05, ADR 0084). It is
  that machine's own load, read from the sample its sampler already holds, as a sibling of the body.
  Additive-optional with the closed reading this section requires: **absent or malformed means no
  load was reported**, which the lead shows as "no sample" and never as zero. An older peer omits it,
  and an older lead passes it over untouched, so neither side refuses the other over it. The lead
  drops the whole sample on any field out of range rather than keeping half of one. Nothing in
  `bridge/crew/merge.ts` reads it, so it never reaches a browser's snapshot. `CREW_PROTOCOL_VERSION`
  stays `2`, no new route, no new verb and no new header.

- **`machineStats` gained an optional `disks`** (added 2026-10-05, ADR 0084 point 9), the same
  additive-optional shape one level down: an array of `{ mount, used, total }` in bytes. **Absent or
  empty means no disk was reported**, never an empty disk; an older member omits it, and an older lead
  never reads it. A malformed entry (a non-string or empty mount, a control character in it, a
  `total` that is not positive, a `used` outside `0..total`) drops the whole sample, like any other
  field out of range. Past four entries the lead keeps the first four rather than refuse a later build
  that sends more. Unknown keys inside an entry are ignored.

- **A member's snapshot answer gained an optional `mux` and `panes`** (added in 1.25.0, M76 spec 04).
  `mux` is the registry name of the multiplexer that member drives (a short string such as `herdr`,
  `tmux` or `zellij`), and `panes` is how many agent panes it serves, a non-negative whole number.
  Additive-optional with the closed reading this section requires: **absent, blank or malformed means
  the member did not say**, which `collie crew status` and `collie status` print as `-` and never as
  zero. A lead on the new build shows `-` for an older member, and an older lead passes both fields
  over untouched, so neither side refuses the other over them. A member whose bridge is still starting
  cannot count its panes and sends no `panes`. Nothing in `bridge/crew/merge.ts` reads either field, so
  neither reaches a browser's snapshot. `CREW_PROTOCOL_VERSION` stays `2`, no new route, no new verb
  and no new header.

- **A member's snapshot answer gained an optional `host`** (added in 1.25.0, M77 spec 01). It is the
  machine's own host name, a short string such as `workshop`. Additive-optional with the same closed
  reading as `mux` and `panes`: **absent, blank or malformed means the member did not say**, which
  `collie crew status --json` and `collie status --json` print as `null`. An older lead passes the field
  over untouched, and a lead on the new build treats an older member as its own machine, so neither
  side refuses the other over it. The lead's own `servers` row carries the lead's own host name. Nothing
  in the lead groups on the field yet. `CREW_PROTOCOL_VERSION` stays `2`, no new route, no new verb and
  no new header.

- **A pane gained an optional `gitHead`** (added 2026-10-08). It names what the checkout holding
  the pane's folder is on: `{ kind: "branch", name }` or `{ kind: "detached", sha }`, the full object
  name. Additive-optional with the closed reading this section requires: **absent means no branch is
  known**, which the phone renders as nothing at all, exactly as before the field. It is read on the
  machine the pane lives on, off that machine's own disk, so a member's panes carry the member's own
  branch. An older peer omits it, and an older lead passes it through untouched. A kind the phone does
  not know reads as absent. Nothing in `bridge/crew/merge.ts` changes, for the reason the `cache`
  bullet gives. `CREW_PROTOCOL_VERSION` stays `2`, no new route, no new verb and no new header.

- **A pane gained an optional `picture`, and a read route `project-picture/:version`** (added in
  1.30.0, ADR 0160). `picture` is the version of the project picture the pane folder's `collie.toml`
  names on the machine the pane lives on: 24 lowercase hex characters (96 bits), the start of the
  sha256 of the bytes. The phone fetches `GET /api/project-picture/<version>?host=<member>`, and the lead forwards it
  like a blob, stating the hill image's no-store headers itself. The lead does not pass the member's
  bytes on as they came: it reads at most 256 KB of the body, checks the picture's rules on it, checks
  that the sha256 starts with the version asked for, and sets the type from the bytes. Anything else is
  the same 404 a miss gives. Additive-optional with
  the closed reading this section requires: **absent or malformed means no picture**, which the phone
  draws as the agent's logo, exactly as before the field. An older member sends no `picture`, so the
  phone never asks it for one; one that is asked anyway answers 404. An older lead passes the field
  through untouched and refuses the route `route_not_federated`, which the phone also reads as no
  picture. Nothing in `bridge/crew/merge.ts` changes. `CREW_PROTOCOL_VERSION` stays `2`, no new verb
  and no new header.

- **A pane gained an optional `subtitle` and an optional `badge`** (added 2026-10-13, M53). They come
  from a durable agent (`bridge/mux/durable/WIRE.md` section 7.11): one line under the pane's title
  (text, at most 120 characters) and a small mark next to it (`{ count }` from 0 to 9999, or `{ text }`
  of at most 12 characters). Additive-optional with the closed reading this section requires:
  **absent means none**, which the phone renders as nothing, exactly as before the fields. An older
  peer omits them, and an older lead passes them through untouched. Nothing in `bridge/crew/merge.ts`
  changes, for the reason the `cache` bullet gives. `CREW_PROTOCOL_VERSION` stays `2`, no new route,
  no new verb and no new header.

- **A pane gained an optional `progress`** (added 2026-10-13, M53). It comes from a durable agent
  (`bridge/mux/durable/WIRE.md` section 7.12): `{ kind: "steps", steps }` with up to 12 labelled steps,
  or `{ kind: "percent", value, label? }` with a value from 0 to 100. Additive-optional with the closed
  reading this section requires: **absent means none**, which the phone renders as nothing, exactly as
  before the field. An older peer omits it, and an older lead passes it through untouched. Nothing in
  `bridge/crew/merge.ts` changes, for the reason the `cache` bullet gives. `CREW_PROTOCOL_VERSION`
  stays `2`, no new route, no new verb and no new header.

- **An ask gained kinds: `Ask.kind` may be `choice`, `text` or `form`, with optional `multiple`,
  `placeholder`, `maxLength` and `fields`** (added 2026-10-13, M53; `bridge/mux/durable/WIRE.md` section
  7.14). They ride in the `asks` list a durable pane already carries. `Ask.options[].effect` became
  optional, because only a `permission` option has one. The answer route took three more body shapes
  (`optionIds`, `text`, `values`) beside `optionId`; `/api/pane/:id/answer` is a phone route, not a crew
  route, and a lead forwards it to a peer pane as it does today. Additive-optional with the closed reading
  this section requires: an older phone or an older peer shows an ask of a kind it does not know as not
  answerable, and nothing in `bridge/crew/merge.ts` changes, for the reason the `cache` bullet gives.
  `CREW_PROTOCOL_VERSION` stays `2`, no new route, no new verb and no new header.


- **A pane gained an optional `suggestions`** (added 2026-10-14, issue #433; reworked 2026-12-02, ADR 0200).
  It lists, in order, up to three `{ text, source }` the pane's agent suggests as its next prompt. `source`
  is `tag` (a text the agent published as a Herdr pane token on the machine the pane lives on) or `ghost`
  (the grey suggestion the harness draws in its own empty input box, read from the screen that machine
  already reads). The member sends the list only while the agent is `idle` or `done`. Additive-optional with
  the closed reading this section requires: **absent means no suggestions, and the phone draws no chips**,
  exactly as before the field. The first 2026-10-14 build sent a plain list of strings; a lead of this
  build reads only a list of objects, so it drops that older form whole, and an older lead passes either
  form through untouched. The text is program-written, so a lead reads each member's list again
  (`bridge/crew/merge.ts` `untagPane`, the one rule of `bridge/suggestions.ts`): only an array counts, an
  entry needs a known `source` and a text that survives the cleaning, the same text counts once, at most
  three stay, and a list on a pane whose status is not `idle` or `done` is dropped. A lead under
  `COLLIE_REDACT` drops each suggestion the secret mask would change from every pane, its own and its
  members', and keeps the rest; an older lead does not know the field, so it passes a newer member's
  `suggestions` through as the member sent them, even when it redacts. `CREW_PROTOCOL_VERSION` stays `2`,
  no new route, no new verb and no new header. The list is never in the `see` view of a token, and a lead's
  `/api/config?host=<member>` publishes the member's `suggestions` number (the `hello` field below), capped
  at the lead's own.

- **A pane gained an optional `mention`** (added 2026-12-02, ADR 0203): `{ lead, quote }`, how the pane's
  harness reads a reference to a file in its folder, copied by the member from the matched input profile
  (`lead` the sign before the path, `quote` `"double"` or `null`). Additive-optional with the closed reading
  this section requires: **absent means the phone offers no files for the pane**, exactly as before the field.
  The form lands in a person's draft, so a lead reads it again (`bridge/crew/merge.ts` `untagPane`,
  `bridge/mention.ts` `memberMention`): only a `lead` of 1 to 8 characters with no white space, quote or control
  character and a `quote` of `"double"` or `null` stay; anything else drops the field. It is harness metadata,
  not program text and no file name, so no mask touches it, and it is never in the `see` view of a token. A
  member's pane Files listing (`GET /api/pane/:id/files`, forwarded as today) gains `cwdDir`, the pane's folder
  under the listing's root; an older member sends none. `CREW_PROTOCOL_VERSION` stays `2`, no new route, no new
  verb and no new header. A lead's `/api/config?host=<member>` publishes the member's `mention` number (the
  `hello` field above), capped at the lead's own.

- **A pane gained four optional pane-signal fields** (added 2026-12-04, ADR 0206). What a program in the pane told its
  terminal, as the member's own store made it (`bridge/pane-signals-store.ts`): `paneProgress` (`{ state, value? }`,
  a state word of `set`, `indeterminate`, `pause` or `error` and a whole percent), `ports` (`[{ port, url? }]`, a
  `url` only for a bind the member's tailnet reaches, which the lead reads as a mark and nothing more),
  `lastBellAt` (epoch ms of the newest bell no attached terminal had in front, from the member's own activity
  ledger, so the bell's unseen mark is one shared fact like `lastSeenAt`), and `clipboard` (`{ id, bytes, at,
  tooLarge? }`, that the member holds a copy, never its text). The lead reads each again in its own store's shape
  (`bridge/pane-signals-wire.ts`, called by `untagPane`): a known state word and a whole percent, at most 64 whole
  port numbers, a finite positive time, and a
  copy id of at most 64 URL-safe characters with a whole size; anything else drops the field. **The lead keeps
  no link text a member wrote**: a port that carries a `url` gets a link the lead builds itself,
  `http://<host>:<port>`, where `<host>` is the DNS name in the trust store's address for that member, the host
  the lead dials; an address that is an IP literal or `localhost` gives no link. Since the counsel round
  (2026-12-04) the dial host can be a proxy on another machine, so the lead reads the host of the member's `url`
  only to compare: the `url` must be exactly `http://<name>:<port>` for that row's port, and `<name>` must equal the
  dial host, or the dial host must be its first label (a short name); otherwise the port has no link. A member
  sends a `url` only with a name it proved to be its own (it resolves to the member's own addresses). An older
  member sends the `url` of its first configured name; where that is not the dial host its ports show with no
  link. A member lists no port bound only to loopback; an older member that predates this change still lists
  them without a link, and the lead keeps those unlinked rows as before. **An older lead gets neither
  `clipboard` nor a port `url`**: a lead from before the fields copies a member's unknown pane fields through to
  its phone and its client tokens, so the member sends the two only when the sweep's `X-Crew-Lead-Reads` header
  says `paneSignals=1` or more (the header is described below), and otherwise strips `clipboard` and each port's
  `url`, keeping progress, the bell time and the port numbers. The text of a copy
  crosses only through `POST /crew/v1/pane/:id/clipboard` (the table above), masked again by the lead. A
  member's program **notification** is not carried in this version: the member's sink is muted in peer mode
  (`herdPushGate`), so only a program on the lead's own machine can ask for a push. Additive-optional with the
  closed reading this section requires: **absent means none**, exactly as before the fields. An older member sends
  none. `CREW_PROTOCOL_VERSION` stays `2`, no new verb and no new header.

- **A pane gained an optional `relationClaim`, and the lead resolves it** (added 2026-12-02, ADR 0204,
  from pull requests 860 and 781). It is what the member's sources say about the pane's parent, BEFORE
  anybody judged it: `{ tag?, muxParent?, ageMs }`. `tag` is a program's claim on its pane,
  `{ id?, parent?, role? }`: two opaque node ids of at most 64 characters from `[A-Za-z0-9_-]` and a role
  word of at most 24 (letters, digits, space, `-`, `_`, `.`), read off the member's own multiplexer
  (Herdr's `collie_*` pane tokens), so no Herdr word crosses the link. `muxParent` is the pane id of the
  pane that started this one as the member's multiplexer recorded it (the Herdr core's `parent`), a pane
  of the same machine and session. `ageMs` is how long the member has seen the pane: a duration, never a
  clock reading, so §10.2's rule that a peer's clock is never read holds.

  The member also sends its own resolved `relation` and `quietWhenDone`; **a lead of this build never
  believes them**: `untagPane` drops both, reads the claim again field
  by field by its own grammar (`memberRelationClaim`), resolves the member alone (so its push for the
  member's panes reads its own `quietWhenDone`, `bridge/crew/notify.ts`), and resolves the whole crew
  again in `mergeSnapshot`, where a tag on one machine may name a parent on another. The answer a client
  reads carries `relation: { parent: { paneId, host?, session? }, source, role? }`, whose parent is a row
  of that answer, and never the raw claim. `host` and `session` name the parent where they differ from the
  child's own; a parent on another machine names both, always, also when the request widened only one
  machine and the parent's row carries no `session` (the lead names the session that machine's rows live
  in, 2026-12-02). Nothing on the member's wire changes for it. `unpaned` (a child terminal in its ancestor's tab with no split
  pane of its own) is kept only as `true`.

  Additive-optional with the closed reading this section requires: **absent means no claim**, and the
  rows draw flat, exactly as before the field. A member's `hello` carries `paneRelation` (§5) and the
  lead publishes it per host on `/api/config?host=`. An older member omits all of it; an older lead gets
  no field of it: the member sends `relationClaim`, `relation` and `quietWhenDone` only when the sweep's
  `X-Crew-Lead-Reads` request header says `paneRelation=1` or more, and strips all three otherwise.
  `X-Crew-Lead-Reads` is the lead's own capability numbers, sent on every `snapshot` sweep whatever its
  build (a dev build too): `name=number` pairs joined by `, `, a name of letters and digits that starts with
  a letter, a number of 1 to 4 digits (`bridge/crew/lead-reads.ts`). The parse reads pair by pair: a
  malformed pair (a name or a number over its cap) is skipped alone and the other pairs count, a name that
  appears twice is absent, pairs beyond the 64th are ignored, and a name this build does not read is ignored.
  A name not read is a feature not sent. An older member ignores the header; an
  older lead sends none and gets clean rows. `CREW_PROTOCOL_VERSION` stays `2`, no new route and no new
  verb; the one new header is this request header.

- **A claim gained an optional `person`** (added 2026-12-03, ADR 0205): a person's own choice of the pane's
  parent, kept by the member in its `pane-parents.json`: exactly `{ parent: <pane id> }` (a pane of the same
  machine, session and space; the id by the `muxParent` rule) or `{ root: true }` (a root whatever its tag
  says). The lead reads it again by its own grammar (`memberPersonClaim`): any other shape is dropped alone
  and the claim's other sources still count, and a claim that holds only `person` is a claim. It ranks below
  `muxParent` and above `tag`, and a parent it names that is not in the answer, or stands in another space, is
  no edge with no tag fallback. Additive-optional with the closed reading: an older lead's parser does not
  read the key, so it drops it, a claim that held only `person` is no claim there, and the older lead draws what
  it drew before. It rides inside `relationClaim`, so the `X-Crew-Lead-Reads` rule above covers it with no new
  rule: a member sends it only to a lead that says `paneRelation=1` or more. That header now says
  `paneRelation=2` from a lead of this build; a member still reads `1` or more. `CREW_PROTOCOL_VERSION` stays `2`.

- **An addition a lead has no reader for is INERT, not merely tolerated — measured, not assumed**
  (2026-09-08, §16's version-skew leg). This section's promise used to rest on a unit test with a
  stand-in field. It has now been walked with the two real builds: a **1.6.0** lead binary, leading
  the lab's own crew, over a **tmux** member and a **zellij** member both built from M22, whose
  `hello` carries this milestone's `mux` block with the whole capability table in it. What was
  measured is stronger than "it stayed up". The lead's published bodies for a member on M22 and for
  the same machine, same multiplexer, same panes rebuilt on **1.6.0** are **field-identical** —
  every key name and every value across `/api/snapshot`'s panes, tabs, spaces, sessions and
  `servers` row and `/api/crew`'s member row — except the one string this section exists to report,
  `version`. Nothing from the newer member reached the older lead's output, and nothing the older
  lead needed was missing from it. Its journal over the whole run held **no `error`, no `unknown`
  and no `unexpected` line**, and the only `warn`-class line was the lab's own wide-bind notice,
  which predates the leg. **The test that pins this now names the field** rather than a stand-in
  (`bridge/crew/peer-client.test.ts`), so a change that makes `hello`'s reader depend on `mux`
  fails at commit time. Read the additive fields this milestone shipped in that light: `mux` on
  `hello` is ignored by an older lead; `sessions=all` on the sweep is a param an older lead never
  sends, and its absence is already pinned as today's narrow answer (`bridge/crew/router.test.ts`);
  and `linkState` is computed by the LEAD and published on ITS surface, so an older lead simply
  never emits it — its host row went `reachable: false` with `health: "unreachable"`, a reason, no
  `linkState`, and the peer's panes last-good, which is §10.2 without §10.2's presentation split
  and is precisely what that lead does with a member of its own age.

- **Skew is an observation, and it is rendered.** `collie crew status` compares each member's reported
  version against this build's and marks a difference as a `warn:`-class finding naming **both**
  versions and the remedy. **Which side is behind picks the remedy, and the other one is not
  printed** (added 2026-09-08, §16's version-skew leg found the unconditional form): a member behind
  this lead is levelled with `collie crew update <member>` here, over the operator's own ssh (ADR
  0016); a member AHEAD of this lead means the lead is the older machine, so the line says so and
  names `collie update` HERE — `crew update` from an older lead pushes ITS build outwards and would
  take that member backwards, which is why the wrong remedy is worse than none. Two different
  strings for one semver — a build stamp, an `unknown` — have no direction, so the warn names both
  versions and no command. A member that answers `hello` without the field
  renders honestly as pre-amendment (e.g. `version pre-1.0.0-alpha.12 (not reported)`), never as
  `unknown`-shaped noise and never as an error. The `incompatible` state stays reserved for §7's
  protocol mismatch; nothing here produces it.

- **The observed version is NOT persisted.** It lives in the lead's in-memory health registry beside
  reachability (`PeerState`, `bridge/crew/registry.ts`) and is discarded on shutdown and on `prune()`
  exactly as reachability is. A version describes a *process*, and the process is what a restart
  changes: a persisted version would survive the update it is meant to report and state a falsehood
  with the authority of the trust store. **No `TrustedMember` field, and `TRUST_STORE_VERSION` stays
  `1`** (§14.6's reasoning for not bumping it applies unchanged).

- **Where the responder gets the string.** The CLI already has it (`collieVersion()`, from
  `web/dist/build-info.json` falling back to `herdr-plugin.toml`). **The bridge does not** — it reads
  only the bundle's build *id* (`bridge/server.ts`'s `buildId()`), which is not a version. The
  implementation MUST therefore thread the version into `CrewRouterDeps` **at boot**, resolved once by
  whoever constructs the router (`bridge/index.ts`), using the same rule the CLI uses so the two never
  print different strings for one machine. It MUST NOT read the manifest per request: a per-request
  disk read on the crew's most frequent route, to answer a question whose answer cannot change without
  a restart, is a cost with no truth behind it.

**Compatibility of this amendment**, in §14.6's terms: an **additive optional response field**, no new
route and no new object. An old member answering a new prober omits it and is rendered as
pre-amendment. A new member answering an old prober sends a sibling the old parser ignores — verified:
`PeerClient.hello` reads `body.member` and `body.protocol` by name off a `Record<string, unknown>` and
passes unknown keys over without inspection. **`CREW_PROTOCOL_VERSION` stays `1`. No trust-store
change, no migration, no re-enrollment.** Adoption is per machine and needs no coordination: each side
starts reporting when it is updated, and until then the other side says so.

---

## 8. Trust: enrollment, factors, rotation

Collie holds no TLS material and mints no credentials today (verified: searched `bridge/` for `tls`,
`cert`, `pem`, `secret` — nothing). Enrollment introduces the first private key Collie owns.

### 8.1 Two independent factors

Every crew request must satisfy **both**, on the crew listener, or it is refused:

1. **Pinned mutual TLS.** Each collie generates a self-signed certificate. Enrollment exchanges and
   pins the two fingerprints; thereafter, an unpinned certificate is simply **not** that member. No
   CA, no directory, no overlay network — the Syncthing model. Pinning is **pairwise**.
2. **The crew secret**, presented as `Authorization: Bearer`. The secret is **crew-wide** (one value
   every member holds), not pairwise.

Neither alone admits a request: pinning survives a leaked secret, and the secret survives an
unexpected certificate chain appearing in front of a peer. The asymmetry is deliberate — pairwise
pinning is what contains a single compromised member's ability to *impersonate* another; a crew-wide
secret is what makes rotation a single operation rather than N².

**Certificates are long-lived (10 years) and expiry is not a trust boundary** — the pin is. A crew
whose members are rarely all online cannot depend on a renewal handshake that may never get a window.

**A refusal is indistinguishable to the caller.** Absent secret, wrong secret, unpinned certificate
and unknown member all produce the identical response — `401` with body `{"error":"unauthorized"}`,
no `code`, no timing branch, no hint about which factor failed. An unauthenticated caller learns only
that something is listening.

> **Amended 2026-08-07 — where the certificate factor is *enforced*, and in what shape.**
>
> **On a peer's listener the TLS factor is enforced at the handshake.** The peer's `Bun.serve` is
> built with `ca: [<its lead's certificate>] · requestCert · rejectUnauthorized`, so BoringSSL
> verifies the presented chain before a byte of HTTP exists. **An unpinned certificate, or none, is a
> transport refusal — not the uniform 401.** That is a deliberate narrowing of the paragraph above,
> forced by a measured fact: Bun 1.3.14 can *enforce* a client certificate on `Bun.serve` but exposes
> no way to *read* one (no accessor on `Server`, on `Request`, or through `node:https`), so a
> fingerprint cannot be compared in the router. It reveals **less**, not more — §8.5's "learns only
> that something is listening and speaks TLS" survives intact, and the uniform 401 still covers the
> secret factor and everything above it.
>
> Two consequences follow, and both are load-bearing:
>
> - **A peer's `ca` list holds exactly one certificate** *(amended 2026-08-20 — see below)*. A peer's
>   roster holds exactly one member
>   (§8.2 step 4), so an admitted connection can only be its lead. Admission therefore takes the
>   transport's verdict as a **boolean attestation** (`transportPinned`) set by the code that built
>   the listener, never read from a header — and resolves it to the pinned lead. A peer that cannot
>   build its anchor sets it `false` and refuses **everything**: down, never single-factor.
> - **The lead's own listener pins nothing, and cannot.** Its crew surface rides the front door, and
>   `tailscale serve` — or any conforming reverse proxy (docs/deployment.md Variant C) — terminates TLS
>   before the process sees the connection. No client certificate survives to a lead under any
>   design. The peer→lead direction re-establishes the second factor at the application layer instead: **§8.6**.
>
> **There is no live re-pin.** `server.reload({ tls })` does not swap a pinned `ca`; a membership
> change takes effect through the restart every membership verb already performs.
>
> **`COLLIE_PEER_BROWSER=1` and a pinned listener are mutually exclusive.** A browser cannot present
> the lead's client certificate, so on a pinned peer that flag's surface is unreachable. The peer
> warns and pins anyway — the crew's factor is not weakened for an opt-in convenience.
>
> **Promotion is bounded by this.** A peer pins its *current* lead, so a newly promoted member's
> handshake is refused by every other peer until that peer re-joins. With two members promotion is
> unaffected (the claim goes to the old lead, over §8.6). With three or more, the peers that are not
> the old lead must be re-enrolled — which is the rule §14 and §8.4 already state for an unreachable
> member, now reached for a second reason.

> **Amended 2026-08-20 — a peer's `ca` list holds AT MOST TWO certificates, and the second is named
> by a warrant.**
>
> The rule above becomes: **its lead's certificate, plus at most one more — the deputy named by a
> warrant this peer has verified against that same lead's key** (§18.5). Every other reading
> of a warrant leaves the list at exactly one anchor, which is the pre-amendment behaviour: a missing,
> malformed, foreign, unsigned, expired or revoked warrant, a certificate that is not the one the
> warrant's fingerprint names, or a warrant naming this peer itself or its own lead. **Never fewer
> anchors than before** — the lead's own certificate is never in question and is never dropped, so an
> existing lead's handshake is unaffected and this is not a wire change.
>
> **The boolean does not survive a second anchor, so it is not used with one.** With one anchor,
> `transportPinned` named a unique member and was sufficient rather than lossy. With two it names
> *one of two*, and Bun still exposes no accessor for the certificate a caller presented — so reading
> it as "the lead" would let a deputy that merely completed the handshake be taken for the lead on
> every route. **A two-anchored peer therefore resolves its caller by SIGNATURE, never by the
> transport's boolean:**
>
> - **Every lead→peer dial carries a dial attestation** (§8.6): base64 ECDSA-P256-SHA256 over a
>   domain-tagged string binding the method, the path, the timestamp and **the member being dialled**,
>   in `X-Crew-Dial` beside the existing `X-Crew-Timestamp`. It covers no body, so a streamed upload
>   (§13) stays a stream and it can therefore ride *every* route rather than a closed set.
> - **Identity is whichever anchored certificate verifies it** — the pinned lead's, or the deputy's.
>   A verified §8.6 *request* signature still wins outright where one is present; it is the more
>   specific claim.
> - **An unattested request is refused** on a two-anchored peer, whoever it claims to be from. A
>   listener that cannot tell its two callers apart must not guess.
> - **A single-anchor peer is unchanged, byte for byte** — the boolean still resolves to its lead, an
>   unattested dial is still admitted, and no crew that has never named a deputy sees any of this.
>
> **This is additive, and the reason is the ordering.** The only lead that can face a two-anchored
> peer is a post-amendment build, because a second anchor exists only where a warrant was issued and
> pushed — and only a post-amendment lead can issue one. So there is no build that could be locked out
> by the requirement that did not create it. An older *peer* ignores the extra headers and loses
> nothing it had.
>
> **What a second anchor buys a compromised deputy is therefore a completed TLS handshake and nothing
> behind it.** Every route this specification defines refuses a caller admitted as the deputy; the
> takeover and witness routes will declare themselves as accepting one, and until they exist the set
> is empty. §8.5's mitigation still applies to what a takeover would grant — *make the deputy the
> second machine you most trust* — but it is no longer load-bearing for the pre-takeover case.

### 8.2 Enrollment — `collie join <lead-address> <token>`

Run **on the peer**, once.

1. The operator mints a token on the lead (`collie crew invite`). The token is **single-use** and
   **short-lived** (10 minutes).
2. The peer dials `<lead-address>`, presenting the token. The token authenticates *the exchange*, and
   nothing after it.
3. The handshake transfers, and both sides persist:

   | Item | Direction | Persisted by |
   |---|---|---|
   | Peer's certificate **and** its fingerprint | peer → lead | lead (pinned) |
   | Lead's certificate **and** its fingerprint | lead → peer | peer (pinned) |
   | Crew secret | lead → peer | both |
   | Crew identity (crew id + human name) | lead → peer | both |
   | Peer's member id (minted by the lead) | lead → peer | both |
   | The address the lead will dial, and the address the peer will listen on | negotiated | both |

   > **Note, added 2026-09-09 (1.7.0). The default human name changed.** A crew minted without
   > `--name` is called `collie crew`; before 1.7.0 it was `collie pack`. The field itself is
   > unchanged. The name is display data keyed by the crew id, and a crew that already has a name
   > keeps it.

4. The lead's roster gains the peer; the peer's roster gains exactly one entry — its lead.

   > **Note, added in 1.25.0. A name that is already taken is refused, not suffixed.** The `label` in the
   > enroll request is the member id the joiner asks for. Before 1.25.0 a lead whose roster already held
   > that id minted `<label>-<random>` instead, so a second `lodge` joined as `lodge-x7k2` and two
   > rows read alike. A 1.25.0 lead now refuses a **new** member whose label is the lead's own display
   > name (the short hostname, `servers[0].name`) or an enrolled member's id, compared without regard to
   > case and as the member id the label would become. The answer is **`422`** with the body
   > `{ "error": "<sentence>", "code": "label_taken", "label": "<the name asked for>", "takenBy": "lead" | "member" }`.
   > `error` is the sentence to show the operator: it names the taken name and says to pass
   > `--label <another name>`. The answer is **ADDITIVE-OPTIONAL** (§7.1): it is a new refusal on a path
   > that already refuses, `CREW_PROTOCOL_VERSION` stays 2, and the success answer is unchanged. A joiner
   > that predates 1.25.0 reads any non-401, non-409 status as "the lead answered HTTP 422" and exits
   > non-zero; 422 is used instead of 409 because those joiners read every 409 as a protocol mismatch.
   > The refusal comes after the token is checked, so it tells an unauthenticated caller nothing, and the
   > token is **spent** (it is single-use whatever follows, step 1), so the operator mints a fresh invite.
   > A member that joins again with the same fingerprint keeps its id and is never refused. An older
   > lead keeps the suffix behaviour.

   > **Note, added in 1.29.0. The words an address keeps are no machine's name.** `local` (this machine,
   > on every bridge), `all` and `here` are words of the walky address grammar, so a member id that is
   > one of them would name another target: on the lead, `local/<pane>` is the lead's own pane. A label
   > that becomes one of them is refused with the same `422` and `"takenBy": "reserved"`; no path mints
   > such an id; a member that joins again under one gets a fresh id; and a member already enrolled under
   > one is refused at admission with the uniform `401` (the store is not rewritten) and named once in the
   > bridge's log at boot, with `collie crew remove <id>` as the way out.

**`<lead-address>` is whatever the operator can reach.** Any network: tailnet, LAN, WireGuard,
someone else's overlay, an SSH tunnel. Collie owns authentication; **the operator owns reachability**.
There is no discovery, no enumeration, and no overlay-network integration — ever.

> **Note, added 2026-08-13 — what a lead advertises when the operator does not say.** The address a
> lead hands a joiner (`collie crew invite`, `collie crew add`, `collie promote`) is resolved in this
> order: an explicit `--address`, taken verbatim; then `COLLIE_PUBLIC_URL`, reduced to its origin
> (scheme + host + port — the crew link mounts at `/crew/v1/*` off it, so a path is dropped with a
> warning, and a value that does not parse warns and falls through); then this node's Tailscale name.
> A machine whose real ingress is a reverse proxy (docs/deployment.md Variant C/E) therefore states that
> ingress once in config instead of on every invite — a derived tailnet name is silently undialable
> from a peer under a one-way tailnet ACL, and nothing in the enrollment names that as the cause. **A peer's
> own listener address is never taken from `COLLIE_PUBLIC_URL`**: a peer publishes no front door (§3,
> ADR 0013), and a public URL is a front door by definition.
>
> **Amended 2026-10-02.** The derived front door is spelled `https://<name>` when it is published on 443,
> never the bare name: `collie join` reads a portless, schemeless address as the lead's own listener,
> `https://<host>:8787`, which a lead behind `tailscale serve` does not answer on. A front door on another
> port stays `<name>:<port>`. A joiner's `--address` is the other direction and is checked: it must be
> `host:port` (the same rule `collie crew set-address` applies), because a portless one is dialled on 443.
> An `https://host:port` override is accepted for compatibility and stored as `host:port`.
>
> **Amended 2026-10-30.** A typed port is kept as typed, including `:443`: `collie join host:443` dials
> `https://host` on 443, and only an address with no scheme and no typed port falls back to :8787. A
> `COLLIE_PUBLIC_URL` on 443 is printed by `crew invite` as `https://<host>`. `crew invite` also waits until
> the restarted lead answers `/api/health` (30 s at most) before it prints the token.

> **Amended 2026-08-07 — what actually authenticates an enrollment, stated rather than implied.**
>
> **The token and the payload. Not the transport. Trust-on-first-use, at the moment of `join`.**
>
> This was always true and used to read as though mutual TLS covered it. It cannot: enrollment is
> answered by the **lead**, whose surface sits behind a TLS-terminating front door, so no client
> certificate reaches the process (§8.1's amendment). And it could not be otherwise even in
> principle — at this instant the joiner is pinned by nobody, which is the entire reason an
> enrollment exchange exists.
>
> So the guarantees are exactly these, and no more:
> - the **single-use, ten-minute token** the operator carried out of band is what vouches for the
>   certificate in the payload;
> - the **certificate travels with its fingerprint**, and each side refuses a payload whose
>   certificate does not hash to the stated fingerprint — so what is pinned is provably what the
>   sender will present, and a pin can never be persisted in two disagreeing halves;
> - **the certificate itself is transferred**, not only its hash. A hash cannot be enforced: BoringSSL
>   anchors on certificates, and Bun offers no fingerprint-pinning hook. A member holding only a hash
>   could compare a pin it had no way to check.
>
> Everything *after* the exchange is two-factor (§8.1, §8.6). The exchange itself is one factor, on
> purpose, and it is the operator's ten-minute window that bounds it (§8.5).

> **Note, added 2026-08-07 — the lead must be restarted after an enrollment, and is told to be.**
>
> The enrollment lands in the **running** lead's trust store, through the lead's own
> `/crew/v1/enroll`. That store is read **once per process**, at boot: the mode, the roster the lead
> sweeps and the pinned `ca` a peer's listener enforces are all built from that one read. So a lead
> that answers its first `collie join` persists the peer and goes on merging nothing until it
> restarts. `collie crew invite` restarts the lead so it can *answer* the invite; the enrollment
> arrives afterwards, and no restart follows it.
>
> **v1 does not re-wire in place, and this is the decision, not an omission.** Re-reading the store
> into a live process would mean a second startup path running concurrently with the first — and
> `server.reload({tls})` does not swap a pinned `ca` at all (M4/08's transport investigation), so a
> peer's own listener could not be re-pinned without dropping the port. What v1 does instead is
> refuse to be silent about it:
>
> - the bridge records the roster it wired at boot in `<stateDir>/crew-runtime.json`
>   (`bridge/crew/staleness.ts`), and **logs** when a membership change lands under it;
> - `collie crew status` compares that marker to the store and prints **"enrolled but INACTIVE"**,
>   naming the members that are enrolled and not being served, and the `collie restart` that fixes it;
> - `collie join` ends by naming the same restart, **on the lead** — the joining machine restarts
>   itself, and it is the only party in a position to tell the operator about the other side.
>
> The marker is written only by an instance that **has** a trust store, so §11's zero-tax contract is
> untouched: solo still writes nothing.

> **Amended 2026-08-08 — the invite carries the lead's fingerprint, so the lead is authenticated to
> the joiner (closes F1).**
>
> The 2026-08-07 amendment above admitted the gap plainly: the exchange authenticates *the joiner to
> the lead* (the token) and pins the lead trust-on-first-use, with **nothing authenticating the lead
> to the joiner**. A man-in-the-middle on the enrollment path — or a mistyped/rebound `<lead-address>`
> — could capture the token, relay it to the real lead as its own enrollment, and answer the joiner
> with its *own* certificate as "the lead", pinned permanently in both directions.
>
> The fix is the Syncthing model: **the operator-carried token is now `<token>.<lead-fingerprint>`**,
> where the suffix is the lead's own certificate fingerprint (public material). The wire is unchanged —
> `EnrollRequest.token` is still exactly `<token>`, and the lead still stores only its hash — the
> fingerprint travels only in the operator's out-of-band paste. **`join` refuses a lead whose
> certificate does not hash to the invited fingerprint, before anything is pinned or persisted**, and
> **fails closed on an old-format token that names no lead**. It is the fingerprint, not the transport,
> that authenticates the lead — so `http://` remains allowed on a trusted network.

> **Amended 2026-08-10 — `join` refuses `http://` without `--insecure`.**
>
> The enroll exchange carries the invite **token** to the lead and returns the **crew secret** to the
> joiner. Over a plaintext hop both cross the wire in the clear, so an on-path attacker who reads the
> token can self-enroll **their own certificate** as a member — the lead admits on the token alone —
> before the honest joiner spends it, and walks away holding the crew secret and a pinned link. F1's
> fingerprint pin (above) authenticates the *lead to the joiner*; it does **not** defend the lead
> against a token-thief racing the spend. So `collie join` now **refuses an `http://` address unless
> the operator passes `--insecure`**, making the trusted-hop assumption explicit rather than implied.
> A scheme-less address is treated as `https://`, and an unreachable one whose scheme was assumed says
> so. The wire is unchanged and `CREW_PROTOCOL_VERSION` is not bumped.

### 8.3 Secrets never touch argv

`ps -eo args` and `/proc/<pid>/cmdline` (mode 444) are world-readable — this is not theoretical; it is
the concrete failure recorded in [ADR 0001](./.adr/0001-one-managed-front-door.md). Therefore:

- Tokens and the crew secret are read from **stdin or a 0600 file**, never from a command line
  argument and never from a long-lived process's environment. `collie join <lead-address> <token>` is
  written that way for readability; the token argument accepts `-` (stdin) and `@<path>`, and the
  literal form warns.
- At rest, crew material follows the discipline `push-subscriptions.json` already uses: atomic
  temp-file-then-rename, **file 0600, directory 0700** (`bridge/push.ts:187-192`), under `stateDir`
  (`bridge/config.ts` `resolveStateDir`: `COLLIE_STATE_DIR` ?? the user state dir).

### 8.4 Rotation — `collie crew rotate`

Run on the lead. Reissues the crew secret and distributes it to every **reachable** peer in one
operation.

- **There is no grace window and no rollback secret.** The old secret stops being accepted the moment
  rotation completes on a member. A rotation whose whole point is to invalidate a leaked value cannot
  keep honouring it for a stated period.
- **Order follows from that.** The rotation lands on the lead **first**, so the lead never hands out a
  value it does not itself hold; distribution then dials each peer with the *superseded* secret, which
  is the one that peer still checks. Between the two steps the lead's ordinary poll of an undelivered
  peer fails — one interval of `stale` (§10.2), which is the price of not keeping a leaked value alive.
- **A peer offline during rotation is dropped to `unenrolled`.** The lead marks it so; the peer, next
  time it is dialled, fails both factors and stays quiet. Recovery is deliberate and explicit: the
  operator runs `collie join` on that peer again with a **fresh token**. There is **no grace window**:
  any peer offline at rotation time is dropped and must re-join, and that is precisely the cost the
  remedy for a suspected secret leak — `collie crew rotate` — pays to invalidate the leaked value.
- `collie crew status` shows, per member, whether it has picked up the current secret — rotation is
  not "done" as a fire-and-forget; it is a state you can read.
- **`collie leave`** (on a peer) drops its roster entry and its pinned material; on the lead,
  `collie crew remove <member>` unpins and forgets. Either side alone is sufficient to end the link —
  a lost disk on one end is handled by removing the member on the other.

### 8.5 Threat model

Stated plainly, because a crew link is remote shell access to a second machine.

- **A compromised peer** reaches: the crew secret (so it can authenticate to the lead as a member) and
  its own machine's terminals, journal, uploads and audit. It **cannot** impersonate another peer —
  pinning is pairwise, and the lead dials a pinned certificate, not a name. It can serve the lead
  arbitrary snapshot and pane content, which the lead renders; that content is already treated as
  attacker-influenceable and rendered as React text nodes under a strict CSP
  (`bridge/server.ts:77-80`, `ARCHITECTURE.md` §6).

  **The promotion path used to reach past "its own machine". It is closed; the attack is kept here
  because the closure is only legible against it (F2, amended 2026-08-08, closed 2026-08-11).**
  Until this amendment, `POST /crew/v1/lead` (§14) accepted a signature-verified **self-claim** from
  **any** enrolled member with **no operator consent on the receiving lead** — the wire could not tell
  an operator-run `collie promote` from a compromised peer running the same verb
  (`bridge/crew/router.ts`, `newLead`). The signature authenticates *which member* is claiming, never
  *that an operator willed it*. Two consequences followed, and neither was contained by "its own
  terminals":
    - **(a) Denial of service against the crew.** The claim forced a leadership change no operator
      consented to: the current lead demoted itself on disk and handed the claimant the **full roster** —
      every member's certificate and address (`demoteSelf`, `router.ts:~449`) — and the front door moved.
    - **(b) The former lead's terminals.** The demoted lead is pinned to the claimant in that same
      write, so after its **next restart** it comes back a peer of the attacker, which then drives the
      **former lead's** panes, journal and uploads — the reach this section otherwise reserves to a
      compromised *lead*, had from a single compromised *peer*.

  **What closes it (§14, [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)): promotion is a
  confirm on the receiver, not a command from the claimant.** The demotion needs the old lead's
  operator. `newLead()` on a leading collie demotes only if a **live handover approval** — minted on
  that machine by `collie crew approve-promote <member>`, ten minutes, single-use — names the
  claimant *and* matches the pinned member's fingerprint, and consumes it in the same committed
  transition. An unapproved claim is refused (§14), so (a) and (b) both require an operator at the
  keyboard of the machine being taken from. The approval is **not a secret**: the claim is already
  signature-authenticated (§8.6), so consent only has to name *who* may take over.

  **The peer branch was never the reachable hole, and the transport already closes it.** A peer
  re-pins a new lead only from a claim its listener let through, and a peer's listener pins
  `ca: [<its lead's certificate>] · requestCert · rejectUnauthorized` (§8.1's 2026-08-07 amendment)
  while its roster holds exactly one member — so the only caller that reaches a peer's adopt branch is
  the peer's own currently-pinned lead's self-claim, which a re-pin already collapses to a no-op. A
  promoted *new* lead is refused at the TLS handshake, not by the route. There is no live peer-re-pin
  path in v1's topology for a signature to close; the route-level rule a broader topology would need
  is reserved, not built (§16).
  **The residual, stated plainly.** A compromised peer can still spend an approval the operator armed
  for it inside that ten-minute window, and can still deny service to itself. A compromised **lead**
  is unchanged — see the next bullet; nothing here constrains the machine that holds the keys to
  everything. And `--force` (§14) strands every peer: a promoted lead a peer does not pin is refused
  at that peer's handshake, and re-enrollment is the recovery path §14 and §8.4 already name.

  **WalkyTalky reaches past "its own machine", by design.** A peer can send a WalkyTalky message to an
  agent pane on any other machine of the crew, through the lead. The message carries the peer's
  signature, so the receiver knows which machine sent it, and it arrives as a peer's words: the pane
  gets one header line, and the agent reads the body as the output of a command, not as its operator's
  instruction. What the receiving agent then does is that agent's judgment, with the operator's rights
  on its machine. So "its own machine" is the limit of what a compromised peer can do on the wire by
  itself. It is not the limit of what it can ask another machine's agent to do. `COLLIE_WALKY=off` on a
  machine refuses every message for its panes.
- **A compromised lead** reaches **everything, on every member**. This is total, and it is inherent:
  the lead holds the crew secret and a pinned link to every peer, and its whole job is driving
  terminals. **The lead is a lateral-movement hub by construction.** Naming it is the mitigation
  available at this layer; the operator's mitigation is to make the lead the machine they most trust.
- **A stolen enrollment token** buys one enrollment, within 10 minutes, and only from someone who can
  reach the lead's address. It never buys steady-state traffic — the token authenticates the exchange
  only. It is single-use: a token spent by an attacker is a token that visibly fails for the operator.
- **An on-path attacker over `http://`** reads the token and the returned crew secret in the clear, and
  can self-enroll their **own** certificate as a member before the honest joiner spends the token (the
  lead admits on the token alone; F1's fingerprint pin authenticates the lead, not the joiner). This is
  why `collie join` refuses an `http://` address unless the operator passes `--insecure` to own the
  trusted-hop assumption explicitly (§8.2).
- **Someone who reaches a peer's crew port with neither factor** learns that something is listening and
  speaks TLS. No PWA, no version banner, no member id, no distinction between refusal causes (§8.1).
- **Local uid reach.** `ARCHITECTURE.md` §6 already documents that every uid in the host's network
  namespace can reach `127.0.0.1:$COLLIE_PORT`. The crew prefix rides that same port; it adds no new
  port, and it is *harder* to use than the existing surface, because it requires two credentials that
  a local uid does not get for free. The `/api/*` surface remains the softer target on that machine,
  and the device gate remains its answer.
- **`tailscale whois` is an optional extra, never a factor.** A `COLLIE_TRUSTED_USER`-shaped narrowing
  on top of a gate that already holds without it (`bridge/server.ts:1144-1149` is the existing shape).
  It is never discovery and the model never depends on it.

### 8.6 Signed membership requests (added 2026-08-07)

The peer → lead direction cannot pin at the handshake (§8.1's amendment), and the two requests that
travel it are the most consequential in the protocol: `leave` removes a member from a roster, and
`lead` moves the crown (§14). The crew secret is **crew-wide**, so with it alone any member could
speak for any other. The second factor is therefore re-established over material both sides already
pinned — no new key, no new trust, the same guarantee the handshake gives the other way.

**`POST /crew/v1/leave`, `POST /crew/v1/lead`, `POST /crew/v1/warrant`, `POST /crew/v1/walky`, `POST /crew/v1/walky/who`
and the three `POST /crew/v1/hill/*` routes (§22, added in 1.29.0) MUST carry a signature.**
`GET /crew/v1/hello` MAY, and does when a verb sends it, so `collie crew status` and `collie
reconnect` can probe a lead at all. (`warrant` joined the set on 2026-08-20: §18.12's deposition
travels peer → lead, into a listener that pins nothing inbound. `walky` joined it on 2026-10-17: a
member's walky talky message travels the same direction, and the signature is what names the member
that sent it, §21. `walky/who` and the three Hill routes joined it in 1.29.0 for the same reason: each
travels member → lead, and the lead takes the member from the signature alone, §22.) Nothing else may: the proxy surface
(§5) runs lead → peer over a pinned handshake, and hashing a body to verify a signature there would
pull a streamed upload (§13) into memory on the security path. `/crew/v1/enroll` cannot — at that
instant nobody has pinned the caller (§8.2).

- **`X-Crew-Signature`** — base64 ECDSA-P256-SHA256 over the canonical string, made with the private
  key behind the sender's **pinned** certificate and verified with that certificate's public key.
- **`X-Crew-Timestamp`** — epoch milliseconds, decimal.
- **The canonical string**, exactly:

  ```
  <METHOD>\n<path>\n<sha256(body) hex>\n<timestamp>
  ```

  Four fields, each closing one substitution: the **method** so a signed `POST` is not replayable as
  something else; the **path** so a body cannot be moved from `leave` to `lead`; the **body digest**
  because §14's claim lives *in* the body; the **timestamp** so a capture cannot be re-stamped
  forward. The **query string is deliberately absent** — no signable route takes one, and signing a
  value no route reads is a rule that silently stops holding the day one does. The **host is absent
  too**: an address is a hint the operator may re-point (§4), and binding a signature to it would
  make roaming a signature failure.

- **Skew: ±5 minutes**, both directions. A future timestamp is refused as firmly as a past one —
  parking a captured request for later is what a future stamp buys.
- **Replay: strictly monotonic per member.** A timestamp must be **greater than** the last one this
  collie admitted from that member; the floor is persisted (`TrustedMember.signedAt`), because a
  counter that resets on restart is no counter and every membership verb restarts this collie. The
  floor moves **before** the request is handled. It is advanced only for the membership routes, which
  are the state-changing ones — a replayed `hello` changes nothing and is bounded by the skew window.
  `walky` does not advance it either (§21): its message id is its replay key, and a replay inside the
  window is answered with the receipts already stored and types nothing. A member may send several
  messages close together from two panes, and a floor would refuse the later of any two that share a
  stamp.
- **A failure at any step is the uniform 401** of §8.1 — indistinguishable from a wrong secret, an
  unpinned certificate, or an unknown member. The signature is checked **before** the timestamp, so a
  caller who cannot sign learns nothing about this collie's clock or about what it has already seen.
- **The body has a cap per route, read before the body is** *(added in 1.29.0)*. The body is read
  whole before the signature is checked, because its digest is signed. So each signable route has
  one most-bytes value (`SIGNED_BODY_CAPS` in `bridge/crew/router.ts`): `leave`, `hello` and
  `walky/who` 64 KiB; `lead`, `warrant` and `takeover` 1 MiB; `walky` 256 KiB; `hill/media` 3 MiB;
  `hill/post` 64 KiB; `hill/op` 4 KiB; `tricks/propose` 8 MiB. A declared `Content-Length` over the cap is refused before one
  byte is read. A body with no declared length is read only up to the cap. Either way the answer is
  `413` with `{ error, code: "body_too_large" }` and the protocol header, audited as `crew.refused`
  with the factor `body-too-large`. It names no member, because nothing was admitted yet. Each cap is
  many times what the route sends today: the largest walky talky message, 4,000 characters of body
  with its space line and every label at its maximum, is under 40 KiB as JSON, and a roster carries
  about 1.5 KB per member. A request without the signature header is never read here, as before.
- **What needs no body is checked before the body is read** *(added in 1.29.0)*. The crew secret
  (`Authorization`) is compared first: admission refuses every request without it whatever its
  signature says, so a signed request with a wrong or absent secret is the uniform 401 (audited with
  the factor `secret`) and not one byte of its body is read. A `X-Crew-Timestamp` that is not a
  timestamp is the uniform 401 there too. The skew window is still checked after the signature, as
  above. Telling "read" from "not read" apart only says whether a guessed secret is right, and the
  secret is 256 random bits.
- **At most 4 large signed bodies are read at once, and at most 4 uploads beside them** *(added in
  1.29.0)*: the routes whose cap is over 256 KiB are counted, `hill/media` in its own count
  (`SIGNED_MEDIA_READS_MAX`) and `lead`, `warrant` and `takeover` in another (`SIGNED_READS_MAX`, both
  in `bridge/crew/router.ts`). `tricks/propose` has a third count of its own, 2 at once
  (`SIGNED_PROPOSE_READS_MAX`), and its body must arrive within 60 seconds (`PROPOSE_READ_MS`); a body
  that does not is `400` with `code: "body_unread"`, and its slot is free again. A member's uploads, stalled or not, therefore never turn away the crew's
  own lead, warrant or takeover calls, and at most 16 MiB sits unverified in memory. One more in a full
  count is answered `503` with `Retry-After: 1` and `{ error, code: "signed_reads_busy" }`, its body
  unread, audited as `crew.refused` with the factor `signed-reads-busy`. The routes with a smaller cap
  are not counted. A member reads the 503 as a dial that did not land. A body whose stream breaks off
  gives its slot back and is answered `400` with `{ error, code: "body_unread" }`, audited with the
  factor `body-unread`.

**The warrant is a SECOND signed object under the same key** (§18, added 2026-08-20). It reuses these
primitives unchanged — base64 ECDSA-P256-SHA256, made with the signer's own key and verified against
the certificate the reader already pinned — and it is a *different canonical string*, never a
different algorithm and never a different trust anchor.

The two are kept apart **structurally**, by a fixed domain tag in the warrant's first field
(`collie-crew-warrant-v2`), rather than by the field-count disjointness the four-field string above
relies on. That disjointness is real but it degrades with every signed object added, and the key is
genuinely shared: a lead signs `hello` probes, `leave`, `lead` *and* warrants with one private key. A
tag makes the property structural and costs one string. **Retrofitting the request string above is
deliberately NOT proposed** — it is deployed, and changing a canonical string is a flag day inside
§7's exact-match window. The tag is for new objects; §16's reserved signed handover should take one if it
is ever built.

#### The dial attestation — a THIRD signed object, and the lead→peer direction's identity *(added 2026-08-20)*

**Every lead → peer dial carries one, on every route, unconditionally.** It is what a two-anchored
peer resolves its caller from (§8.1's amendment), and it is a *third* canonical string rather than a
reuse of the four-field one above, for two reasons that are both load-bearing:

1. **The body cannot be hashed here.** A proxied write streams `req.body` straight through — up to
   10 MB of multipart, never buffered on the lead (§13). Signing a digest would mean buffering every
   upload in the lead's memory on the security path, which is the exact trade the closed
   `MUST carry a signature` set above was drawn to avoid. So this string omits the body, and what it
   claims is **identity, not integrity**: body integrity on this hop is the pinned mutual TLS's, and
   the attacker it closes — a compromised deputy read as the lead — cannot produce the lead's
   signature over any string at all.
2. **The four-field string names no RECEIVER**, and its own text says a broadening of who-pins-whom
   MUST bind one. A two-anchored peer *is* that broadening: the lead dials the deputy exactly as it
   dials every other member, so the deputy legitimately holds lead-signed traffic and could otherwise
   present it at a sibling peer.

- **`X-Crew-Dial`** — base64 ECDSA-P256-SHA256 over the string below, beside the existing
  `X-Crew-Timestamp` (one stamp per request; one request makes one freshness claim).
- **The canonical string**, exactly — five fields behind the same kind of fixed domain tag the warrant
  carries:

  ```
  collie-crew-dial-v2\n<METHOD>\n<path>\n<timestamp>\n<the member being dialled>
  ```

- **Skew: the same ±5 minutes.** **The replay FLOOR is deliberately not applied**, and that is not an
  omission: the lead dials several members concurrently within one millisecond, so a monotonic floor
  here would refuse all but one of every sweep. What bounds a captured dial instead is the receiver
  field — the only party positioned to capture one is the receiver itself, and the receiver is the
  only collie it verifies at.
- **A failure at any step is the uniform 401**, indistinguishable from every other refusal.

---

## 9. Reads — what is proxied, what is merged

**Exactly one route is merged. Everything else is proxied byte-for-byte**, except that the lead masks
the secrets in the text answers it relays (§9.1, "The lead masks a member's text").

### 9.1 Proxied reads (pane mirror, history)

The lead forwards the request to the owning peer and returns the peer's response **unmodified**:
status, body bytes, `content-type`, and — critically — **`etag`**. The one change it may make to a
body is the secret mask below, and that change keeps the status and salts the ETag with the mask's
version.

- `If-None-Match` from the phone is passed through to the peer.
- **Compression is hop-local, and the member hop is gzipped** *(changed in 1.30.0, ADR 0161)*. On
  every crew request the lead sends `Accept-Encoding: gzip`, never the phone's value, and its runtime
  inflates a gzip answer as a stream: measured on Bun 1.4.4, a read cut at 2 MB peaks at about 100 MB
  whether the answer inflates to 32 MB or to 1 GB. The size limit below counts the inflated bytes, so
  it holds in one place for every encoding. The runtime leaves the member's `content-encoding` and
  `content-length` on the inflated bytes; the lead copies neither to the phone. Every released bridge
  compresses only gzip and only when the request names it (since 0.10.0), so no version moves.
- **A slow, stuck or broken member cannot stall or bloat the lead** *(added in 1.30.0)*. Every crew
  machine is the operator's own and the link is pinned mutual TLS (§8.5), so these limits are written
  for a member that fails, not for one that attacks. Two limits, on the bytes the lead reads:
  - **Size:** 2 MB for a body the lead parses itself (the sweep, hello and every other JSON call), 32 MB
    for every other answer (a forwarded read or write, a log page, a blob). Past it the read fails.
  - **Time:** the call's budget (§10.1) ends at the headers. A body the lead reads itself then ends by
    a total deadline of three times the budget from the start of the dial (3.6 s on the sweep), so a
    stuck member never holds the sweep. A forwarded answer that is read in full before it is of any use
    (every route but a blob, a file's picture and a project picture: the lead masks or merges it, or
    the phone parses it whole) ends by 8 s, or the route's write budget when that is longer. The number
    is a choice: the phone itself gives up on a read after 6 s (a poll) or 10 s (History, a file), and
    8 s leaves the lead 2 s for the mask. An honest whole answer that needs more is cut, for example a
    32 MB History over a link slower than about 4 MB/s; the fix for that is smaller reads (pages), never
    a longer deadline. A download that streams on to the phone ends when no byte came for 10 s while the
    phone waited for one, and in any case after 10 minutes: the largest answer, 32 MB, needs about
    55 KB/s to arrive inside it.
  - **Memory:** past 4 MB a masked answer waits for the lead's one large-read slot before it reads on,
    and keeps it until its mask is done, so at most one such answer is held and masked at a time. It
    waits inside its own deadline and the phone's signal; ordinary answers stay below 4 MB and never wait.
  - **The phone:** its request signal rides the dial, so a phone that goes away ends the member's read.
    A write the member may have received still answers `write_outcome_unknown`, and its audit line says
    `caller_left`, not a lost link.

  Past a limit the member's stream is cancelled and the request aborted. A body the lead reads ends as
  an unreachable peer (a cut on the clock counts as the lead's own time-out, §10.4), and so does a
  masked text answer, which the lead reads whole before the phone gets a byte. A body already streaming
  to the phone breaks off there with an error, never as a short body that looks whole, and the lead
  logs that the answer was cut. Nothing on the wire changes.
- **A peer never follows a redirect** *(added after 1.29.1)*. This holds for every crew dial, the
  lead's to a member and a member's to its lead, and for the enrollment POST of `crew join`. No
  collie answers a crew route with a redirect, so a 3xx other than `304` is a peer that answers
  wrongly: the dial is `unreachable`, its body is not read, and the reason names the target's origin
  only (scheme, host, port, printable ASCII, cut to 80 characters). A followed hop would carry the
  request, its body and the crew headers to an address the far side picked, and pass that address's
  answer off as the peer's. A forwarded read therefore answers the phone as a member out of reach
  does, never with a `Location`. `CREW_PROTOCOL_VERSION` does not move: a correct peer never
  redirected.
- **The lead→phone hop is compressed by the lead itself**, on the phone's own `Accept-Encoding`, as a
  **stream transform** over the identity bytes (`CompressionStream("gzip")`) — the transform itself
  never buffers (a text answer the lead masks is held once, for the mask, below). It applies to JSON and text bodies with a body to send;
  a `304`/`204` and a non-compressible type stream through untouched. When it applies, the lead sets
  `content-encoding: gzip` and merges `accept-encoding` into the peer's `Vary` (setting it when the
  peer sent none) — the same negotiation, and the same `Vary`, a local route already declares
  (`bridge/http-cache.ts`). This is a **lead-side** behaviour only: the peer surface is unchanged.
- **"Unmodified" means status, decompressed-equivalent body bytes, and the ETag — never a transfer
  encoding.** The ETag names the identity bytes on both sides of the lead, which is why compressing
  this hop cannot invalidate it (ADR 0023). `content-length` is never copied, and is absent on a
  compressed hop by construction — a transform cannot know it, and the emitting server frames the
  bytes it actually writes.
- A peer's `304` is returned to the phone as a `304`, with the peer's `etag` echoed. RFC 7232 §4.1 is
  satisfied by the peer's own existing code path (`bridge/server.ts:467-478`).
- The ETag on a proxied read therefore means what it has always meant: *the peer's assertion about its
  own body*. The lead adds nothing to it and must not recompute it — `computeEtag()` is a hash over a
  body (`bridge/http-cache.ts:16-19`), so re-hashing an identical body would be a no-op at best and a
  silently-different value across a version skew at worst.
- The 304-skips-the-transfer win (`bridge/server.ts:460-462`) is preserved end to end, which is the
  entire reason proxying is byte-for-byte rather than parse-and-re-emit.

**The lead masks a member's text** *(added 2026-10-08, 1.18.0)*. Every collie masks known secret
shapes in the text it sends a phone (`bridge/redact.ts`, `COLLIE_REDACT`, on by default), and a
member does so for its own answers. A member one release behind does not, so a lead with the mask on
masks five answers again before the phone reads them: the mirror (`pane/:id`), `history`, `chat`,
and `changes` and `files`, asked by pane or by workspace. It uses the functions its own routes use
for the same answers (`bridge/answer-mask.ts`, through `bridge/crew/mask.ts`), so a member's answer
is masked exactly as the lead's own would be, whatever the member's version. Nothing changes on the
peer surface, and `CREW_PROTOCOL_VERSION` does not move.

- **Only a `2xx` with a body is read.** A `304` has none, and an error answer carries no session text
  on either side, so both stream on as themselves. Every other route, `files/image` and `blobs`
  included, is never read on the lead: a picture is bytes, not text.
- **The mask is idempotent.** A masked span becomes `•` marks, which no pattern matches, so masking a
  masked body changes nothing. A body a 1.18 member already masked is re-serialised with
  `JSON.stringify`, the member's own serialiser, and comes back byte for byte. An answer with nothing
  to mask (`available: false`, a listing, a commit list) is passed on as the member's bytes, unparsed
  past its shape check.
- **The member's ETag rides on, salted with the mask's version.** The lead appends `~m<N>` inside the
  quotes (`"abc"` becomes `"abc~m1"`), where `N` is `MASK_VERSION` in `bridge/redact.ts`, bumped
  whenever a pattern is added. The mask is a function of the member's bytes and that version alone,
  so the salted tag still names exactly one body the phone can hold. On the way in, the lead passes the
  member only the phone's tags that carry the current salt, unsalted, and the member keeps answering
  them with its own `304` (salted on the way out, like a `200`). Any other tag is dropped, so a copy
  masked under an older list, or one a 1.17 lead passed on in clear, is fetched again and masked now.
  A tag hashed over the masked body would never match on the member, and every Chat and mirror poll
  would cost a full body. A route the lead does not mask, and every route while its mask is off,
  passes the tag through untouched. `content-length` is never copied, as above, so the new body is
  framed by its own length.
- **It fails closed.** A `2xx` body that is not the answer its route makes (not JSON, or a field the
  mask walks of the wrong type) is never passed on raw: the lead answers `502 answer_unmaskable`
  naming the member (§10.3). A body the link loses mid-read is `503 host_unreachable`.
- **It costs one parse per changed body.** Unchanged polls are `304`s and read nothing. A changed
  body is held whole while it is masked, about 1 ms for a 128 KB mirror and 2 ms for a 200-turn
  History page (measured 2026-10-08), then compressed for the phone as above.
- **Either switch masks.** The lead masks by its own `COLLIE_REDACT`, and the member by its own. Text
  reaches the phone in clear only when both are off.
- **The merged snapshot masks its titles too.** A pane's program-set `terminalTitle` is masked in the
  lead's own snapshot, so the lead masks it on its members' panes in the merged body (§9.2) as well.

A prompt answer bound to the mirror (`expected`, `verifyPromptBinding` in `bridge/server.ts`) is
read off the masked text, and a member compares it with its own mask applied. A member that does not mask therefore refuses such a send as
`prompt_changed` when a secret sits inside the compared lines. That refusal is the safe side, and it
ends when the member updates.

**A blob read is proxied byte for byte, exactly like `history`** *(added 2026-09-09)*. `GET
/api/blobs/<hash>` serves one content-addressed image out of a pi/omp journal's blob store, and that
file sits on the machine whose journal named it — the lead holds no copy and must not fetch one, for
the same reason it does not read a peer's session log. So `?host=` forwards the read and the peer's
answer is re-emitted unchanged, ETag included; the ETag here IS the hash, because the store is
content-addressed, which makes a proxied `304` as strong as a local one. The addition is
additive-optional (§7.1): **a lead without the route never calls it, and a peer without the route
answers `404` to a lead that does** — the same shape a phone gets from a solo collie that holds no
such blob, so the client's rendering of "no image here" covers both without a version check.
`CREW_PROTOCOL_VERSION` does not move.

The phone's per-pane ETag/body cache is keyed by `(host, session, paneId)` (§4) so a `w1:p1` on one
host can never 304 into another host's mirror — the same failure the session component already
prevents (`web/src/lib/api.ts:201-203`).

### 9.2 The merged snapshot

`GET /api/snapshot` on the lead is assembled from the lead's own state plus each peer's
`GET /crew/v1/snapshot`. Two changes to `SnapshotResponse` (`bridge/types.ts:164-186`):

- **`servers?: ServerSummary[]`** — a new **optional** field, following the `update?` precedent
  (`bridge/types.ts:182-184`), **not** the always-present `sessions` precedent (`:175-179`). See §11
  for why the choice is forced.

  ```ts
  interface ServerSummary {
    // The wire spelling is `host=`. `?h=` is the SPA route parameter, which
    // web/src/lib/api.ts translates into `host=` before the request is sent.
    id: string;            // member id (the `host=` value); the lead's own entry is present too
    name: string;          // operator-chosen label
    isLead: boolean;
    reachable: boolean;    // last poll succeeded
    protocol: "ok" | "incompatible" | "unknown";
    protocolDetail?: string; // the peer's refusal reason, verbatim, when incompatible
    lastSeenAt: number;    // epoch ms, stamped by the LEAD on receipt — never the peer's clock
  }
  ```

  `reachable` is not an invention: `SessionSummary.reachable` already models an unreachable member as
  a rendered state with zeroed counts rather than a failed response
  (`bridge/types.ts:133-145`, set at `bridge/sessions.ts:171`). `ServerSummary` is that precedent one
  level up.
- **Every session and every pane is host-tagged.** `SessionSummary` gains `host: string` and the pane
  wire shape gains `host: string`, so the phone can address what it renders. Absent on a solo
  snapshot (§11).
- **A pane may carry `asks`** (additive-optional, §7.1, added 2026-10-12,
  [ADR 0146](./.adr/0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md)): every open ask of a pane
  whose adapter raises them as data, up to the durable agent's 50 per pane. The lead adds no rule for it:
  the merge keeps a pane whole and only stamps `host`, so a member's asks reach the phone as the
  member listed them, and a lead that predates the field passes it through the same way. The lead's
  push guard keys a peer's asks on `(member id, toolCallId)`, so a re-raised question is shown and
  not pushed again; it caps pushes, never the list (§5, "Which bridge sends a push").
- **A pane may carry `turnId`** (additive-optional, §7.1, added 2026-10-12,
  [ADR 0146](./.adr/0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md)): the newest turn
  of a pane whose adapter takes guarded controls, which the phone sends back with a send or an abort.
  The merge passes it through like `asks`, and a lead that predates it does the same.
- **A pane may carry `actions`** (additive-optional, §7.1, added 2026-10-13, M53 spec 07): the belt
  buttons the durable agent of a durable pane lists, at most four, each with an `id`, a `label` and optional
  `icon`, `busy` and `disabled`. The merge passes it through like `asks` and `turnId`, and a lead that
  predates it does the same, so the phone draws no durable agent buttons for a member it cannot read.
- **A pane may carry `instance`** (additive-optional, §7.1, added 2026-10-18): its walky talky
  instance token, four characters of `[a-z0-9]`; the merge keeps it only in that form (§21, "Pane
  instances").
- **A pane may carry `walkyOff: true`** (additive-optional, §7.1, added 2026-11-06): the session
  turned its walky talky off. Only `true` means off; absent reads as on, which is what every older
  member sends. It only shows: the member that owns the pane refuses (§21, "Pane instances").
- **A pane may carry `workspaceNamed`** (additive-optional, §7.1, added 2026-11-10, M98): whether the
  pane's `workspaceLabel` is a name of the space's own, a boolean, sent only when it differs from the
  default `workspaceLabel !== workspaceId`. Absent means the default, which is what every older member
  sends. The lead keeps it only as a boolean and drops anything else. Walky talky reads it to key a
  space: a named space joins the space of the same name on another member, an unnamed one stays on its
  machine (§21).
- **A pane may carry `pins`** (additive-optional, §7.1, added 2026-11-06, M90): how many pins the
  pane's session holds on the member that owns it, a whole number above zero. Absent means none,
  which is what every older member sends and what a session with no pins sends. The lead keeps the
  field only in that form and drops anything else. It only shows: the list and the unpin are the
  member's `pane/:id/pins` route.
- **A pane may carry `account`** (additive-optional, §7.1, added 2026-11-15, M101): the added account
  the pane's agent runs under on the member that owns it, `{ id, label }`, the member's own id and
  label. Absent means the Default account or no account known, which is what every older member
  sends. The lead passes it through untouched, as the `cache` bullet says of a field merge does not
  read. It only shows: the member's accounts are its own, read and changed with `?host=` on
  `/api/accounts`. `CREW_PROTOCOL_VERSION` stays `2`, no new route on the link, no new verb and no new
  header.
- **A pane may carry `blockedBy`** (additive-optional, §7.1, added 2026-11-19, PR 787): `"error"` on a
  pane whose `status` is `blocked` because its program reported that its turn stopped on a failure
  (herdr-core's `state=error`). The status stays `blocked`, so a lead or phone that predates the field
  still shows the pane as needing you. A collie that reads it treats the pane as needing a look, not
  an answer: no ask is open, Load older reads, and its push goes once the pane is seen. The lead keeps
  it only as `"error"` and only on a `blocked` pane, and drops anything else; a pane without it is a
  plain `blocked`, which is what every older member sends. `CREW_PROTOCOL_VERSION` stays `2`.
- **A pane may carry `programStatus`** (additive-optional, §7.1, added 2026-11-25, ADR 0182): the program's
  own OSC 7501 root record, `{ state, kind?, msg?, progress?, app?, title? }`, filled on the Herdr core and
  Rex only. `state` is one of `idle`, `working`, `done`, `blocked`, `error`; `kind` (`permission`,
  `question`, `auth`) rides only with `blocked`; `progress` is 0 to 100 in steps of 10; `msg` and `title`
  are the program's free text, one line, at most 200 and 80 graphemes, with control, format and bidi
  characters removed. It rides beside `status` and `blockedBy` and decides neither: an `error` still goes
  as `blocked` plus `blockedBy: "error"`. Absent means no report, which is what every older member sends.
  The lead cleans the record again by its own rule (mux/program-status.ts) and drops a record without a
  known `state`; a lead that predates the field passes it through untouched, and a phone that predates it
  ignores it. The member masks `msg` and `title` under its own `COLLIE_REDACT`, and so does the lead under
  its own. One gap is accepted: a lead that predates the field does not mask it, so a member with redact
  off reaches that lead's phone with the text in clear, as program-set titles did one release behind.
  `CREW_PROTOCOL_VERSION` stays `2`.
- **A pane may carry `manualUnseen: true`** (additive-optional, §7.1, added 2026-11-15, ADR 0003):
  true when the pane's unseen state came from a manual **Mark as unseen** (`POST /api/pane/:id/seen`)
  rather than an observed turn completion. Absent otherwise, including on every older member. The
  lead keeps it only when strictly `true` and drops anything else; the phone renders it as unseen in
  lists while excluding it from the app icon badge count and notification sweep.
- **A session may carry `label`** (additive-optional, §7.1, added 2026-10-19): the display label
  the member's own operator wrote in its `spaces.toml`. It is display-only: `name` stays the
  session's identity on the link and in every address. The lead keeps it only as a string and runs
  its own cleaning rule over it again (control and format characters out, at most 48 characters), as
  it does for a pane's `instance`; anything else is dropped. A lead that predates the field passes it
  through untouched, and the phone prints the registry name for a member that sends none.

- **A `ServerSummary` may carry `topologySession`** (additive-optional, §7.1, added 2026-12-17):
  names the non-primary session whose own `workspaces` and `tabs` this merged snapshot carries for
  that machine (issue #785 on a peer once fetched, or a named non-primary session on the lead).
  Absent when the machine's `workspaces` and `tabs` belong to its primary session, before a peer's
  non-primary topology arrives or after it goes stale, and from every lead that predates the field.
  A client that reads it scopes `workspaces` metadata and `tabs` ranking strictly to that session so
  another session's panes do not inherit its tab ranks or worktree folding. `CREW_PROTOCOL_VERSION`
  stays `2`.

**The merged `agents` and `shellPanes` run in place order, never by status.** The lead's panes come
first, then each peer's in member-id order. Inside one machine the order is session (when widened,
following that host's `sessions` order with deterministic code-unit tie-break), then workspace
number, then the tab's index in the merged `tabs` list for panes belonging to the session `tabs`
came from (panes of other sessions keep their arrival tab order instead of inheriting another
session's tab ranks), then `tabPosition`, then the pane id (with deterministic code-unit
tie-break). A status change therefore never moves a row. *(added 2026-09-23, session grouping and
tab-order scoping added 2026-12-17; the rule today is
[ADR 0147](./.adr/0147-a-pane-list-keeps-its-place-and-the-footer-holds-views.md); the merge used to sort by
status first.)*

Merging is the *only* place the lead re-serialises. Its ETag over the merged body is **the lead's
assertion about its own merged view**, not any peer's — it necessarily changes when any peer's
contribution changes, and it says nothing about whether a given peer's snapshot changed.

---

## 10. Freshness, partial failure and staleness

### 10.1 Polling (v1)

**v1 is polling. The lead polls each peer's `GET /crew/v1/snapshot` on its own adaptive interval** —
the cadence it already runs (`COLLIE_POLL_MS` 1500 / `COLLIE_POLL_IDLE_MS` 12000,
`bridge/config.ts:212-213`; `ARCHITECTURE.md` §5). There is no events endpoint on Collie's HTTP API
today and v1 does not add one; `events.subscribe` is a *Herdr socket* method (`HERDR_API.md`) and
never crosses a crew link.

- **Peer fetches are concurrent, not serial.** N peers must not add N round trips of latency.
- **Each peer gets a timeout budget strictly below the lead's poll interval** — default
  `COLLIE_CREW_TIMEOUT_MS = 1200` against a 1500 ms poll — so a slow peer can never stall the lead's
  own snapshot. A missed budget is a **stale** poll (§10.4), and the *verdict* that a member is gone
  is decided by a probe on its own budget, never by this one.
- The peer sweep is a *part of* the existing poll, not a second timer. A solo lead runs no sweep at
  all (§11).
- **A member that drips its answer slows the crew's refresh.** *(added 2026-11-19)* The sweep waits
  for every member, and a snapshot body may take up to three times the budget (§9.1, 3.6 s at the
  default 1200 ms). While one member sends its snapshot slowly, each sweep takes that long, so every
  member's state refreshes no faster than once in that time, not once a poll. The member reads as
  unreachable for those sweeps, and the others stay fresh at that slower pace.
- **An input makes the poll hot on both machines.** *(added 2026-10-05)* A `/reply` or `/keys` that
  lands tightens the owning engine to `COLLIE_POLL_MS` for `HOT_POLLS` polls (`ARCHITECTURE.md` §5).
  Forwarded to a member, it lands through the member's own dispatch, so the member goes hot there;
  and the lead tightens its own primary engine too, because the sweep that brings the member's
  answer back rides that tick. Still one interval per engine, re-armed, never a second one.
- **A forwarded WRITE is not a poll, and gets its own budget.** *(added 2026-09-08)* The budget above
  bounds the **sweep**, where a slow peer stalls the lead's own snapshot for every phone watching.
  A write forwarded to a member (§5, §10.3) is one operator's one request, awaited on that request's
  own path, and it asks the member to *do* something: a launch spawns a process and has the
  multiplexer build a tab. Measured in the VM lab on 2026-09-08, that took about 2 s on a zellij
  member and straddled the 1200 ms poll budget in roughly two tries out of three — so the phone read
  `write_outcome_unknown` over a tab that had in fact been created, which is the one outcome §10.3
  exists to keep rare, produced by arithmetic rather than by a fault. Every write route in §5's table
  therefore dials on `WRITE_BUDGET_MS` (`bridge/crew/peer-client.ts`, **5000 ms**), and every
  forwarded **read** keeps the poll budget exactly, bootstrap credit and all. The write budget is
  passed as an explicit deadline, so it spends no bootstrap credit (§10.4) and never enters the
  sweep's budget accounting. It sits well inside the phone's own 20 s mutation deadline
  (`web/src/lib/api.ts`), so the deadline that fires first is still the lead's and the phone still
  gets §10.3's legible answer rather than a dead socket. Lead-local, never on the wire, so it is not
  a version-negotiated value (§7.1).

  **A launch, a tab and a space create dial longer: `CREATE_WRITE_BUDGET_MS`, 18 s** *(added
  2026-11-13, M100 spec 04)*. The member does more on these than one call: the multiplexer's own
  create (5 s), a look in its snapshot when that call timed out (4 s), and for a launch its wait for
  the new shell to draw (5 s) before it types. The 5 s write budget made the lead give up inside the
  member's own wait, read `write_outcome_unknown` over a pane the member then made, and the next tap
  made a second agent. The budget is the member's own bound (`LAUNCH_BUDGET_MS`,
  `bridge/create-confirm.ts`), still inside the phone's 20 s. The member holds one deadline of its
  own on the whole run (`MEMBER_DEADLINE_MS`, 15 s, below the lead's 18 s): past it the member answers
  `write_outcome_unknown` at once and the run goes on, settling its receipt as the pane or as unknown,
  so a repeat with the same id replays, joins or answers unknown. The three routes now take an optional
  `requestId` in the body, like `launch` since 1.19.0 (additive-optional, §7.1; the member keeps a
  receipt per id and answers a repeat with the first pane), and an unknown outcome on the member
  itself is the same 504 `write_outcome_unknown` the lead gives. Lead-local budget, so no version
  negotiation.

### 10.2 Four distinct states, never conflated *(a fourth added 2026-08-20)*

| State | Meaning | Retried on the poll? | Presented as |
|---|---|---|---|
| **reachable** | Last poll succeeded within budget, or only the last one was silent (held, below) | yes | live |
| **unreachable** | Timeout, connection refused, TLS failure, auth failure, or an answer with **no** protocol header at all (§7) | yes | last-good state, **stale**, with `lastSeenAt` — and split for the operator into Reconnecting and Attention, below |
| **incompatible** | `X-Crew-Protocol` names a version this build cannot speak (§7) | no (probed on a slow backoff) | last-good state, **incompatible**, with the peer's reason |
| **conflicted** *(added 2026-08-20)* | The member answered §18.10's named `409`: it follows a **different lead** | no — there is nothing useful to fetch from a machine that belongs to someone else's view of the crew | last-good state, **conflicted**, naming the lead it follows and that lead's warrant generation |

- **Unreachable is a value, never an error.** A down, slow, skewed or unauthenticated peer **never**
  produces a 5xx for the whole crew and never produces a blank phone. The lead's snapshot always
  answers 200 with whatever it has.
- **A peer's sessions never vanish.** They are listed from the last-good snapshot, marked stale with
  an age derived from `lastSeenAt`. A triage list that flickers is worse than one that is honestly
  stale — panes must not disappear and reappear between polls.
- **Freshness is the lead's receipt time.** A peer's clock is never trusted; `lastSeenAt` is stamped
  when the response lands, which is also why no timestamp header rides the response (§6).
- **Every landed call is a receipt — the sweep is the floor, not the only source.** A proxied read or
  write (§5, §9.1) that the peer *answered* refreshes `lastSeenAt` exactly as a sweep does: same
  clock, same meaning. This matters because the sweep rides the lead's own adaptive interval and
  relaxes to `COLLIE_POLL_IDLE_MS` (12 s), while a phone watching that peer's pane polls at 1.5 s —
  so a receipt only the sweep refreshed made a perfectly healthy peer read stale for most of every
  sweep. The fold is **successes only, for a member already believed `reachable`, and monotone**: how
  a *failure* is classified stays the sweep's and the probe's business (§10.4), so there is still one
  path to the word "unreachable". A `hello` probe remains the exception that stamps nothing (§10.4) —
  it carries no snapshot. (`bridge/crew/registry.ts` → `recordExchange`.)
- **Presented-stale threshold:** a member is rendered stale once its `lastSeenAt` is older than
  `3 × pollMs` **or** 15 s, whichever comes first. Below that, a single missed poll is invisible —
  the same tolerance the herd link already gets. `pollMs` is the *phone's* cadence, and the bullet
  above is what makes measuring the lead's receipt against it sound.
- **Stale is not unreachable, and the UI may not spell it so.** The table's "Presented as" column
  describes the *content* (last-good, labelled), not a verdict on the machine: `reachable: true`
  beside an old receipt is a normal, common state, and writes to such a member are **not** refused
  (§10.3 refuses on the lead's boolean alone). A surface may therefore only print "unreachable", or
  claim that replies and keys are refused, when that boolean is false.
- **A missing protocol header is unreachable, an unreadable one is incompatible.** *(added
  2026-09-08)* The two look alike on the wire and they are opposite findings: one says the lead
  learned nothing, the other says the lead learned it cannot speak to this member. Filing the first
  as the second puts a peer that is merely coming back on the 30/120/600 s ladder; that mechanism was
  reproduced on the dev crew on 2026-09-08, and it is a candidate cause of the 2026-09-07 blind
  window rather than a proven one. §7 holds the rule and its patience window.
- **`unreachable` is presented as two words, and neither is a fifth wire state.** *(added
  2026-09-08)* Four causes shared one word, and the operator's next move is not the same in all four:
  a timeout clears itself, a rotated secret does not. So the lead carries its own reading beside the
  health value, as an **additive, optional** field (§7.1) named `linkState`, on `ServerSummary` and on
  the crew page's member row:

  | `linkState` | The lead's claim | Presented as | The operator |
  |---|---|---|---|
  | `reconnecting` | It is retrying, and it is inside its budget. A timeout, a refused connection, a member part way through a restart. | the quiet reading, styled like stale, **never red** | does nothing |
  | `attention` | Re-dialling will not fix this. Auth refused (§8.5), a protocol this build cannot speak (§7), a member in another crew (§18.10), a member that said no (§14.3), or a spent retry budget. | the loud reading | must go and look |

  - **`health` does not change, and `CREW_PROTOCOL_VERSION` stays `1`.** An unreachable member is
    still `unreachable` on the wire, so a released phone renders exactly what it renders today.
  - **The field is OMITTED when there is nothing to say** — every reachable member that answered its
    last sweep, and every member of a lead older than the field. An absent value beside a member that is *not* reachable therefore
    means "this lead offers no distinction", and the surface prints the single old word rather than
    inventing one. Absent is never read as `reconnecting`.
  - **One silent sweep does not flip `health`.** *(added 2026-10-30)* A `reachable` member reads
    `unreachable` only after two silent sweeps in a row. On the first it stays `reachable`, with
    `reconnecting` and the miss's reason beside it, so a blip under host load neither refuses a
    write (§10.3) nor changes a chip. An answer re-dialling cannot fix (a bare 401, §7, §18.10) is
    not held. (`bridge/crew/registry.ts` → `UNREACHABLE_AFTER_SWEEPS`.)
  - **The budget is a count of silent sweeps**, and it is the same count that fails a run's leg
    (§20), so one lead holds one idea of how much silence is too much. It is lead-local, never on the
    wire, and moving it needs no protocol change.
  - Red for a condition that clears on the next poll is the mistake this split exists to avoid: a
    screen that shouts about a correct outcome teaches the operator to distrust it.
- **`conflicted` is none of the other three, and a surface may not spell it as one.** It is not
  `unreachable` — the member answered, and answered precisely. It is not `incompatible` — this build
  reads that member's protocol perfectly well; the two merely share a `409`, told apart by the body's
  `code` (§18.10). And it is not a refusal of an *action*: it refuses the caller's whole premise about
  who leads. Rendering it as any of the three sends the operator to the wrong remedy — a cable, a
  build, or a verb — when the real one is that the crew has moved on.

### 10.3 Writes to a member that is not reachable

**A write to an unreachable or incompatible peer fails immediately and legibly. There is no queue and
no automatic retry.**

This is [ADR 0010](./.adr/0010-long-sends-are-verified-via-the-paste-placeholder.md)'s reasoning
carried across a lossier link. A send whose outcome is unknown must be *surfaced*, never re-sent: the
bytes may already be in the terminal, and a retry types them twice. Concretely:

- A write to a member the lead currently believes unreachable is refused **before** it is attempted,
  with a message naming the member and its `lastSeenAt`.
- A write that is attempted and then **times out** is reported as *unknown outcome* — explicitly not
  as a failure, and explicitly not retried. The operator re-reads the pane and decides.
- A write to an incompatible member is refused with the protocol-mismatch reason.
- Nothing is buffered for later delivery. A crew is not a message queue, and a pane that has moved on
  is exactly why (the same reasoning that forbids a key queue outliving its dock,
  [ADR 0005](./.adr/0005-a-composed-key-queue-never-outlives-its-dock.md)).

**On the wire** (what the phone renders on — `bridge/crew/forward.ts`): every lead-generated refusal
is JSON with `{ok: false, code, error, host}` and a distinct status — `host_unreachable` (503),
`host_incompatible` (503), `write_outcome_unknown` (504), `upload_too_large` (413),
`route_not_federated` (501, for a route outside §5's table), `answer_unmaskable` (502, a member's
text answer the lead could not read to mask, §9.1). Never a bare 500,
and never a silent success. A peer's *own* answer is never given one of these: it is passed through
as itself (§9.1), including its 403 when the peer's write gate refuses.

### 10.4 The verdict is a probe, not a poll *(added 2026-08-18)*

A healthy peer behind a Tailscale DERP relay (≈350 ms RTT, TLS handshake measured at 1.9 s) read
`unreachable` forever. The arithmetic was at fault, not the peer, and the measurement says why:
Bun's `fetch` **does** reuse a pinned-TLS connection (five sequential dials, one TCP accept), but an
**aborted** attempt leaves none behind — so when the cold handshake alone costs more than the whole
per-request budget, every attempt aborts mid-handshake and the link never bootstraps. One patient
call breaks the deadlock and every strict-budget request after it rides the warm connection.

So the two questions are budgeted separately:

- **Per-poll data requests keep the strict clamped budget of §10.1**, and a miss keeps meaning
  *stale this poll* — never *peer gone*. (Amended by §10.5: a *cold* link's first data request is
  owed one patient attempt, because the deadlock above is not exclusive to `hello`.)
- **The reachability verdict comes from a `hello` probe with its own budget** —
  `COLLIE_CREW_HELLO_TIMEOUT_MS`, default 5000 ms, **not** clamped by the poll fraction (clamping it
  would restore the deadlock) and floored at the data budget. It runs **off the poll's hot path**:
  the lead starts one, never awaited, for a sweep that died on its own clock, at most one per member
  in flight, and arms no timer — §10.1's "no second timer" is untouched. Its answer is also what
  warms the connection the next data request rides.

A member that answers the probe but misses the data budget is **reachable with a slow-link reason**,
beside the `lastSeenAt` of its last real snapshot — the honest rendering of "the machine is there,
its data is old". A probe never stamps `lastSeenAt`: a `hello` carries no snapshot. A failure that
is *not* a timeout (refused, DNS, TLS) is never re-probed patiently — those are answers from the
world, and asking them again slowly is only slower.

### 10.5 A cold link's first data request is patient too *(added 2026-08-19)*

§10.4 budgeted the *verdict* out of the deadlock and left the *data path* in it. Measured on the same
real DERP-relayed link: `hello` cold **1.86 s** → 200, `snapshot` cold *including* the handshake
**1.22 s** → 200, `snapshot` warm **0.12 s**, pane read warm **0.11 s**. Every data request carried
the strict ~1200 ms budget, so a cold one aborted mid-handshake, pooled nothing, and left the next
one cold as well — the peer read `unreachable` and every pane read answered `503 host_unreachable`
after exactly one budget, forever. **Warm budgets were never the problem; only bootstrap was.**

So a data request gets **one patient attempt per cold link**, bounded so it can never become the
steady-state budget (`takeDataBudget`, `bridge/crew/peer-client.ts`):

| link | first data request | after |
|---|---|---|
| never dialled, or dialled and torn down after a success | the patient budget of §10.4, **once** | strict |
| warm (a dial reached the far side, nothing failed since) | strict | strict |
| cold with its one credit already spent | strict | strict |

The credit is spent **at issue**, so concurrent requests and later polls never stack patient dials:
at most one is in flight per link. A host that is genuinely gone therefore still fails in one strict
budget per poll. Warmth is remembered **per address** — a member that moved (`collie reconnect`) is a
different connection and correctly starts cold — is never persisted, and decides a timeout and never
a verdict; losing it costs one patient dial.

**Every reachability finding asks both questions.** `hello` alone was a lie by omission: it runs on
the patient budget while every real read runs on the strict one, so `collie crew status` printed
`reachable` and `collie doctor` printed `member-reach ✓` over a crew that was 503ing every pane. Both
verbs now send one real `GET /crew/v1/snapshot` after the probe, on the same client (so it rides the
warmed connection, which is the bridge's steady state), and report each half with its timing. A
member that answers and then starves is its own finding, with its own remedy: the address is right,
the budget is not.

**The clamp of §10.1 is not silent.** `COLLIE_CREW_TIMEOUT_MS` above 0.8 × `COLLIE_POLL_MS` is still
clamped — that arithmetic is what stops a slow peer stalling the lead — but the bridge warns at boot
and `crew status` prints the same line, naming `COLLIE_POLL_MS` as the other half an operator must
raise. `COLLIE_CREW_TIMEOUT_MS=3000` at the default poll buys exactly nothing, and used to say so
nowhere.

### One sweep, end to end

The whole of §10 in one tick. The two budgets are the thing to read off it: the data budget decides
*this poll*, the patient probe decides *the verdict*.

```mermaid
sequenceDiagram
  autonumber
  participant L as lead
  participant A as peer A
  participant B as peer B
  Note over L: poll tick, the lead's own adaptive interval, no second timer
  par one budget each, concurrent
    L->>A: GET /crew/v1/snapshot
    A-->>L: 200 snapshot
    Note over L: reachable, lastSeenAt stamped on the lead's clock
  and
    L->>B: GET /crew/v1/snapshot
    B--xL: data budget missed
    Note over L: stale this poll, last-good body kept, never blank
  end
  L->>B: GET /crew/v1/hello, off-tick, patient budget, never awaited
  alt hello answers
    B-->>L: 200 hello
    Note over L: reachable with a slow-link reason, connection now warm
  else hello times out
    Note over L: unreachable, retried every poll forever
  end
```

A protocol mismatch is the one answer that leaves this loop: it is `incompatible`, not `unreachable`,
and it backs off instead of being retried on the poll (§7, §10.2).

---

## 11. The solo zero-tax contract

**With zero peers enrolled, Collie's observable behaviour is byte-for-byte what it is today.** This is
a gate, not an aspiration — M2/05 lands the characterization tests that enforce it before any
federation code exists to break it.

| Surface | Solo behaviour | Decided at |
|---|---|---|
| Routes served to a browser | unchanged; **zero** routes added, zero status codes changed. Amended on purpose 2026-10-05 (ADR 0084): `GET /api/machines`, `GET /api/machines/:id/history` and `POST /api/machines/:id/alerts` answer on a solo collie for its one machine, id `local`; they name no crew state and are pinned in `bridge/solo-baseline.test.ts`. Amended on purpose 2026-11-18: `POST /api/diag/composer` answers on a solo collie, read-gated, never forwarded, and names no crew state | `bridge/server.ts:165-390` |
| `/crew/v1/*` | **not routed at all** — no crew prefix is registered with zero peers | §5 |
| Snapshot bytes | unchanged — `servers` is **omitted**, and no `host` field is added to sessions or panes | `bridge/types.ts:164-186` |
| Snapshot ETag | **unchanged.** Follows from the row above: no added field, no shifted hash | `bridge/http-cache.ts:16-19` |
| `?session=` with no param | primary session, bit-identical | `bridge/sessions.ts:154-157` |
| `?h=` | never emitted by the client, never present in a URL | `web/src/lib/session.ts:28-31` |
| Notification tags | unchanged — the primary keeps the bare `collie:herd` | `bridge/sessions.ts:33-35` |
| Push payload | unchanged — no `host` field, mirroring how `session` is stamped only for non-primary | `bridge/push.ts:124-131` |
| Poll cadence | unchanged — **no second timer, no peer sweep**, same idle relaxation. Amended on purpose 2026-10-05: the one interval runs at the fast cadence for `HOT_POLLS` polls after an input or a new agent pane with no session (`ARCHITECTURE.md` §5), solo or not, and names no crew state | `bridge/event-poker.ts`, `bridge/config.ts:212-213` |
| Audit line bytes | unchanged — `host` is omitted, not null, exactly as `session`/`device` are today | `bridge/audit.ts:55-61` |
| Files written | **exactly today's set**: `uploads/`, `audit.log`, `push-subscriptions.json`, `snooze.json`, `notify-prefs.json`, `activity.json`, `update-state.json`. **No key, no certificate, no trust store, no roster.** Amended on purpose 2026-09-27 (M40/02, #289): `folders.json` joins the set as a file written **only after the first space created with a folder or the first star** — an instance that never does either writes nothing new, and it names no crew state. Amended on purpose 2026-10-05 (ADR 0084): `machine-history.json` is written from the tick at most once every five minutes once a minute is recorded, and `machine-alerts.json` only after the operator sets the first rule. Amended on purpose 2026-10-17 (ADR 0107): `sent.jsonl` is written only after the first shell line or one-off run the skip rules keep, and never with `COLLIE_SENT=off`. Amended on purpose 2026-11-09 (push rule 4): `push-clear-budget.json` is written only after the first silent clear reaches a push subscription, so an instance nobody subscribed to push from never has it. Amended on purpose 2026-11-18: `diag-composer.jsonl` is written only after a paired phone reports a reply box below its screen (`POST /api/diag/composer`, numbers and enums only, at most 500 lines), so a bridge no phone reports to never has it, and it names no crew state | `bridge/server.ts:1075`, `bridge/audit.ts:65`, `bridge/push.ts:86`, `bridge/snooze.ts:19`, `bridge/notify-prefs.ts:45`, `bridge/activity.ts:100`, `bridge/update.ts:147`, `bridge/folders.ts`, `bridge/machine-history.ts`, `bridge/machine-alerts.ts`, `bridge/sent.ts` |
| Ports opened | exactly one, loopback, as today. The standby door's second listener (§18.15) is bound only when `COLLIE_STANDBY_PORT` is set **and** a trust store exists, which a solo instance has neither of | `bridge/config.ts:210-211`, `bridge/crew/standby.ts` |

**Why `servers` is optional-and-absent rather than always-present.** An always-present field — even a
single-entry one, the shape `sessions` chose — changes every solo snapshot body, and therefore every
solo snapshot ETag, exactly once. That is a real cost (one forced refetch for every solo user on the
release) paid for a uniformity nothing needs, and it contradicts *byte-for-byte*. `update?` is the
precedent that fits: absent means "no crew", which is precisely true. **Solo mints nothing and emits
nothing.**

**Where the gate lives.** `bridge/solo-baseline.test.ts` (+ goldens under
`bridge/fixtures/solo-baseline/`) and `web/src/lib/solo-baseline.test.ts`. Both were landed in
1.0.0-alpha.1, *before* any federation code existed — written afterwards they would only re-record
whatever the new code does. They hold the table above as rules: a byte-compared golden body and its
ETag, no crew field in a solo body, no `/crew` route in `server.ts`, no crew key in the config or the
env, and no crew state file named outside `bridge/crew/`. Since 2026-11-19 they no longer keep a
hand-written list of every route, wire key, setting and state file: a normal addition needs no edit
there. **A failure there is not a stale golden** — it is a solo
instance's behaviour moving. Regenerating is a deliberate act
(`COLLIE_REGEN_SOLO_BASELINE=1 bun test bridge/solo-baseline.test.ts`) and **must** be called out in
the PR description with the reason and the row it renegotiates.

**What the unit baseline cannot reach.** Collie deliberately unit-tests only pure/injectable modules —
anything needing `Bun.serve` is out of `bun test`'s reach (CLAUDE.md). So four claims above are pinned
only *indirectly* (route literals, config defaults and payload shapes read out of the source) and need
the M4 integration harness to be asserted for real: **status codes** unchanged per route, **the actual
bound port count**, **the absence of a second timer / peer sweep at runtime**, and the **live push
payload** for a primary-session alert. Those four are the integration harness's charter; everything
else in the table is covered by the unit baseline today.

> **Status 2026-08-07 — the harness landed (`integration/crew-harness.test.ts`, moved there 2026-10-01); three of the four rows
> are now measured.**
>
> - **Status codes per route** — measured on a live solo instance: `/api/snapshot`, `/api/config` and
>   a real pane read answer today's codes, and `/crew/v1/*` is **indistinguishable from an arbitrary
>   unknown path** (same status, no version banner). Asserted as indistinguishability rather than as a
>   literal `404`, because the code depends on whether a frontend build is present and the promise
>   does not.
> - **Bound port count** — measured: exactly one, and its neighbour is closed.
> - **No second timer** — measured indirectly, and the indirection is the honest form of the claim:
>   the lead's call rate to its *own* Herdr is recorded while solo and re-measured once it leads a
>   crew, and must not move. A lead that had armed a sweep timer of its own would poll on two clocks.
> - **Live push payload** — **still out of reach.** It needs VAPID keys, a real subscription and a web
>   push endpoint; the harness has none, and `web-push` is an optional dependency. Its shape stays
>   pinned by `push.test.ts` at the unit layer. Closing it properly is M5/M6's, and it needs a
>   loopback push receiver, not a bigger crew harness.

---

## 12. Writes and audit attribution

A write reaches a peer only through the lead, and the peer's own audit log is the record of what
happened on the peer's terminals.

- The lead forwards `X-Crew-Device: <device-id>` — the operator's device identity as the lead resolved
  it via `deviceAuth()` (`bridge/server.ts:1216-1223`). Absent when the lead's device gate is off,
  matching how the field is omitted rather than nulled today (`bridge/audit.ts:55-61`).
- **The value's encoding** (#324). A device id of printable ASCII travels as itself, byte for byte.
  Any other id (a pairing label like `폰`) travels in RFC 8187's ext-value form, `UTF-8''` followed
  by the percent-encoded UTF-8, and the peer decodes it before its allowlist and its audit line see
  it (`encodeDeviceHeader` / `decodeDeviceHeader`, `bridge/crew/admission.ts`). An ASCII id that
  itself starts with `UTF-8''` is sent encoded, so the form never reads two ways. Additive inside
  protocol version 2: no value that crossed the link before changes, and a peer that predates the
  form reads it as an unknown device, the closed case. Before this, such an id never left the lead,
  because a header value must be a ByteString.
- **The header is trusted because the crew link authenticated it**, not because it was sent. It is
  meaningful only on an admitted crew request (§8.1) — exactly the trust basis `COLLIE_DEVICE_HEADER`
  already rests on for a co-located proxy (`bridge/server.ts:1216-1223`).
- The peer writes the entry to **its own** `<stateDir>/audit.log` (`bridge/audit.ts:64-67`), with the
  device carried through as `device` and a new `via: "crew"` marker plus the originating member id, so
  a crew-originated action is identifiable in the peer's log without ambiguity. The peer's operator,
  reading their own log, sees who did it and from where.
- **The lead also records the forward** in its own log — one line, `action` unchanged, plus the target
  `host`. The two logs are independent records of the same event, which is the point: neither machine
  depends on the other's disk to answer "what happened here".
- **A peer is never asked to trust the lead's authorisation decision in place of its own.** The peer
  applies its own write-level checks to a crew request; the lead's gate does not stand in for them.
  *(Amended 2026-11-26, M109 spec 04b, the owner's decision: one exception, the client path. A client
  token's write reaches a member only through its lead, after the lead's rights table allowed it, on
  `/crew/v1/client/<route>` with `X-Collie-Lead-Client` (§5, §6). The member does not ask its own device
  gate for it, because no device of a person stands behind it and the token never leaves the lead: it
  trusts its lead's word over the crew link's two factors, as it trusts its lead for the snapshot. Every
  other check of the route runs. The member's line keeps `via: "crew"`, `from` and `device:
  "token:<name>"`, and adds `client: { kind?, name, id, claims?, namedBy: "lead" }`; the send and ask
  records there carry `via: "token"` and the same client. The lead's line for the forward names the
  client (`via: "token"`) and the `host`. A paired phone's forward is unchanged. A later scope that narrows
  a token to named machines sits on the lead, before the forward.)*
- **One read borrows the write's device check** (added 2026-10-05, ADR 0083): `files` on the pane and
  workspace routes, `files/image` beside them (added 2026-10-07, ADR 0090), `folders/browse` (added
  2026-10-19, #467), which lists folder names under the member's home on the same bound, and its completion
  `folders/complete` (added 2026-11-25), the same read for one folder and fewer names. It is still a read
  on the link (forwarded on the read budget, audited on neither side), but the peer answers it only
  when `X-Crew-Device` names a device its own allowlist holds, the same branch of `crewGate` a write
  takes. Additive inside protocol version 2: the routes are new, so no request that crossed the link
  before is gated differently.

---

## 13. Uploads

The path is **phone → lead → owning peer's disk**.

- The lead forwards the multipart body to `POST /crew/v1/pane/:id/upload`; the **peer** runs the
  existing handler and writes into **its own** `<stateDir>/uploads` with the existing 0700 discipline
  (`bridge/server.ts:1075-1090`).
- The returned `path` is **peer-local and absolute on the peer's filesystem**. That is the requirement,
  not a leak: the path is typed at an agent running on that machine, and Herdr **on that machine**
  must be able to open it. A path on the lead's disk would be dead on arrival.
- The lead never stores the file and never rewrites the path.
- Upload sweeping stays per-machine (`bridge/uploads.ts`, driven from `bridge/index.ts:195-202`) — the
  peer expires its own files.
- **The size cap is per member, and the peer's is the one that decides.** It is the host's own
  `COLLIE_MAX_UPLOAD_MB` (`cfg.maxUploadBytes`), not a protocol constant. The lead runs a
  `Content-Length` pre-check against **its own** number before forwarding, so a phone on cellular
  does not spend its uplink on a body that was always going to be refused; the peer then re-checks
  the decoded size against its own when the bytes land. The pre-check can only refuse early, never
  permit — so two members on two different numbers is legal, and merely confusing. Keep a crew on
  one number.
- **What may be written is the peer's decision too.** The accepted types are the peer's shipped list
  plus its own `COLLIE_UPLOAD_EXTRA_TYPES` (`bridge/uploads.ts`), and the lead does not filter by
  type at all. `/api/config`'s `upload` block reports the answering host's limits, so a phone on
  `?h=peer` reads the LEAD's block and may offer a type the peer refuses. That refusal arrives as
  the peer's own `upload.bad_type`, which is the correct place for it.

---

## 14. Promotion

**`collie promote` is a deliberate operator action, run on the peer that is to become lead.
Transparent failover is a non-goal.**

**Promotion is a confirm on the receiver, not a command from the claimant** (amended 2026-08-11,
closes F2 — [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)). A signature proves *which
member is speaking* (§8.6); it cannot prove *that an operator willed it*. So the crown moves in **two
steps on two machines**, and each step is refused without the one before it:

1. on the **current lead**, `collie crew approve-promote <member-id>` — a ten-minute, single-use
   consent naming who may take over, which **restarts the lead** so the running process
   holds the approval (§14.1);
2. on the **peer**, `collie promote` inside that window — which demotes the lead and takes its roster.

Touching both machines is the design, not friction: consent run on the lead is what proves the
operator controls the machine that is about to lose its terminals, its roster and its front door.

### 14.1 The approval — `collie crew approve-promote <member-id>` (on the lead)

Consent lives on the machine being taken from, because a design where the claimant supplies it (a
flag, a second signature, a token it was handed earlier) proves control of the machine that stands to
gain, which the attacker already has. Warn-only was refused: a wildcard bind warning reports the
operator's own decision back to them, but an unconsented demotion would report an attacker's decision
after it had committed, once the front door had moved and the roster was handed over
([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)).

Mints a **pending handover approval** and **restarts the lead** so the running process holds
it. The approval is persisted in the trust store beside the crew's other state:

```ts
/** The operator's consent, on the lead, for ONE named member to take the crown (§14). */
interface PendingHandover {
  readonly memberId: string;   // who may take over. The whole content of the consent.
  readonly createdAt: number;
  readonly expiresAt: number;  // createdAt + 10 minutes
}
```

It sits at the **top level of the trust store, sibling to `invites`** — `pendingHandover?:
PendingHandover | null`. `parseTrustStore` builds its result from an explicit field **whitelist**
(`trust-store.ts`), so the field must be added in **both** the validator and the returned result
literal, or the approval is silently dropped on every read and gate 1 is permanently closed. Absent ⇒
no live approval ⇒ refuse: the fail-closed reading holds through that parser.

- **The mint restarts the lead, and this is load-bearing, not incidental.** A collie reads
  its trust store **at most once per process** (`trust-store.ts`, the `loaded` latch), so an approval
  a CLI writes to the store on disk is invisible to the already-running collie — the promotion would
  then refuse forever. `approve-promote` therefore mints **and** restarts (`applyLocally`, exactly as
  every other membership verb does — "a membership change takes effect through the restart every
  membership verb performs", §8.1's 2026-08-07 amendment), so the process that later fields the claim
  has already read the approval. The honest cost: the restart drops the lead's live crew links and the
  phone's connection for a moment — but it happens **at approve-time**, before the operator walks to
  the peer, so the `promote` itself runs against a lead that already holds the consent. It also
  closes the rebuilt-but-not-restarted skew trap for this verb, because the restart re-execs the
  current binary.
- **Ten minutes**, the same window and the same reasoning as an enrollment token (§8.2, `INVITE_TTL_MS`):
  long enough to walk to the other machine, short enough that an armed approval is not a standing
  capability.
- **Single-use.** Consumed in the same committed transition as the demotion — never before it, so a
  demotion that fails to persist does not burn the consent, and never after, so one approval cannot
  demote twice.
- **At most one live at a time. Minting replaces any prior.** A store is not a queue, and two live
  approvals would mean the operator had armed a race they cannot observe.
- **Swept lazily**, exactly as invites are: an expired approval is read as absent, and the next write
  drops it.
- **It is not a secret and carries no token.** The claim is already signature-authenticated against a
  pinned certificate (§8.6), so consent only has to name *who* may take over. **No new secret material
  crosses the wire**, and a leaked trust store yields nothing spendable from this field.
- **`collie crew approve-promote --cancel`** clears the live approval — and, like the mint, restarts,
  so the collie forgets it. `--cancel` parses as a **bare** flag (`bareFlags: ["cancel"]`) so it
  consumes no following token; with nothing armed it exits cleanly (`EXIT.OK`, "nothing was armed").
  TTL and replacement are the only other ways an approval ends; the operator who armed it and changed
  their mind should not have to wait the window out.
- **Validation.** It refuses when this machine is **not leading** (`EXIT.STATE`) and refuses a member
  id **not in the current roster** (`EXIT.STATE`) — an approval naming nobody the lead pins is a typo,
  not a consent. On success it prints who is approved, the ten-minute window, and the exact next step
  (*now run `collie promote` on `<member>` within 10 minutes*). It registers in `CREW_SUBCOMMANDS` and
  the help block.
- `collie crew status` shows a live approval as its own line — `handover approved: <member-id> —
  expires in Nm` — in the same spirit as §8.4's per-member secret column; a swept (expired) approval
  reads as absent. On a **peer**, where no approval can exist, it shows nothing.
- **Absent field = no live approval, never a default-open reading.** A trust store written before this
  field existed has no approval, so an unamended lead upgrades into *refusing* rather than accepting.

Audited as `crew.handover.approve` and `crew.handover.cancel`; the consumption is recorded inside the
existing `crew.demote` line, which now names the approval it spent.

### 14.2 What each recipient requires

`POST /crew/v1/lead` is still one route with two roles (§5). Only the **lead** role gains a
requirement; the peer role is unchanged.

| Recipient | Was | Now also requires |
|---|---|---|
| the **old lead** (`isLeading`) | a §8.6-signed self-claim | a **live approval naming the claimant**, whose **fingerprint equals the pinned member's** (§14.1), consumed with the demotion |
| a **peer** | a §8.6-signed self-claim from the lead it pins | *unchanged* — a peer adopts only its own pinned lead's self-claim, and the transport already refuses anyone else |

Both requirements are *in addition to* everything §8.1/§8.6 already demand — the two factors, the
signature, and the rule that a member may only claim leadership **for itself**. Neither replaces them.

**Consent must name the certificate, not just the member id.** `newLead` today checks only that the
claimed member id is the admitted one, and then pins the **claim's** certificate — so an approved
member could pin any certificate under their id, including a key they do not hold, which the old lead
would then trust. The demotion therefore additionally requires `claim.fingerprint` to equal the
fingerprint of the **admitted, pinned** member (`from.fingerprint`). Because `parseRosterEntry`
already enforces `fingerprint === sha256(certPem)`, matching the fingerprint binds the certificate:
"consent names who may take over" is only true if the key that takes over is the one already pinned.

**The authorization has an error channel of its own.** The pure demotion transition returns a
**discriminated refusal**, not a bare `null`: `not-leading` (the receiver is a peer, not the lead of
this crew) maps to the existing `400`, and `not-approved` (no live approval names this claimant, or
its fingerprint does not match) maps to §14.3's `403`. A bare `null` — today's "no change" — can only
be the `400`, so the honest `403` needs the discriminant. Reading the approval and demoting are **one
committed transition**: one `next`, the approval consumed in the same write as the role flip, one
audit line naming the approval spent. Because the check runs inside the single serialised
`TrustStore.update` write, there is no pre-read/expiry race — and the refusal path must **not** add a
further store write, since the replay-floor commit for membership routes already wrote before the
handler ran (§8.6); gate 1 must not compound it.

The **peer branch is untouched.** A peer still adopts only a self-claim from the lead it currently
pins, and its listener refuses any other caller at the TLS handshake (§8.1). A crew of three or more
machines re-joins its non-old-lead peers against the new lead (§14.5); there is no peer-side
attestation to carry, and none is needed while a peer pins exactly one lead. The route-level rule a
broader topology would want is reserved (§16).

### 14.3 On the wire

**An unapproved claim, at the lead** — `403`, and free to say why: the caller passed both factors and
§8.6, so §8.1's uniform-401 rule does not apply (it exists to tell an *unauthenticated* caller
nothing). This is the post-admission honest-error family, one status up from `badRequest` because the
caller is *admitted but not permitted* — §5's "admitted and allowed to do this are different
questions", answered on the wire. It carries a machine-readable `code`.

```json
{ "error": "this lead has not approved \"nas\" to take over — run `collie crew approve-promote nas` here, then re-run `collie promote` on that machine within 10 minutes",
  "code": "handover_not_approved" }
```

An approval that names a **different** member — or one whose fingerprint does not match the pinned
member's — produces the byte-identical response. The claimant is not told who *is* approved; that is
the operator's business on the lead, not a fact the wire owes an unsuccessful claimant.

**`collie promote` must surface this refusal honestly, and must not point at `--force`.** The
peer-client today collapses every non-2xx that is not 401/409 into `unreachable` and discards the
body, after which `promote` prints "the current lead did not answer … re-run with `--force`" —
aiming the operator at the destructive remedy for what is actually an *un-approved* promotion. So the
client gains a distinct **`refused`** outcome that carries the body: on a `403` bearing a `code`,
`promote` surfaces the lead's message **verbatim**, exits `EXIT.REFUSED`, and **suppresses the
`--force` suggestion**. `--force` is correct only for genuine unreachability, never for a refusal.

**A successful demotion** answers with the roster it always did — `{ demoted, roster }`, unchanged
from before this amendment:

```json
{ "demoted": "desk",
  "roster": [
    { "memberId": "nas", "fingerprint": "9f2c…", "certPem": "-----BEGIN CERTIFICATE-----\n…", "address": "https://nas.example:8787" }
  ] }
```

The new lead pins the roster it is handed and starts leading. **No signed object travels with the
response**: the demotion is authorised on the lead by the lead's operator, and in v1 there is no third
machine that must be convinced of it — a peer learns a new lead only by re-joining (§14.5, §16).

### 14.4 `--force` strands every peer, and says so

`--force` is for an old lead the operator knows is gone. Promoting past a **reachable** lead is
refused — that would give the crew two front doors and two rosters — so `--force` is the operator
explicitly accepting the risk for a machine they know is down. It sweeps **nobody**: a peer pins its
*current* lead at the handshake (§8.1's 2026-08-07 amendment), so a promoted lead a peer does not yet
pin is refused at that peer's TLS handshake regardless. `collie promote --force` therefore **skips the
peer sweep entirely** and prints the re-join for every member instead. (In the shipped code the forced
path already carries an empty roster, so the sweep had nobody to dial — the promise now matches.
2026-08-12: the *unforced* path's sweep is gone too, for the reason above — it could never land, and a
column of ✗ lines misread as a partial failure is worse than the plain instruction; §14.5 states the
re-enrollment rule both paths now print.)

This is accepted rather than worked around. §15 already declares transparent failover a non-goal, and
§8.4 imposes the identical rule on a peer that misses a rotation. Re-enrollment is the recovery path
for every remaining member: `collie join` against the new lead with a fresh token.

`--force` still leaves the old lead believing it leads, so it must be `collie leave`-d or re-`join`-ed
before it is ever powered back on into the crew.

### 14.5 Unchanged by this amendment

- The crew identity, the crew secret and existing pinned certificates are **reused** — promotion is a
  role change, not a re-enrollment. What changes is which member holds the front door and which
  address the others dial.
- **The claim is signature-authenticated** (added 2026-08-07). `POST /crew/v1/lead` carries §8.6's
  signature, made with the key behind the claimant's pinned certificate, over a canonical string that
  includes the body — so the claim *and* the certificate travelling with it are under the signature.
  A member may still only claim leadership for itself (the claimed id must be the admitted one), and
  the two rules are complementary: the signature proves *who is speaking*, the id check stops them
  nominating a third party. Without this, a crew-wide secret plus a lead whose front door terminates
  TLS (§8.1) would let any member move the crown to any other.
- **Only the old lead is reachable by the promotion itself** (added 2026-08-07). Every other peer pins
  its *current* lead at the handshake, so the new lead's connection is refused until that peer
  re-joins. With two members this changes nothing. With three or more, the peers that are not the old
  lead fall under the re-enrollment rule below. This handshake refusal is the **only** thing between a
  promoted lead and a peer in v1 — there is no application-layer peer-side rule, because a peer pins
  exactly one lead and a route-level adoption rule is needed only once that stops being true (reserved
  — §16, ADR 0014).
- **Every remaining peer re-enrolls; the promotion updates none of them** (corrected 2026-08-12 — an
  earlier draft said reachable peers are updated by the promotion itself, which the previous bullet's
  handshake rule makes impossible: each peer pins its *current* lead's certificate, so the new lead's
  dial is refused at TLS before any application code runs, reachable or not). `collie join` against
  the new lead with a fresh token, for every peer that is not the old lead — the same rule rotation
  uses (§8.4), for the same reason. With two members there are no such peers and nothing to do.
- **The demoted lead's roster entry names an address the demotion itself retires** (added 2026-08-12).
  The new lead carries the old lead into its roster at the address it always dialed it at — the old
  lead's **front door**, which the hand-over's own next step (`collie unserve` there) tears down. And
  a machine that led from behind a front door typically binds loopback, so it has no dialable crew
  listener until its operator sets `COLLIE_HOST` and restarts (§4 — an address is a fact about the
  dialler's network; nothing in the protocol can conjure one for a machine that never had it). The
  repair is two existing verbs, and `promote` MUST print them as steps: on the demoted machine, set
  `COLLIE_HOST` to an address the new lead can dial, then `collie restart` (the same `.env` change
  every peer makes — §8.2); on the new lead, `collie reconnect <old-lead> <host:port>`. Until then
  `crew status` and `collie doctor` here show that member unreachable, and `doctor` there names the
  loopback bind (both by design — the state is visible, not silent). No wire field is added for this:
  a bind is not a name, so nothing the demotion reply could carry is trustworthy as a dialling
  address (§7.1's class rule would permit the field; §4's addressing rule is why it would be wrong).
- **The phone re-points manually.** The front-door URL is bound to a node; nothing rewrites a
  bookmark. This is stated as an operator step, not hidden.
- **The old lead's front door is torn down by the old lead.** Collie tears down only a mapping its own
  ownership record matches ([ADR 0001](./.adr/0001-one-managed-front-door.md)), and that record lives
  beside the CLI on that machine — no process publishes or unpublishes a tunnel on another operator's
  say-so. `promote` prints the exact command (`collie unserve`) to run there; it cannot run it.
- **Nothing else follows the crown.** Push subscriptions, the audit log, outstanding notification tags
  and activity ledgers are host-local by rule (§2) and stay on the old lead. The phone re-subscribes
  against the new one. `promote` enumerates this in its own output.

### 14.6 Compatibility

The change is **additive**: one optional trust-store field, no new wire object.

- **`CREW_PROTOCOL_VERSION` stays `1`.** The approval is a body/field addition, not a new route or a
  changed shape, and §7's window is exact-match (`admission.ts`) — bumping it would take **every** route
  down between differently-updated members in order to close a hole in one, trading a
  denial-of-service for the escalation.
- **`TRUST_STORE_VERSION` stays `1`.** The field is read as optional, and `parseTrustStore` refuses an
  **unknown** store version — so bumping it would make an updated collie reject its own pre-amendment
  store. Do not bump it.
- **Absent means closed, never open.** No approval field ⇒ no live approval ⇒ an unapproved claim is
  refused. A pre-spec store upgrades into refusing.
- **Updating the lead closes F2 for the whole crew.** The gate lives entirely on the machine being
  demoted, so a crew realizes the fix the moment its **lead** is updated. A pre-spec lead
  (≤ `1.0.0-alpha.9`) simply accepts the unattested claim as it does today; the improvement is
  realized once that lead is updated, and no peer needs the new build for it to hold.
- **Migration is "update the lead".** No state change, no re-enrollment, no rotation.
- The **class rule** this amendment is an instance of — additive-optional, absent-means-closed, and
  build skew never refusing — is §7.1.

### 14.7 Not built, deliberately

- **No claim-then-confirm.** There is no pending-inbound claim on the lead, no polling by the peer,
  and no waiting state anywhere. The operator's second machine is what carries the consent.
- **No quorum.** No countersigned roster generation, no threshold of members agreeing. This protocol
  has two roles and frequently two members (ADR 0014's alternatives).
- **No revocation channel for an approval** beyond TTL, replacement and `--cancel`. Nothing is sent to
  anybody when one is armed or cleared; it is local state on the lead.
- **No change to who may INITIATE a promotion.** Any enrolled member may still ask. Only *execution*
  is gated — which is what makes the refusal a legible operator error rather than a permission model.

> **Note, added 2026-08-07 — the demoted machine needs a restart, and `promote` says so first.**
>
> The old lead adopts its demotion **on disk**, in the request it answers. Its *process* does not
> change: it keeps the lead-mode listener it bound at boot — which, under §8.1's amendment, **pins
> nothing** — and its front door, until something restarts it. So `promote` now prints
> `collie restart`, **then** `collie unserve`, for that machine, in that order: `restart` runs `start`,
> which publishes, so tearing the front door down first would race the thing that re-publishes it (the
> same ordering `collie join` uses). Locally, the demoted machine says it too — in its own log, and in
> `collie crew status`, which reports it as a `peer` on disk and a `lead` in memory (§8.2's note).
>
> **The demoted collie does not restart itself.** Exiting so a supervisor restarts it would work under
> systemd (`Restart=on-failure`) and launchd (`KeepAlive`/`SuccessfulExit=false`) — and would take the
> machine's Collie off the air entirely on the **unsupervised** tier, which nothing restarts and which
> is reached exactly where an operator is least present (a Mac whose `gui/<uid>` bootstrap refused).
> A collie is launched identically on all three tiers and cannot tell which one it is under;
> supervision is the CLI's knowledge. A demotion is not a licence to end a process that may not come
> back, so the honest v1 answer is the operator's restart, named in three places.

### When the lead dies

```mermaid
stateDiagram-v2
  [*] --> leading
  leading --> deputised: collie crew deputy nas
  note right of deputised
    warrant minted, pushed, anchored
    at each peer's restart (18.5)
    still just a healthy crew
  end note
  deputised --> leading: collie crew deputy --revoke

  leading --> lead_down: the lead process or its machine dies
  deputised --> lead_down: the lead process or its machine dies
  note right of lead_down
    phone: amber at 4s, red at 15s
    peers: unaffected and unaware
    agents on peers keep running
  end note

  lead_down --> recovering: the operator restarts the lead
  recovering --> leading: boot reads crew-trust.json, first sweep repopulates

  lead_down --> armed: deputy sees COLLIE_STANDBY_ARM_MS of silence
  armed --> lead_down: the lead calls again, instantly disarmed
  armed --> taken_over: operator taps take over, lead silent, no peer contradicts
  armed --> lead_down: a peer answers lead_is_alive, nothing changed
  taken_over --> leading: the deputy is the lead now, warrant spent
  note right of taken_over
    peers re-pinned, pairing adopted
    the deputy restarts into lead mode
    name a new deputy afterwards
  end note

  lead_down --> deposed: the old machine boots and meets the warrant
  deposed --> healed: self-heal on material both sides already held
  healed --> leading: an ordinary peer of the new lead

  lead_down --> promoted: no deputy, and the lead is gone for good
  promoted --> [*]
  note right of promoted
    collie promote --force
    every remaining peer must re-join
    the old machine still believes it leads
  end note
```

**Nobody elects anything, and no peer notices.** There is no peer-side timer in the protocol — a peer
answers when dialled and is silent otherwise — so a dead lead is, from a peer's side, a lead that has
not called lately. Agents on peers keep running; only the operator's window onto them closes. The
phone is the only party that reacts, on its own tier-1 connection model: amber at 4 s, red at 15 s.

**The lead role is the trust file.** `crew-trust.json` is read once per process, at boot
(§14.1), and the same machine resumes leading simply because that file still names it so. Nothing is
negotiated on the way back: peers re-admit the returning lead on the pinned certificate, the crew
secret and §8.6's signature, all of which are on disk on both sides. What a restart loses is only
in-memory — last-good snapshots and the health registry (§7.1) — so a restart is indistinguishable
from a network blip except for one poll cycle in which peers render from an empty cache rather than a
stale one.

**Keeping the lead alive is the operator's job, by design.** Collie never restarts itself — except at
the instant a takeover commits (§18.16) — for the reason §14.7's closing note gives: a collie cannot
tell which supervision tier it is under, so exiting to be revived is a bet it may lose. Put the lead
**and the deputy** under `systemd --user` (or launchd) and let that supervise them.

**If the machine is not coming back, the deputy is the answer.** A crew that named one (§18.13) is
recovered from a phone: the door arms itself on silence, the operator's tap spends the warrant, and
the exchange refuses if the lead answers or any peer says it was dialled recently (§18.15, §18.16).
Nothing here is automatic — silence *arms* the surface and never *authorises* the action
([ADR 0026](./.adr/0026-the-operator-is-the-quorum.md)). When the old machine returns it meets the
warrant, deposes itself and heals to `peer` on material both sides already held, with no operator step
(§18.12). Two things it does not do for you: the warrant is **spent**, so name a new deputy; and the
old machine's front door is its own operator's to tear down.

**Without a deputy the floor is unchanged:** §14.4's `collie promote --force` — the path that skips
the consent the old lead can no longer give, and pays for it by stranding every other peer. Read that
section before running it; its costs are not summarised here.

---

## 15. Non-goals

- **Overlay-network integration of any kind.** No Tailscale / NetBird / ZeroTier enumeration,
  discovery or membership sync — ever. An address and a token is the whole contract. This extends
  [ADR 0001](./.adr/0001-one-managed-front-door.md): Collie manages one front door **per crew**, the
  lead's, and peers manage none.
- **A multiplexer's own machine linking.** Whatever a multiplexer can reach on another box is
  **not a crew transport**, and its adapter reports only panes whose terminal runs on its own machine.
  This is the same refusal as the overlay-network one, one layer down: the map of machines is
  Collie's, a crew member is a full collie, and a pane's journal, uploads and audit log sit on the
  machine that runs it
  ([ADR 0036](./.adr/0036-the-map-of-machines-is-collies-a-mux-reports-one-machine.md)). Such a
  multiplexer may offer the operator a list of candidate hosts for `crew add`, and nothing else.
- **A second managed front door.** A peer never runs `tailscale serve` and **never `tailscale
  funnel`** — the prohibition generalises to any tunnel offering a public URL.
- **Transparent failover / leader election.** §14.
- **Write queuing or automatic retry.** §10.3.
- **A crew-wide filesystem, transcript store or audit log.** Journal, uploads and audit are host-local
  by rule (§2).
- **Streaming events in v1.** §16.
- **Standalone-from-Herdr graduation.** This document constrains the protocol's vocabulary so
  graduation stays *possible* ([RFC #67](https://github.com/AltanS/collie/discussions/67)); it does
  not commit to it and adds no driver abstraction.

## 16. Reserved for a future version — explicitly unbuilt

Named here so v1's shape does not foreclose them, and so nobody mistakes a reservation for a plan.
One entry below has since been discharged and is kept in place with its result, because the useful
record is the reservation and the run that closed it, side by side:

- **Streaming freshness.** A peer→lead push or long-lived stream replacing the poll of §10.1. The
  version header (§7) is what makes adding it a negotiation rather than a flag day. **Nothing in v1
  implements or half-implements this.**
- **An upload-read route** (§5), if a use case ever needs the lead to serve a peer-stored image.
- **A non-Herdr peer — EXERCISED on 2026-09-08 for both tmux AND zellij, no longer a reservation.**
  The seam (§2,
  [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)) was walked for the first time
  in the VM lab: a **tmux** peer, enrolled under a **herdr** lead, with a real ssh reach, its own
  config root and its own trust store. Every feature in this document's peer table was driven on
  that peer through the lead: the merge carried its own tmux ids (`%0`, `$0`, `@0`), a pane read
  returned its grid, a typed reply ran a command in its shell, `send-keys` landed, a `meta` chord
  came back as the mux contract's `refused` with tmux's own reason, `history` answered `no-session`
  off the peer's own disk, an upload wrote to the peer's uploads dir and handed back a pastable path,
  `launchers` read the peer's own `launchers.toml` and not the lead's, `/api/config?host=` published
  the peer's tmux capability block distinct from the lead's herdr one, the deputy warrant armed on it
  in two phases, and `crew update` levelled it over the operator's ssh. The read-only mux conformance
  set was run against its panes through the lead
  ([`scripts/crew-mux-probe.ts`](./scripts/crew-mux-probe.ts)): **10 of 12 checks pass, and the two
  that do not are properties of §5's route table rather than of the peer** — four port verbs have no
  forwardable route, and the pane-read route fixes the grid request shape. Run adapter-locally on the
  peer itself, the same twelve pass. **A zellij peer was then run the same way, on the same day**, on
  a second member of the same crew: one zellij session with three tabs and two splits, the merge
  carried its own ids (`terminal_0`, the constant space `session`, `tab_0`), every feature in the
  peer table answered, a `meta` chord came back `refused` with zellij's own reason, and the same
  **10 of 12 through the lead and 12 of 12 adapter-locally** came back — the identical two failures,
  which is what turns "a property of the route table" from a reading into a measurement. It found
  two things tmux could not: a tab's pane count came off zellij's own listing, which counts the
  plugin panes the adapter drops, and a launcher row beside any zellij pane failed outright because
  zellij reports no pane working directory and the empty string reached its CLI as a flag value. Both
  are now contract-owned rules (*Counts*, *A blank `cwd`*), met by all three adapters.
  What the runs found, and where each finding is carried:
  [`MUX_CONTRACT.md`](./MUX_CONTRACT.md) § *Conformance across a crew link*, which also records the
  two operator-visible gaps neither leg could close from where it stood. One: a peer whose
  multiplexer dies keeps its panes on the merged snapshot while its host row still reads healthy,
  because `ServerSummary` has no per-host equivalent of `SnapshotResponse.bridge`; that reproduced on
  both multiplexers. Two: a forwarded WRITE was given the lead's POLL budget (§10.1, 1200 ms by
  default), and a launch onto the zellij peer straddled it — `write_outcome_unknown` over a tab that
  had in fact been created; **closed on 2026-09-08**, a forwarded write now carries its own
  `WRITE_BUDGET_MS` and §10.1 holds the rule. Both were crew-side decisions; the first is still
  recorded rather than taken.
  **The version-skew leg ran on the same day, 2026-09-08, and it closes this entry.** A lead built
  from the real released **1.6.0** tag took over the lab's own crew — same trust store, same
  members, same addresses — and led the tmux member and the zellij member, both built from this
  milestone, for the whole run. Every read in the peer table answered on both peers: the merged
  snapshot carried all of both peers' own pane, tab and space ids beside the lead's herdr pane, the
  host rows and the crew page rows read healthy, a pane read returned each peer's grid, a typed
  reply ran on it, `send-keys` landed, each multiplexer's `meta` refusal came back with its own
  reason, `history` answered off the peer's own disk, an upload wrote to the peer's uploads dir,
  `launchers` read the peer's own file, and a launcher ran there. The **1.6.0** lead was then
  measured against a member rebuilt on **1.6.0** on the same machine, multiplexer and panes: its
  published bodies are **field-identical** for the two members bar the `version` string, and its
  journal held no `error`, `unknown` or `unexpected` line — §7.1 states that property and names the
  test that pins it. Two differences are the lead's own age and are recorded as such rather than as
  defects: it has no per-host capability answer, so `/api/config?host=<peer>` returns the LEAD's
  block and `?host=<unknown>` returns `200` instead of `404`
  ([`MUX_CONTRACT.md`](./MUX_CONTRACT.md) § *Conformance across a crew link* names the consequence
  and the remedy); and it publishes no `linkState`, so §10.2's four states render as the two that
  build has. **Nothing about this reservation is outstanding.**
- **A route-level rule letting a peer adopt a lead it does not already pin.** Needed only once a peer
  can pin more than its single lead — roaming, multiple leads, a mesh — where the transport stops
  being the whole answer. It would reuse §8.6's signing primitives as a **signed handover** from the
  outgoing lead over a canonical string binding the new lead's crew id, member id, fingerprint,
  address and a timestamp — field-count-disjoint from §8.6's request string, which has fewer
  LF-separated fields, so the two never verify as one another under a shared key. v1 has no such
  topology: a peer learns a new lead only by re-joining (§14.5), and the transport already refuses a
  claim from any member a peer does not pin, so the rule is unbuilt.

---

## 17. Open items this document does not close

- The **final product vocabulary** for operator-visible surfaces (env keys, action ids, CLI verbs).
  Settled by [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md);
  `collie` / `lead` / `peer` / `crew` are the words *this* document
  uses and they must stay greppable.
- ~~**The general policy for a version-skewed crew.**~~ **Closed 2026-08-12 by §7.1** ("Version skew
  inside a protocol version"), which states the class rule this item asked for: the protocol integer
  is the only thing that refuses, every addition inside a protocol version MUST be additive-optional
  with absent-means-closed semantics — which is what makes an older build *behind* rather than a
  downgrade being forced on anyone — and a build-version difference is an observation `collie crew
  status` renders, never a refusal. `hello` carries the observed version as an optional response
  field (§5); §14.6 is now an instance of the rule rather than a statement of its own.
- **Concrete default values** marked as defaults above (`COLLIE_CREW_TIMEOUT_MS = 1200`, the 10-minute
  token lifetime, the 10-minute handover-approval window, the 10-year
  certificate lifetime, the `3 × pollMs` / 15 s staleness threshold) are
  starting points chosen to be consistent with today's cadence, not measured ones. M4 may move them;
  the *shapes* — a budget below the poll interval, a short single-use token, pinning-not-expiry, a
  threshold above one missed poll — are the contract.

---

## 18. The deputy and the warrant *(added 2026-08-20)*

**The problem this closes:** a lead that dies takes the front door with it, and today the only way
back is `collie promote` at a keyboard on another machine (§14.4). A **deputy** is the one peer the
operator names, in advance and while everything is healthy, as eligible to take over. This section
specifies the object that carries that consent — the **warrant** — and how it reaches every member.
It does not specify the takeover itself.

### 18.1 One deputy, one warrant

**At most one standing warrant exists in a crew at any instant.** Naming a second deputy does not add
one: it mints generation *N+1* naming the new member, which supersedes the old warrant everywhere it
lands. With one candidate there is nothing to rank, nothing to race, and no election — which is the
point. Letting any peer *claim* leadership on lead-silence would let an attacker who can take the
lead offline choose the new lead, and ADR 0014 already refused exactly that shape. Pre-designation
moves the choice back to the operator, made while the lead is healthy enough to sign it.

The deputy must be an **enrolled peer of this crew holding the current secret generation** — the same
validation `crew approve-promote` performs (§14.1). A lead cannot name itself.

**A deputy is still a peer.** It publishes no managed front door, serves no PWA and no `/api/*`, and
answers `/crew/v1/*` exactly as before (§3, ADR 0013).

### 18.2 The warrant

```ts
interface Warrant {
  crewId: string;
  generation: number;              // monotonic on the lead; higher supersedes lower, everywhere
  deputyMemberId: string | null;   // null ⇒ a REVOCATION warrant, naming nobody
  deputyFingerprint: string | null;// null iff deputyMemberId is null
  leadMemberId: string;            // whose key verifies this
  issuedAt: number;                // when this GENERATION was minted; does not move on a refresh
  refreshedAt: number;             // when it was last re-signed by a healthy lead (§18.4)
  signature: string;               // base64 ECDSA-P256-SHA256 over the canonical string below
}
```

**No new crypto** (§8.6): the lead signs with the private key behind its own pinned certificate, and
a member verifies with the certificate it already pinned as its lead's. No new key, no new algorithm,
no new trust anchor, no CA. A member verifying a warrant asks the one question it can already answer:
*did the member we pinned as our lead sign this?*

**The fingerprint is the load-bearing field.** §14.2 learned this once already: *"consent names who
may take over" is only true if the key that takes over is the one already pinned.* A warrant naming
only a member id would let anything presenting that id be accepted.

**No address and no roster.** An address is a hint the operator may re-point (§4), so binding one
would make roaming a warrant failure; a roster would make the warrant a second source of truth about
membership.

**The canonical string**, exactly — eight LF-separated fields behind a fixed domain tag (§8.6):

```
collie-crew-warrant-v2\n<crewId>\n<generation>\n<leadMemberId>\n<deputyMemberId>\n<deputyFingerprint>\n<issuedAt>\n<refreshedAt>
```

`deputyMemberId` and `deputyFingerprint` are the literal string `-` in a revocation warrant. An
**empty** field there would make two different objects share a string.

### 18.3 Supersession and revocation

- **A member keeps exactly one warrant: the highest generation it has verified, and within that
  generation the highest `refreshedAt`.** A lower generation is discarded silently; so is the same
  generation with a `refreshedAt` no newer than the one held. Monotone on both axes, so a refresh can
  never walk a warrant backwards. That is the replay defence.
- **Revocation is generation *N+1* naming nobody** — a positive, verifiable statement rather than an
  absence. A member that never hears about it still holds the old warrant; a member that hears it can
  prove it heard it. An absence could never be told from a lost message.
- **Naming a new deputy revokes the old one**, by the same mechanism, in one step.
- **The generation counter lives on the lead and never resets.** It survives revocation, restart and
  promotion (§14 — a new lead adopts the generation it is handed, then increments). A reset would
  make an old warrant verify again, which is why a revocation is *stored* rather than deleted.

### 18.4 A standing generation, re-signed while healthy, dead 30 days after its last refresh

**Not a fixed expiry from issue.** Such a warrant expires precisely when it is needed: the lead is the
only party that can re-issue one, so an operator whose lead died on holiday would find the deputy
disarmed at the one moment it mattered. That is also what separates this from §14.1's ten-minute
approval, which is a *consent to a promotion happening now*. The two are different objects and must
not share a lifetime.

**Not standing forever, either.** A capability that outlives the operator's memory of granting it is a
liability.

So: **the generation is standing; the signature is refreshed.**

- The lead **re-signs the current generation on a healthy sweep** — same generation, same deputy, same
  fingerprint, new `refreshedAt`, new signature — at most **once an hour**. The refreshed warrant
  rides the same push that already carries it, and a member already holding this generation at this
  refresh is not re-pushed, so the steady-state wire cost is **one small body per member per hour**,
  not one per sweep.
- **A warrant is dead at `refreshedAt + 30 days`**, so it is only ever as old as the last time the
  crew was healthy. A crew in daily use never approaches it; a crew that has been dark for a month
  disarms itself.
- **An expired warrant is not refreshed.** It is dead on every clock that holds it, and re-signing it
  would silently re-arm a crew nobody has touched in a month. `collie crew deputy` is the way back.
- **Expiry is not revocation.** A revocation is immediate but only reaches machines that are up; an
  expiry reaches every machine but takes 30 days. Both are needed and neither substitutes for the
  other.
- **Validity is evaluated on each verifier's own clock**, and §8.6 already establishes that another
  member's clock is never trusted for freshness. A machine whose clock is a month fast disarms early —
  the fail-closed direction, and accepted.

**What bounds a warrant regardless of its lifetime:** the one-warrant invariant, generation-based
revocation, the fingerprint binding, and — decisively — the fact that **holding a warrant grants
nothing by itself**. What a takeover additionally requires is specified with the takeover, not here.

### 18.5 Distribution, and the two-phase arming nobody can skip

A peer's listener is built with **exactly one TLS anchor** — its lead's certificate — and
`server.reload({ tls })` does **not** swap a pinned `ca` (§8.1). Therefore a warrant that arrives over
the crew link lands **on disk**, and is **inert at the transport until that member restarts**. No
route, signature or warrant can climb that wall.

The restart that completes phase 2 therefore rides the operator's own SSH (§18.13), and the crew link
never carries an instruction to restart. A restart message on the wire would be a remote code path
behind the same two factors that guard a pane read, and it would turn the link into a control plane
only to skip an SSH leg Collie already has ([ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)).

| Phase | What happens | When it takes effect |
|---|---|---|
| **1 — stored** | The lead pushes the warrant to every member (`POST /crew/v1/warrant`, §5). Each verifies the lead's signature, checks the generation and persists it beside its trust material. | Immediately. The member now *knows* who the deputy is. |
| **2 — anchored** | The member's next restart builds its listener with the deputy's certificate as a second anchor — **iff** the stored warrant verifies against the certificate it already pinned as its lead's, is for this crew, names a deputy that is neither itself nor its own lead, arrives with the certificate its fingerprint names, and is not expired on this member's own clock. Any other reading leaves exactly the one anchor it has always had. The full rule, and the honest consequence of a second anchor for §8.1's boolean, are at §8.1's 2026-08-20 amendment. | At the restart. Until then a takeover from that member's side is **impossible**, not merely refused. |

**The push carries the deputy's certificate PEM alongside the warrant**, and the receiver accepts it
only if `sha256(certPem)` equals the warrant's `deputyFingerprint`. This is the identical rule §8.2
uses at enrollment, for the identical reason: BoringSSL anchors on **certificates**, so a hash alone
could never be enforced. The certificate is inside the signature *by proxy, not by inclusion* —
signing a ~700-byte blob would buy no additional guarantee. A revocation names nobody and therefore
carries no certificate; one that arrives with a certificate is refused.

**The receiving order is the rule**, and it runs outside-in: shape, then whose warrant this is, then
the signature, then the certificate that rode with it, then the clock, then supersession. A caller who
cannot sign therefore never learns which generation this collie holds. **A refusal costs no write**:
a warrant that does not verify leaves the member holding exactly what it held before.

**Re-push rides the sweep the lead already runs — there is no second timer** (§10.1, §11). Each poll's
`snapshot` answer carries the member's `warrantGeneration` / `warrantRefreshedAt` (§5), so the
comparison is two fields on an exchange that already happens and costs no dial to *decide*. Only a
member genuinely behind is dialled, which covers three cases with one mechanism: a member that was
offline when the deputy was named, a member that has never heard of warrants, and every member once
an hour when the signature is refreshed. **A member that did not answer is skipped**, not pushed to
blind — it has said nothing about what it holds, and a second dial into a dead link is a second
failure per tick for no information. The push runs off the tick and is never awaited, so a sweep
still costs one strict budget (§10.1).

### 18.6 Local state

The warrant and the lead's designation land in the **trust store** as optional top-level fields
(`deputy`, `warrant`), sibling to `pendingHandover` (§14.1). **No new state file**, and solo writes
none of it (§11). `parseTrustStore` builds its result from an explicit field whitelist, so each field
is named in both the validator and the returned result or it is silently dropped on every read —
§14.1 records that exact trap. **`TRUST_STORE_VERSION` stays `1`**: the fields are read as optional
and an *unknown* store version is refused, so bumping it would make an updated collie reject its own
pre-amendment store (§14.6's reasoning, verbatim). A malformed warrant or designation invalidates the
**whole** store rather than being read around — a hole in a trust file is an unpinned member.

A peer stores the warrant and the deputy's certificate; it does **not** store the `deputy`
designation, which is the operator's decision *on the lead*. Who the deputy is, on a peer, is inside
the warrant.

### 18.7 Compatibility

**`X-Crew-Protocol` stays `1`.** The route is new (a `404` is closed everywhere), and the two response
fields are additive-optional with an absent pair reading as "holds no warrant" — the reading that
makes the lead push rather than assume. Verified precedent: `PeerClient.hello` reads `protocol` and
`member` by name and passes unknown siblings over without inspection (§7.1).

**What is *not* additive, stated plainly:** a pre-amendment member is **not warrant-capable** and no
amount of protocol politeness changes that — it has no warrant, no second anchor and no route. That is
a **capability** gap, not a **compatibility** gap: nothing breaks, one thing is unavailable, and
`crew status` says which members it is unavailable for. Bumping the protocol integer would be
actively wrong — §7's window is exact-match, so a bump takes **every** route down between differently
updated members in order to add a feature that degrades gracefully on its own.

### 18.8 Not specified here

**Nothing.** Every item that was on this list has landed.

*(The deposed state, the self-heal and the boot gate were on it until 2026-08-20 and are now §18.11
and §18.12. The `collie crew deputy` verb was on it until 2026-08-20 and is now §18.13. The pairing
sync, the standby door and the takeover exchange were on it until 2026-08-20 and are now §18.14,
§18.15 and §18.16.)*

### 18.9 A peer knows when its lead last called *(added 2026-08-20)*

**`lastDialledAt`: the epoch-ms receipt of the last **admitted** crew request from this peer's lead,
stamped on the peer's own clock.** Every admitted request refreshes it — a poll, a proxied pane read,
a forwarded write — which is §10.2's *every landed call is a receipt* rule, reached from the other
side of the link and for the same reason: the sweep relaxes to `COLLIE_POLL_IDLE_MS` while a phone
watching a pane polls at 1.5 s, so a receipt only the sweep refreshed would describe a perfectly
healthy link as quiet.

- **In memory, never persisted.** It describes a *process*, and §7.1's rule for exactly this shape
  applies: a persisted receipt would survive the restart it is meant to report and would then state a
  falsehood with the authority of the trust store. The **process start time** covers the boot case —
  a collie that has just started has never been dialled by anybody, so silence is measured from the
  **later** of the last dial and that start, or a reboot would read as maximal silence from its first
  instant.
- **A refusal is not a receipt.** Both factors must pass first; the number describes calls that
  *landed*, not calls that arrived.
- **A refusal on the SECRET is recorded separately, and is not silence either.** A `secret` factor
  means the identity was fine, and on a peer the only identity the transport can attest is its
  lead's — so it is precisely *my lead is calling me and I no longer hold the crew secret*, which is
  §8.4's rotation seen from the side that was dropped. It is what lets §18.12's *stranded by a
  rotation* be **named** rather than guessed at. The request is still refused, exactly as before.
- **There is exactly one of this number.** A door that arms on a fact `crew status` does not print is
  a door nobody can explain, so every reader — the status line, and the deputy's arming rule when it
  lands — reads this one.

**Nothing about it crosses the wire.** It is a fact a peer holds about calls it received; no field,
no header, no route.

**How a different process reads it** *(amended 2026-08-20)*. `collie crew status` is not the bridge —
it is a one-shot verb in its own process, and a number held only in the bridge's memory is a number
it cannot print. So the running process **checkpoints** the two receipts, the generation its listener
actually anchored, and its deposed state (§18.12) into the **runtime marker**
(`crew-runtime.json`, `bridge/crew/staleness.ts`), on the session-refresh tick it already runs and
never on a new timer.

This does not reopen "in memory, never persisted", and the distinction is structural rather than a
promise. Every clause of the refusal above is closed by where it lands: **the marker is not the trust
store**, it is **rewritten whole at every boot with a fresh `bootedAt`**, and silence is computed
from the **later** of the receipt and that boot stamp — so a checkpoint left by a previous process is
dominated by the new boot stamp and can never make a link look quieter than it is. `checkpointedAt`
says how old the checkpoint itself is, which is how a reader distinguishes "the lead is quiet" from
"no bridge is running here". There is still exactly one of each number: the process holds it, and
every reader reads its one copy.

**Still nothing crosses the wire.** The marker is a local diagnostic file, mode 0600 beside the trust
store, and no route reads it or reports it.

The marker also records the build (`crewVersion`, the bare string §5's hello carries), written at boot
with the rest of the boot half. `collie update` reads it to check a peer with no standby door: that
peer is reached by its TLS certificate, which names no build, so the update compares the marker's
build as it does on every other machine. A marker from a bridge that predates the field has no build
and reads as it did before.

### 18.10 `lead_conflict` — a named answer when a peer follows a different lead *(added 2026-08-20)*

**Before this amendment** a lead dialling a peer that follows someone else got either a TLS refusal
(if it was no longer in that peer's anchors) or an admitted request served against a roster that
silently disagreed with it. Neither says what happened.

**Now:** a collie whose pinned lead is **not** the caller answers **`409 Conflict`** — the status §7
already uses for "we do not agree about who we are talking to" — with:

```json
{ "error": "this collie follows lead \"nas\" since warrant generation 7",
  "code": "lead_conflict",
  "leadMemberId": "nas",
  "warrantGeneration": 7,
  "warrant": { "…": "the warrant that deposed the caller, when this collie holds it" } }
```

- **Only a collie that HAS a lead answers it.** A lead pins its members individually and each of them
  is a legitimate caller, so the same comparison on a lead would refuse its whole roster.
- **It is decided on the caller's claimed identity, and that is sound *for a refusal*.** A verified
  §8.6 signature names the member outright; absent one, `X-Crew-Member` is a hint the transport
  cannot corroborate (§6). A hint is never enough to *admit* and nothing here admits anything — the
  caller has already cleared both factors — and the worst a forged header buys is a `409` naming this
  collie's own lead plus a deliberately public object.
- **It names the new lead's member id, its generation, and the warrant — and nothing else.** Not an
  address, not a certificate: the answering member is not a directory, and a member id is already
  knowable to any admitted caller (§5).
- **The warrant rides along only when it IS the proof** — a warrant naming the member this collie now
  follows. A revocation, or one naming somebody else, proves nothing about this conflict. That
  distinction is what turns a deposition into a **self-heal** rather than a park (§18.12).
- **It carries §6's headers.** The status is shared with §7's protocol mismatch; a `409` with no
  version banner would be read as a version skew, which is the one reading it must never get.
- **The dialling side renders it as a state, never as a generic failure** — §10.2's fourth,
  `conflicted` — and does not poll it: there is nothing useful to fetch from a machine that belongs
  to someone else's view of the crew.
- **It survives into the lead's own belief about that member** *(amended 2026-08-20)*. The registry
  holds `health: "conflicted"` with the lead and generation the peer named, and `collie crew status`
  prints **`this peer follows another lead "nas" (warrant generation 7)`**. Folding it into
  `unreachable` would render "this peer belongs to someone else's crew now" as "the laptop is shut",
  and no amount of waiting fixes the first. The generation is carried beside the id rather than only
  in the sentence because the operator's next move depends on it: **higher** than this lead's own is
  a takeover this machine has not heard about; **lower** is a peer that has not caught up.
- **The phone's projection is unchanged, deliberately.** §10.2 shows three states, and a `conflicted`
  member is still one the phone cannot be served from — it renders as unreachable there, carrying the
  answering peer's own sentence as the reason. The fourth state is the **operator's**, on a surface
  where the remedy is a membership decision rather than a retry.

### 18.11 The boot-time gate against a split brain *(added 2026-08-20)*

**The failure this closes:** the old lead was down during a takeover, so nobody could tell it
anything. It comes back up hours later, reads a trust store that still says `lead`, publishes,
answers the failover proxy's health check with `200` — and the proxy swings the operator's phone back
onto a machine with a stale roster and no knowledge of what happened since.

**So: a collie booting into `lead` mode with a non-empty roster probes its members before it
publishes anything.**

- **Budget:** §10.4's patient budget, concurrent, **once**. It arms no timer and it repeats never.
- **A PROVEN conflicting answer deposes it before it serves a byte** *(amended 2026-09-01)* — the
  answer must carry a warrant that passes §18.12's *what counts as learning*: signed by this
  machine's own key, stamped with this crew's id, at a generation at least its own. Because §18.10's
  named answer carries that warrant, the deposition and §18.12's self-heal happen in the **same
  boot**: a machine that was merely down during a takeover comes back up as a working peer, in one
  restart, having published nothing in between. That is the common case and it is the whole reason
  the gate sits at boot rather than at first conflict.
- **An unproven claim warns once and changes nothing** *(amended 2026-09-01)* — a member reporting a
  `warrantGeneration` **higher** than this machine's own but carrying no warrant, a §18.10 answer
  with no warrant, and a warrant stamped for a different crew are each logged once at that boot, and
  the lead keeps publishing. Until 2026-09-01 this section deposed on the bare generation too, and a
  peer that carried one stale deputy field out of a crew it had left could take a new lead's front
  door down with it. An answer is evidence only when it proves something; arrival order and a
  counter are not proof.
- **Silence from every member publishes anyway.** Fail-open on *no answer* is forced: the common case
  for "nobody answered" is a lead rebooting first after a power cut, and a lead that refuses to come
  up because its peers are still booting is an outage manufactured out of a safety check. Fail-closed
  on a *proven* conflicting answer is the point — **a proof is evidence; silence is not, and neither
  is an unproven claim.**
- **An empty roster asks nothing.** A lead with no members has nobody who could contradict it.

**This is not a peer-side timer and it is not an election** (§15). It changes no state on any machine
it asks.

### 18.12 The deposed state, and the self-heal that ends it *(added 2026-08-20)*

**A former lead that learns the crown has moved stops being a lead, loudly — and then finishes its own
demotion all the way to `peer`, on materials both machines already hold.**

### What counts as learning

Exactly one thing: **a warrant of a generation at least as high as its own, naming a deputy other
than nobody, verified against its own certificate's public key.** A lead can verify its own
signature, and that is the whole reason the warrant is signed by the lead rather than attested by the
deputy: what deposes a machine is its own past consent handed back to it. Nothing else does — not a
peer refusing it, not an unreachable roster, not a timeout. *(amended 2026-09-01)* §18.11's boot gate
reads this clause unchanged: a foreign warrant or an unproven higher generation is a warning there,
not a deposition.

**Expiry is deliberately not a clause.** A warrant's 30 days gate what it may *arm* (§18.4), not what
it *proves*: a machine that refused to believe an expired proof would keep leading a crew that has
already moved on, which is the split brain this section exists to close.

Two delivery paths, in order of reliability:

1. **The new lead tells it** — `POST /crew/v1/warrant`, arriving at a collie that still believes it
   leads. The old lead's listener pins nothing inbound (§8.1), so the call is admitted on the crew
   secret plus a §8.6 signature, which is why that route joined the signable set (§5). The caller
   must be the member the warrant **names**: a warrant is public (§8.5), so anyone who ever held one
   could replay it, and requiring the presenter to be the named deputy means a replay by a third
   member proves nothing.
2. **A peer tells it** — §18.10's answer, when the old lead dials that peer. **Best-effort and
   time-boxed**: it works only while that peer's anchor list still contains the old lead's
   certificate, i.e. until its next restart. Do not build on this path; build on (1) and on §18.11.

### What a deposed collie does immediately

- **Stops polling.** Its roster is void as a *lead's* roster; dialling it would be a second lead's
  traffic. It keeps the roster's **contents** — the self-heal reads the new lead's certificate out of
  it.
- **Stops serving the app front door, and FAILS its health check.** `GET /standby/health` answers
  non-`200`, so a failover proxy stops routing to it *before* an operator notices. This is the
  property the whole state exists for.
- **Keeps one page, at every path, at `200`**, naming the crew, the machine that leads now, the
  generation, and **which of the three outcomes below it is in**. A `200` here beside a non-`200` on
  health is deliberate: a human who reaches it deserves an answer; a proxy asking whether to route
  here deserves a refusal. It is `text/plain` — it interpolates an operator-typed crew name, and
  plain text has no escaping question to get wrong on a machine already in a degraded state.
- **Announces the transition, and never re-enters silently** — an audit line (`crew.deposed`) and a
  log line. A machine rejoining a crew by itself must be a thing the operator reads about, not a
  thing they discover; the announcement is part of the security property, not the UX.
- **Does NOT tear down its own front door.** `tailscale serve` is a publishing act owned by
  `collie serve`/`unserve` and by *this* machine's operator, who may be elsewhere (ADR 0001). Failing
  the health check is what makes the un-torn-down door harmless meanwhile, and the page names the
  command.

### The self-heal

On a verified proof the machine completes the demotion in **one committed transition**:

1. **Resolve the new lead from its own roster.** Take the warrant's `deputyMemberId`, find that member
   locally, and require `sha256(certPem) === warrant.deputyFingerprint`. **The certificate comes from
   its own disk, never from the wire** — a fingerprint is only a pin if the certificate behind it was
   already held.
2. **Rewrite the trust store:** `role: peer`, `lead: <that member>`, `peers: []`, **crew secret kept,
   own identity and member id kept**, the proof stored as the warrant it holds (so the generation
   advances and an older one can never be replayed at it), the deputy designation and any pending
   handover cleared. One write, one audit line — §14.5's *a role change, not a re-enrollment*,
   reached from the other direction.
3. **It takes effect at the next process start.** Nothing here restarts the bridge: the supervision
   tier is the CLI's knowledge, and an unsupervised bridge that exited to be revived would simply be
   gone. This is the same shape §14's demotion already has — *demoted on disk, still a lead in
   memory* — and the deposed page plus the failing health check are what make the interval harmless.
   **The exception is §18.11's boot gate**, which runs before anything is wired: a machine deposed
   there resolves its mode from the healed store and comes up a peer in the same boot, with no second
   process involved.
4. **Wait to be dialled.** A peer never initiates. The new lead is already polling this machine's
   address — it adopted that roster entry at the takeover — so the first successful `hello`/`snapshot`
   completes the re-entry. There is no rejoin handshake, because there is nothing to negotiate.

**Nothing is minted and nothing is learned.** Every certificate involved was pinned before the event,
the crew secret is unchanged, and no fingerprint is learned from the message that delivered it. The
transition is strictly **privilege-decreasing** — from the role §8.5 describes as reaching
"everything, on every member" to the one that reaches its own terminals and nothing else — which is
what makes an automatic membership change tolerable here and nowhere else.

### Three outcomes, and `crew status` must name which one

| Outcome | Condition | State |
|---|---|---|
| **healed** | The warrant verifies and the roster holds a certificate matching `deputyFingerprint`. | Transitional. An ordinary peer at the next restart, and a *reachable* one at the new lead's next sweep. |
| **parked — unverifiable** | The signature does not verify against this machine's own certificate, **or** the roster holds no certificate matching `deputyFingerprint`, **or** the conflict arrived with no warrant at all. | **Terminal.** One page, failing health, and the failing check named. Recovery is `collie crew add` from the new lead, or `collie join` with a fresh token. |
| **parked — stranded by a rotation** | Healed, but the crew secret rotated while this machine was away (§8.4). | **Terminal until the operator acts**, for §8.4's reason and not this feature's. |

**Why a failed proof parks rather than retries.** A warrant that does not verify is not a stale
message; it is a machine being told something by someone who cannot prove they may say it, and
retrying is how a refusal becomes a poll. A warrant naming a deputy this machine never enrolled is
either a hand-edited store or a crew it does not belong to. Either way the honest answer is to stop.

**The rotation case is reached AFTER the heal, never at it.** At the instant a takeover commits the
secret is unchanged (§14.5 reuses it), so nothing at heal time can tell that a rotation is coming.
What tells the returning machine is §8.4's own mechanics: the new lead rotated while it was away,
marked it `unenrolled`, and now dials it with a secret it does not hold — so its lead is *identified
and refused on the second factor*, which is exactly the fact §18.9 records. §8.4's rule is **not
relaxed**; what this section adds is that the state is **named** rather than mistaken for silence,
for a failure of the self-heal, or for `unreachable` (§10.2's states are not to be conflated).

### Not specified here

The takeover exchange that produces the deposition in the first place, and the standby door.

### 18.13 `collie crew deputy` — the operator's verb *(added 2026-08-20)*

The verb that mints §18.2's warrant, distributes it and completes §18.5's second phase. **It adds no
wire surface**: the mint is local, the push is `POST /crew/v1/warrant` exactly as §18.5 already
specifies it, and the restart rides the operator's own SSH and is never a crew message (ADR 0016).

- **`collie crew deputy <member>`**, on the lead. Refuses a collie that is not a lead, a member it
  does not pin, an `unenrolled` member, one behind on the secret generation, and itself (§18.1's
  validation, each refusal named separately so the operator knows which one it was). Then: mint,
  restart this lead, push to every enrolled peer, probe every peer read-only over SSH, ask **once**
  for the whole batch, restart each consented machine. Non-interactive aborts; there is no `--yes`.
- **A re-run naming the deputy that is already standing does not mint.** §18.3's rule — naming a
  deputy mints *N+1* — is a rule about a **change**. A re-run is a **retry**, and the common one:
  a machine had no SSH record, the operator fixed it and ran the same command again. Minting there
  would climb the generation on every attempt and make every peer already armed stale, so the re-run
  would undo the arming it was run to finish. An **expired** warrant is not re-used; that one mints.
- **`collie crew deputy --revoke`** mints §18.3's revocation, pushes it, and offers the same restart
  batch — a stored revocation is provable, but a peer keeps *admitting* the old deputy's certificate
  until its listener is rebuilt. Revoking when nobody is named writes nothing and is not an error.
- **A member with no SSH record, or one that could not be restarted, is REPORTED, never silently
  skipped**: `warrant stored, anchor INACTIVE — restart <member>`, in `crew deputy`'s own output and
  in `crew status` thereafter.

**What each side can honestly say about anchoring.** A peer knows it exactly — its own process built
the listener, and §18.9's checkpoint carries the generation it built it from. What a *lead* knows on
its own is what its operator did from this machine, so the armed generation is recorded per member in
`crew-ops.json` beside the SSH route (ADR 0016 — operator-local, never trust, never a wire field). It
is a **lower bound**: a peer that restarted for its own reasons has anchored without it moving.

**This paragraph used to end there, and that was the bug.** It also said no field reports anchoring
*"because a lead could not act on one"* — which a live drill disproved: the lead accused an armed
deputy of being un-armed, and `crew deputy` offered to restart it again. §18.17 amends it. The peer now
reports `warrantActiveGeneration`, the lead prefers that report over this record, and a confirmed
report refreshes the record so the offline view converges. The record survives unchanged as the answer
for a member that is not answering, or is too old to say.

### 18.14 The pairing sync — the lead's device registry, on the deputy *(added 2026-08-20)*

The standby door (§18.15) authenticates the operator's phone with **the pairing credential the phone
already holds** (`bridge/pairing.ts`) and nothing else. The deputy must therefore be able to verify a
token the *lead* minted, so the lead pushes its registry.

| | |
|---|---|
| **Route** | `POST /crew/v1/pairing`, lead → **deputy only** |
| **Gate** | the crew's two factors (§8.1), plus a role check: the caller must be *this collie's own lead*, **and this collie must hold a verified warrant naming itself**. Every other peer that ever receives one refuses it. |
| **Body** | `{ crewId, leadMemberId, devices: [{ label, tokenHash, createdAt, expiresAt? }] }`. Every field is required except `expiresAt`, because the route is new and a new route may require its own fields (§7.1). `expiresAt` *(added 2026-10-06, M46)* is additive-optional: sent only for a device paired with `collie pair --expires` or given one by `devices set-expiry`, and folded into `pairingDigest` only then, so a registry without expiries digests exactly as before. A non-numeric value refuses the body. The standby door refuses a token past its `expiresAt`, and a takeover adopts the field with the device. A deputy one release behind ignores it and honours the token until it updates. |
| **Sent** | at designation and on every change: a `pair`, a `devices revoke`, a `devices set-expiry` or `clear-expiry`, nothing else. |
| **Absent (404)** | no credential to verify ⇒ **the standby door refuses to arm.** Closed. |

- **Only hashes cross.** The token was shown once, at claim time, and is not recoverable
  (`pairing.ts`), so a store that leaks yields nothing spendable — the same reasoning `PendingInvite`
  already runs on. `lastSeenAt` is deliberately **not** sent: it is a fact about the lead's own
  traffic that the deputy could not keep true, and it is stamped on a throttle, so including it would
  make every sixty-second write look like a registry change.
- **No second timer and no dial to decide.** The deputy reports the digest of the registry it
  actually holds — `pairingDigest`, an additive-optional field on `hello` and `snapshot` (§5) — and
  the lead pushes when, and only when, that report differs from what it would send. It rides the
  sweep the lead already runs (§10.1, §11) and costs no round trip to decide.

  **It is a REPORT and not a memory, and that distinction was paid for.** The lead used to remember
  what it had pushed in a process-local field. `collie crew deputy` restarts the local bridge as its
  last step (§18.13), so the process that knew it still owed a sync was replaced by one that had never
  offered it — and nothing ever asked the deputy. A live drill found a designated deputy that never
  received a registry at all, with no error anywhere: the lead believed there was nothing to do. Asked
  rather than remembered, the decision survives a restart on either side, converges after a failed
  push, and corrects a deputy whose file was removed. This is the warrant's own discipline (§18.5),
  applied to the second thing a deputy needs.
- **A replace is wholesale, never a merge**, because a revocation on the lead has to be able to
  *remove* a device on the deputy.
- **It lands in `standby-devices.json`** — its own file, its own version integer, 0600 in a 0700
  directory, temp-then-rename — and is **NEVER merged into the deputy's own `paired-devices.json`.**
  This is not tidiness. The deputy's own registry decides who may use the deputy's **own** front
  door, and pairing is always on (ADR 0086, amended 2026-10-07: before it, *the registry is
  non-empty* armed the gate, so a merge would have armed it). A merge would silently let every phone
  paired with the lead read and drive the deputy directly, on a machine where its operator never ran
  `collie pair` for them. The synced entries are adopted into the deputy's own registry **at takeover
  commit and only then** (§18.16), because after the commit that machine *is* the lead and the phone
  must keep working against the credential it already holds.
- **A label collision is a FINDING, and it never refuses the sync** *(amended 2026-08-20, after a
  live drill)*. The receiver applies the sync and reports the clashing labels on the exchange —
  `pairingCollision`, an additive-optional field on `hello` and `snapshot` beside `pairingDigest`,
  with absent or empty meaning *no finding*.

  **Refusing it was a security bug, not a stricter reading.** The refusal froze the deputy's copy at
  whatever it held when the clash first appeared, so a device revoked on the lead stayed valid at that
  machine's standby door **indefinitely** — observed on a live crew: `collie devices revoke` succeeded,
  and thirty-five seconds and many sweeps later the deputy's file still listed the revoked device. It
  protected nothing, either: **a sync never touches the receiver's own registry.** It replaces
  `standby-devices.json`, a separate file holding the hashes the *door* checks against.

  RFC §16 decision 6 is intact and its refusal is where it belongs: labels are the revoke handle
  (`pairing.ts` → `removeDevice`), and a silently renamed device is one the operator cannot revoke by
  the name they know it by — so **the ADOPTION refuses**. That is the takeover commit (§18.16), where
  entries actually enter `paired-devices.json` under a name; it is guarded twice there, and either
  guard aborts the whole takeover and writes nothing. The finding rides the exchange rather than the
  sync's answer for the same reason the digest does: a finding delivered once, on whichever push
  happened to land, is invisible on every sweep that has nothing to push.

  **Compatibility.** A pre-amendment receiver still answers `409 pairing_label_collision`; a lead
  reads it and surfaces the finding, but that build's copy stays frozen until it is updated — a
  capability gap the lead cannot close from its side, and one `crew status` names.
  **The lead reads that `code` and those `labels` off the refusal**, exactly as it reads §18.10's
  `lead_conflict` off the same status. This `409` is a *refusal* and not §7's version skew: the
  deputy read the body perfectly and declined it for a fact on its own disk. Classifying it as a skew
  would blame the protocol for a duplicate device label and would leave the lead — the one machine
  whose operator can rename it — unable to say which label. The labels are the deputy's own device
  names, so they are surfaced by `collie crew status` **there as received**, never re-derived.

#### The second payload: the crew's launcher rows *(added 2026-11-03, ADR 0127 point 5)*

The lead's launcher rows are the crew's rows (ADR 0127), so a deputy that takes over must still offer
them, or the New screen would lose every row the operator declared on the old lead. The lead
therefore sends them beside the registry, on the same sweep and by the same rule.

| | |
|---|---|
| **Route** | `POST /crew/v1/launchers-copy`, lead → **deputy only** |
| **Gate** | the same as `pairing`: the crew's two factors (§8.1), the caller is *this collie's own lead*, and this collie holds a verified warrant naming itself. |
| **Body** | `{ rows: [{ command, label, kind, noPrompts, cwd?, harness? }] }`: the rows a launch on the lead matches, its `launchers.toml` first, then the rows phones added there, at most 200. `kind` is `agent` or `command`. A `cwd` under the lead's home is written `~/rel`, as the launch carry writes it (ADR 0127 point 3), so the deputy reads it under its own home. One bad row, or two rows with one `command`, refuses the whole body with a `400`. Every field but `cwd` and `harness` is required: the route is new (§7.1). |
| **Sent** | when the deputy's `launchersDigest` (§5) differs from the digest of what the lead would send: absent, or another. |
| **Absent (404)** | a deputy before the route. The lead stops sending to it until the next connect (a failed sweep answer, or a new version on one), and a takeover by that deputy shows only its own rows. |

- **A copy, never a merge.** It lands in `standby-launchers.json` — its own file and version, 0600
  in a 0700 directory, temp-then-rename — as `{ version: 1, crewId, from, at, rows }`. It is never
  written into the deputy's `launchers.toml` or `launchers-added.json`.
- **Served only while the deputy leads.** A cold deputy holds the copy and answers its own
  `GET /api/launchers` and `POST /api/launch` from its own rows alone. Once it leads the crew the copy
  is from, after a takeover (§18.16) or a handover (§14), the copy joins its own rows, which win on the
  same `command`: plain rows on itself, the lead's rows on every member (ADR 0127 points 1 to 3). A
  leading deputy's own sync to its next deputy sends that same list.
- **Kept across a restart, cleared on demotion.** At boot the deputy loads the file and keeps it while
  its trust store still names it its lead's deputy (same crew, same lead), or names it the crew's lead;
  a deputy that restarts while its lead is down therefore still has the copy for a takeover. A warrant
  naming another deputy or none, a different lead, or another crew removes the file, by that same rule,
  at boot and whenever the trust store changes under the running process.

> **The boundary this amends, stated rather than quietly outlived.** `bridge/server.ts` records that
> pairing is "**NOT** threaded into the crew surface … a lead does not hold one of this collie's
> pairing tokens and must never need one." **The rule survives verbatim: no crew request is ever
> admitted by a pairing token**, and this route is admitted by the crew's own two factors plus a role
> check like every other one. What is new is that a *browser* credential's hash rides a crew route and
> lands on a peer's disk, which is adjacent enough that the comment there carries the exception and a
> pointer. `X-Crew-Device` (§12's forwarded attribution) is untouched, and neither substitutes for the
> other.

### 18.15 The standby door *(added 2026-08-20)*

**A second HTTP listener the deputy binds, and the one narrow exception to a peer publishing
nothing** (ADR 0013).

It cannot ride the crew listener, and that is a measurement rather than a preference: §8.1's
amendment records that `COLLIE_PEER_BROWSER=1` and a pinned listener are mutually exclusive, because
a browser cannot present the lead's client certificate. A phone is a browser, so the choice was a
second listener or no feature.

- **Bind:** `COLLIE_STANDBY_HOST` (default `127.0.0.1`) and `COLLIE_STANDBY_PORT`. **Absent
  `COLLIE_STANDBY_PORT` means no standby door at all** — nothing is bound, nothing is served, and the
  deputy is a plain peer that can still be taken over from a keyboard by §14's promotion. Absent means
  closed. **A LEAD with the key set binds the port too and answers only the health check**, because a
  failover proxy's fallback backend points at it: a deputy that took over and came back up as the lead
  would otherwise leave the proxy health-checking a closed port and swinging the phone back onto the
  machine that died.
- **Plain HTTP behind the operator's own ingress.** Collie **binds** it and publishes nothing: no
  `tailscale serve`, never `funnel`, no ownership record. ADR 0001's criterion is untouched — we still
  manage only what we run and can test.
- **Three routes, and no more.** No PWA, no `/api/*`, no SPA fallback, no `/auth` placeholder; every
  other path on that port is a bare `404`. *A route that does not exist cannot be mis-gated.*

- **Every response on this port carries `X-Collie-Version: <semver>+<sha>` *(added 2026-09-03)*.**
  Any path, any status, armed or cold, the `404` included. It is additive: no body changes and no
  route is added. The detached updater's health gate needs to know which build came back after a
  restart, and on a peer it cannot ask `GET /api/health` — that port is behind the crew's mutual TLS,
  and a wide-bound instance is not on loopback for it either. This port is plain HTTP on its own
  address in every one of those states, so the answer rides it. The front door's `X-Collie-Build`
  header answers a different question, which is the web bundle's id; the standby door's
  `X-Collie-Version` header answers the running version. Two ports, two headers, two questions, and
  `/standby/health`'s body names both facts under their own names too.

| Method | Path | Gate | Answer |
|---|---|---|---|
| `GET` | `/standby/health` | none | `503` + `{"state":"cold",…}` while the lead is fresh; `200` + `{"state":"armed","silentForMs":…}` once armed. Both answers also carry `version` (`<semver>+<sha>`) and `build` (the on-disk bundle id). **Never a body a stranger can learn a member id from.** |
| `GET` | `/standby` | none (a read) | The page, in both states. |
| `POST` | `/standby/takeover` | **pairing bearer credential only** | Runs §18.16. `409` with the reason while cold — the credential is not even consulted there. |

**Armed** — the definition, and all three factors are required:

```
armed  ⇔  a VERIFIED warrant on this machine's own disk names THIS machine
        ∧  now - max(lastDialledAt, processStartedAt) >= COLLIE_STANDBY_ARM_MS
        ∧  the synced pairing registry is non-empty

COLLIE_STANDBY_ARM_MS  default = max(30_000, 2.5 × COLLIE_POLL_IDLE_MS)
```

- **The default is a formula, not a number, and that is the point.** At today's defaults both terms
  are 30 s. An operator who relaxes the idle poll to save a laptop's battery moves the threshold with
  it automatically, instead of discovering months later that their idle crew arms its own door every
  night. The threshold **must** exceed `COLLIE_POLL_IDLE_MS` or an idle crew arms itself; the formula
  guarantees it, and an operator who overrides it below that line gets a boot warning and is **not**
  refused.
- **`lastDialledAt` is §18.9's number, and there is only one of it.** The door and `collie crew
  status` read the same value: a door that arms on a fact `crew status` does not print is a door
  nobody can explain.
- **`processStartedAt` is in the max on purpose.** A deputy that has just restarted has never been
  dialled by anyone; without it, every reboot would arm the door instantly.
- **An EMPTY synced registry refuses to arm**, rather than arming ungated: an ungated takeover button
  on an unpublished port is a takeover button for anyone who reaches the port.
- **Arming is reversible and instantaneous.** The lead's next landed call disarms it. Nothing is
  persisted and no state machine survives it — a door that flaps with the lead's connectivity is
  correct, because it grants nothing.

**The device-header gate is NOT applied here, and that is a deliberate, documented narrowing.**
`COLLIE_DEVICE_HEADER` and pairing compose by AND on `/api/*` and that stays true everywhere else. The
standby door is the exception because **the failover path is precisely when an ingress is
misbehaving**: a header the *broken* proxy should have injected is not a second factor there, it is a
dependency on the component that just failed. The pairing credential has no such failure mode — the
phone holds it and the deputy checks it against a registry on its own disk (§18.14).

**The page** is server-rendered from the bridge: one sentence, one button, no external asset, no
framework, `default-src 'none'` with the single inline script admitted by its own SHA-256 hash. That
script exists for exactly one reason — the pairing credential lives in this origin's `localStorage`
and an HTML form post cannot carry an `Authorization` header. Every interpolation is HTML-escaped
without exception. While **cold** the page is a statement of fact with no action on it at all, which
is what lets an operator confirm the door before the bad day rather than during it. **A two-machine
crew has no witness, is allowed anyway, and the page says so above the button** — there, the operator
is the entire evidence base.

**`/standby/health` is answered by three kinds of machine, and the three answers are the feature:** a
**lead** answers `200` while it leads, a **deposed** lead answers `503` (§18.12), and a **deputy**
answers `503` until it arms and `200` after. One name for one question — *should anything route
here?* — asked of both backends behind one failover hostname.

### 18.16 The takeover exchange *(added 2026-08-20)*

The one thing that **spends** a warrant. Three steps, and the order is the safety.

**(a) Ask the lead first.** One `GET /crew/v1/hello` at the lead, on §10.4's patient budget, and no
retry — a second attempt is a slower way to get the same answer. **If the lead answers, the takeover
is REFUSED** and nothing anywhere has changed.

**(b) Ask the peers, twice.** `POST /crew/v1/takeover` at every other member, carrying the warrant and
a dial attestation (§8.6). The route is two-phase and `phase` is additive-optional:

| `phase` | The peer does | The peer answers |
|---|---|---|
| `probe` (**also: field absent**) | Verifies the warrant against its **pinned lead's** certificate, checks the generation and the clock, checks that the caller is the member the warrant names *and* presents the key it names, and reads its **own** `lastDialledAt`. **Changes nothing.** | `{ok: true, witness: "silent", lastDialledAgoMs}` — or `{ok: false, code: "lead_is_alive", lastDialledAgoMs}` |
| `commit` | Re-pins its lead to the deputy on disk, records the generation, keeps its member id and the crew secret. Requires `address` — where it should dial its new lead, a hint and never an identity (§4). | `{ok: true, adopted: true, restartRequired: true, generation}` |

**Any peer answering `lead_is_alive` aborts the whole takeover, before the deputy has changed a
byte.** That is the partition defence and it is why the exchange is two-phase: a peer its lead dialled
inside the arming window is direct evidence that the deputy's silence is the **deputy's own** network
problem. **This is not a vote** — no peer is asked what it thinks should happen; each is asked one
factual question about its own inbox, and one honest *no* is decisive.

**What the peer pins is the certificate its own listener ANCHORED** (§18.5's phase 2), never one off
the wire, so a commit creates no trust that did not already exist. Every clause of the verification is
a question about material the peer already holds: its own crew id, its lead's certificate, the
anchored deputy certificate, its own generation counter and its own clock.

**(c) Commit locally, LAST.** Only after the reachable peers have answered does the deputy rewrite its
**own** store: role `lead`, the roster adopted from the one that **rode the warrant push** (§18.5 —
the deputy holds exactly one roster entry of its own, so without it a takeover would be a takeover
into a crew it cannot see), the old lead carried as an ordinary member, the warrant kept (it carries
the generation counter and it *is* the proof), the designation dropped and the instant it went recorded
(**the crew has no deputy after a takeover** — and `deputySpentAt` is what lets `crew status` say so
rather than reading the deputy off a warrant that names this very machine), and the synced pairing
registry adopted (§18.14). Then it **restarts** — the one place the bridge restarts itself, because
the operator asked from a phone and a machine whose store says `lead` while its process still runs a
peer's pinned listener is a machine nobody can reach.

**It exits NON-ZERO (`75`, `EX_TEMPFAIL`), and that is a correctness requirement rather than a
convention.** `Restart=on-failure` — systemd's common choice — does **not** revive a process that
exited cleanly, so a takeover that exited `0` left the store saying `lead`, the service `inactive`,
and the operator holding a phone with no shell. Both `on-failure` and `always` revive a non-zero
exit, so only a non-zero status is correct under either policy, and the answer's *"reload in a
moment"* is honest only with it.

**Partial success is representable and is not a failure.** Every member that did not answer the commit
round is carried as `rePinPending` on the new lead — an optional, absent-means-closed field on the
roster entry — and is reconciled by §9's rule with no operator step: **the new lead's first contact
carries the warrant** (`POST /crew/v1/warrant`), the member verifies it, checks the caller against the
warrant's `deputyFingerprint`, and re-pins. That is the same decision the `commit` phase makes, reached
through the route §9 names, and both doors run one implementation so they cannot drift apart. A member
whose sweep answer already reports this generation is confirmed **without** a push — it has been told
already, by its own boot gate or by the commit round, and pushing again would be refused as `foreign`
and repeat every sweep forever. **A peer that answered `lead_is_alive` is not partial; it is an
abort.**

**A peer that never restarted after the warrant push cannot be taken over to**, because the deputy's
handshake is refused before HTTP exists (§18.5). From the deputy's side that is indistinguishable from
a peer that is down, so it lands in the pending bucket — which is why §18.13's `crew status` insists
the un-anchored state is a named finding *before* the outage.

**Compatibility: `X-Crew-Protocol` stays `1`.** Both new routes are additive (a `404` is closed in
every case above), `phase`'s absence selects the reading that changes nothing, and every new response
field rides a new route, which may require its own. A pre-amendment member is **not takeover-capable**
and no amount of protocol politeness changes that — it has no warrant, no second anchor and no route.
That is a **capability** gap, not a **compatibility** gap.

### 18.17 The peer reports what its listener activated *(added 2026-08-20)*

**`warrantActiveGeneration`: the generation this collie's listener came up holding — additive-optional
on `hello` and `snapshot` (§5), absent meaning "nothing active here, or a build that cannot say".**

§18.6 recorded the opposite rule — *"a peer never reports which generation its listener was built
with, and a lead could not act on one if it did"* — and a live drill disproved the second half of that
sentence, so this amends it rather than quietly outliving it.

**What went wrong.** The deputy's own `crew status` read `deputy role ACTIVE at this boot`, which was
true. The lead's `crew status` read `warrant stored, anchor INACTIVE — restart <member> … a takeover
from there is impossible`, about the same machine, at the same minute. Both surfaces were reporting
honestly from what they had: the lead's *only* anchor evidence was `anchoredGeneration` in
`crew-ops.json`, which is written **when §18.13's own restart leg completes and at no other time**. A
restart performed any other way — an update, the systemd unit, a hand on a keyboard — arms the machine
and moves nothing on the lead. The wire carried **storage** (`warrantGeneration`) and never
**activation**, so the gap could not close on its own, and `crew deputy` re-run had the same blindness:
it offered to restart a crew that was already armed.

**The rule.** Activation happens in the peer's own process, so the peer is the authority on it and the
lead's record is a **lower bound on what this operator did from here**, never a claim about the
machine. Three readings, and the lead's `crew status` picks between them per member:

| the member's report | the lead prints |
|---|---|
| ≥ the issued generation | armed — *stored, and `its deputy role is ACTIVE`* on the machine the warrant names, *`anchored`* on every other. The lead tells the two roles apart from its own roster; no wire field carries a role. |
| below it | §18.13's `anchor INACTIVE — restart <member>` line, unchanged. **This outranks the record**: the record describes a past restart, the report describes the process running now. |
| absent | the `crew-ops.json` lower bound — exactly today's behaviour, which is what makes the field additive. |

**A confirmed activation is written back to `crew-ops.json`**, by `crew status` and by `crew deputy`,
so the offline view (`--no-probe`, and any member not answering right now) converges instead of
disagreeing until the next designation. It is a **refresh and never a creation**: a member with no
record is one nobody has ever SSH'd to (ADR 0016), and an anchor generation with no route beside it
would be a record inventing a field the operator never supplied.

**`crew deputy`'s re-run asks before it restarts.** A member whose record is behind is dialled
read-only once; a report at or above the generation marks it `already armed for this generation — that
machine reports it active`, and it is not probed over ssh, not restarted, and not counted as a target.
A re-run against a crew that is fully armed therefore asks the operator nothing and exits `0`.

**Compatibility: `X-Crew-Protocol` stays `1`.** One additive-optional integer on two existing
responses, absent-means-closed in the direction that preserves the old sentence (§7.1). It is
admissible on `hello` for `member`'s reason — already knowable to anyone who has cleared both factors —
and it names no secret. It is threaded into the router **once, at boot** (`bridge/index.ts`'s
`activatedGeneration`), never read per request: the field is *defined* as what this listener came up
holding, so a value re-read later would be answering a different question.

---

## 19. Each member reports its own update preflight *(added 2026-09-04)*

One confirm on the phone covers the whole crew, so the preflight the operator reads before that
confirm has to cover the whole crew. It does it the only way this protocol allows: **each member
answers for itself**, and the lead reads the answers off the exchange it already makes.

**`X-Crew-Protocol` stays `1`.** One optional response field and one optional request header, both
additive-optional with absent-means-closed semantics (§7.1).

### The field

`GET /crew/v1/snapshot`'s response carries an optional `updatePreflight` object, **beside the
snapshot body and never inside it** — that body is the one this collie serves its own browser, and a
crew-only fact has no business in the browser's shape. It takes the same seat `warrantGeneration`
and `pairingDigest` already occupy (§5, §18.14, §18.17), for the same reason.

```json
{ "verdict": "green",
  "asOf": 1757000000000,
  "checks": [ { "id": "working-tree", "verdict": "red", "reason": "tracked changes: bridge/server.ts" } ] }
```

- `verdict` is that member's own top verdict — `green`, `amber` or `red` — carried **whole**. The
  lead never re-derives it from `checks`, so a truncated list can never turn a red member green.
- `asOf` is epoch milliseconds **on the answering member's own clock**: when it produced the report.
  The lead passes it through untouched and renders it per row. This is not a freshness claim about
  the link (§10.2 is unchanged, and the lead still stamps its own receipt time) — it is a claim about
  when a *check was run*, which only the machine that ran it can make.
- `checks` is capped at **16** and ordered **worst first**, so the check that decided a red verdict
  is the last thing a cap can drop. A member with more sends a synthetic trailing check
  (`checks-truncated`, verdict `green`) saying how many were left out: truncation is stated, never
  silent, and stating it never invents a finding. The poll's budget is §10.1's and this must not
  grow it.
- `installKind` is optional and names how that member is installed — `linked-clone`,
  `detached-checkout`, `binary`, `packaged` or `unknown` (`cli/install-kind.ts`, ADR 0035). It is a
  **field, never a check id**: an id labels a sentence and a sentence gets reworded, while the kind
  is the fact the lead acts on. A member reporting `packaged` is skipped by the turn queue and its
  leg reads `package-managed` (§20). Absent, or a kind this build does not know, reads as unknown,
  and **unknown counts as not packaged** (§7.1's closed reading — an absent field never widens, and
  here the wider behaviour is the old one, which was already safe).
- No `remedy`. It is a command for the operator of *that* machine, and the lead's card names a
  member and a reason, never a shell line to run somewhere else.
- **Absent means unknown, and unknown is not green.** A member that has not run its check, whose
  check could not run, or that predates this amendment sends nothing; the lead shows it as `unknown`
  and the confirm treats that as blocking, with the reason `we could not check <member>`.

The report is produced by the member's own `collie update --check --local --json`
(`bridge/update-action.ts`'s `preflightCommand`). **`--local` is unchanged and no SSH is anywhere on
this path**: a member answers for itself, and never walks anybody else's machines.

### The running version, in the same seat *(added 2026-09-04)*

`GET /crew/v1/snapshot`'s response also carries an optional **`version`** — a bare string, the
answering member's own running version, spelled exactly as `hello` spells it (§5, the 2026-08-12
amendment). Same seat as `updatePreflight` and `updateRun`, same reason, same protocol integer:
`X-Crew-Protocol` stays `1`.

```json
{ "version": "1.4.1" }
```

It exists because the ledger it feeds was empty. A member's version was banked from `hello` alone,
and the lead's poll never dials `hello` — it dials `snapshot`, and fires `hello` only as a verdict
probe after a sweep has already timed out (§10.4). On a crew whose members answer every sweep, that
probe never fires, so the lead never learned a version at all: `GET /api/update/check` returned
`"version": null` for a member that had just answered, the phone's Updates page showed no peer
version, and §20's turn queue could never see a member *report the new version* — leaving a turn to
be released only by a rollback or by three missed sweeps, and a member that had finished updating
never marked done.

- The lead **banks it as an observation, exactly as it banks `hello`'s** — same field, same memory,
  same `TRUST_STORE_VERSION` of `1` (`bridge/crew/registry.ts`, `PeerState.version`). Two routes
  report one fact; there is no second reading of it and no second place it is kept.
- **Absent means "this answer said nothing", and the lead keeps the value it already had.** It is
  never read as "this member has no version". A member older than this amendment omits the field on
  every sweep, and erasing on its silence would unlearn what a `hello` had taught — trading "never
  learned" for "unlearned once a cadence", which is worse.
- The string is passed through untouched and **never re-derived**. Comparison against a target is
  §20's business, on the lead's side, from the string the member sent.
- No new route, no new dial, no new budget. The field rides an answer §10.1 already collects, so a
  crew of any size pays nothing for it.

### The member's own load, in the same seat *(added 2026-10-05, ADR 0084)*

`GET /crew/v1/snapshot`'s response also carries an optional **`machineStats`**: the answering
machine's last host sample. Same seat as `version`, `updatePreflight` and `updateRun`, same reason,
same protocol integer: `X-Crew-Protocol` stays `2`.

```json
{ "machineStats": { "cpu": 0.42, "cores": 8, "memUsed": 6000000000, "memTotal": 16000000000, "load1": 2.5, "rxBps": 100000, "txBps": 20000,
  "disks": [{ "mount": "/var/home", "used": 635751247872, "total": 966259671040 }] } }
```

- `cpu` is the busy share of all cores, `0..1`, since the sample before. `memUsed` and `memTotal` are
  bytes. `load1` is absent where the OS has none (Windows). `rxBps` and `txBps` are bytes per second
  over the physical interfaces (loopback, bridges, veth and tap ends, tunnels and bonds are left out,
  because their bytes cross a physical interface too), absent where they cannot be read (every OS
  but Linux today).
- `disks` (optional) is the filesystems holding the member's home folder, its root (the system drive
  on Windows) and its Collie state folder: one entry per device, at most four. `used` is `df`'s Used
  and `total` is `used` plus the space an unprivileged process can still write, so `used / total` is
  `df`'s Use%. `mount` is the label to show (`/var/home`, `/`, `C:`). A filesystem under 1 GiB, or one
  that is read-only with no free block (a composefs or squashfs root image), is left out. The member
  reads them with `statfs`, async, at most once a minute, started from its tick and never awaited, so
  a hung network mount cannot hold the tick or the answer; a path whose last answer is over three
  minutes old is left out rather than served stale. No child process.
- The member **reads what its sampler already holds**. The answer does no disk read and no system
  call, and the sampler itself rides the member's own `StateEngine.onTick` at most once every 15
  seconds (§10.1: no second timer; on the 12 s idle tick that is every 24 s, never less than once a
  minute). Only the lead samples faster, every 5 s, while a phone reads its machine list. Before
  its second reading there is no sample, and the field is omitted.
- The lead **stamps it on receipt**, on its own clock (§10.2), and folds it into that machine's
  minute history. A malformed field drops the whole sample. An unknown key inside it is ignored. A
  sample equal in every field to the last one the lead took from that member is the same reading
  served again (the lead swept faster than the member samples, or the member's sampler stopped), so
  the lead neither records it nor stamps it: the minutes stay empty and the reading ages. `disks` is
  part of that comparison: a healthy member repeats its disks for a minute by design, but its CPU and
  memory still move, so only a sampler that stopped repeats every field.
- **What the lead keeps is the lead's.** The day of minutes (`machine-history.json`) and the alert
  rules (`machine-alerts.json`) live on the lead only. A peer writes neither, and none of the three
  `/api/machines*` routes is forwarded with `?host=` (§9.1): a peer answers them `404 crew.not_lead`.
- No new route, no new dial, no new budget. The field rides an answer §10.1 already collects.

### The member's multiplexer and its panes, in the same seat *(added in 1.25.0, M76 spec 04)*

`GET /crew/v1/snapshot`'s response also carries an optional **`mux`** and an optional **`panes`**:
which multiplexer the answering machine drives, and how many agent panes it serves. Same seat as
`version` and `machineStats`, same reason, same protocol integer: `X-Crew-Protocol` stays `2`.

```json
{ "mux": "herdr", "panes": 4 }
```

- `mux` is the multiplexer's registry name, the string `hello`'s `mux` block carries as its `name`.
  The member reads it from the same place, so the two cannot name one machine two different things.
  A lead that has no snapshot answer to read it from (the lead's own roster entry, which a peer never
  asks for a snapshot) falls back to the `hello` block's name.
- `panes` is the count of agent panes across the sessions the member runs, as its own state engines
  hold them. A member whose bridge has not read its multiplexer yet (it is starting, or the
  multiplexer is down) cannot count and **sends no `panes`**. A lead never reads a missing count as
  `0`: zero panes is a statement a running member makes, and silence is not one.
- The lead banks both in memory beside that member's `version` (`PeerState.mux`, `PeerState.panes`),
  replaced by every answer, so a count that was true a sweep ago is never shown as the current one.
  `GET /api/crew` copies them into the member's row, and `collie crew status` and `collie status`
  print them (`-` where a field is absent). Neither is persisted, and `TRUST_STORE_VERSION` stays `1`.
  The merged snapshot's `servers` rows carry the name too, as an optional `mux` (the lead's own from
  the primary session's adapter, a member's from this bank), so `collie sessions` can fill its MUX
  column. The key is absent where the lead does not know the name.
- It is a **report**, like the rest of this section: no route, verb or decision branches on it.
- No new route, no new dial, no new budget. The field rides an answer §10.1 already collects.

### The member's host name, in the same seat *(added in 1.25.0, M77 spec 01)*

`GET /crew/v1/snapshot`'s response also carries an optional **`host`**: the host name of the machine
that answers. Same seat as `mux` and `panes`, same reason, same protocol integer: `X-Crew-Protocol`
stays `2`.

```json
{ "mux": "herdr", "panes": 4, "host": "workshop" }
```

- `host` is what `os.hostname()` returns on the member, trimmed. A machine whose OS gives none, or
  gives a name longer than 253 characters or one holding a control character, **sends no `host`**.
- The lead reads it with the tolerance it reads `mux` with: absent, blank, not a string or malformed
  means the member did not say. It banks it in memory beside that member's `mux` (`PeerState.host`),
  replaced by every answer, so a name that was true a sweep ago is not kept once an answer drops it.
  Nothing is persisted, and `TRUST_STORE_VERSION` stays `1`.
- `GET /api/crew` copies it into the member's row, and the merged snapshot's `servers` rows carry it
  too, as an optional `host` (the lead's own from `os.hostname()`, a member's from this bank). The key
  is absent where the lead does not know the name.
- It is a **report**, like the rest of this section: no route, verb or decision branches on it, and a
  member with no `host` is its own machine, never the same machine as another member with none.
- No new route, no new dial, no new budget. The field rides an answer §10.1 already collects.

### The header

The lead's own on-demand read (`GET /api/update/check`) fires **one immediate sweep** carrying
`X-Crew-Preflight: fresh` (§6). A member that sees it re-runs its check before answering.

- It is a **request**, never an order. A member that ignores it is a correct member; its answer is
  then simply older, and `asOf` says so.
- It is honoured **at most once per `PREFLIGHT_TTL_MS`** (60 s) per member, so a phone sitting on the
  update page cannot make a member shell out to git and `doctor` on every poll.
- The member bounds its own wait and answers with what it holds past that bound. The lead bounds the
  whole sweep by `UPDATE_ON_DEMAND_POLL_TIMEOUT_MS`, the budget its release check already races
  against. **"We could not refresh" is a stale `asOf`, never a fabricated green.**
- The periodic sweep never sets it and keeps §10.1's strict budget, unchanged.

### What it is not

It is a **report**, and it stays one. It names no code, no route, no verb and no version the lead
should install; the lead never asks a member to *do* anything with it, and ADR 0016 is untouched. No
new `/crew/v1/*` route, no new verb, and nothing here is persisted: the lead banks it in memory
beside that member's `version` (`bridge/crew/registry.ts`, `PeerState`), and `TRUST_STORE_VERSION`
stays `1`.

### Compatibility

A member that predates this amendment omits the field and ignores the header — both readings are the
closed one, and neither refuses anything. A **lead** that predates it passes the sibling over
untouched, exactly as it does with the warrant pair. The protocol integer is still the only thing
that refuses (§7.1).

---

## 20. A peer follows its lead's settled release *(added 2026-09-04)*

A member running a **release** build, whose lead is running a **higher release** the lead has marked
**settled**, levels itself to that exact tag — from **GitHub over anonymous HTTPS**, behind its own
preflight, its own detached updater, its own health gate and its own rollback.

**No code crosses this link, and no lead distributes anything.** ADR 0016's decision sentence stands
untouched: code distribution to a member is credentialed by the operator's own SSH and by nothing
else. What crosses here is two facts, and the second of them is a mutex token.

Why the link never carries code: the crew secret is a symmetric bearer credential, and a stolen one
must cost an outage, not a supply chain. §8.5 already grants a compromised lead every member's
terminals, but that reach is live and ends when the lead is cleaned. An installed build persists
across the cleanup, on machines nobody thinks to check, and an update route would run with no human
in the loop. The operator's own SSH is a key that has to be held and used, so it stays the only
credential for code. For the same reason the bridge never holds an SSH key or an agent so that the
phone could drive `crew update` directly: that would be a standing shell credential for every member,
readable by a long-lived network-facing service and still valid after the incident that exposed it.
Outbound HTTPS to GitHub for a pinned public tag has no credential, one destination and one artifact
kind.

There is **no new route, no new verb, and no inbound update surface on a member.** A member's
`/crew/v1/*` surface stays exactly what §5 lists. `X-Crew-Protocol` stays `1`.

### The two request headers

They travel **lead → member** on the sweep the lead already makes, because a running member never
dials its lead — there is no member-side poll to hang them on (§5's note on `hello`'s `version`).
Both are additive-optional and absent-means-closed (§7.1).

| Header | Value | Absent means |
|---|---|---|
| `X-Crew-Lead-Release` | the lead's own bare version, **only when it is a strict release and settled** | the lead is on a dev or prerelease build, or has not settled — the member does nothing |
| `X-Crew-Update-Turn` | `<member-name>;<run-id>` | it is not this member's turn |

**Settled** is the lead's own health gate having passed for the version it is running: its last
`UpdateRun` reached `done` for this version, or it has been running this version since before any
recorded run. A lead in `preflight`, `staging`, `restarting` or `verifying` sends the header absent.

`X-Crew-Lead-Release` **cannot express a version the lead is not running**: it is read from the same
`collieVersionBare` the lead answers `hello` and `/api/health` with. A member that receives a version
its lead is not running is a member whose lead lied about itself, which gains an attacker nothing
they did not already have (§8.5).

`X-Crew-Update-Turn` carries **no version, no ref, no URL and no command** — a member name and an
opaque run id, nothing else. Neither header is an order. **A member that ignores both is a correct
member**, and every guard below is evaluated on the member's own side.

### What the member decides, in order

Each is a refusal with a recorded reason, and each is on the member:

1. **Release builds only.** Its own version must be a strict release (or, since 2026-10-18, an Edge
   build). A `-dev+` build never self-levels, full stop.
2. The header must be **present and a strict release**.
3. **Strictly higher**, by semver. Equal is nothing; lower is nothing. *(Amended 2026-10-18, ADR
   0110: lower is taken in exactly two cases, the lead's rollback and the lead's line switch back to
   Stable, both named by `X-Crew-Lead-Line`. See "Two release lines" below.)*
4. **Not a major crossing.** ADR 0020's consent is a named operator choice and a header is not one.
5. **Not a tag it already rolled back from in this run** — keyed by **(tag, run id)** in its own
   `<state dir>/update.json`. A new run id, which only a fresh operator confirm produces, permits
   exactly one further attempt.
6. **Its own preflight, re-run synchronously immediately before the spawn**, and not red. The
   §19 report is what the lead's page showed a moment ago; this is what is true now.
7. **A turn naming this member.**
8. **The tag resolves upstream**, against the member's own configured repository, anonymously.

Plus a rate limit the member enforces on itself: **at most one self-level attempt per hour**,
whatever the headers say. It is not a tuning knob — it is the guard against a buggy or hostile lead
cycling a member through restarts, and the clock is that member's own run record, so it survives the
member's restart.

*(Amended 2026-09-23, ADR 0062.)* One step is not a new attempt: when the member's last run
finished `done` **in the run the turn names**, at a version below the one the lead now states, the
member takes the next step inside the hour. Each such step needs a strictly higher version than the
last one that succeeded, and a rolled-back step never qualifies, so a lead cannot go round.

Artifact verification is **inherited, not invented**: the release manifest plus this platform's
`sha256` on a binary install, an explicit `refs/tags/<tag>` fetch on a checkout. No new mechanism.

### The turn, on the lead

The lead holds an **in-memory** ordered queue of members that are behind, eligible and
preflight-clean, sorted by `TrustedMember.enrolledAt` — enrolment order, stated so it is stable and
explainable rather than incidental. It grants one turn at a time.

*(Amended 2026-09-23, ADR 0062.)* **A turn is granted only while the lead states the run's target**
in `X-Crew-Lead-Release`. The turn carries no version, so the header is the only target a member can
read, and a full run opens its queue on the confirm, while the lead still runs its old release. A
lead that granted then sent a member one release behind to the lead's OLD version under the run's id.

The lead also reads each waiting member's hourly limit off its `updateRun` report: an attempt whose
`updatedAt` is inside the hour. Such a member is not granted the turn, its leg carries the reason
`rate-limited, retries in about N min`, and its wall clock starts when the limit lifts. The report
carries `updatedAt`, not `startedAt`, so the time is an upper bound. That stamp is the member's
clock, so the lead caps the limit's end at `FOLLOW_ATTEMPT_INTERVAL_MS` plus two minutes after it
first read that stamp, on its own clock. The reason states a span, never a clock time: the lead's
time zone is not the phone's. No field and no header changed.

Every run ends. The lead reads its own run record on each sweep. If this run's record ends
`rolled-back`, `stuck` or `interrupted`, every `waiting` leg closes on that sweep as `unreachable`,
reason `not started: the lead's update rolled back` (or `ended stuck`, `ended interrupted`). If the
lead is not in flight and still does not state the target after `LEG_WALL_CLOCK_MS`, the legs close
with `not started: the lead states <x>, not <target>`. While the lead's own run is in flight, a
queued leg does not expire. No run stays open past `CREW_RUN_TTL_MS` (2 hours); its open legs close
with `the run did not finish within 2 hours`. A second confirm while a run is open is refused with
`update.in_progress`, state `levelling the crew`.

A turn is released on exactly three things: the member reports the new version; the member reports
`rolled-back`; or the member misses **three consecutive sweeps**, after which it reads `unreachable`
and the turn moves on.

A member whose own report names its install kind as `packaged` is **never granted a turn at all**,
and its leg reads `package-managed` rather than `waiting`. That state is terminal like `done`: the
queue does not wait on it and a run completes with one present. A packaged machine takes its updates
from its package manager (ADR 0035), so there is nothing a turn could authorise it to do, and parking
it on `waiting` would say "about to move" about a machine that never will. The lead learns this from
the member's own §19 report over the existing sweep — no new route, no new verb, no new header.

It replaces `waiting` and nothing else. Every state the sweep OBSERVES outranks it: a packaged member
already on the target reads `done`, one that reported its own run reads `updating` or `rolled-back`,
and one that has missed three sweeps reads `unreachable`. A packaged machine can still be off, and it
can still be moved by hand on its own console; the leg says what was seen before it says what the
machine is.

The queue is **never persisted**. §18.9's argument for `lastDialledAt` applies unchanged — a
persisted turn would survive the restart it is meant to describe — so a lead restart re-derives the
queue from the roster and re-grants, and a member already on the new version is simply not in it.

The lead fires an **immediate sweep** on three events, so a member starts within one sweep of its
turn rather than within the periodic cadence: the operator confirms; the lead's own health gate
settles; a turn is released. The periodic sweep is unchanged — part of the existing poll, never a
second timer (§10.1), at `COLLIE_POLL_MS` 1500 relaxing to `COLLIE_POLL_IDLE_MS` 12000, with its
1000 ms floor intact. That floor matters more than it did: a sweep configurable to fire arbitrarily
fast would be a member-restart amplifier, and the member's one-attempt-an-hour limit is the other
half of that guard.

### The response field

A member publishes its own run beside its snapshot body, in the seat §19's `updatePreflight` uses:

```json
{ "updateRun": { "state": "restarting", "to": "v1.5.0", "runId": "…", "reason": null, "updatedAt": 1757000000000 } }
```

`updateRun` is **optional**. Absent means the member has nothing to report, which is never success.
It carries no pid, no log tail and no recovery command: those are for the operator of that machine.
The lead needs it because a version alone cannot tell "moving" from "still behind", nor "rolled back"
from "not started".

### Mixed versions are a supported state

§7.1 tolerates build skew by design, and a crew levelling is exactly that: no route behaves
differently and no code path branches on it. The lead levelling before its members is supported for
its whole duration, and nothing here needs to shorten it.

### An accepted gap

A lead **rolled back by hand** after its members have advanced leaves them ahead of it. Nothing steps
a member down: there is no downgrade path, and there will not be one — a lead that could move a
member backwards is a lead that could move it anywhere, which is the credential ADR 0016 refuses.
§7.1 makes the resulting skew harmless, and the remedy is `collie crew update <member>` from the
lead, which pushes the lead's own commit over the operator's SSH.

*(Amended 2026-10-18, ADR 0110.)* The gap narrows to one case. A lead's rollback through the
updater (`collie update --rollback`, or Roll back on the phone) and a lead's switch back to Stable
now step the members down with it, under the rules in "Two release lines". A lead whose files were
put back by hand, outside the updater, writes no run with a step, so its members still stay ahead,
and the remedy above still applies. The step is still not a credential: it names one of two
versions the lead has itself just landed on, the member checks the tag upstream and behind its own
preflight, and the member never takes a version its lead does not run.

### Two release lines *(added 2026-10-18, ADR 0110)*

A machine is on one of two release lines. **Stable** takes strict releases only, as before.
**Edge** also takes `x.y.z-edge.N` builds, which are GitHub pre-releases cut from the same tree. The
lead's line is the crew's line.

**What the lead sends.** `X-Crew-Lead-Release` now states an Edge build as well as a strict release,
under the same settled rule. Beside it, and never without it, the lead sends `X-Crew-Lead-Line`:

| Value | Meaning |
|---|---|
| `stable` | the lead is on Stable; the member takes strict releases only |
| `edge` | the lead is on Edge; the member may take an Edge build |
| `stable;rollback`, `edge;rollback` | the lead's last run was a rollback and it landed on the stated release |
| `stable;switch` | the lead's last run was a switch back to Stable and it landed on the stated release |

The step rides only while the release the lead states is where that run landed: the run is `done`
and its `to` is that release. Any later run on the lead clears it.

**What the member decides.** The guards above hold, with three changes, all on the member:

1. A stated Edge build is taken only when the header says `edge`. Without the header, or with
   `stable`, an Edge build is refused as `lead-states-nothing`.
2. A lower stated release is taken only when the header names a step. Without a step it is refused
   as `not-higher`, as before. Equal is still nothing.
3. A step down with a run id the member has not stepped for yet skips the hourly limit once. The
   same run id never skips it twice.

The member takes the lead's line for its own, in its own `update-line.json`. On a `rollback` step
off an Edge build, it also marks its own Edge build as rolled back from, so that build is not
offered again on that machine. An Edge build that fails the member's own health gate is marked the
same way, and the member refuses a marked build in any later run, as `build-rejected`.

**On the lead.** A run with a step opens the crew run like any other, and a leg is done once the
member is at or below the target. A down run has no lead-side hourly limit.

**Compatibility.** A member older than this amendment ignores `X-Crew-Lead-Line` and refuses an
Edge build in `X-Crew-Lead-Release` as not a strict release. It never steps down. Both are the
closed readings. A lead older than this amendment sends no line, which a new member reads as
`stable` with no step. The protocol integer does not move (§7.1).

### Compatibility

A member that predates this amendment ignores both headers and omits the field. All three readings
are the closed one, and none of them refuses anything. A lead that predates it sends neither header,
which is the state every crew is in until an operator confirms an update. The protocol integer is
still the only thing that refuses (§7.1).

---

## 21. Walky talky messages *(added 2026-10-17, M62)*

Walky talky lets one agent session message another, and the operator message a session
(`docs/walky-talky.md`). On one machine a message never touches this link. Between two machines it
always travels **through the lead**, because that is the only topology the trust store supports: a
member pins only its lead, and the lead pins every member (§8.1). A message from member A to member B
is two hops, A to the lead and the lead to B.

### The routes

| Method | Path | Sent by | Body | Answer |
|---|---|---|---|---|
| `POST` | `/crew/v1/walky` | a member, to its lead | the signed message | `{ receipts }` |
| `POST` | `/crew/v1/pane/:id/walky` | the lead, to a member | `{ message, attest, sender? }` | `{ receipts }` |
| `POST` | `/crew/v1/walky/outcomes` | the lead, to a member | `{ receipts }` | `{ written }` |
| `POST` | `/crew/v1/walky/who` | a member, to its lead | `{}` | `{ targets }` |
| `GET` | `/crew/v1/pane/:id/walky?limit=` | the lead, to a member, for a phone | none | `{ messages }` |

- `/crew/v1/walky` is a **membership-table route** (§5): it carries no pane data and is addressed to the
  collie. It joins the signed set (§8.6), because it travels peer → lead, where the transport cannot
  pin. Only a collie that leads answers it; a peer answers 404.
- `/crew/v1/walky/who` (added in 1.29.0, M98) is a **membership-table route** like `/crew/v1/walky`: it
  joins the signed set (§8.6) and only a collie that leads answers it. A member sends the empty object
  `{}`; the lead answers `{ targets }`, the rows its own `collie walky who` prints: its own agent panes
  and every member's from its last sweep, each with `address`, `memberId`, `machine`, `harness`,
  `label`, `state`, `space` (the space of the message section below) and `walky: "off"` when the
  session turned it off. Since 1.29.0 a row may also carry `name` (the name a person gave the session,
  at most 120 characters), `nameBy` (`collie`, `harness` or `tab`: where that name was set) and `title`
  (the title the agent gave its session, left out while the lead's `COLLIE_REDACT` is on), each
  additive-optional (§7.1) and absent when there is none. A reader drops a field of the wrong shape and
  keeps the row. The lead takes a member's `name` and `title` from the `sessionName`, `paneLabel`,
  `soleTabName` and `agentTitle` of that member's panes in its sweep; a member before 1.29.0 sends no
  `agentTitle`, and its rows carry no `title`. It is a read for display. The member keeps its own panes as they are now and
  takes only the other machines' rows from the answer; a row that is not a pane address or has no well
  formed space is dropped. Every send is still decided by the bridge that owns the target pane. A
  member that gets no usable answer (a lead before 1.29.0 answers 404, a refused or unknown dial, no
  answer in 8 seconds) lists its own panes with the note it always printed.
- `/crew/v1/pane/:id/walky` is a **forwarded write** (§5's table, `FORWARDABLE` in
  `bridge/crew/forward.ts`). `:id` is the pane id when the message names one pane, and `all` when it
  names `<member>/all` or `all`. For a scope it is the pane id of one pane the lead's expansion
  picked, one dial per pane, and never `all` (see "Workspace scopes", added 2026-10-30). The lead sends it through its own forward, so it gets the write budget
  and §10.3's rules: refused before it is attempted when the member is not taking writes, and an
  attempted write whose outcome is unknown is written `unknown` and never sent again. The dial
  attestation rides it like every lead → peer dial (§8.6).
- `/crew/v1/walky/outcomes` is a **membership-table route** (§5) that travels lead → peer, so it rides
  the pinned handshake and the dial attestation like every lead → peer dial (§8.6), with the write
  budget. Only a collie that has a lead answers it, and only to that lead: any other caller is the
  uniform 401, and a lead answers 404. See "The outcome comes back" below. Added 2026-10-18.
- `GET /crew/v1/pane/:id/walky` is a **forwarded read** (§5's table, the same `FORWARDABLE` entry as the
  POST; `forwardKind` tells the two apart by method). Added 2026-10-18. A phone asks the lead for
  `GET /api/pane/:id/walky?limit=50&host=<member>`, and the lead forwards it to that member like every
  other pane read (§9.1): `host=` dropped, `session=` and `limit=` passed on, the read budget, attempted
  against a stale member too, never audited. The member answers from its own log, under its own read
  gate (§6), with the list its own phone route answers: `{ messages }`, the messages that reached the pane and
  the ones it sent, newest first, each with its newest receipt, `verified` as the member wrote it. A row
  another Collie instance on the member's machine recorded for the same pane carries `recordedBy` (that
  instance's state dir name) and `recordedAs` (the pane's address in that instance's words), both
  additive-optional (§7.1, added 2026-11-07): a lead or phone that predates them reads the row as any other. The answer goes back byte for byte with its ETag. The lead
  does not mask it, because a member's own route does not mask that body either. See "The phone reads
  a member's list" below.
- The first two answer `{ receipts }`, one receipt per pane reached, at `accepted` or a refusal, within the
  write budget. Neither waits for the typing. (The M62 contract named a single `{ receipt }` for the
  lead → member hop; a `<member>/all` reaches several panes, so the answer is a list, for the reason
  the receipt gained `target` in spec 01.)
- The lead believes a member's answer for that member's own panes only. A receipt the member wrote
  for the message as a whole (a refusal names the message's own `to`, `all` on a broadcast) stands
  for the leg the lead dialled and takes its target, `<member>/all` or the pane address. A receipt
  in another machine's name, or for a pane on another machine, is dropped. Added 2026-10-18.
- The lead dials every member at once, and gives each leg at most 8 seconds, all of it (the forward's
  write budget bounds the dial to the answer's headers only). A leg past that is the lead's own
  `unknown` with the reason `member slow`, never `refused`: the member may still deliver. Its outcome
  report then updates the leg; a pane of a leg routed as `<member>/all` is logged as a target of its
  own. Added 2026-10-18.

### The canonical strings

Two signed objects, each behind its own fixed domain tag, LF between fields, `-` for every null field
(`bridge/walky/canonical.ts`). The message, signed by the sending bridge's crew key:

```
collie-walky-v1\n<id>\n<kind>\n<from.memberId>\n<from.address>\n<from.harness>\n<to>\n<replyTo>\n<at>\n<sha256(body) hex>
```

Optional lines follow the ten fields, each only when it is set and always in this order, so a message
without them keeps the string above and every older bridge still verifies it:

```
wake
space "<from.space.key as a JSON string>"
outside
subject "<subject as a JSON string>"
```

- `wake` (added 2026-11-04, M85): the message has `wake: true`.
- `space` (added 2026-11-10, M98): the message's `from.space` is an object. The key is written with
  `JSON.stringify`, so the NUL of an unnamed key reads `\u0000` and the line stays one line whatever
  the space is called. `named` and `label` are not signed: `named` is the key's form, checked where the
  message is read, and the label is display data like `from.label`.
- `outside` (added 2026-11-10, M98): the message has `outside: true`, the sender's word that it may
  leave its space.
- `subject` (added 2026-11-13, M98 spec 07): the message has a `subject`. A subject holds only ASCII
  letters, digits, the space and `. , - _ / # + ' ? % @ =`, so its JSON form is the subject in quotes.

The lead's attestation, signed by the lead's key, beside a message it routes to one member:

```
collie-walky-attest-v1\n<id>\n<crewId>\n<receiver memberId>\n<sha256(the message's canonical string) hex>
```

The lead's voucher, signed by the lead's key, beside a message from another member of its roster
(added 2026-10-18):

```
collie-walky-voucher-v1\n<crewId>\n<memberId>\n<fingerprint>
```

`fingerprint` is the SHA-256 of the sending member's pinned certificate over its DER, lowercase hex,
the value the trust store pins (`fingerprintOfCert`, `bridge/crew/identity.ts`).

`from.label` is display data and is not signed. `to` is signed, so a message cannot be re-aimed.
A walky message's `to` may also be a scope as the sender typed it (added 2026-10-30, M75): `<repo>`,
`<repo>#<branch>` or `here`. It stays the signed `to` on every hop, so a recipient reads the group the
message was addressed to, not its own pane address. A member that delivers a scope reads the label of
the pane the route names at that moment, and delivers only while the pane sits in the scope (for
`here`, in the sender's signed space; from 1.29.0, M98), so a pane outside the scope cannot ride it. The
attestation binds the crew and the receiver (§16's rule for a broadened pin), so a member cannot
present an attested message at a sibling or in another crew. The voucher binds the crew and names the
member and its certificate; it names no message, so the attestation is still what binds one message
to one receiver. All three use the primitives §8.6 already has: base64 ECDSA-P256-SHA256, with the key
behind the signer's pinned certificate.

### The shape check both hops share

Both receiving sides run ONE shape check on the message as it arrived, before the message signature
(`checkCrewMessage`, `bridge/walky/crew.ts`). Added 2026-10-17 (M62 hardening).

- **Every signed string field** (`id`, `kind`, `from.memberId`, `from.address`, `from.harness`, `to`,
  `replyTo`, `signer`) holds no line break and no other control byte, and is never the bare `-`. An
  LF would let one field pose as two in the canonical string, and `-` is how it spells a null.
- **`from.memberId === signer`**: the machine that signed is the machine that sent. An agent's
  `from.address` names a pane on the signer's member. An operator names no address and no harness.
- **`from.label` and `from.harness`** are printable ASCII without `[ ] ( )`, at most 48 and 32
  characters. Neither is signed; both reach a header line.
- **The body** is one a second clean leaves unchanged, at most 4,000 characters, and **the address**
  names its member (`local/…` is a solo word).
- **`from.space`** (added 2026-11-10, M98) is null or absent for an operator, a 400 otherwise. For an
  agent, an unnamed key must start with the signer's member id and a NUL: a member cannot claim
  another machine's unnamed space, and a claim that does not match the signer is the uniform 401. A
  named key is taken as claimed, because the name is the operator's to give.

A malformed field is a 400 that says why, because the caller passed both factors. A sender or a pane
that does not match the signer is the uniform 401.

### The subject of a message *(added 2026-11-13, M98 spec 07)*

A walky message may carry the sender's subject, additive-optional (§7.1):

- **`subject`**: a string, or absent. It is the sender's words for what the message is about, already
  cleaned (`readSubject` in `bridge/walky/types.ts`, the allow-list in `web/src/lib/walky-subject.ts`):
  only ASCII letters, digits, the space and `. , - _ / # + ' ? % @ =`, one space between words, no
  blank at either end, at most 6 words and 48 characters. Any other
  value fails the message. The sender's bridge refuses a longer one with the receipt reason
  `subject over 6 words or 48 characters: shorten it`, and never cuts it.

It is signed (the `subject` line above), so a hop cannot add, change or drop it. A bridge below 1.29.0
drops the field when it reads a message, and cannot verify a canonical string that holds the line. So
it rides the space's skew rule below: a lead routes a member below 1.29.0 a copy without the `subject`
line, as it drops the space and `outside` lines, attested over that copy. A member that knows its lead
is below 1.29.0 never refuses for the subject: its bridge, the signer, signs a message that may leave
the machine without the subject, and the sender's answer carries `subjectLeftOut: true`. The space
rule's own refusal is unchanged. 1.29.0-edge.1
counts as below 1.29.0: a prerelease sorts before its release.

The header a receiving bridge types carries `about "<subject>"` after the sender and the word
`outside`, before any ` reply to <id>`. A reader that predates it takes it as part of the sender's
text and still finds the id, the kind and the reply suffix.

### The typed line names its sender in words *(changed 2026-11-14, fix/walky-line-fields)*

The receiving bridge types the sender as `<address> on <harness> in "<label>"` (` on <harness>` only
when the pane has a known harness), and an operator as `"<label>"`. A bridge before this change typed
`<address> (<harness>, <label>)` and `(<label>)`; fish runs a parenthesis as a command substitution,
so a label typed at a fish prompt ran there. The address, the harness and the label keep only ASCII
letters, digits and `. , _ / # + @ = : % -` (the label also the space), and every other character
becomes `_` (`lineField`, `web/src/lib/walky-subject.ts`). Nothing on the wire changes: the fields keep
their bytes and their signature, and only the typed line is cleaned. Both readers (`readHeaderPart`)
take the new form and the old one, so a line from an older bridge, or in history, reads as before. A
reader of 1.29.0-edge.1 finds the id, the kind and the reply suffix in the new form, and takes the word
`outside` as sender text, because it looks for it after a parenthesis.

### The space of a message *(added 2026-11-10, M98)*

A walky message names the space it comes from, under the sender's signature, and may carry the
sender's word that it may leave that space. Both fields are additive-optional (§7.1):

- **`from.space`**: `{ key, named, label }` for an agent, the space of the sending pane
  (`bridge/walky/space.ts`), or `null` for an operator. `key` is the space's raw name from the
  multiplexer, NFC and trimmed, when the space is named; an unnamed space's key is
  `<member id>\u0000<space id>`, so it is a space on that one machine and never joins one elsewhere.
  `named` must match the key's form: a named key holds no NUL, an unnamed one holds exactly one, after a
  member id. Both strings are at most 1,024 characters. A field that is there and not one fails the
  message: a malformed body, a 400. Absent on a message from a bridge below 1.29.0.
- **The group in the key** (added 2026-11-24). A pane outside its member's first session (a second
  Herdr session, or a durable agent's own session) carries that session's name, percent-encoded, and
  `\u0001` before the rest of the key: `<group>\u0001<name>` named, `<member id>\u0000<group>\u0001<space
  id>` unnamed. A pane of the first session keys as before, so a member with one session sends the keys it
  always sent. A named label that holds `\u0001` is unnamed. A lead keys a member's pane the same way from
  the member's own body: the pane's `session` tag against the session the list flags `isPrimary` (else the
  first listed); a pane with no tag keys as the first session's. The form needs no new field: a bridge since
  1.29.0 reads it as a key like any other.
- **`outside`**: `true`, or absent. Any other value reads as absent.

Both are signed (the optional lines above). A bridge below 1.29.0 drops both fields when it reads a
message, and cannot verify a canonical string that holds either line.

The skew rule (`SPACE_FIRST_VERSION`, 1.29.0, in `bridge/walky/crew.ts`, and `olderThanSpace`, which
reads a version like `olderThanWalky`):

1. **A member below 1.29.0 cannot enforce the border.** Its lead checks the border for it before the
   hop, from that member's pane list (each `PaneWire` carries its space), and routes it a copy without
   the space line and the `outside` line, attested over that copy.
2. **A message signed by a bridge below 1.29.0 carries no space.** A receiver lets it pass as before
   and its receipt notes the pass as `legacy`. A crew levels within a day.
3. **A message signed by a bridge at or above 1.29.0, of kind agent, with no space**, is refused as a
   bad request.

The group in the key (added 2026-11-24) needs no version floor, because the group counts only between two
panes of one member. Each case fails toward outside, never toward one space:

- **A member before the group** signs a key without it, also from a second session. Another member
  compares named keys without the group anyway. On its own machine the old member keeps the old rule for
  its own sends; the one choice its lead makes there, the panes of a scope (`here`, a folder) on the
  sender's own member, the lead also checks against its own list: the sender's row there must share the
  target's space, group included, and a sender its list lacks reaches none of its member's panes when any
  pane of that member keys under a group.
- **A lead before the group** lists every pane without it. A scope from a member's second session then
  matches no row, and reaches nobody through that lead; a scope from a first session that the old lead
  legs into the member's second session meets the member's own check of the pane, which refuses it.
- **A message from a second session to a member before the group** carries a grouped key that member
  compares whole, so it is outside there.

### The border of a message *(added 2026-11-10, M98)*

A message of kind agent reaches only panes of the sender's space, unless the sender said otherwise.
The bridge that owns the target pane decides, in `place()` (`bridge/walky/deliver.ts`) and again when
it types a held message. Nothing on the wire carries the verdict: it is each receiving bridge's own
check, the lead's included, on the signed fields above (`bridge/walky/border.ts`). In order:

1. **An operator's message passes.** The kind is the bridge's proof (§21's `kind`), not the sender's
   word. A phone's message is not bound by a space.
2. **A message with no `from.space` is not checked** when its signer is below 1.29.0 (the skew rule
   above). From a signer at or above 1.29.0 it is a bad request.
3. **The same space passes**: the sender's `space.key` equals the target pane's, exactly, when the two
   panes sit on one member; across members a named key is compared without its group (added
   2026-11-24), so a named space joins across machines whatever session holds it on each. An unnamed key
   holds its member id and so never equals a key elsewhere. When the receiving bridge checks a message it
   logged before, from one of its own panes, the sender pane's session must also be the target's: a key
   logged by a build before the group joined it cannot tell the sessions apart. This
   check comes before the flag: a message with `outside: true` to a pane of the sender's own space
   passes as `in`, and its header carries no `outside` word.
4. **`outside: true` passes.** An agent's `all` and `<member>/all` are refused without it. With the flag
   they reach every pane, and each pane of the sender's own space still passes as `in`; only the others
   pass as `outside`.
5. **A reply passes** when it answers a message the TARGET pane sent and that went to the sender. Both
   facts come from the receiving bridge's own log, never from the message, so a pane cannot reply
   across the border to an id it only knows.
6. **Anything else is refused** with the receipt reason `outside your space`.

A bridge that passes a message by the outside flag (rule 4, not rule 3) types its header with the word
`outside` after the sender and before any `reply to`. A reader that predates the word takes it as part of
the sender's text. The receipt records how the message passed (`via`: `operator`, `in`, `reply`,
`outside` or `legacy`), an additive-optional field (§7.1).

A lead runs the check for a member below 1.29.0, which cannot, before the hop and for a leg that names
one pane. A leg to a whole machine needs none: an agent's `all` reached it only with the outside flag.
A member that knows its lead is below 1.29.0 refuses a message with the space or `outside` line before
it dials, with the reason `lead older than 1.29.0: update the lead`. A member that does not know its
lead's release dials, and the lead's 401 reads as `signature`, as before.

### What the lead checks, in order

1. The two factors, with §8.6's request signature over the four-field string. The signature names the
   member. A request without one is the uniform 401.
2. The shared shape check above.
3. `signer` is the member the request signature named. Then the message signature verifies against
   that member's pinned certificate. Any failure here is the uniform 401.
4. The lead delivers to its own panes, with `verified: "origin"`, and routes to the members the
   address names: one member for `<member>/<pane>` and `<member>/all`, every member but the sender's
   own machine for `all`. The sender's machine already delivered to its own panes before it asked.
   A scope is expanded here, once, into one delivery per pane on every member, the sender's own
   machine included (see "Workspace scopes", added 2026-10-30).

The lead counts the caps again, as every delivering bridge does (`bridge/walky/rate.ts`): 30 tokens
per sender in 10 minutes, keyed by `kind`, `from.memberId` and `from.address` and never the label; 12
messages in 10 minutes between the same two addresses, either direction (`pair limit`); and one outer
bucket per dialling member, 60 tokens in 10 minutes, all its panes together. An operator's broadcast
takes one token per pane and per member leg. A refusal is a receipt (`refused`, `rate limit` or
`pair limit`) in a 200, never a 429.

Every delivering bridge also refuses, before anything is logged: an agent's `all` or `<member>/all`
without the outside flag (`outside your space`, from 1.29.0; before, `only the operator may broadcast`),
a message to its sender's own pane (`that is your own pane`), and
a reply chain deeper than 4 in its own log (`thread depth`; a link the log does not hold ends the walk
and counts 0). The sender's own bridge refuses a reply to a message that did not reach the sender's
pane (`unknown reply`) and sends a reply to the stored sender of what it answers. A pane id that two
sessions use is `ambiguous pane`, and a reply whose sender pane is gone or in another session is
`sender gone`. Added 2026-10-17 (M62 hardening).

### What a member checks

The dial attestation is checked for every route (§8.6). Then the member checks `attest` against its
pinned lead, for this crew and for itself as the receiver; a failure is the uniform 401. Then the
shared shape check above. The route's `:id` must name the message's own pane, or `all`. A message
reaches this machine's agent panes only: a member never routes a message on, so a message cannot loop
between a member and its lead.

`verified` in the receipt says how the sender was known. **A member verifies its lead's attestation,
and the origin through a certificate its lead vouched for.** A member pins no other member. When the
lead routes a message whose signer is an `enrolled` member of its roster other than itself, the body
carries an optional `sender: { certPem, voucher }` (added 2026-10-18): the certificate the lead pinned
for that member, and the lead's voucher for it (the canonical strings above). After the attestation
and the shape check, the member then:

1. recomputes the fingerprint from `certPem`;
2. verifies `voucher` against its pinned lead, for its own crew id and for `memberId` equal to the
   message's `signer`;
3. verifies the message's own signature against `certPem`.

All three good: `verified: "origin"`. Any failure in the sender block is the uniform 401, because it
is a claim that does not verify. `certPem` is at most 4,096 characters and `voucher` at most 512; a
longer one, an empty one or a block with a field missing reads as a malformed body, a 400. The member
pins nothing from the block and stores nothing: the voucher is the lead's word for this one message,
and a lead that lies about its roster is still believed, as it is for every write it forwards.

Without `sender`, the result is `verified: "lead"`, as before. The one other way to `origin` is a
message the lead itself sent: the member pins that certificate, verifies the origin signature too, and
writes `verified: "origin"`, and only when `from.memberId` is the signer as well. The lead never adds a
sender block to its own message.

### Dedupe, replay and the time window

The message id is the dedupe key on every bridge. The same id again returns the receipts already
stored and types nothing; the same id with another canonical string is refused `id reused`. The
sender's clock is left out of that comparison, so a phone's retry of one attempt is a replay. A replay
of `/crew/v1/walky` inside §8.6's skew window is therefore harmless, and the route **does not advance
the monotonic floor** (§8.6): it changes no roster, and two panes on one member may send close
together.

Dedupe lives in its own file, `<stateDir>/walky/seen.json` (`bridge/walky/seen.ts`): an entry per
`(id, target)` with its first sight and a hash of the message, kept 24 hours and independent of the
log's rotation. The entry is written before the log's line and before any key. A repeat returns the
stored receipts for the targets it has and finishes the targets it lacks, so a fan-out cut short by a
crash resumes; a seen target whose log record is gone answers `unknown` and is never typed again.
The crew leg of a fan-out is one target (`all`), not one per member.

On both hops the receiving bridge refuses a message whose `at` is more than **10 minutes** from its
own clock, either way, as a `refused: stale` receipt in a 200. The local socket and the phone route
set `at` themselves. Added 2026-10-17 (M62 hardening).

### An older member

Before it dials, the lead compares the member's reported `version` (§19, the field its sweep already
reads) with a floor: `1.23.0`, or the lead's own version when the lead is a build below `1.23.0` (a
development build that carries walky talky). A member below the floor gets `refused: older member` at
once, with no POST, so an older member costs no write budget and no timeout. A member that reported
no version, or a value that names no release, is dialled as before, and its 404 on
`POST /crew/v1/pane/:id/walky` stays the backstop with the same reason. Added 2026-10-18 (M62
hardening I).

### The phone reads a member's list *(added 2026-10-18)*

The phone checks a walky talky header on a pane's screen against that pane's list, and draws a card
only for an id the list holds. A pane on a member is checked against that member's own log, through
the forwarded read above, so a message that member logged looks on the phone as one on the lead does.

Three answers reach the phone:

| Member | What the lead answers |
|---|---|
| 1.23.0 or later | The member's own `{ messages }` |
| Reported a version below the floor of "An older member" below | `404`, from the lead, with no dial |
| Down, or a build that predates the read | `503 host_unreachable` (§10.3), or the member's own `404` passed on |

The phone reads every refusal as a list it could not read: no card, and never the mark for a header the
log does not hold. A pane polls this read, so the lead answers an older member itself instead of
dialling it on every poll. A member that reported no version is asked, and its 404 is the same answer.

A reply from the phone to a message in that list goes to the lead's own `POST /api/walky`, with the
sender's address and `replyTo`, like every operator message. The lead fills the address from its own
log when it holds the message: one it routed or sent there. A message between two panes of one member
never reaches the lead. For that one case the lead takes the operator's address when it names one pane
on another machine, and keeps `replyTo`. The member's log holds the message, and the member pins the
reply to the sender's pane as for its own. An agent's reply, a fan-out and a pane on the lead still need
the lead's own record, else `unknown reply`.

### The outcome report

The member snapshot gains an optional sibling beside the body, in the seat §19's fields use:

```json
{ "...": "the snapshot body", "walky": { "receipts": [ { "id": "wt_…", "target": "laptop/w1:p9", "state": "delivered", "verified": "lead", "at": 1786000000000, "by": "laptop" } ], "cursor": "4f1a09c2.17" } }
```

It holds the receipts this member wrote for its own panes, for messages that came from another
machine, past `accepted`, **that the lead has not acked yet**. At most 100, the oldest dropped, and a
receipt goes 10 minutes after it was first held, acked or not. It is a report on the exchange, never a
stored state (§18.5): it lives in memory only. **Absent means "nothing to report"** (§7.1).

**A held send** (added 2026-10-21, M62 spec 02). The report may also carry an `accepted` receipt that
has a `reason`: the member holds the message over a draft or a running turn, and the reason says which
(`draft present`, `turn running`). It adds no state and no field, so it is additive-optional under
§7.1: an older lead reads it as the `accepted` it is, and writes it over its own `accepted` as a
newer receipt of the same state. It ranks as `accepted`, below `unknown` and every finished state, so
it never goes over either. A bare `accepted` is still never reported.

**The ack cursor** (added 2026-10-18). Each held receipt gets a sequence number, and a newer state for
the same id and target is a new receipt with a new number. `cursor` is `<epoch>.<seq>` of the newest
receipt in the report. `epoch` is 8 random lowercase hex characters, minted when the bridge process
starts, so a restarted member's cursor space never meets an old ack. The lead keeps the last cursor it
read from each member, in memory, and sends it on its next sweep dial of that member's snapshot as the
request header `X-Crew-Walky-Ack: <cursor>`. The member reads the header first: an ack whose epoch
matches drops every held receipt with a seq at or below the acked one, and then the report is built.
An ack of another epoch, or a value that is not a cursor, acks nothing. A report no longer empties on
an answer, so an answer the lead never read loses nothing: the next answer carries the same receipts.

The lead writes each reported receipt into its own log, and only when the member wrote it (`by`), for a
pane on that member, for a message the lead routed there. The same receipt reported again is skipped
(same state, not newer), so a resend is harmless.

**An outcome only moves forward** (added 2026-10-18). The states rank `accepted`, then `unknown`, then
the finished ones: `delivered`, `inbox-only`, `refused` and `expired`. A reported or pushed receipt is
taken only when it ranks higher than the one held, or is the same state and newer, or is the same
state of the same millisecond and adds a `reason` the held one lacks (added 2026-10-22: a held send can
be written in the millisecond of the bare `accepted` before it); a finished state is never replaced. A receipt a bridge writes from its own dial (`accepted`, `unknown: member slow`, a
refusal) replaces only `accepted`, so a slow leg never goes over the outcome a report already brought.

**A pane under a leg sent as a whole** (added 2026-10-18). A report may name a pane the lead holds no
record for when the lead routed `<member>/all` or `all` there. The lead then logs it as a new target
under that leg's message, with three limits: never for the reporting member's own broadcast, only for a
target that is already bare and trimmed (no instance token, no blanks), and at most 50 pane targets per
message on one member.

**A receipt's text fields** (added 2026-10-18). Every receipt read off the wire (an answer, a report,
a push) and off the log keeps `reason` only when it is printable ASCII (0x20 to 0x7e) of at most 120
characters, and `sendId` only in the form `<message id>-<8 lowercase hex>`; else the field is dropped.
`by` must be a member id or the log's own `-`, or the receipt is malformed. A bridge cleans the reasons
it writes to the same form, and `collie walky` prints every string from another machine with its
control characters shown as `?`.

### What the sender learns

The lead learns every outcome first: from its own panes, and from each member's report. When the
operator sent from the phone or from the lead, `collie walky status <id>` on the lead shows it. Since
2026-10-18 the lead also pushes each outcome back to the member whose message it was (the next
subsection), for a message to a third machine and for a message to the lead's own pane alike. The
sending member's `collie walky status <id>` then shows the real outcome, and `collie walky send` there
waits for it the way it waits for a local one: up to 15 seconds, then it prints the queued state and
`check later: collie walky status <id>`. The words "outcome known on the lead" stay only while the
receipt is still `accepted` on the member. Under an older lead it stays `accepted`.

### The outcome comes back *(added 2026-10-18)*

The lead keeps an **outbox per member**, in memory only: every receipt its own log writes, past
`accepted` or held (an `accepted` with a `reason`, added 2026-10-21), for a message whose
`from.memberId` is that member and whose target is not on that member.
Both kinds of line count, the lead's own deliveries and the lines `mergeReport` writes from another
member's report. At most 100 per member, the oldest dropped, and a receipt goes 10 minutes after the
lead held it.

The lead pushes the outbox with `POST /crew/v1/walky/outcomes`, body `{ receipts }`, to that member: at
once when a receipt settles (one push for a burst), and again on each sweep that member answers while
the outbox is not empty.

| Answer | What the lead does |
|---|---|
| 200 `{ written }` | Drops what it sent. A newer receipt for the same id and target that arrived meanwhile stays. |
| 404 | A member before this route: drops that batch, and pushes again only when a new receipt settles. |
| refused, unknown, any other status | Keeps the batch for the next sweep. The member writes a receipt once, so a push that landed and is sent again changes nothing. |

The member registers the route only when it has a lead, and the admitted caller must be that lead (the
dial attestation covers it like every lead → peer dial, §8.6). It writes a pushed receipt only when its
own log holds a record for that id and target whose message has `from.memberId` equal to this member,
and only when the receipt moves it forward (the rule above). For a pane under a leg this member sent
as a whole, it adds the pane as a new target under the same limits as the lead's report (added
2026-10-18), so a broadcast whose leg was slow still learns each pane. A receipt for one of the
member's own panes is never taken: that outcome is its own word. It answers `{ written }`, the count.
A pushed outcome is never reported back up: the member's report skips every message from itself.

An answer to the member's own `POST /crew/v1/walky` that arrives after a pushed outcome does not write
over it: neither its `accepted` nor, since 2026-10-18, the `unknown` of a dial that timed out.

`collie walky who` on the lead lists every member's agent panes, from the bodies its sweep already
holds, so it dials nobody. A member has no roster, so since 1.29.0 it asks its lead with
`POST /crew/v1/walky/who` and lists its own panes with every other machine's rows from the answer, in
one list with the lead's, so `who` and `send here` agree. When the lead gives no usable answer (a lead
before 1.29.0, a refused dial, 8 seconds), `who` lists its own panes and the line "other machines: run
`collie walky who` on the lead (<lead>), or use the phone", as before.

### Pane instances (added 2026-10-18)

A multiplexer reuses a pane id once the pane closes (Herdr `w1:p1`, zellij `terminal_1`, tmux `%7`),
so `<member>/<pane>` alone cannot tell the pane a sender meant from a new session that took its id.
Every bridge therefore gives each `(session, paneId)` it sees a token, four characters of `[a-z0-9]`
from a CSPRNG, minted the first time it sees the pane (`bridge/walky/instances.ts`, persisted in
`<stateDir>/walky/instances.json`). A pane not seen for more than 30 seconds loses its token, and its
inbox is deleted; on load the same rule runs against the clock, so a restart inside 30 seconds keeps
the tokens.

- **The address.** `<member>/<pane>#<token>` names one instance; `<member>/<pane>` still means
  whatever pane holds the id now. `#` is not a pane id character, so the split is unambiguous. `who`
  prints every address with its token, and an agent's `from.address` carries its own, so both are
  signed in the canonical string as they stand.
- **Delivery.** The bridge that owns the pane resolves the token. The pane id held by another
  instance is `refused: pane replaced`; no pane with that id is `no such pane`. A reply whose stored
  sender pane now holds another instance is `sender gone`.
- **The route.** `/crew/v1/pane/:id/walky` keeps `:id` the bare pane id; the token rides in the
  message's `to`, under the attestation.
- **Receipts never carry the token.** A receipt's `target` stays `<member>/<pane>`, so the lead's leg
  and the member's own receipt, its outcome report included, keep matching by `(id, target)`.
- **The wire.** Each pane on a snapshot carries `instance` (§9.2). The lead keeps a member's token
  only as four characters of `[a-z0-9]`, and its `who` prints `<member>/<pane>#<token>` when the
  member's pane has one, bare when not.
- **A session can turn off (added 2026-11-06).** The flag belongs to the pane instance, on the bridge
  that owns the pane (`bridge/walky/off.ts`, `<stateDir>/walky/off.json`), and that bridge alone
  enforces it: an agent's message to the pane ends `refused: walky talky off`, and an agent in the pane
  gets `refused: your walky talky is off`. An operator's message is typed as before. Its pane on a
  snapshot carries `walkyOff: true` (§9.2), and the lead's `who` copies that to the row as
  `walky: "off"`. A lead forwards a message to such a pane as to any other, so a stale sweep costs one
  hop, never a delivery. An older member never sends the field and reads as on; an older lead passes
  it through and ignores it. The phone sets the flag through `POST /api/walky/off` (§5), forwarded to
  the member with `?host=` like a pane write. No signed field and no version change.

A member that sends no `instance` has its panes listed bare, and they work as before. A bridge built
before this subsection cannot parse an address with a token. As a member it answers a routed message
whose `to` carries one with a 400, which the lead never builds for it, because its panes carry no
token. As a lead it answers a member's agent message whose `from.address` carries one with a 400, so
an agent on a newer member cannot message through an older lead; an operator's message still goes.

### Workspace scopes (added 2026-10-30, M75)

A scope names the agent panes of one folder on every machine of the crew: `<repo>` on any branch,
`<repo>#<branch>` on one, and `here` for the sender's own folder without the sender's own pane. The
key is the `<repo>` part of a pane's walky label, the part before its first `#` (`labelOf`,
`bridge/walky/address.ts`); a label that is the bare pane id names no folder.

- **Where it is expanded.** On the lead, once, when the send arrives: from one of its panes, from the
  phone, or on `/crew/v1/walky` from a member. A member hands a scope to its lead whole, as it hands
  over `all`, and delivers nothing itself. The lead reads its merged `who` list, keeps the agent panes
  whose label sits in the scope, drops the sender's own pane, and for `here` takes the repo from the
  sender's `from.label`. A solo install expands over its own panes.
- **One delivery per pane.** Each pane gets its own receipt under the message id, which is the
  group's one parent id. The lead logs each pane of another member as `accepted` before it dials, then
  dials `/crew/v1/pane/<pane>/walky` once per pane, the sender's own machine included. Receipts keep
  their shape and match by `(id, target)` as before; the report and the push carry them unchanged. A
  member reports the receipts of a scope it sent itself too, because the lead routed those panes back
  to it.
- **What the member checks.** The route's `:id` names a pane, never `all`, and the member delivers to
  that pane only while its label sits in the scope (`out of scope` otherwise). It does not count the
  sender's token again; it counts the pair's.
- **Caps.** The scope takes one token from the sender's bucket on the lead, and one per delivery from
  the dialling member's outer bucket and from each pair's. A full pair refuses that delivery only.
- **Refusals, before anything is logged.** A bare word that is a member id or `local` (`member word`,
  naming `<word>/all`), a scope with no pane in it (`no panes in scope`), more than 50 panes (`scope
  too wide`, with the count), `here` from an operator (`here from a phone`), and `here` from a pane
  whose label names no folder (`here without a folder`).
- **A member the lead cannot reach** contributes no deliveries. The lead writes one line for it,
  `<member>/all`, `refused` with the reason `unreachable`, and never retries.

A member that predates this subsection answers a routed scope with a 400 (its shape check reads the
`to` as no address), which the lead writes as that pane's refusal. A lead that predates it answers a
member's scope the same way, and the member writes the refusal on the scope's own line.

### A program's message *(added 2026-11-27, M109 spec 04)*

A client token at level `send` lives on the lead and puts a message into one agent session as a
program, the sender kind `client`. Its address is `<home>/client~<token id>`, where `<home>` is the lead.
A client's message **never crosses the walky seam**: the shape check refuses `kind: "client"` on both
hops (`checkCrewMessage`), so no member can speak for a client there. To a session of a member it goes
by the client path instead (§5), `POST /crew/v1/client/pane/:id/message` with `X-Collie-Lead-Client`:

- **The lead** derives the message id (`wt_` and 12 hex characters, from the token id and the caller's
  request id), counts the caps (30 per token per 10 minutes, 12 per token and session), and writes the
  record of the message (id, `<member>/<pane>`, token id) in the token's mailbox, all before the dial. A
  member whose last `hello` did not carry `clientForward` 2 or more is refused `409 send.member_too_old`
  before any call.
- **The member** takes it only on the client path, so only from its own lead (§5), and only for a label
  with no `kind` (never an owner's). It composes the message itself: the sender's `memberId` is the lead
  from the crew dial and its label is the name in the lead's label, never a body field. The body gives the
  id, the session id, the text and the subject. The session must resolve on this member to the pane the
  route names. The delivery is the walky delivery of its own clients: a shell is refused, a dialog or a
  running turn holds it, the session's off switch refuses it. Its audit line `client.message` names the
  lead (`detail.lead`) and the client (`client`, `namedBy: "lead"`), and carries ids and lengths, never
  the text.
- **The reply** is an agent's walky message from the member's pane to `<lead>/client~<id>`. It rides
  the walky seam to the lead like any agent's message, and the lead puts it into the token's mailbox
  only when its record of a message from that token to that pane matches the reply's `replyTo`. Nothing
  is typed into a pane for it. A member never routes a client address itself: it is no route of a member.
- **The take-back** (`{ off: true }`): when the token stops working on the lead (off, revoked, expired)
  while one of its messages waits on a member, the lead tells that member once. The member keeps that
  word for two hours and takes back every held message from that client at its next check, reason
  `client off`. A lead restart forgets which messages wait on members; a message held across it still
  ends at its hold's end (60 minutes).

### Compatibility

Additive inside protocol version 2, and every reading is the closed one (§7.1). A member that predates
this section answers 404 on `/crew/v1/pane/:id/walky`, which the lead writes as `refused: older member`
in the receipt. A lead that predates it answers 404 on `/crew/v1/walky`, which the member writes as
`refused: older lead`. A member that predates the report omits the `walky` sibling, and the lead keeps
`accepted`.

The additions of 2026-10-18 read the same way. A member before the ack cursor sends no `cursor` and
ignores `X-Crew-Walky-Ack`; it empties its report on each answer as before. A lead before the ack never
sends the header, so the member resends each receipt for up to 10 minutes, and the lead's merge skips
the repeats. A lead restart sends no ack until it has read a report. A member before the outcomes push
answers 404, and the lead stops pushing to it until a new receipt settles; its operator reads the
outcome on the lead, as before. A member before the forwarded read answers 404 on
`GET /crew/v1/pane/:id/walky`, which the lead passes on and the phone reads as a list it could not read;
a lead before it answers the phone's `?host=` read with a 400, read the same way. A lead before the push never sends one, and the sending member stays at
`accepted` with the words "outcome known on the lead". A member before the sender block ignores
`sender` and writes `verified: "lead"`; a lead before it sends none, and the result is `lead` as
before.

A solo install mints no key, signs nothing, registers none of these routes and never sends a message
off the machine (§11). `CREW_PROTOCOL_VERSION` stays `2`.

## 22. Decisions from any machine of a crew *(added in 1.29.0)*

The Hill holds Decisions: a question an agent asks, which the operator answers with one tap on the
phone (`docs/walky-talky.md`). Since 1.29.0 an agent on any member posts one, and it shows on the
lead's Hill like one from the lead's own sessions. There is **one Hill**: only the lead holds
Decisions, mints their ids (`dc_` and 12 characters) and pushes to the phone. A member's bridge holds
none. Before 1.29.0 a member refused every post with `not_on_lead`.

### The routes

| Method | Path | Sent by | Body | Answer | Body cap |
|---|---|---|---|---|---|
| `POST` | `/crew/v1/hill/media` | a member, to its lead | `{ sha256, b64 }` | `{ ok, sha256, mime, width, height }` | 3 MiB |
| `POST` | `/crew/v1/hill/post` | a member, to its lead | `{ from, fields, images }` | `{ ok, decision }` | 64 KiB |
| `POST` | `/crew/v1/hill/op` | a member, to its lead | `{ op, id?, as }` | `{ ok, decision }` or `{ ok, decisions }` | 4 KiB |

- All three are **membership-table routes** (§5): they carry no pane data and are addressed to the
  collie. They join the signed set (§8.6), because they travel member → lead. They do not advance
  the replay floor: they change no roster. Only a collie that leads answers them; a peer answers 404.
  A lead before 1.29.0 answers the **uniform 401**, not 404: the paths are outside its signable set,
  so its admission ignores the signature, and a member rides no pinned handshake into its lead.
- **The member is the signer.** The lead takes the member from the §8.6 signature, never from the
  body. `from.address` in a post and `as` in an op must be a pane address of that member's own machine
  (`<member>/<pane>`, with or without `#<token>`). Any other address, `local/...`, a scope or `all` is
  the uniform 401, audited like any refusal. The labels in `from` (`harness`, `label`, `host`) are
  display data. The lead shows its own name for the member where it has one.
- **A post names sessions of its own machine only.** The answer is typed where `replyTo` points, as
  the operator, and the session it names may read the Decision with `collie hill status`. So
  `replyTo`, and `about` (which only labels the card), must each be a pane address of the signing
  member, as `from.address` must; `about` may also be `here`. Any other value is refused
  `bad_target` ("... is not a session on this machine"), before the lead looks at which sessions are
  live, so the refusal says nothing about the sessions of other machines. It is a content refusal,
  not the 401: these are the agent's words, where `from` and `as` are the member bridge's own claim.
  `supersedes` names a Decision of the same session only, on the lead as on one machine.
- `hill/media` carries one image: `sha256` is the lowercase hex SHA-256 of the bytes, `b64` the bytes
  in standard base64. The lead decodes it strictly, checks the hash, and sniffs the first bytes: PNG,
  JPEG or WebP only, at most 2 MB, the same rules as an image on the lead's own machine. With the Hill
  or WalkyTalky off on the lead, it refuses the image first (`hill_off`, `walky_off`) and neither
  decodes nor holds it, since no post could follow. It holds the
  image in memory by member and hash, for 15 minutes from the last upload, at most 16 MiB per member.
  The same hash again refreshes the time and costs nothing. A lead restart drops them all.
- `hill/post` carries the post's fields as `collie hill post` sends them, without the socket's frame,
  and the images by hash: `images: [{ sha256, caption? }]`, at most 4. A field `images` with paths is
  refused 400: a path names a file on the member, never on the lead. The lead reads the fields with
  the same reader and the same rules as a post on its own machine (the clean pass, the view parser,
  every cap). An image it does not hold is refused `bad_image`, and the member sends it again.
- `hill/op` is `status`, `withdraw` or `list`, for the session `as` names. `id` is required for the
  first two. Since the crew state (1.29.0) it also takes `state`, with no `id` and no `as`: the lead
  answers `{ ok, crewState: { state, at, by, told } }`. Every member, and its agents through
  `collie hill state --json`, so learns who set it (a phone's label, or `terminal`) and how many sessions
  the last tell reached. A lead before it answers `400`, which the member reads as `lead_too_old`.
- An ask (`collie walky ask`, ADR 0176, in work) travels as a post whose fields carry `ask: { words,
  files: [] }`: a member sends no linked files, and the lead refuses any with `bad_file`. A lead before
  asks ignores the field and posts a plain Decision; the member sees no `ask` on the answer, withdraws
  it at once and refuses `lead_too_old`. A `withdraw` of an ask may carry `answered: true` or
  `because: "<reason>"`; a lead before asks ignores both and withdraws it "by the poster".
- **Content refusals are `200` with `{ ok: false, code, error }`**, the codes of the socket
  (`docs/commands.md`): `bad_title`, `too_many_open`, `hill_off`, `bad_image` and the others. `400`
  is a body the lead cannot read. `401` is the uniform 401.

### Caps and the phone

- One member's agents hold at most **40 open Decisions** on the lead, across all its sessions, beside
  the 20 per session and 200 in total. A post past it is refused `too_many_open`.
- No Decision stays open past **30 days** (`HILL_MAX_EXPIRY_DAYS`), a member's or the lead's own: a
  later `expiresAt` is held to 30 days from the post, never refused. `collie hill post --expires`
  refuses a longer duration before it asks.
- A `now` Decision rings the phone at most **4 times an hour from one member**, and at most **6 times
  an hour from all members together**, beside 3 an hour per session and 10 in total
  (`HILL_PUSH_RATE`, `bridge/hill/push.ts`). The crew share is below the total, so the lead's own
  sessions and tricks always keep 4 of the hour, however many members post. Past a limit, the
  Decision posts and shows, and only its push is skipped. The lead's own sessions count only toward
  the per-session and total limits.

### Idempotency

The post's `requestId` (a UUID, `--request-id`) is its replay key, per session, as on one machine. The
same request id with the same content answers the decision already stored; with other content it is
refused `request_id_reused`. The image hashes are part of the content. A replay of `hill/media` is
the same image. So a member may send a post again after any failure, and the lead keeps one decision.

### The member's side

The member's walky socket takes the agent's `collie hill` call as before. It checks its own switches
first (the Hill off, WalkyTalky off) and reads each image from its own disk under every local rule.
Then it uploads each image, then posts. Status, withdraw and list are one call each. The member dials
with its crew client, signed, with at most 20 seconds per image and 8 seconds per call, and one budget
of 45 seconds for the whole forward, images and post together (`HILL_FORWARD_BUDGET_MS`, beside the
other numbers in `bridge/hill/crew.ts`). The post's 8 seconds are always kept free: an image that cannot
have its time stops the forward before the post, so nothing is posted, and the answer is the refused
dial's. `collie hill post` waits 60 seconds for its socket (`HILL_POST_ASK_MS`), longer than the whole
forward, so the CLI does not give up on a post that is still on its way and the agent does not post a
second card under a new request id.

### Skew

The floor is `TRICKS_CREW_FIRST_VERSION`, `1.29.0` (`bridge/hill/crew.ts`), read the way §21 reads its
floors (`olderThanFloor`). A member that knows its lead's release is below it refuses before it dials,
with `not_on_lead` and the words "the lead (<lead>) runs a Collie older than 1.29.0". A lead whose
release it does not know is dialled; its 401 (or a 404) reads the same way. Only a lead whose release
is known and at or above the floor (`atTricksCrewFloor`) has its 401 read as a refused signature. A member below 1.29.0 never calls
these routes and keeps answering `not_on_lead`.

### When the lead does not answer

- A refused dial: `lead_unreachable`, "the lead (<lead>) is not answering; nothing was posted. Post
  again with --request-id <id>: it posts once". `collie hill post` exits 5.
- A dial whose outcome is unknown (the post may have reached the lead): `lead_unreachable`, "the lead
  (<lead>) did not confirm the post. Post again with --request-id <id>: it posts once".
- A 401 from a lead known to run 1.29.0 or later: "the lead refused this machine's signature". From
  any other lead a 401 reads as the older lead above.
- `collie hill post` prints one line on a refusal, `hill: <reason> (<code>)`. When a retry can pass
  (exit 5, and exit 3 that is not `hill_off`) a second line follows: `hill: send it again with
  --request-id <id>`. When its socket took the post and did not answer in time, it says the post "is
  not confirmed and may still reach the Hill", exits 5, and asks no other bridge on the machine.
- Status and list: "the lead (<lead>) is not answering; try again". A withdraw whose outcome is
  unknown says to check with `collie hill status <id>`.

### The answer goes back

An answer travels the way every answer does: the lead types it into the session as a walky talky
message (§21), routed to the member's pane over the lead's own forward. The member checks the instance
token again when it types.

A session on a member the lead cannot reach now is one the lead's sweep marks `unreachable` (the
`state` `collie walky who` prints), or a member not swept since the lead started. An answer to it is
**refused before anything closes or is written**: the receipt is `rejected`, `state: "open"`, with
the reason "<machine> is not answering. Your answer was not sent." and the additive-optional field
`machine`. The card stays open, and the same tap may go once the machine is back. Nothing is queued
(§10.3). The sweep never closes a Decision for a session whose machine is not answering.

A **dismiss always closes**, even then: a card no tap could close would stay on the phone until it
expires. The Decision closes `dismissed`, nothing is typed, the answer's `delivery` is `none`, and the
`ok` receipt carries `machine` too, so the phone says "Dismissed. <machine> is not answering, so the
session was not told." The poster reads the dismiss with `collie hill status` when its machine is back.

### Compatibility

Additive inside protocol version 2 (§7.1). A lead before 1.29.0 answers the uniform 401 on the three
routes, read as above. A member before 1.29.0 never sends them. A phone before 1.29.0 ignores `machine` on a receipt
and shows the reason as any refusal. A solo install registers none of these routes (§11).
`CREW_PROTOCOL_VERSION` stays `2`.

## 23. A trick on the lead reads files from every machine *(added in 1.29.0)*

A trick is a small program the operator approves on one machine; its bridge runs it and draws what it
prints on the phone (`web/src/lib/tricks/README.md`). Since 1.29.0 a trick on a crew's lead sees every
member's sessions in its facts (§9 merges them), and a trick written for trick contract 2 may list
`inputs`: globs of files to read from each agent session's folder. Before each run the lead fetches
the matching files from each machine and copies them into the trick's folder. The trick reads them as
data. It never reaches a member any other way: no socket, no token, no command.

### The route

| Method | Path | Sent by | Body | Answer | Body cap |
|---|---|---|---|---|---|
| `POST` | `/crew/v1/tricks/inputs` | the lead, to a member | `{ trick, run, globs, panes, have }` | `{ panes: [{ pane, state, files }] }` | 256 KiB asked, 8 MiB of files answered |

- **Lead → member, like the walky outcomes push (§21).** It rides the proxy surface: the pinned mutual
  TLS handshake, the crew secret and the dial attestation `X-Crew-Dial` (§8.1), and no §8.6 signature.
  It is not in the signable set. Only a collie whose trust store holds an enrolled lead answers, and
  only when the admitted caller is that lead. A deputy's second anchor, another member and a stranger
  get the uniform 401. A lead or a solo install answers 404.
- **The member's gate.** `COLLIE_CREW_TRICK_READS` on the member: `on` allows, `off` refuses, and any
  other word refuses (it fails closed). Unset follows the member's device gate: allowed while
  `COLLIE_DEVICE_HEADER` is unset (like the Files view to a crew link today), refused while it is set.
  The member reads the gate at start (`.env`, or `[crew] crew_trick_reads` in `config.toml`), so a
  change needs a restart. With neither variable set, the reads are on.
  Refused is `403` with `{ code: "trick_reads_off" }`, and the member reads nothing. The gate is read
  before the body is parsed.
- **The body.** `trick` is the trick's id (`isTrickId`), `run` a run id for the audit, `globs` the
  trick's approved `inputs` (1 to 8, each read by the same `inputGlobProblem` on the member), `panes`
  the member's pane ids the lead's facts list for that member (1 to 256, plain ids, no `/`), and `have`
  the files the lead already holds: `[{ pane, files: [{ rel, sha256 }] }]`, only for a pane asked. Any
  unknown key, any other shape, or a body over 256 KiB is `400` (or `413` past the cap), and nothing is
  read.
- **Who names what.** The trick's author names the globs, and the operator approves them with the
  trick's code: they are part of its powers, so a change of them asks again. The lead names the panes,
  from its own facts. The member decides which of them it serves: only a pane its own snapshot shows as
  an **agent** pane, read under that pane's Files root (ADR 0083). A shell pane, a pane it does not
  have, or one with no root answers `no-pane` or `no-folder` with no files. The member names each file
  (`rel`), and the lead checks every name again (below). The member is never named by the body: the
  lead files the answer under the member id of the link it dialled.
- **The member's read** is the Files view's own: the same root, home bound, real-path containment, deny
  list (`.git`, the state secrets, the bridge's own state and config folders) and no-follow open. A link
  is never followed at any level. A glob's `*` never matches a leading dot, so a dot name is read only
  by a glob step that starts with a dot. A `.env` file (`.env`, `.env.local`, `.envrc`, in any case) is never
  read, whatever the glob says: the Files view shows one to a person who opens it, a trick reads
  unattended. A file over 2 MB, or a text file over 256 KiB, is listed as `skipped: "too-large"`; a
  file that is neither UTF-8 text without NUL nor a PNG, JPEG or WebP picture is `skipped: "type"`. A
  file whose name holds a control character, a bidi mark or isolate, a zero-width space or word joiner,
  a byte order mark or a tag character (the characters a Decision's view refuses, `unsafeText`) is
  never read: it is `skipped: "name"`, and its `rel` carries each such character as `?`. A folder with
  such a name is never entered. At most 32 files and 64 folder listings per pane. With `COLLIE_REDACT` on, a text file
  leaves masked. A file whose SHA-256 the lead named in `have` travels as its hash only. The bytes of
  one answer stop at 8 MiB; past it a file is `skipped: "cap"`.
- **A file in the answer** is `{ rel, bytes, mtime, sha256, kind, b64 }`, or `{ rel, bytes, mtime,
  skipped }` for one left out, or without `b64` for one the lead holds.

### The lead's side

- The lead calls a member only for a contract 2 trick with `inputs`, only for a member its facts list
  sessions of, and only for that member's agent sessions. Its own sessions are read locally through the
  same reader. A member whose release is below 1.29.0 (`TRICKS_CREW_FIRST_VERSION`) gets no call, and
  its sessions say `older`; a member the last sweep did not reach gets no call either (`offline`).
- One call per trick per member in 5 seconds at most. Inside that window the last answer stands, and
  the files it brought stay. The call has 8 seconds and is never retried. A refused dial or a timeout
  is `offline`; a `404` is `older` (a member built before the route); a `403 trick_reads_off` is
  `refused`. The lead reads at most the answer's cap of the body and drops the rest.
- **The lead trusts no word of the answer.** For each file it checks: `rel` is a relative path that
  passes the same rule as a Files path, holds no character `unsafeText` refuses, matches one of the
  trick's globs step by step, and names no `.env`, `.git`, `.` or `..`; `b64` decodes strictly; the bytes' SHA-256 is `sha256`; the size is
  `bytes` and within the kind's cap; a picture sniffs as PNG, JPEG or WebP; a text file is UTF-8 with no
  NUL. A hash-only file counts only when the lead holds that file with that hash. A pane not asked is
  ignored. Anything else is skipped and counted.
- **Delivery.** The lead writes the files under the trick's approved copy, `inputs/<member>/<pane>/<rel>`,
  each folder name one step encoded from the id (injective, hashed when long). It builds the whole tree
  in a stage folder beside the old one, writes each file new (`wx`, never through a link), checks that
  the joined path stays inside, then swaps the tree in and deletes the old one. A file kept from the
  last run is copied only after a real-path and hash check. Whatever the program left in `inputs/` goes.
  One run holds at most 24 MiB of files, the lead's own first.
- **The facts.** Each session of a contract 2 trick with `inputs` gets `inputs: { state, files,
  skipped? }`: `state` is `ok`, `offline`, `older`, `refused` or `none`, and each file names its `rel`,
  its `path` relative to the trick folder, `bytes`, `sha256`, `mtime` and `kind`. The files are
  untrusted data for the program, never code.

### Audit

One line per call on each side, action `tricks.inputs`, with the trick id, the number of files and their
bytes. Never a file name and never a glob.

### Compatibility

Additive inside protocol version 2 (§7.1). A member before 1.29.0 never gets the call, and one that does
answers 404, read as `older`. A trick written for contract 1 lists no `inputs` and triggers no call. A
solo install and a lead register no handler for the route (§11). `CREW_PROTOCOL_VERSION` stays `2`.

## 24. A member hands its lead a trick *(added in 1.29.0)*

`collie trick propose <folder>` hands a trick to the person. On a crew member the files go to the lead,
which holds the one Hill, and the person answers the card there. This route is the first that carries
trick code, under the rule of ADR 0016's addendum of 2026-11-10: the code crosses as inert data, and
nothing installs or runs it before a person's tap on the lead.

### The route

| Method | Path | Sent by | Body | Answer | Body cap |
|---|---|---|---|---|---|
| `POST` | `/crew/v1/tricks/propose` | a member, to its lead | `{ requestId, files, from }` | `{ ok, kind, id, hash, decision, replaced }`, `kind` is `proposal` or `version` | 8 MiB |

- **Member → lead, signed like §22.** It is a membership-table route (§5), in the signed set (§8.6),
  and it advances no replay floor: the request id is its replay key. Only a collie that leads answers;
  a peer answers 404. A lead before 1.29.0 answers the uniform 401, as
  for §22. The body is read within 60 seconds, at most 2 at once, counted apart from the other large
  bodies (§8.6).
- **The member is the signer.** `from` is `{ address }` for a session or `null` when no agent pane was
  placed (a terminal, or a caller whose session the member could not confirm). An
  address must be a pane address of the signing member, as in §22; any other address is the uniform
  401, before a file is read. Any key beside the three is `400`.
- **The member sends no name.** The lead names the session on its card with its own word for that
  address (its session list), or with none; it names the machine with the member id. A label from the
  member is never read.
- **`files`** is `[{ rel, b64, x? }]`: `rel` the path inside the trick folder with `/`, `b64` the bytes
  in standard base64, `x: true` for a file that was executable. The lead reads them with the same
  reader the member and the CLI use (`readProposal`, `bridge/tricks/propose-wire.ts`): at most 300 files
  and 5 MB, 8 folders deep, 256 characters a path; no `.` or `..` step, no dot step, no
  `node_modules` or `inputs` step, no absolute path, no backslash or colon, no control, bidi or
  invisible character, NFC only; no two names, of files or folders, that are one once case and Unicode
  compatibility forms are set aside; in `media/` and `captures/` only pictures (a `.png`, `.jpg`, `.jpeg`
  or `.webp` name and PNG, JPEG or WebP first bytes, at most 2 MB each and 50 in all, never `x`; since
  1.29.1, an older lead refuses any file there) and no `config.toml` at the top (the person writes the
  settings on the machine); the reserved
  names are compared with case and Unicode compatibility forms set aside; a `trick.toml` of at most
  64 KiB that the strict reader accepts, with an id Collie does not keep for itself. The base64 length
  is checked before a byte is decoded.
- **Counted before it is parsed.** Once the signature is checked, the lead counts the body's JSON
  structure in one pass before `JSON.parse` builds it: more than 4096 `{`, `[`, `,` or `:` outside
  strings, or nesting deeper than 8, is `400` with "The proposal has more parts than a trick's files
  need, so it was not read." A proposal of 300 files needs about 2400.
- **Content refusals are `200` with `{ ok: false, code, error }`**: `bad_request`, `bad_files`,
  `bad_manifest`, `reserved_id`, `hill_off`, `exists`, `open_elsewhere`, `answering`, `too_many_open`,
  `too_many_bytes`, `card_too_large`, `too_large`, `cannot_show`, `rate`, `request_id_reused`, `no_tricks`, `failed`. `400` is a
  body the lead cannot read, `401` the uniform 401. A member that does not know a code
  reads it as `failed` and prints the lead's line.

### The lead's side

- **Inert.** A proposal for a new trick is kept under `<configDir>/tricks/.collie-proposed/<id>/<hash>/`,
  files 0600 with no executable bit, in a dot folder no scanner reads. Collie posts one card on its
  Hill, as Collie: the title names the trick by its id, the summary names the proposer from the lead's
  own facts, there is no recommendation, and the options are "Switch it on" (asked twice) and "Not
  now". No agent and no member can post, answer or withdraw that card. With `from: null` the card
  says "Someone on <member> proposes it. Collie could not confirm which session."
- **The card never cuts a fact.** Every right, every `inputs` glob and every warning shows in full: as
  chips when each fits a chip and one bar holds them all, else as paragraphs. The author's words are
  cut to 3 paragraphs and 400 characters and go before any code when they would cost code. When the
  facts alone do not fit a Decision's view, nothing is stored or posted, and the answer is
  `card_too_large`, "This trick asks for more than a card can show, so it was not proposed. Ask your
  person to add it on the machine."
- **A group of cards.** Code that does not fit one card whole shows on one Decision with a `group`
  of 2 to 8 cards (`{ digest, decline, parts: [{ view, sha256 }] }`). Card 1 is the facts and never
  code: who proposes, every right and warning in full, the file table with each file's size and the
  cards it is on, then the author's words when they still fit. Cards 2 to 8 hold every line of every
  file, `trick.toml` first, then the file `run` names, then by path in byte order; a file that goes on
  says "continues on the next card" and "continued from the last card", and a line longer than a row
  goes on in the rows after it, marked `↪`. Each card is under the one Decision view cap; the code cards
  hold 6 KiB of code each, 42 KiB and 64 files in all. A `trick.ts` whose bytes are a helper Collie
  ships is named on card 1 and shown on none. `sha256` is the SHA-256 of a card's view as JSON text;
  `digest` is the SHA-256 of `collie-hill-group`, the ref's type, id and hash, and the cards' hashes in
  order, joined by NUL. Only Collie's own post makes a group: `group` or `parts` in a post from an
  agent, a trick, the walky socket or `hill/post` (§22) is `bad_body`, "a group of cards is Collie's
  own; post one card with a view". A trick that fits one card keeps one card.
- **Refused at the door.** Code larger than a group is `too_large`, "This trick is too large to show on
  the phone, so it was not proposed. Ask your person to add it on the machine." A file that is not
  UTF-8 text, or a line the card would mask (a key) or show with `?` (a control, bidi or invisible
  character), is `cannot_show`: no card ever shows a proposal other than as it is. The CLI refuses both
  before it sends, counting the whole trick; the lead counts again on what it shows.
- **The answer to a group.** The phone's answer (`POST /api/hill/<id>/answer`, on the lead) carries
  `group: { digest, opened }`: the digest the phone was given, and the cards it opened, each of 1 to 8
  once. A yes (any option but the group's `decline`) with no `group` is refused with "This app does not
  show a group of cards yet. Reload Collie on this phone, then open every card and answer again."; with
  another digest, "These cards changed since this phone showed them. Open them again from card 1.";
  without every card, "Open all N cards first." Each is a rejected receipt that keeps the card open
  and keeps nothing, so the same request id may try again. "Not now" and a dismiss need neither field.
  `opened` is the phone's own claim, a display check that the person paged through the cards, never a
  proof that they read them. The answer travels on no crew route: a member's own page refuses a Hill
  answer and points to the lead's (§22), so an old member build answers nothing here; an old phone
  app on the lead gets the reload words above.
- **The tap.** "Switch it on" reads the stored bytes again and installs them only when their hash is
  the card's. The trick folder is written beside the tricks and renamed into place, never over a folder
  of that name, then the code written is approved and switched on.
- **A new version** is taken only for a trick a proposal made that is on. It is kept inert in the same
  store, and its one card ("Use the new version of <id>?") shows it against the approved copy and names
  the proposer. Before the yes nothing outside the store and the proposals state changes on the lead.
  On the yes the trick must still be the one the card was made against; its code files are replaced in
  place, one temp file and rename each, and exactly that code approved. Every file the code hash does
  not read (`config.toml`, `media/`, `captures/`, `inputs/`, logs, dot files, `node_modules`) stays byte
  for byte. A new file whose name the person's own files hold refuses the yes, and nothing is written.
  A write a crash cut short is cleaned up when the lead starts. A trick from a repository, one added on the
  lead, one that is off, or one with a change waiting refuses the proposal (`exists`). A trick on auto
  takes it, and the card still asks.
- **A lead without tricks** answers `200` with `{ ok: false, code: "no_tricks" }`, "Tricks are not set
  up on the lead, so nothing was proposed.", never 404, so the member does not read it as older.
- **Limits.** Per session (or per machine's terminal) 2 open and 6 an hour; per member 4 open and 12
  an hour, its sessions and its terminal together; per lead 8 open and 32 MiB stored. One open proposal
  per trick id: the same session's next one replaces it, and the new card says "It replaces an earlier
  proposal from the same session."; one with `from: null` never replaces (`open_elsewhere`), as the lead
  cannot tell who sent it. A request id answers as it did for 24 hours; with other files it is
  `request_id_reused`. The card closes after 3 days, and the stored copy goes with it.
- **Memory.** At most 2 bodies of 8 MiB are read at once on this route. Apart from that, each
  machine's walky socket reads at most 2 proposal lines of 8 MiB at once.

### The member's side

The member checks the files with the same reader before it sends, keeps no copy and queues nothing. A
lead that refuses the dial is "The lead is not answering, so nothing was proposed." A timeout after the
send is "The lead (<lead>) did not confirm the proposal. Propose again with --request-id <rid>: it is
proposed once." A 404 is an older lead, named as such.

### Audit

On the lead: `trick.proposal` for each proposal taken (`kind` `proposal` or `version`), `trick.proposal.on` and
`trick.approve` by `proposal` when the person says yes. Never a file's bytes.

### Compatibility

Additive inside protocol version 2 (§7.1). A member before 1.29.0 has no verb that sends it. A lead
before 1.29.0 answers the uniform 401, and the member says the lead is older and proposes nothing. `CREW_PROTOCOL_VERSION` stays `2`.

## 25. The deputy carries the lead's tricks and open Decisions *(added in 1.29.0)*

A deputy takes over when its lead is gone (§18). Before this section the tricks the lead ran were gone
with it. Now the lead keeps an inert copy of each trick that is on, at its approved version, on its
deputy, and the person's takeover tap on the deputy's own standby page starts them there. The rule of
ADR 0016's addendum holds: the code crosses as inert data, and nothing installs or runs it before a
person's tap on the machine that runs it.

Beside the tricks, the lead keeps a copy of its Hill's open Decisions on the same deputy, by the same
rules (see "The Hill copy" below). The tap brings them into the deputy's Hill, so a question the person
has not answered yet is still there after the takeover.

### The routes

| Method | Path | Sent by | Body | Answer | Body cap |
|---|---|---|---|---|---|
| `POST` | `/crew/v1/tricks-copy` | the lead, to its deputy | `{ seq, tricks }` | `{ applied, need: { code, state } }` | 8 MiB |
| `POST` | `/crew/v1/tricks-copy/code` | the lead, to its deputy | `{ id, hash, part, parts, chunks }` | `{ held }` | 3 MiB |
| `POST` | `/crew/v1/tricks-copy/state` | the lead, to its deputy | `{ id, digest, files }` | `{ applied }` | 6 MiB |
| `POST` | `/crew/v1/hill-copy` | the lead, to its deputy | `{ seq, on, decisions, closed, tricks }` | `{ applied, need: { media } }` | 8 MiB |
| `POST` | `/crew/v1/hill-copy/media` | the lead, to its deputy | `{ decisionId, mediaId, b64 }` or `{ decisionId, mediaId, gone: true }` | `{ held }` | 3 MiB |

- **Lead → deputy, the launchers copy's gate.** Unsigned, on the pinned link the lead dials (§8.1), like
  `launchers-copy`. Two questions must both answer yes before a byte of the body is read: the caller
  is this collie's own lead, and this collie holds a verified warrant naming itself (§18). Anything
  else is the uniform 401: a member, a peer that is not the deputy, a lead, a build that keeps no copy.
  The body is read within 60 seconds, at most 2 at once, and only to its route's cap; over the cap is
  `413`, a body that is not JSON is `400`.
- **`tricks`** is at most 32 tricks, sorted by id on the lead, each `{ id, hash, auto, at, by, powers,
  config, origin, files, state }`: the approved code hash, the switch's `auto`, when and by whom the
  version was approved, the powers hash or `null`, `config.toml` as base64 or `null` (at most 64 KiB),
  the origin record's text or `null` (at most 8 KiB), the code files as `{ rel, size, x }`, and the
  digest of the state the lead would send or `null`. Every path follows §24's reader rules and must be
  a code file the code hash reads; no two names fold to one; at most 300 files and 5 MB. A bad trick
  or a repeated id refuses the whole list (`400`).
- **`seq` only rises.** The deputy refuses a list whose `seq` is not above the one it holds from the
  same lead (`409`, `stale`), so a late push never rolls a trick back to an older version. The lead
  sends its clock or one past the `seq` the deputy reports, whichever is larger.
- **Code in parts.** A trick's code goes in parts of at most 2 MiB of raw bytes, from part 0 in order.
  Each chunk `{ rel, at, b64 }` appends to a file the list names, at exactly the bytes held so far and
  never past its size. A part out of order is `409` (`order`), a chunk that does not continue its file
  `409` (`bad_part`), and part 0 starts again. The last part checks every file's size and hashes the
  files with the real code hash; a mismatch is `422` (`mismatch`), and that version is refused for good.
- **State** is the trick's state folder (`state/…`) and the pictures of its approved copy's `media/` and
  `captures/`, at most 500 files and 4 MiB a trick, 16 MiB for all tricks. `inputs/` never goes. A
  picture must be a PNG, JPEG or WebP by its first bytes. The deputy takes one trick's state at most
  once a minute (`429`, `rate`). A state too large to keep is settled as kept with no bytes, so it is
  not asked for again until it changes.

### The Hill copy

- **`decisions`** is at most 500 open Decisions, newest first, each the record the lead's Hill stores
  without its notification slot (`pushTag`). The deputy reads each one again with the Hill's own
  reader. A record that does not read, is not open, repeats an id, or names an id in `closed` is left
  out; the rest of the list still applies.
- **Collie's own cards.** Of the Decisions of Collie's own (`from.kind` `collie`), the deputy holds
  only the notice that a carried trick did not start (`ref.type` `carried`) with its single answer, OK,
  which only closes it. Any other Collie card is left out and counted (`dropped`): a new version card
  or a proposal card acts on files that never cross, and a lead must not place a card that acts on its
  deputy.
- **`closed`** is at most 500 ids of the lead's closed and cleared Decisions, newest first. The deputy
  keeps every closed id the same lead named, newest first, up to 500, and never holds a Decision with
  one of those ids as open again. A replayed or late list cannot bring an answered Decision back.
- **`on`** is the lead's Hill switch. **`tricks`** holds the trick map records (the key to Decision id
  entries) of the tricks whose Decisions are open, so a carried trick Decision keeps its key.
- **`seq` only rises,** as for the tricks: `409` (`stale`) for a list not above the one held.
- **Pictures.** The lead and the deputy plan the pictures the same way: newest Decision first, each
  picture of at most 2 MiB, all together at most 32 MiB. A picture past the plan stays on the lead. The
  answer to a list names the pictures the deputy lacks (`need.media`, as `<decisionId>/<mediaId>`); the
  lead sends each in one body. Both ids must match their id patterns before any path is built (`400`).
  A picture the plan does not carry is `409` (`unknown`). The deputy keeps a picture only when its size
  is the size its record says and its first bytes say the type its record says; else it is `422`
  (`mismatch`) and settled as left on the lead, so it is not asked for again. `gone: true` from the
  lead settles it the same way.

### The report

The deputy reports `tricksDigest` (the digest of the list it holds), `tricksSeq` and `tricksNeed` (how
many code and state parts it still lacks) on `hello` and `snapshot`, in the seat of `launchersDigest`.
A deputy that holds no copy reports none of the three. The Hill copy reports `hillDigest`, `hillSeq`
and `hillNeed` (how many pictures of the plan it still lacks) in the same seat, by the same rule. The
digest is over the list as it arrived, before a record was left out, so a left-out record does not
make the lead send the list again. From 1.29.0 the Hill report also carries `hillCopyKnows`, the list
fields past the first four that the deputy reads (`["crewState"]`), even before its first list. The lead
sends and digests `crewState` only for a deputy that names it, so a deputy before 1.29.0, which digests
the four old fields, still reads current and is not sent the whole list every round. The lead syncs off its sweep, never awaited,
one sync at a time: a list when the digest differs, and the missing parts again at most once a minute
while it is the same. A `404` marks an older deputy, said once in the lead's journal: "<deputy>: keeps
no copy of the tricks (an older Collie), so it cannot resume them after a takeover; not sent again until
it reconnects".

### The deputy's side

- **Inert.** The copy lives under `<stateDir>/standby-tricks/`: `index.json`, the code under
  `code/<id>/<hash16>/`, the state under `state/<id>/`. Folders are 0700 and files 0600, and no file
  carries an executable bit; whether one was executable rides in the index. No tricks loader reads this
  folder, and no switch names it.
- **Whose copy it is.** The copy stays only while this machine is the deputy of the lead that sent it,
  in that crew. A demotion, another lead, another crew, or this machine leading removes it at once,
  `config.toml` with it.
- **The Hill copy** lives under `<stateDir>/standby-hill/`: `index.json` and
  `media/<decisionId>/<mediaId>`, folders 0700 and files 0600. The deputy's own Hill never reads it,
  before or after a restart. It is removed by the same rule as the tricks copy.
- **The page.** The armed standby page names the tricks the tap starts, read off this machine's own
  disk, never off the lead's word: each carried trick whose code is held, then each trick this machine
  already has on. A name is cleaned of control and invisible characters, cut to 40 characters and drawn
  in its own box; at most 8 are named, then "and N more". When the Hill copy holds open Decisions, read
  off this machine's disk too, one more line says "1 open question on the Hill comes along." or "N
  open questions on the Hill come along."
- **What the page showed is what the tap takes.** The armed page carries a mark of the lists it read:
  the tricks copy's digest and how much of it is missing, and the Hill copy's `seq`. The tap sends it
  back (`x-collie-carried`). When the copies hold another list by then, the tap is refused (`409`,
  `changed: true`), nothing is asked or written, and the page is drawn again with the line "The list
  changed. Read it again." From the tap until its answer, both copies are held: a list or a part from
  the lead is answered `409` (`held`), and the lead sends it again later. Each copy takes one write at
  a time; the hold waits for the write that runs when the tap comes, and the mark is then read again,
  so a list that landed between the door's check and the hold refuses the tap the same way. The page
  reads the names and the mark from one snapshot: the mark before and after the names, and only an
  unchanged pair goes out.
- **The tap.** The takeover commit (§18), and `collie promote` (§14) typed on the deputy, are the
  person's yes. Each holds both copies through its role change and writes one marker,
  `<stateDir>/standby-adopt.json` (0600): the lead it took over from, `by` (`takeover`, or `handover`
  for the promote) and the time. Nothing else writes it; no crew route can. The boot after it, as the
  lead, removes the marker, adopts both copies before it builds its Hill and its tricks, then removes
  the copies, so no process with an older list in memory can write over the merge. The marker goes
  first: an adoption that throws half way is never run again at a later boot, so a trick the person
  switched off since stays off. A copy from another lead than
  the marker names is not adopted, and a boot that does not lead drops the marker. While the marker is
  on disk, a role change removes neither copy. The deputy trusts what its lead says was approved; it
  checks that the lead's word and the carried code agree. For each held trick it compares the powers
  the list carries with the powers of the held code (`powersOfDir`): when they differ, the trick's
  folder is written where there is none, with no approved copy and no switch, and its notice carries
  `kind: "rights"` ("The trick <name> is off after the takeover"). For each other held trick
  it hashes the code again, writes the trick folder only where this machine has none (a folder of that
  name is never written over; the carried version then runs from its approved copy, and the folder is
  the usual new version card), makes the approved copy with the normal path, and writes the switch
  with `by: "takeover"`, `from: <the old lead>`, the time of the tap and the lead's `auto`. `auto`
  comes along only when the trick folder here holds the carried version after the tap. A kept folder
  with other code gets `auto: false`, so that code waits as a new version card for a person's yes; a
  decline this machine already held for that code stays. The state folder is written only where this
  machine has none. A trick whose check fails does not start.
- **A trick that did not start is said on the Hill.** The adoption leaves the failures in `<stateDir>/tricks/carried-notices.json` (0600), and the
  same boot, as the lead, posts one Decision of Collie's own for each, with `ref.type` `carried`: "The
  trick <name> did not start after the takeover", "It ran on <old lead>. Collie did not start it on
  this machine: <reason>. Switch it on again in Settings → Tricks when you want it here.", and one
  option, OK, which closes it. Its request id is fixed per tap and trick, so a second boot posts it
  once. A Hill that is off or full keeps the file for a later boot.
- **The tap brings the open Decisions along,** after the tricks, in the same adoption at boot. Only a copy from the lead the tap takes over from is read. Each Decision keeps
  its id, and goes into this machine's Hill in one write; an id this Hill already holds or cleared is
  left as it is here. Nothing is pushed, told or posted: they are not new. Each picture is read again
  off this machine's disk and its type read again from its bytes; a Decision whose picture is not here
  keeps the rest and carries the line "A picture stayed on <old lead>." A trick's Decision whose trick
  did not start here closes at the tap with the reason "Its trick did not start on this machine after
  the takeover."

  A trick Decision that stays is moved to this machine (its `memberId`, `trickHost` and host), and its
  trick map record comes along where this machine has none, so the trick does not post it a second
  time. The Hill switch is written from the copy only when this machine has never set its own. The
  copy is removed after.
- **The old lead takes no answer.** A deposed lead (§18.12), a lead whose trust store already names a
  new lead (after `approve-promote`, before its restart), and any peer refuse an answer to any Decision
  with the receipt `denied` and the reason "This machine is not the crew's lead any more. Answer on the
  new lead." Nothing is typed and nothing closes there, so a carried Decision is not answered twice.
  Posts there are refused as a peer's are.

### What the lead says

The running lead writes what it last saw of its deputy's copy into its runtime marker
(`deputyTricks`: the deputy, `current`, `behind` or `older`, and how many tricks it runs). `collie crew
status` on the lead prints one line from it, a warning for an older deputy. `collie crew
approve-promote <member>` says whether the tricks come along: they do only with the deputy's promote.
When the deputy holds the whole Hill copy, the fact carries `questions`, the count of open Decisions,
and both lines add "and N open questions on the Hill" (or name only the questions when the lead runs
no trick).

### Audit

On the deputy: `tricks.carried` at the adoption, with `by`, with the ids started, the ids that failed and the folders
kept. Never a file's bytes. `hill.carried` at the adoption, with the counts of Decisions stored open,
closed with their reason, and Collie cards the copy left out (`dropped`). Never a Decision's text.

### Known limits

- `seq` is a JavaScript number. A lead whose clock reads near `Number.MAX_SAFE_INTEGER` (far past any
  real time in milliseconds) would send a `seq` that cannot rise by one; the copy then stays at the
  last list it took. Nothing checks for it.
- The group digest of a proposal's cards is an unkeyed sha256 that anyone can compute: it proves the
  cards belong together, not who made them. `docs/security.md` lists the files it protects.
- A carried Decision keeps the old lead's `from.address` and `replyTo`.
- A takeover against a lead that is cut off but up is a split brain (§14), and both machines can run
  the same tricks at the same time.
- The armed `/standby` GET names the carried tricks and the count of open Decisions without a login.

### Compatibility

Additive inside protocol version 2 (§7.1). A lead before 1.29.0 sends nothing, and a deputy before
1.29.0 answers `404`, which the lead reads as "keeps no copy"; the Hill copy reads the same, on its
own. A deputy's absent report reads as "holds
nothing". `CREW_PROTOCOL_VERSION` stays `2`.
