# Security — read before you run it

**Collie provides remote shell access to your machine by design.** A single Collie API call sends
arbitrary keystrokes directly to a live terminal pane. Any device you paired can read every pane
(source code, secrets, environment variables, agent output) and execute commands as your user.
Since 1.18.0 every API request needs a paired device's token, reads included, so the door is
pairing itself: anyone who can reach the URL and holds a valid pairing code gets the same access.
Before 1.18.0, anyone who could reach the URL could read every pane.

There is no sandbox and no command allow-list, as filtering commands would defeat the purpose of
the tool. Treat every paired device as a root login, and a pairing code as a password. Revoke a
lost device at once with `collie devices revoke <label>`. Pairing lowers the risk but does not
remove it, so keep the URL on a private network such as a tailnet, never on the public internet.

## Pair a device — the write credential

Since 1.18.0 this is the credential for every request, reads included, not for writes alone.

```bash
# on the host — prints an 8-character code and a QR code, good for 10 minutes
collie pair
```

Pairing is always on, and reads need the pairing token as well as writes. Until a device is
paired, Collie answers every phone and browser with `403 device not paired`. Open Collie on the
phone first, in the home screen app, because that app keeps its own storage, separate from Safari.
Then run `collie pair` on the host. The steps are in
[Put Collie on your phone and pair it](five-minute-install.md#put-collie-on-your-phone-and-pair-it).

In Collie, go to **Settings** → **Devices and machines** → **Paired devices**, and enter the code with a label
for the device. On a desktop, you can instead scan or open the QR code printed by the command,
which opens that screen in a browser tab with the code already filled in. On a phone, type the
code in the home screen app, because the camera opens the QR code in a browser tab.

The phone stores the returned token. Collie keeps only the hash, and the token is displayed once.
You do not need to restart the process; the running daemon applies pairings and revocations on
the next request.

Pairing is always on. You can also add the proxy device header (`COLLIE_DEVICE_HEADER`) in front of
it; the two gates answer different questions:

| | asks | trusts | revoke by |
| --- | --- | --- | --- |
| `COLLIE_DEVICE_HEADER` | *is this device on the operator's list?* | your proxy, to inject a name it sanitised | editing `COLLIE_DEVICE_ALLOWLIST`, then restarting |
| **pairing** | *does this device hold a credential I issued?* | nothing on the network | `collie devices revoke <label>` — live |

Pairing requires no extra infrastructure. It fits a direct `tailscale serve` setup where no proxy
exists to inject headers.

Pairing gates every `/api` route, reads included. The only open routes are `/api/health`, which
a monitor or a load balancer asks, `/api/pair`, which a device needs before it holds a token,
`/api/pair/request` (including `GET`/`DELETE /api/pair/request/<id>`), which a device uses to
[pair with a phone](#pair-with-a-phone), and the `/.well-known/oauth-*` discovery endpoints.
`/api/health` answers the build, the crew mode and three counts of the last seven days (how often the
input box read as free, how often it could not be read, and how often a person sent by hand past a
screen Collie could not read). The counts name no pane, no text and no person.

The device header gates writes and six read families: the [Files view](changes.md#files), which can show
every file under a workspace's folder, the New page's
[Browse and Folder field completion](configure.md#favourite-and-recent-folders), which list folder names under home,
subagent transcripts (`/subagent/:agentId`), Claude slash commands (`/claude-commands`), report
context (`/api/report/context`), and phone pairing approvals (`/api/pair/approve/<id>`)
([ADR 0086](../.adr/0086-reads-need-the-pairing-token.md)). The [Changes view](changes.md#who-may-use-it)
asks the same right when it reads your home folder or above it.

```bash
collie devices list             # what holds a credential, and when each was last seen
collie devices revoke old-phone # effective immediately, no restart
```

A fresh install has no paired device, so Collie answers no phone until you run `collie pair`.
Revoking the final device does not open Collie again: every device then gets
`device not paired`. To recover, run `collie pair` on the host and pair the phone again.
`collie doctor` warns while no device is paired.

> **Note.** The crew link and the standby door keep their own credentials. A lead forwards a read
> to a member over pinned mutual TLS and the crew secret, so a member needs no paired device of its
> own ([crew](crew.md)).

Five failed code attempts invalidate the code, which requires running `collie pair` again. On top of
that, the bridge refuses more than ten pairing attempts per source address per minute with `429` and
`Retry-After: 60`. Behind a front door on the same machine, the source address is the last
`X-Forwarded-For` entry, the one the front door adds. From any other peer, that header is ignored. The
counters live in memory and reset when the bridge restarts.

### An agent does not pair a device

`collie pair` refuses in a pane where an agent works. A paired device can read and drive every
session, approve a trick and answer an ask. An agent that pairs one for itself skips every tap
Collie asks of you. So the command asks the running bridge whether its pane runs an agent, a check
like the one `collie trick on` makes, and refuses there. `collie pair --json` refuses too. Run it in a
shell pane or a terminal of your own. With no bridge running, or a bridge that does not know the
pane, it does not refuse. The check is a speed bump, not a wall
([What a program running as you can still do](#what-a-program-running-as-you-can-still-do)).

Two rules use this check. `collie trick on`, `collie trick auto <id> on`, `collie tricks on`,
`collie asks on`, `collie asks clear --spoken`, `collie asks state here|quiet|away` and every
`collie token` verb run in a multiplexer pane only when the running bridge says the pane is a shell.
They refuse when no bridge answers, too. `collie pair`, `collie door on`, and `collie console` refuse
only when the bridge says an agent works in the pane, and run when it cannot tell. A process with no
pane markers is never refused by either rule. `pair`, `door on`, and `console` keep the second rule
on purpose. The bridge can
tell only about panes of the multiplexer it watches. A pane of another multiplexer, or of another
tmux server or Herdr socket, always reads as "cannot tell", also while Collie runs. With the first
rule, a person who works in such a pane could not pair a phone from inside it, and starting Collie
would not help.

Each pairing writes one `pair` line to the audit log. The line names the device's label, the route
the claim came by, and the pane that made the code. The route is an address class: `loopback`,
`tailnet`, `lan` or `internet`, never the address. Behind a front door on the same machine, such as
`tailscale serve`, `forwardedFrom` gives the class of the address that door passed on. A local
program can write that header itself, so `route` is the fact and `forwardedFrom` is a claim. The
pane is `mintSession` and `mintPane`, or `not placed` when `collie pair` ran outside a pane or no
bridge placed it. `collie pair` writes that pane into the pending code's file, and any program
that runs as you can write that file too, so the pane is a hint, not proof. The label is the
device's only id: `collie devices revoke` takes it. A refused `collie pair` writes a `pair-refused`
line with the reason `agent-pane`. The log never holds the code or the token.

```json
{"ts":"2026-11-11T09:30:00.000Z","action":"pair","device":"pixel","detail":{"label":"pixel","route":"loopback","forwardedFrom":"tailnet","mintSession":"main","mintPane":"w1:p3"}}
```

### Pair with a phone

A browser that is not paired can also ask a paired phone to let it in, with no terminal. In the
browser, tap **Pair with your phone**. It shows a QR code, a 6-character code and a countdown of two
minutes. Scan the QR code with the paired phone. The phone opens **Pair a device** in Collie, which
shows the browser and system that ask (for example `Chrome on Linux`) and the network they ask from.
Then it shows three codes, under the line **Only if you started this on a screen in front of you.** Tap the one the other screen shows. The phone also names the new device;
the name follows the rules of `collie pair`, and a name in use gets a number.

There is no plain Yes. A link alone can come from anyone who can reach Collie, so the right code is
the proof that you see the other screen. A wrong tap ends the request for good, and so does **Not my
device**. On the right tap, Collie pairs the browser and hands it its token once. The browser stores
it as the code form does and reloads. The new device ends when the phone that let it in ends: a phone
paired with `--expires` passes on its own end date, and the phone says so before the tap. A phone with
no expiry gives a device with no expiry, as `collie pair` does without `--expires`.

The network line states only what the bridge can see. Behind a front door on the same machine, such
as `tailscale serve`, every request reaches the bridge from this computer, so the phone says **Asks
through a front door on this computer**. The address class the door passed on is shown as the door's
word, which Collie cannot check. A request from an internet address, or one the bridge cannot place,
adds a warning line.

The code proves that someone sees the other screen. It does not prove who that someone is. A
stranger who can reach Collie can start a request, send you the link and read you the code over a
call or a chat. The phone cannot tell that apart from your own laptop. Tap a code only for a request
you started yourself, on a screen in front of you. If you did not start it, tap **Not my device**.

The rules the bridge keeps:

- Only a paired device with full access can answer: its own token, and when `COLLIE_DEVICE_HEADER`
  is set, a name on the allowlist too. The CLI's [local read credential](#the-clis-own-reads), a
  browser that is not paired and a crew forward are refused.
- With no paired device, the request is refused, and the browser says to run `collie pair`.
- At most three requests are open at once, and one source address can ask six times in ten minutes.
  An IPv6 source counts by its /64, since one host commonly holds a whole /64. Every try counts,
  one with no paired device too. The bridge makes at most 30 requests in ten minutes from all sources
  together: five sources at their own cap. Past that, the answer is `429` with `Retry-After`.
- One source has one open request. A new one replaces the old, and **Cancel** ends it on the
  bridge.
- The browser polls and cancels with a secret that only it holds, sent in a header. A wrong secret
  reads the same as an unknown request.
- Requests live in memory. A bridge restart drops them, and the browser shows a new code. A token
  the browser did not collect in time is revoked. A restart between the tap and the collect leaves
  a listed device that nobody holds. Remove it in the device list.
- A crew member serves no browser door, so it answers `404`.

Each step writes one line to the audit log: `pair-request` with the route, `pair-approve` with the
approving device, the new label and both routes, and `pair-request-refused` with the reason
`wrong-code`, `refused`, `expired`, `cancelled`, `replaced` or `rate`. A run of `rate` refusals
writes one line: per burst for one source, per ten minutes for the global caps. The log never holds a code, a request id, the secret or
the token.

### The CLI's own reads

At each start the bridge writes a new random secret to `local-secret` in its state folder.
`collie doctor`, `collie status`, `collie sessions`, `collie trick list` and `collie crew update`
send it to read their own bridge on the same machine. The file is owner-only, so only your account
can read it, and a clean stop deletes it.

This local key reads no screen and no message. It reaches five reads: the snapshot, the tricks list,
the telemetry switch, the update check and the config. The snapshot gives it pane ids, agents,
states and space names, with no title, ask or held send. The tricks list gives each trick's state
and last error, with no output. Every other route refuses it with `403`, a member's pane too.

> **Note.** A script that read panes with `local-secret` now needs a paired device's token. Pair
> once with `collie pair`, then send that token as `COLLIE_TOKEN`.

The bridge never takes the key for a write or the Files view, and never from another machine.
It accepts the key from loopback only, and never on a request that carries a proxy's header such
as `X-Forwarded-For`. A crew member that binds `COLLIE_HOST` to its tailnet address has nothing on
loopback, so there the bridge also accepts it from this machine's own addresses. A plain TCP relay
on the same machine, such as `socat` or `ssh -L`, can still pass the key on. The file is what
keeps the key yours, so keep the state folder owner-only.

### Give a device an expiry

A paired device keeps its token until you revoke it. To limit that, pass a lifetime when you pair:

```bash
collie pair --expires 30d             # also 12h, 2w; at most 3650d
collie devices set-expiry pixel 90d   # a new lifetime, counted from now
collie devices clear-expiry pixel     # no expiry again
```

The lifetime counts from the moment the phone claims the code. Without `--expires`, a token never
expires, exactly as before, and no existing token changes. After the expiry, the bridge refuses the
token with `device expired` instead of `device not paired`. The phone then
[clears what the pairing left](#what-unpair-clears-on-the-phone) and shows **Pair again** in
Settings, so run `collie pair` for a new code. `collie devices list` and the Settings screen show
each device's expiry. An expired device stays in the list until you revoke it or give it a new
expiry with `set-expiry`. To pair it again, you can use the same name: the new pairing replaces
the expired entry and revokes its old token, and the audit log records the revoke. A name that a
device still uses, with a token that has not expired, is refused. A crew deputy's standby door
refuses an expired token too.

On a host running multiple instances, add `--instance collie-<name>` to commands (or prefix them with `COLLIE_INSTANCE=<name>`) and open that
specific instance URL on the phone
([Multiple Collie instances on one host](deployment.md#multiple-collie-instances-on-one-host)).

### What unpair clears on the phone

When a pairing ends, the phone deletes what Collie stored under it. This happens when you unpair the
phone from Settings, and when the bridge refuses its token with `device not paired` or `device expired`.

The phone deletes the token, every unsent draft, the saved pane text and herd, the push subscription,
the "No prompts" confirms, and Collie's caches except the app shell. Your settings stay: theme, language, pins and other
preferences hold no session text. Settings asks you to confirm before it revokes any device.

The phone's own wipe is the only one. The bridge sends no `Clear-Site-Data` header, because that
header would also clear your settings and the offline app, and on a shared host name it would
reach the other apps there too.

If the bridge cannot read its list of paired devices, for example a half-written file, it answers
`503 pairing unavailable` instead. The phone then keeps its token and everything it stored, and
tries again.

### What the phone keeps

The phone keeps a small, bounded copy of what it last saw, so a cold open can show it while the
bridge is out of reach. Every item below has a size bound and a lifetime.

| What | Where | How long | At unpair |
| --- | --- | --- | --- |
| Pairing token | localStorage | until unpair, revoke or expiry | deleted |
| Settings: theme, language, pins | localStorage | until you change them | kept |
| Unsent drafts | localStorage | 48 hours | deleted |
| A theme you are trying | sessionStorage | until Keep, Back or the tab closes | kept |
| Push endpoint | localStorage | until it changes | deleted |
| App shell | Cache Storage | until the next build | kept |
| Fonts and push titles | Cache Storage | until replaced | deleted |
| Whistle speech model and engine files (only if you chose to copy them) | Cache Storage | until you remove them | deleted |
| Math engine files this device used (only with an engine chosen) | Cache Storage | until the next build | deleted |
| Herd and pane text, as last seen | IndexedDB `collie-store` | 24 hours | deleted |
| Newest Chat turns of each pane | IndexedDB `collie-store` | 1 day, or the "Keep chat on this phone" setting | deleted |

The last two rows are the on-device store. It holds only text the bridge already
[masked](#what-leaves-the-machine-is-masked), at most 256 KiB per pane and 10 MiB in all, and it
drops the oldest entries first. The pane text and the Chat turns each get half of a pane's 256 KiB,
so one never pushes the other out. The Chat turns are kept whole, as Chat drew them, never as the
raw terminal screen. "Keep chat on this phone" set to Off keeps none and deletes the ones kept.
When a pane asks for a password, the phone drops that pane's entries. Nothing in the store can send a key or a reply. The deletions at unpair are the ones in
[What unpair clears on the phone](#what-unpair-clears-on-the-phone).

The phone's app switcher can also show a pane. When you leave Collie, the phone keeps a picture of
the screen for its list of recent apps, and that picture can show pane text. A web app cannot stop
this: Android took its picture before the page heard that it went to the background (tested on a
Pixel, 2026-10-08), and iOS gives no promise either. If that matters to you, lock the phone or close
Collie before you hand it to someone.

## Risk model

Key security boundaries and risks:

- **It runs with your user permissions.** Collie inherits your full access rights, including
  `~/.ssh`, `git push --force`, `rm -rf`, and `sudo`.
- **Authentication identifies devices, not humans.** Tailscale verifies the hardware endpoint rather
  than the user holding it. There are no passwords or user sessions; an unlocked or stolen phone
  provides an open shell. Pairing ties access to a credential on the device
  ([above](#pair-a-device--the-write-credential)), so revoke a lost phone at once. The built-in
  idle lock merely blanks an unattended screen and provides no actual security boundary
  ([ADR 0007](../.adr/0007-the-idle-lock-is-a-pause-not-a-gate.md)).
- **Every machine of a crew is trusted in full.** A [crew](crew.md) is for machines that are all
  yours. The lead drives the terminals of every member, so whoever controls the lead controls every
  machine of the crew. A member drives only its own terminals, but its agents can send WalkyTalky
  messages to agent sessions on your other machines, and an agent that acts on such a message acts
  with your rights there ([WalkyTalky](#walkytalky)). So treat a crew machine that was taken over as
  a crew that was taken over. Join only a machine that you would give a shell on the others. When you
  lose one, run `collie crew remove <member>` and then `collie crew rotate` on the lead, and change
  the keys that agents on the other machines can read.
- **All local system users can reach the port.** Standard terminal multiplexer sockets (`tmux`,
  `zellij`, `herdr`) use filesystem permissions to restrict access to other local users. Collie
  listens on a local TCP port, which exposes it to every local UID. Reads need the pairing token,
  so another local user who holds no token reads nothing but `/api/health`. The token is the
  boundary: a local user who can read your browser profile can read the token too
  ([ARCHITECTURE.md §6](../ARCHITECTURE.md#6-security-model)).
- **A held permission waits for a person's tap.** With `collie hooks install claude
  --hold-permissions`, Claude's permission hook asks the bridge through a socket file. Only your
  user can open it (mode 0600 in a 0700 folder). The hook checks the socket owner, the folder and
  the state dir above it before it connects. The bridge answers only for a process it places on a
  pane. It never answers alone. A tap must carry the hash of what the card showed. A screen card
  never answers a request whose dialog is not on the screen
  ([Permissions held for the phone](multiplexers.md#permissions-held-for-the-phone)).
- **The Files view reads files off your disk.** It shows any file under a workspace's folder, except
  a `.git` folder, Collie's own state and config folders, and files named like a Collie state
  secret. So it asks for an authorised device, like a write
  ([ADR 0150](../.adr/0150-files-and-changes-read-under-a-root-the-bridge-picks.md)).
- **The New page's Browse lists folder names under your home.** Names only, with the Files view's
  limits: no dot-folders unless typed, no `.git`, no Collie state or config folder, no link out of
  home, at most 200 rows. It needs an authorised device too
  ([Favourite and recent folders](configure.md#favourite-and-recent-folders)).
- **Every paired device can read files under the workspace's folder.** That includes `.env`
  files. Pair only the devices you trust with the shell itself.
- **Credential files under a workspace's folder are readable.** A workspace opened in `~/.claude`,
  `~/.codex`, `~/.config/gh` or `~/.ssh` shows what is there. So does the `.env` of a second instance
  whose config folder sits under the workspace. A hard link inside the folder to a file outside it is
  not caught either.
- **A paired device can add launchers.** With the default `[phone] adds = true` on the lead, a phone
  may add a row built from a recipe: an agent plus option chips whose flags the bridge picks from its own
  table. A line typed by hand needs `free_text = true`, which is off by default. A recipe can still
  skip permission prompts. Such a row carries a "No prompts" badge, and each device confirms it once.
  Revoking a device removes the rows it added. Set `adds = false` to turn off every phone-added row.
  The allowlist stays on the phone door: a phone names a row and never sends a line. A member
  accepts a row definition only from its lead, over the pinned crew link, and refuses one that a phone
  sends to it directly. The lead already holds the pairing, so this adds no power over what a paired
  phone can do in a shell
  ([Your own launchers](configure.md#launchers-added-from-a-phone),
  [ADR 0145](../.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
- **A paired device can run a one-off command.** With the default `[phone] run = true`, a phone may
  type a line it wrote into a fresh shell on a machine. This adds no power, because a paired phone can
  already open a shell and type into it. The line follows the free-line character rule, and the bridge
  refuses it with no paired device. Each command that started is kept, up to 12, in
  `commands-recent.json` in the state folder (mode 0600). A line that seems to carry a secret (an
  assignment such as `TOKEN=…`, a URL with a password, or a word such as `token` or `password`) runs
  but is not kept. The check is a guess, so a secret can still slip into the list; the audit log
  records only a line's first word and its length. Unpairing or revoking a device leaves the
  list as it is, because running a line again needs a paired device. Set `run = false` to remove the
  shortcut
  ([One-off commands](configure.md#one-off-commands-and-their-history),
  [ADR 0145](../.adr/0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md)).
- **Each machine keeps the shell lines you send through Collie.** Sent keeps a line you send to a
  shell pane, and each one-off command, in `sent.jsonl` in the state folder (mode 0600). A paired
  device can read it, as it can read the panes. Some secrets are still kept
  ([Sent: the shell lines you sent](#sent-the-shell-lines-you-sent)).
- **A phone whose reply box sits below its screen reports the screen heights.** The phone sends one
  record of whole numbers (the heights of the screen and of the box, whether the app is installed,
  whether the keyboard is open) and three words (what woke the check, what the height fix did, the
  kind of session). It sends no text, no session name, no pane id and no address, at most one record
  a minute and twenty in a page's life. The bridge keeps each record, with the time, its version and
  the device's name, in `diag-composer.jsonl` in the state folder (mode 0600), the newest 500 lines
  or 256 KB. Nothing leaves the machine, and a paired device can send it, as it can read the panes.
  Delete the file to forget the records.
- **A single instance exposes all Herdr sessions.** By default, one instance fronts every
  Herdr session discovered under Herdr's configuration root, including sandbox sessions
  ([Multi-session](configure.md#multi-session)).
- **Writes are recorded to `<state-dir>/audit.log`**, which is `~/.local/state/collie/audit.log`
  unless `COLLIE_STATE_DIR` moves it. The server logs all incoming keystrokes,
  replies, file uploads, and pane/tab lifecycle events. Note that an audit log provides visibility
  after the fact rather than access control. Characters sent in Type mode are never written to the
  log: `COLLIE_AUDIT_CONTENT=none` redacts each one, and the default preview records only a count of
  `•` marks. Named keys such as Enter and Ctrl+C stay readable
  ([ARCHITECTURE.md §6](../ARCHITECTURE.md#6-security-model)). A durable agent's answers, sends, stops,
  button taps, starts, reopens and renames are recorded too
  ([What is logged](durable-agents-security.md#what-is-logged)).
- **Response headers.** Every response carries `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer` and `Permissions-Policy: camera=(), geolocation=(),
  microphone=(self), payment=(), usb=()`. The microphone stays allowed for the hands-free speech
  setting. The Content-Security-Policy on the app shell includes `object-src 'none'`,
  `form-action 'self'` and `frame-ancestors 'none'`. `Strict-Transport-Security` is sent only when a
  request arrived over HTTPS, either on a TLS listener or with `X-Forwarded-Proto: https` from your
  proxy. It covers the host name that answered and not its subdomains, because Collie often shares
  a parent domain with other services. The bridge itself speaks plain HTTP behind
  `tailscale serve`, and a browser ignores the header there. Images served from `/api/blobs/` are
  session content, so they carry `Cache-Control: private, no-store` and no cache keeps them, not
  even the phone's own.
- **Default defensive controls.** Collie binds strictly to loopback interfaces, routes traffic
  solely through `tailscale serve` or an equivalent reverse proxy, and applies strict CSP rules,
  same-origin checks, and host-header validation. Pane output renders as React text nodes instead of
  `innerHTML`. Never use `tailscale funnel` or expose a raw port. To authorize specific hardware, use
  [pairing](#pair-a-device--the-write-credential) directly, or, if your proxy injects device IDs, the
  two `COLLIE_DEVICE_*` variables below.

| variable | what it does |
| --- | --- |
| `COLLIE_ALLOW_NON_LOOPBACK_BIND=1` | Opts out of the loopback-only bind; unset, the bridge refuses to bind to `0.0.0.0`. |
| `COLLIE_ALLOW_ANY_HOST=1` | Disables host-header validation, which is otherwise on by default and fails closed. |
| `COLLIE_TRUSTED_USER` | Rejects a request whose `Tailscale-User-Login` header is missing or does not match. |
| `COLLIE_TRUSTED_USER_OPTIONAL=1` | Permits a missing `Tailscale-User-Login` header (tagged nodes never send one). |
| `COLLIE_ACCESS_TEAM` + `COLLIE_ACCESS_AUD` | Cloudflare Tunnel only. Rejects every remote request unless its `Cf-Access-Jwt-Assertion` verifies for this Access app. Only a local process on loopback, `/api/health` and the crew links skip it, and pairing still applies. Other front doors, such as `tailscale serve`, are refused too ([Cloudflare Tunnel](deployment.md#cloudflare-tunnel)). |
| `COLLIE_DEVICE_HEADER` | Name of the header your proxy injects with a device id. |
| `COLLIE_DEVICE_ALLOWLIST` | Comma-separated device ids allowed to write; every other device stays read-only ([`docs/deployment.md`](deployment.md)). |
| `COLLIE_REDACT=off` | Turns off the secret mask on pane text, diffs and file text ([below](#what-leaves-the-machine-is-masked)). On by default. |
| `COLLIE_SENT=off` | Keeps no record of the shell lines you send ([below](#sent-the-shell-lines-you-sent)). On by default. |
| `COLLIE_PROJECT_FILES=0` | Reads no repository's `collie.toml` and serves no project picture ([A project's own picture](configure.md#a-projects-own-picture)). On by default. |

> 🚫 **Never use `tailscale funnel` with Collie.** Funnel routes traffic to the public internet,
> whereas `tailscale serve` restricts access to your private tailnet. There is no supported use case
> for running Collie over Funnel.

Restrict access further with Tailscale ACLs and `COLLIE_TRUSTED_USER`. Provided as-is, without
warranty.

## What a program running as you can still do

A person's tap guards pairing, a trick's switch and an ask's answer. A program that runs under
your own user account can still get a write credential, or skip the tap. The list below states
facts. It is not a list of fixes. The state folder is `~/.local/state/collie` unless
`COLLIE_STATE_DIR` moves it, and the config folder holds the instance's `.env`.

| File or door | What it gives a program that runs as you |
| --- | --- |
| `paired-devices.json` in the state folder | It holds hashes, not tokens, so a read gives nothing to spend. A program that adds its own entry, with the hash of a token it made up, has a paired device. The bridge reads the file on each request, so no restart is needed. |
| `pairing-pending.json` in the state folder | A program that writes the hash of a code it chose can claim that code at `POST /api/pair`. It never runs `collie pair`, so the agent check never runs, and the audit line names whatever pane the file names, or `not placed`. |
| A pairing code on screen | `collie pair` prints its code in a pane. A program that reads that pane through the multiplexer can claim the code before your phone does. The phone then hears that no code waits, and the audit log shows a pairing you did not make. |
| `POST /api/pair/request` on loopback | A program can ask for a pairing request, show its code in a pane and send the front door's header to choose the network line the phone shows. It still needs a person to tap the right code on a paired device. |
| `POST /api/pair` on loopback | It needs a live code. Its `Origin` rule stops a web page, not a local program: a local program writes its own `Origin` and `Host` headers, and a request with no `Origin` is taken from a loopback host name. |
| `client-tokens.json` in the state folder | It holds hashes of the client tokens, not the tokens. A program that adds its own entry, with the hash of a secret it made up, has a client token of any level; a program that sets `off` to `false` turns client tokens back on. The bridge reads the file on each request. A token a program finds in another client's config file works at that token's level ([Client tokens](tokens.md)). |
| `local-secret` in the state folder | The CLI's read credential, on the bridge of the same machine. It reads pane ids, agents, states and space names, the tricks list, each crew member's update verdict, and whether a durable session is loaded. It reads no screen and no message, never writes, and never opens the Files view. |
| `door/sock` in the state folder | The local door, on Linux, after `collie door on`. Its owner-only file mode and the kernel's user id check are its only credential: it asks for no token. It gives a paired device's reads and writes on its list: screens, the Chat view, sends, keys and answers to a dialog, a permission included. A process in a pane where an agent works is refused; one started outside that pane is not ([The local door](#the-local-door)). |
| `walky/sock` in the state folder | The WalkyTalky socket. Its owner-only file mode is its only credential: it asks for no token. It gives the body of every WalkyTalky message on this bridge, from every session: the newest fifty, or any one by its id. It also gives the list of panes a message can go to. |
| The profile of a paired browser | The browser keeps its token in local storage. A program that reads the profile files gets a full device token. A program that drives the browser, for example through a debugging port, taps as you. |
| `tricks/switches.json` in the state folder, and `tricks/.collie-approved/` in the config folder | A program that writes an approved copy and its hash into the switch file switches a trick on, with take changes without asking too. No tap is asked. |
| A trick folder in the config folder, its `rules.md` included | A program can write a trick folder, or edit the files of one that is on, an agent view's instructions included. An agent cannot propose instructions through `collie trick propose`, but that refusal is for an agent that follows the rules. A trick with instructions never takes a change without asking, so the edit waits as a new version, and the version card that shows the change is the only gate. |
| `.collie-origin.json` in a trick folder | It is outside the code hash. A program that edits it changes where Settings says the trick came from. |
| `.env` and `config.toml` in the config folder | A program can loosen a setting, such as `COLLIE_ALLOW_ANY_HOST=1` or `free_text = true` for the launchers a phone adds, then restart the user service. |
| `standby-devices.json` on a crew deputy | A program on the deputy can add the hash of its own token. While the standby door is armed, that token can confirm a takeover, and the takeover adds it to the deputy's own paired devices. |
| `asks/asks.json` in the state folder | A program can rewrite an open ask: its words, its options, or the code on a group of cards. The digest that ties a group's cards together is a plain hash, not a key, so it can write a matching digest too. A paired device's token can answer any open card, a trick proposal included. |
| `tricks/.collie-proposed/` in the config folder, and `tricks/proposals.json` in the state folder | A program can swap a stored proposal's files. The tap installs only bytes whose hash is the card's, so a swap alone installs nothing. A program that also rewrites the card in `asks/asks.json` shows you other code, and your yes installs it. |
| `collie asks state quiet\|away` and `collie asks clear --spoken` from a pane | The check that refuses them in an agent's pane reads the pane's own markers (`person_only`). It is a speed bump, not a guard: an agent that runs them without its markers sets the crew state to quiet or away, so every agent reads the line "Crew state: away." on the result of its ask, and `--spoken` clears the cards you answered in the session. Asks then shows "Set from a terminal at" and the time. |
| `trick-views/views/*.json` in the state folder | One file per trick and session: the person's switch for an agent view, the screen the agent drew and the lines a tap typed. A program can switch a view on without a tap, or write a screen, whose buttons then send their words as the person's message to that agent. |
| `asks/state.json` in the state folder | A program can write the crew state, with any name as the setter. Every crew member and its agents read the state, the setter's name (`by`) and how many sessions the last tell reached (`told`) with `collie asks state --json`. |
| `crew-trust.json` in the state folder | It holds this machine's crew key and the crew secret. A program that reads it can speak to the crew as this machine. |
| The multiplexer's socket | A program can type into any pane without Collie at all, a yes on an agent's permission prompt included. |
| `audit.log` in the state folder | A program can change or delete lines. The log tells the truth only while nobody has changed it. |
| Collie's own files: the binary, the checkout and the user service unit | A program that changes them changes what runs as Collie. |

Collie's taps protect against a remote party and against an agent that follows the rules. They do
not sandbox a program that runs as you.

## The local door

The local door is a Unix socket, `door/sock` in the state folder, for programs that run as you: a
terminal client, for example. It is on Linux only, and off until you run `collie door on` in a shell
pane or a terminal; `collie door off` closes it, with no restart. `collie door on` is refused in a pane
where an agent works. `COLLIE_DOOR=off` in the instance's `.env` locks it shut. [The local
door](local-door.md) is the page for a client author. What it stops, and what it does not:

- **Another user on the machine** cannot connect. The socket is `0600` in a `0700` folder, and Collie
  closes a connection whose user id, read from the kernel, is not its own. root can.
- **An agent in its own pane** is refused, on every request, reads too, with a `door-refused` line in
  the audit log. Collie walks up from the caller through its parent processes. It refuses the caller
  when one sign puts it in a pane where an agent works: the pane markers in the environment of a process
  of the chain, a process of the chain that the agent's Collie hooks named, a process of the chain in
  the pane's foreground (Herdr and the Herdr core), or the markers that the caller sends itself. The
  caller's own markers can only refuse. A child that cleans its environment is still placed.
- **Under the systemd service, Collie sees less.** The service runs Collie with a private `/tmp`. That
  gives Collie its own user namespace (a separate view of user ids), and there Collie cannot read the
  environment or the program file of your other processes. It still reads their parent and their name.
  What the check catches for a program that an agent started in its pane:

  | Multiplexer and agent | Collie started by hand | Collie as the systemd service |
  |---|---|---|
  | Herdr or the Herdr core, agent with Collie's hooks | Yes | Yes |
  | Herdr or the Herdr core, agent with no hooks | Yes | Yes, while Herdr answers the foreground read |
  | tmux, zellij, tern, rex, agent with Collie's hooks | Yes | Yes |
  | tmux, zellij, tern, rex, agent with no hooks | Yes | **No**, unless the program sends its markers |
  | tuios, or a durable agent | No | No |

  On Herdr with no hooks, Collie reuses a foreground reading for up to 30 seconds for a read, so a read
  from the pane of an agent that started in those 30 seconds can pass. A write needs a reading at most 3
  seconds old.
  Collie's hooks are `collie hooks install claude` or `collie hooks install codex`. On tmux, zellij,
  tern and rex under the service, an agent with no Collie hooks is not caught: put the hooks in, or
  start Collie by hand if that matters to you.
- **A process that an agent starts outside its pane is not refused.** A process that detached with a
  clean environment, a `systemd-run --user` unit, a cron job, or keys that an agent types into a shell
  pane through the multiplexer: none of them runs below the agent's pane. The audit line names its
  process id and the name it gave. The check stops an accident, not an attacker. Your user account is
  the boundary.
- **The check knows the panes of this instance only.** An agent in a pane of another Collie instance on
  the same machine, such as an instance on another multiplexer, looks like a terminal outside the
  multiplexer and may read. On tuios, whose processes carry no pane markers, the check places nobody.
- **Writes are local.** A write through the door reaches this instance's own panes only; one that names a
  crew member is refused. A member would see only the lead's call and could not name your program.
- **A parent of your own user whose process status Collie cannot read** makes Collie unsure who started
  the caller: reads pass, writes are refused. Your user's service manager, which runs above Collie too,
  does not count. A parent of another user, such as the system's `sshd`, ends the check, so a program you
  start over ssh works.
- **A connection belongs to the process that opened it.** A process that inherits it from its parent is
  seen as that parent.
- **A container or sandbox that mounts the state folder** can reach the socket. A container whose
  process ids Collie cannot see is refused; one that shares the machine's process ids looks like a
  terminal outside the multiplexer and is allowed. A sandbox meant to keep an agent away from Collie
  must not mount the state folder.
- **A permission can be answered by a program.** Collie cannot tell a person from a program at the
  socket, and an agent that goes around the pane check can answer its own permission. The tap that a
  permission needs holds only as far as you trust every program that runs as you. The audit line says
  `"via": "door"` and names the caller's program file (`exe`). Under the systemd service Collie cannot
  read that file; the line then names `argv0`, the name the program gives itself. `expected_prompt` guards against a screen that
  changed, not against a program: a program can read the screen first.
- **A process that takes the socket before Collie starts** makes Collie refuse to open the door, with a
  log line. A client cannot tell that process from Collie; the door's health read gives the bridge's
  process id, which a client can compare with the service's main process.
- **The door gives no more power than you have.** A program that runs as you can already type into any
  pane through the multiplexer's socket. The door adds a request id, a receipt and an audit line to
  what it does.

## Durable agents

A durable agent you attach is code you run or deploy, and Collie treats its text as untrusted. A private socket
keeps other users out but not a process of your own user, and a token is the only gate over https.
The trust rules per transport, what Collie does to a durable agent's text and what the audit log keeps are in
[Security of a durable agent](durable-agents-security.md).

## The speech engine (Whistle)

Whistle runs third-party code: a WebAssembly engine from Cactus Compute. It runs on the phone, or on
the host as the bridge's user. Collie bounds what that code can reach. It cannot remove the reach
entirely.

- **Vendored and pinned.** The engine is two files, `needle.js` and `needle.wasm`, kept byte for byte
  as upstream published them, with upstream's licence and a provenance note
  (`web/public/stt/needle-3-93e88ede/`). A test pins the sha256 of both files and the list of the
  sixteen functions the wasm may ask its host for. A new import is a reason to stop. Only a person
  updates the pin, and reads the diff first. The model has its own pinned hash, and Collie keeps a
  downloaded copy only when it matches.
- **On the phone, a worker with its own policy.** The wasm runs in a dedicated worker. The bridge
  serves every script under `stt/` with this policy, and no other page gets it:

  ```
  Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'
  ```

  The worker has no network, no DOM and no way to load code from elsewhere. It cannot read the
  pairing token, which sits in `localStorage`, and workers have no `localStorage`. Before it does
  anything else, it compiles a tiny wasm module. A browser that does not give the worker its own
  policy refuses that, and *This phone* shows as unavailable there.
- **The page's policy does not change.** The document policy never gains `'wasm-unsafe-eval'`, and
  it keeps `connect-src 'self'`.
- **What the worker can still reach.** It can read and write this origin's IndexedDB and Cache
  Storage, which no policy directive closes. `collie-store` holds recent pane and Chat text
  ([What the phone keeps](#what-the-phone-keeps)). That text was already masked, but it is readable.
  This reach is accepted, and named in the ADR. If it starts to matter, the next step is a sandboxed
  frame around the worker.
- **On the host, a child of Collie's own binary.** One short-lived child per dictation runs
  `_whistle-transcribe` with a fixed argument list that Collie wrote. It checks the engine, the wasm
  and the model against their pins before it compiles anything. Its deadline scales from 60 to 180
  seconds with the recording length, killed with SIGKILL, with a 256 KiB output cap and at most two
  at once. It gets none of the bridge's `COLLIE_*`
  variables. The bridge sets only two, the state folder and the install folder, to paths it resolved
  itself. Nothing from the request reaches the argument list but the recording.
- **An opt-in outbound call, by a person's tap.** The model download runs only on request: one file,
  from one pinned Hugging Face address, written only after its hash matched.
  A phone never calls Hugging Face. It copies the model from the host, with the pairing token. The
  routes need a write device, run on the lead only, allow one download at a time and are audited.
- **Setup from Settings is an exception to "setup is a CLI act".** Providers that store a credential
  or name a command stay in the terminal. Whistle does none of these. A stolen write token can
  already type into terminals and start an update, so the setup tap gives it nothing new.
- **Settings switches between Whistle and Off, and nothing else.** A switch from Settings writes the
  paired device's name, as given at pairing, and the time into `stt.json`, so **Host speech** can say
  who changed it last. No token and no address is written. A run of `collie stt setup` drops that line.
- **Paired devices can read what the host's speech settings name, by name only.** That is the
  command's name, a model file's name and a speech service's host name, never a path, an argument,
  a key or a URL path.

Why it is built this way: [ADR 0096](../.adr/0096-speech-can-stay-on-the-phone.md). The setup steps
are in [Voice input and Web Push](voice-and-push.md#whistle-speech-to-text-on-your-phone-or-your-host).

## WalkyTalky

WalkyTalky carries messages between agent sessions, so this section says what a message proves and
what it does not. The commands are in [WalkyTalky](walky-talky.md).

```sh
# in .env, then run `collie restart`
COLLIE_WALKY=off
```

That line makes this machine refuse every message for its panes. The CLI on the machine can still send.

- **A crew key signs a message across machines.** A member signs a message with its crew key. The
  lead checks the signature against the key it pinned for that member, then adds its own signature
  for the machine that receives it. A solo install has no crew key. It signs nothing and sends nothing
  off the machine.
- **The receiver checks the sender, through the lead's word.** A member pins only its lead. So the
  lead sends the sender's certificate with the message, and signs a short statement that this
  certificate belongs to that member of the crew. The receiving machine checks that statement, then
  checks the sender's signature against the certificate. If any check fails, it refuses the message.
  It still trusts the lead about who is in the crew.
- **Only the lead can write an outcome back.** The lead sends a member the outcomes of that member's
  own messages. The member takes them only from its pinned lead, and only for a message it sent and
  still logs. Outcomes and the record of what the lead got stay in memory, and go after 10 minutes.
- **The phone's card needs the log.** The phone draws a message card only when the bridge's own log
  holds that message id. A header that an agent only prints on the screen stays plain text, with the
  mark "no log record on this machine".
- **A pane token is no secret.** The token in an address, such as `#k3f9`, keeps a message from
  reaching a new session that took a closed pane's id. `collie walky who` prints it to every agent,
  and `<stateDir>/walky/instances.json` is readable by your user. It proves nothing about who sends.
- **Every machine a message crosses keeps it.** The sender's machine, the lead and the receiving
  machine each log the message in `<stateDir>/walky/`. The log keeps 7 days and at most 2,000 lines.
  Never put a secret in a message.
- **An agent's message is a peer's words.** The pane gets one line with the sender's header and no
  body. The agent reads the body as the output of `collie walky inbox <id>`, which a harness treats
  as data and not as your instruction. The installed skill tells the agent to weigh it and never to
  run a destructive command because a peer asked.

> **Note.** An agent runs as your user, so it can read the crew key and open the local socket. It
> could sign a message or claim a pane that is not its own. The signature protects a message on its
> way between machines and tells the receiver which machine sent it. It does not protect you from a
> program on the same machine that lies about itself.

## What leaves the machine is masked

Collie masks known secret shapes in pane text and file content before it reaches a phone.

```bash
# in your .env, only to turn the mask off; it is on by default
COLLIE_REDACT=off
```

The mask runs on the bridge, on five paths: the terminal mirror, the Chat and History views, every
push notification, the diffs in the Changes view, and the file text in the Files view. What it hides
becomes `•` marks of the same width, so columns and line counts hold. A vendor prefix stays
readable, so `sk-o••••` still tells you what was hidden.

It matches high-confidence shapes only:

| shape | example of what is masked |
| --- | --- |
| prefixed API keys | `sk-…`, `sk-ant-…`, `sk-or-v1-…`, `ghp_…`, `github_pat_…`, `xoxb-…`, `AKIA…`, `AIza…`, `glpat-…`, `npm_…` |
| JWTs | three base64url parts, the first starting `eyJ` |
| PEM private keys | every line between `BEGIN … PRIVATE KEY` and its `END` line |
| bearer tokens | the token after `Bearer `, 20 characters or more |
| named values | the value after `password=`, `secret:`, `token=`, `api_key:` and similar, 8 characters or more |

> **Caution.** This is a mitigation, not a guarantee. A plain password on its own, a bare hex or
> base64 value, and a key with a prefix not in the list are missed on purpose. A pattern for them
> would mask ordinary text and code on every screen.

Some ordinary text is masked too, for example a line of prose or YAML that reads `token: something`.
What you type and send is never masked, and the audit trail keeps its own rules
(`COLLIE_AUDIT_CONTENT`).

The switch lives on the bridge only, as `COLLIE_REDACT`. Settings → Devices and machines → Connection shows it read-only, as
"Secret masking". The phone has no switch on purpose: a switch on the phone would let any paired
phone, or a stolen one, turn the mask off. To read a masked value, read it on the machine. The first
time a pane shows masked text, a short line on the phone says so, once per device. If you paste
masked text into a reply, a caution under the box says the pane gets the dots, not the secret.

In a crew, each member masks its own text, and the lead masks it again before your phone gets it.
The lead masks a member's mirror, Chat, History, diffs, file text and pane titles with the same mask
it uses for its own, so a member that still runs 1.17.x cannot send a key to your phone in clear.
Masked text stays as it is when it is masked again. Text reaches the phone unmasked only when
`COLLIE_REDACT=off` is set on both the lead and the member. One edge: a member on 1.17.x masks
nothing itself, so when a secret sits in the lines a reply is checked against, the phone may refuse
that reply with "The screen changed before that could be sent". The reply then waits until the
member runs 1.18.0.

If the lead cannot read a member's answer to mask it, it does not pass the answer on. The phone then
shows that read as failed, as it does for a member it cannot reach.

A push notification names a pane by its session name, in this order: the pane's label in Collie, a
name you set in the harness (Claude Code's `/rename`, pi's `/name`), a one-pane tab's name, or the
title the agent gave its session in its own log. A name a person set always comes before one the agent
wrote. A pane with none of these is called by its harness,
for example `claude`. A push never uses the terminal title, which any program in the pane can set
with an escape sequence.

The agent's own title is text the agent wrote, so it can hold a path, a command or a secret. Collie
strips control and direction characters from it and cuts it to 80 characters. With `COLLIE_REDACT`
on, Collie masks it in the app and in the push, as it masks the terminal title. With the mask off, a
push can show that title on your lock screen and send it through the browser's push service.

A push for a pane that waits on you also carries the agent's words for the call it stopped on, read
from its session log: the command it wants to run and its description, or the question it asked and
its options. This is on by default. Collie turns line breaks into spaces, strips control and direction
characters, and masks secrets before it cuts the words to one line of 60 characters and one of 120:
the value after a key, token, secret, password or auth flag or variable, an `Authorization` or
`Cookie` header, the user and password of a URL, and a long random string. This mask runs also with
`COLLIE_REDACT` off; with it on, the push is masked again as every push is. The words change only the
title and the body; the picture, the tap and the slot of the push stay the same. They are never
written to a log line, the event bus, a receipt, the audit log or a trouble report. A path or a command
line still reaches your lock screen and the browser's push service. Switch off **Show what the agent
needs** in Settings → Notifications to keep them off, or set `COLLIE_PUSH_WORDS=off` (`push_words =
false`) for the whole machine; off in the config wins over the switch. A crew member's panes always
get the plain push.

Collie keeps the last names of up to 512 sessions in `session-titles.json` in its state folder, with
owner-only access, so a name stays after a restart. With `COLLIE_REDACT` on, it keeps only the name you
set there, never the agent's title.

The prompt cache watch list names a pane the same way, after its workspace. Collie stores that label
in `cache-watch.json` in its state folder and shows it in the watch list. With `COLLIE_REDACT` on,
Collie masks the label before it stores it and again when it lists it, so a label stored with the mask
off is masked in the list too.

## What a program in a pane signals

A program in a pane can ring the bell, ask for a notification, report progress, listen on a port and
copy text, and on [Rex](rex.md#what-a-program-tells-its-terminal) Collie shows each one. Any program can
send these, so Collie treats their text as program text:

- **Notifications** are off until you turn on **Program notifications** in Settings, Notifications. A push
  reads `Program in` and then the name you gave the session, never the title the program set. The mark
  comes first, so a phone that cuts a long title keeps it. The program cannot remove it, so its push never
  looks like one of Collie's own, for example a permission request. A session with an agent that Collie
  tracks sends none: Collie's own push already covers that agent. Its words go only in the text below the title. They lose control and direction codes
  and every secret shape before they are cut to one line, and the push is masked again as every push is. A
  session sends at most three at once, and then one a minute. All sessions together send at most five at
  once, and then one a minute. Only the lead's
  own sessions can send one; a crew member's cannot.
- **Ports** reach the phone as a port number and, when your tailnet reaches the port, a link that Collie
  builds from this machine's tailnet name. Ports bound only to loopback are not listed. Collie uses a name
  for a link only once it proved that the name resolves to addresses this machine holds, so a name that
  points to a proxy on another machine never opens another host's port. Until a name passes, ports show
  with no link. The address, the process and its user stay on the machine. In a crew the lead keeps only
  a member's port number and whether the member linked it. The lead builds the link itself from the host
  name it dials for that member, only when the member's own link names that host or the lead dials its
  short form, and gives no link when it dials an IP address. A link does not open a firewall: a firewall
  on the machine can still block the port.
- **Copies** stay in the bridge's memory for ten minutes, up to 256 KiB, and never reach a disk or a log.
  The session row says only that a copy exists, with its size. Only a paired device that may write to
  the session can fetch the text, and only by the copy's random id; a read-only device and every client
  token are refused. The session list carries the copy mark only to a request that is positively a paired
  device; every other caller, a program through the [local door](#the-local-door) included, gets the list
  without it. The text is cleaned as the screen is, and masked when `COLLIE_REDACT` is on. The
  audit line names the copy's id and size, never its text. In a crew the lead masks a member's copy
  again. A member sends the copy mark and its port links only to a lead that says it reads them, so a lead
  of an older version cannot pass them on to its devices.

No program text of a notification or a copy goes to a console line, an event, a receipt, the audit trail,
an install ping or a snapshot.

## Sent: the shell lines you sent

Each machine keeps a record of the shell lines you send through Collie, so you can find and send one again.

```bash
# in your .env, to keep no record on this machine
COLLIE_SENT=off
```

| question | answer |
| --- | --- |
| What is kept | A line you send to a shell pane, and each one-off command from the New page. For each line: the text, its folder, the time, and which of the two it was. |
| What is never kept | Prompts to an agent, text for a program, keys from the Keys board, and Type mode. |
| Where | `sent.jsonl` in the state folder, `~/.local/state/collie/` unless `COLLIE_STATE_DIR` moves it. The file is mode 0600, in a folder at 0700. |
| How long | At most 5000 lines on each machine, and none older than 365 days. |
| Who can read it | A paired device, as it can read the panes the lines went to. |
| In a crew | Each machine keeps its own file. The lead asks its members when your phone asks, and keeps no copy. |

Collie sends every line you tap, and then decides whether to keep it. It keeps nothing about a line
that:

- starts with a space or a tab,
- sets a variable, such as `TOKEN=abc deploy` or `export AWS_SECRET_ACCESS_KEY=…`,
- holds a URL with a password, such as `https://user:pass@host`,
- holds a word such as `password`, `secret`, `token`, `bearer` or `authorization`,
- holds a shape the secret mask knows, such as a `ghp_…` or `sk-…` key,
- is longer than 4096 characters.

Such a line leaves no row, no count and no log line with its text.

To keep one line out, start it with a space. The shell runs it as usual, and Collie keeps nothing.

> **Caution.** The check is a guess. It keeps a password you pass as a plain argument, such as
> `mysql -pPASS`, and any secret with a shape it does not know. Start such a line with a space.

To forget one line, use Forget on its row in the Sent sheet. To forget a whole machine, use Clear
Sent. Both work while `COLLIE_SENT=off` is set. The audit log records each forget with a count, never
the line. Every line goes through the secret mask before it leaves the machine.

Why it is built this way: [ADR 0107](../.adr/0107-sent-keeps-shell-lines-per-machine.md).

## Pinned messages

A pin is a copy of the message text. The machine that owns the pane keeps it in `<stateDir>/pins/`,
one file for each session, mode 0600 in a folder at 0700. The file holds the whole text, tool results
included, and every paired device can read it. `COLLIE_REDACT` masks the text that leaves the machine,
not the file: the file keeps the copy as it was. Unpin a message to delete its copy.

A rollback to an older build leaves `pins/` and `math/` in the state folder. An older build does not
read them, so they do no harm, and you can delete both folders by hand.

## Secret files on Windows

On Windows (experimental), Collie keeps its secret files private to your account, SYSTEM and
Administrators. "Your account" is the Windows account that runs Collie.

NTFS has no `0600` mode, so Collie uses the access control list (ACL) of its state folder and its
config folder. Each file that Collie writes there gets the same list. The default folders in your
user profile are already closed to other standard users. The check matters most when you move a
folder with `COLLIE_STATE_DIR` or another setting.

At start, the bridge checks both folders and their secret files. If other accounts can read one,
the bridge repairs it, but only in Collie's own folders. It saves the old list first, in
`acl-backups` in the state folder, and prints the `icacls /restore` command that puts it back.
Run that command in a terminal run as administrator. A
folder that also holds other files is checked, not changed: Collie prints the `icacls` command
for you to run. Other commands, such as `collie version`, only check and warn.

`collie doctor` shows the result as `secrets-private`. A folder that other accounts can read is an
error, with the fix. A folder that Collie cannot check is a warning: `cannot confirm`.

| Case | What happens |
| --- | --- |
| You copy, restore or sync the folder (zip, `robocopy` without `/SEC`, OneDrive, File History, a USB drive) | The copy can lose the list. Collie checks again at the next start. |
| Antivirus or Controlled folder access blocks the change | Collie says that it could not make the folder private, and gives the fix. |
| The folder is on FAT, exFAT or a network share | There is no list that Collie can use. Collie says `cannot confirm`. Move the state folder to an NTFS drive on this PC. |
| `COLLIE_NO_ACL_REPAIR=1` | Collie changes no list. It still checks and warns, and `doctor` still reports. |

> **Note.** This is not protection from an administrator. Administrators can still read the files.
> It also does not cover other programs that run as your account, hard links inside the folder,
> agent backups in `~/.claude`, or a state folder inside OneDrive or Documents.

## Collie reads no login

Collie never opens, reads, copies, moves or writes the login file or the token of an agent, and never
calls a vendor's account endpoint with one. This covers `~/.claude/.credentials.json`, the macOS
Keychain, `~/.codex/auth.json` and every other agent's login store. Using a Claude login from a
third-party program is against Anthropic's terms, and Collie holds every vendor to the same rule
([ADR 0191](../.adr/0191-collie-reads-no-login-token-account-windows-come-from-what-the-agent-states.md)).

The usage limits beside the model come only from what the agent states on your machine: Claude Code's
wrapped statusLine and Codex's own session files ([Usage windows](configure.md#usage-windows)). Up to
1.31.0 Collie read the Claude login to ask Anthropic for them; that code is gone. A profile is signed in
inside the agent's own screen, and Collie only asks the agent who is signed in
([Profiles](configure.md#profiles)).

The rule holds with no exception. Speech uses no other vendor's login either: the `codex` speech
provider, which asked the `codex` program for a token and sent your recordings to ChatGPT with it, is
removed. A setting that still names it leaves speech off
([ADR 0192](../.adr/0192-speech-uses-no-other-vendors-login.md),
[The codex provider is removed](voice-and-push.md#the-codex-provider-is-removed)).

## What leaves your machine

From 1.27.0 each Collie bridge sends one small anonymous ping a day to our own analytics. It carries
the Collie version, release line, operating system, CPU architecture, how Collie was installed, the
UTC day, and whether the bridge runs alone or in a crew, under a random ID made on your machine. No IP address is stored with the ping.
No host name, no folder and nothing you type or read is sent. We need these numbers to
spot regressions and slow degradations after a release, and to steer what gets built next. Up to
1.26.x Collie sent nothing ([ADR 0129](../.adr/0129-an-anonymous-install-count-on-by-default.md)).

When Collie shows one of its two trouble cards, the next ping also carries how often:
which card, the name and version of the agent program, the multiplexer it ran on, whether the optional
data link was on for that pane, a count and, from 1.27.4, a screen field on a dialog card. The screen field is a short hash of the dialog's key-hint
row only, never a row with your text, never the screen or what you typed. It is absent unless that
row is a short list of key hints, such as `enter select · esc back`.

A dialog card also carries an outline field, and a send card a stage field. The outline field is a short
hash of the dialog's structure, never of its text. Collie turns each of the card's last twelve rows into
one fixed word for its kind: rule, option, checkbox, cursor, key hints or text. It also keeps interface
words from one short fixed list of key names and dialog words, such as `esc`, `enter`, `yes`, `no`,
`allow` and `cancel`, in two places only: a word that stands alone on a key-hint row (a row that is at
least half keys and such words, such as `Esc to cancel · Tab to amend`), and an option label made of
such words and nothing else, such as `Yes` or `No, exit`. A label such as `Yes, delete the old backups`
keeps no word at all, and a word inside a path or a name, such as `exit` in `exit-codes.md`, never
counts. Everything else is dropped before the hash: every other word, every number, path and sign. So
the outline can never hold, or be a hash of, anything you or an agent wrote. The outline is not a
secret: anyone can hash a known structure and get the same value. It is small on purpose, and it tells
a yes or no permission from a pick list or a trust prompt. The stage field is one code from a fixed list in Collie: the reason the last failed send gave,
such as `submit_failed` (the text went in and Enter did not follow). It is absent when that send gave
no reason on the list. It is never text.

The ping also says which agents ran on which multiplexers since the last ping, about a day, one row per
pair, for example `claude` on `tmux`. Each row has one more fact: whether the optional data link was on
for at least one session of that pair (`collie harness link`). A row of the trouble count above carries
the same fact for its own pane. The names come from fixed lists in Collie, and any other name reads
`other`. It is never how many sessions ran, and never a name, folder, title, prompt or model. The bridge
keeps only the pairs it has seen, in its state file, and the list goes with the install ID when the count
is off. A crew member reports its own agents and pings for itself.

Turning it off is one switch: Settings, Privacy and data, **Telemetry**. `COLLIE_TELEMETRY=0`,
`telemetry = false` in `config.toml` or `DO_NOT_TRACK=1` do the same, and so does blocking the one
host it goes to, `ping.colliepwa.dev`, in your firewall. The first ping waits a day after the first
start of a build that has it. The exact message is written down in the contract in the repository,
[`telemetry/README.md`](https://github.com/AltanS/collie/blob/main/telemetry/README.md).

### What did not change

Besides the daily ping, the one unprompted outbound call is the update check: an HTTPS `GET` to
GitHub's public tags API and release manifest (`collie-release.json`, `bridge/update.ts`) that
compares your version to the newest tag. It sends no data about you or your machine, only the static
user-agent `collie-update-check` (unauthenticated unless you configure `COLLIE_GITHUB_TOKEN`,
`GH_TOKEN`, or `GITHUB_TOKEN`).

A trick's details page adds one more read, made by the bridge and never by the phone. When a trick came
from a repository on `github.com`, the page shows its stars and the date of its last commit. The bridge
asks GitHub's public API once per repository with an anonymous HTTPS `GET`, with the user-agent
`collie-trick-facts` and nothing about you:

```text
https://api.github.com/repos/<owner>/<repo>
```

It reads only when a paired phone lists your tricks, never on a timer. It keeps a good answer for 6 hours
and a failed one for an hour, in the `tricks` folder of its state folder, and makes at most 20 such reads an
hour. It follows no redirect, gives up after 5 seconds or 64 KB, and keeps only the two numbers it shows.

The Whistle model download is another outbound call. It happens only when a person taps **Download
to host** or runs `collie stt whistle`, and it sends no data about you ([The speech engine
(Whistle)](#the-speech-engine-whistle)).

The math engines download is another outbound call, and it also happens only on a tap: **Download
the math engines**, or picking an engine in **Settings → Look and feel → Math** while the host has
none. The bridge makes two anonymous HTTPS `GET`s to GitHub, with the user-agent `Collie/<version>`
and nothing about you:

```text
https://github.com/<repo>/releases/download/v<version>/collie-<version>.manifest.json
https://github.com/<repo>/releases/download/v<version>/collie-math-<version>.tar.gz
```

`<version>` is the version the bridge runs. `<repo>` is `AltanS/collie`, or `COLLIE_UPDATE_REPO` when you set it. The
bridge takes the pack's size and sha256 from that release's manifest, refuses a file over 64 MiB or
with another hash, and unpacks it itself, with no child process. It keeps the engines in the `math`
folder of its state folder until you remove them on the same card. The routes need a write device,
run on the lead only, allow one download at a time and are audited. A development build never
makes the call ([ADR 0132](../.adr/0132-the-math-engines-are-a-pack-the-host-downloads.md)).

The community theme list is another outbound call, and it also happens only on a tap: **Refresh** in
the **Browse community themes** sheet of the **Theme** card. The bridge makes one anonymous HTTPS
`GET`, with the user-agent `Collie/<version>` and nothing about you:

```text
https://colliepwa.dev/themes/registry.json
```

The address is fixed in the bridge. The one exception is `COLLIE_THEME_REGISTRY_URL`, for a test
against a staged copy of the site ([Configure](configure.md#the-community-theme-list)). The bridge
follows a redirect only on the address's own site, refuses a file that is not typed as JSON, over 1 MB or with more than 500 themes,
and keeps a theme only when Collie's own theme parser accepts it. It keeps the list in the `themes` folder of its state folder.
The phone checks every theme again before it draws one, and the page itself never calls colliepwa.dev.
The refresh needs a write device, runs on the lead only, allows one fetch at a time and is audited.
A refresh within a minute of a good fetch answers that copy and fetches nothing. A copy older than a
week is not listed, so the next tap fetches again.

WalkyTalky adds no outbound call. A message to another machine rides the crew link and goes
nowhere else ([WalkyTalky](#walkytalky)).

Report a problem adds no outbound call. After failed sends the phone can open GitHub's new-issue
form, filled in, as a link in your own browser. You read the whole text first and submit it yourself
under your own account. Collie holds no GitHub token and the phone never calls GitHub
([ADR 0123](../.adr/0123-report-a-problem-three-failed-sends-offer-a-prefilled-issue.md)).

If you set `COLLIE_ACCESS_TEAM`, Collie also fetches that Cloudflare Access team's public keys, at
start and once an hour. That call is yours to turn on, and it sends nothing about you either.

If you attach a durable agent by URL, Collie calls that URL on every poll with the durable agent's bearer token in
the `Authorization` header. That call is yours to turn on too, and nothing is sent until you attach
one ([Security of a durable agent](durable-agents-security.md#the-token-transport)).

---

[← back to the README](../README.md)
