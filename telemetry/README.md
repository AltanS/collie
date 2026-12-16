# The install-count receiver

This folder holds the contract of the daily ping a Collie bridge sends (M86). The receiver runs on
the colliepwa.dev server and keeps one row per bridge per day in Postgres, with no IP address.
This contract is the public record of the ping.

## What it accepts

`POST https://ping.colliepwa.dev/v1/ping` with a JSON body of at most 8 KB. A typical v4 body is
under 1 KB; 8 KB is above the largest body the caps below allow (a test in the bridge pins that):

```json
{
  "v": 4,
  "id": "0123456789abcdef0123456789abcdef",
  "day": "2026-11-13",
  "version": "1.27.0",
  "os": "linux",
  "arch": "x64",
  "install": "binary",
  "line": "stable",
  "role": "solo",
  "trouble": [
    { "kind": "dialog", "harness": "codex", "version": "0.46.0", "mux": "herdr", "outline": "23a33bd0", "linked": false, "count": 2 },
    { "kind": "send", "harness": "claude", "version": "2.1.316", "mux": "tmux", "stage": "submit_failed", "linked": false, "count": 1 }
  ],
  "usage": [
    { "harness": "claude", "mux": "herdr", "linked": true },
    { "harness": "codex", "mux": "herdr", "linked": false },
    { "harness": "omp", "mux": "tmux", "linked": false }
  ]
}
```

A current bridge sends this shape, `v: 4`. A bridge that reports usage but not the trouble rows'
`outline` and `stage` sends `v: 3`, bridges up to 1.28.x keep sending `v: 2` (ten keys, no `usage`), and a
1.27.0-edge.1 bridge sends `v: 1`. The receiver accepts v2, v3 and v4 side by side, see "Versions" below.

Anything that does not match is `400` and is stored nowhere. A good ping is `204`.

| Field     | Rule                                                                              |
| --------- | --------------------------------------------------------------------------------- |
| (keys)    | Exactly these eleven keys for `v: 3` and `v: 4`. A missing or extra key is refused. |
| `v`       | The number `4`. Older bridges send `3` (the same keys), `2` (ten keys) or `1` (nine keys), see "Versions". |
| `id`      | 32 lowercase hex characters.                                                      |
| `day`     | A real `YYYY-MM-DD` date, within one day of the server's UTC date.                |
| `version` | Semver-like (`1.27.0`, `1.27.0-edge.1`), at most 40 characters.                   |
| `os`      | `linux`, `darwin`, `win32`, `freebsd` or `other`.                                 |
| `arch`    | `x64`, `arm64` or `other`.                                                        |
| `install` | `binary`, `linked-clone`, `detached-checkout`, `packaged` or `unknown`.           |
| `line`    | `stable` or `edge`.                                                               |
| `role`    | `solo`, `lead` or `member`. A deputy or peer that is not the lead is a `member`.  |
| `trouble` | The trouble tally since the last ping, an array, `[]` when none. See below.       |
| `usage`   | The usage tally since the last ping, an array, `[]` when none. See below.         |

### Versions

The receiver accepts these side by side. A body is checked against the key set of its own `v`, and a
body whose keys do not match its `v` is refused.

| `v` | Keys | Sent by |
| --- | --- | --- |
| `1` | The first nine, up to and including `role`. | 1.27.0-edge.1 |
| `2` | The first ten, up to and including `trouble`. | 1.27.0 up to 1.28.x |
| `3` | All eleven, with `usage`, and `linked` in every `trouble` row. | A bridge that reports usage |
| `4` | The same eleven as `v: 3`; a `trouble` row may also carry `outline` (dialog) or `stage` (send). | A current bridge |

A `v: 3` body must carry `usage`, `[]` when no agent ran, and every `trouble` row of it must carry
`linked`. A `v: 2` body must not carry `usage`, and its `trouble` rows must not carry `linked`. A `v: 3`
body whose `usage` row holds a `sessions` key, or any key but `harness`, `mux` and `linked`, is
refused: the ping never says how many sessions ran. A `trouble` row of a `v: 2` or `v: 3` body that
carries `outline` or `stage` is refused; a `v: 4` body follows every rule of `v: 3` and may carry them.
Old bridges stay in service for a long time, so
the receiver keeps `v: 2` for as long as any ping of it arrives, and stores a v2 ping as one with no
usage and no `linked`.

### The usage tally

The ping says which agent programs ran on which multiplexers since the last ping (about a day), and
whether the optional data link was on for them. It is presence only: no count, no name, path, title,
id, prompt, model name or timing. One row per pair, three keys:

| Key       | Rule                                                                                       |
| --------- | ------------------------------------------------------------------------------------------ |
| `harness` | The agent program, from a closed list: one of `agy`, `antigravity`, `claude`, `codex`, `dsh-tui`, `grok`, `hermes`, `kiro`, `mcode`, `muse`, `omp`, `openclaw`, `opencode`, `pi` (this build's list), or `other`. |
| `mux`     | The multiplexer, from a closed list: `durable`, `herdr`, `herdr-core`, `rex`, `tern`, `tmux`, `tuios`, `zellij` (this build's list), or `other`. |
| `linked`  | A boolean: `true` when at least one session of the pair had the optional data link on in the window, that is, a part bound to its pane after `collie harness link`. |

The receiver treats `harness` and `mux` as text of the shape `^[a-z0-9-]{1,24}$` and does not
enforce the list: the lists grow with a release, and a new word must not make a ping fail. Rows are
unique by (`harness`, `mux`) and sorted by `harness`, then `mux`. A bridge sends at most 24 rows, and
the receiver refuses more, and refuses a repeated pair.

Where the rows come from. Each bridge samples the panes its multiplexer reports, at most every 30
seconds per herd session. A pane that holds an agent puts its pair in the list: a bare shell and a
trick's own session do not. The bridge keeps only the set of pairs, in its state file, and nothing
about a pane or a session; the list goes with the install ID when the count is off. A pane that a
crew member runs is reported by that member's own bridge, which pings as role `member`, so a lead
never reports a member's panes. A program or multiplexer off the lists is `other`.

The window is the time since the last ping, not a calendar day. A pair that ran across two pings is in
both. A bridge that was not running reports nothing for that time. A failed send loses that window's
rows.

### The trouble tally

When the phone shows one of Collie's two trouble cards ("Cannot read a dialog", "Send not landing"),
it tells the bridge once: once per card instance for a dialog, once per streak for a send. The
bridge counts it, and the next ping carries the tally since the ping before. Each row holds five
keys (six from the version that reports usage, with `linked`), from 1.27.4 a `dialog` row may hold
another, `screen`, and from `v: 4` a `dialog` row may hold `outline` and a `send` row `stage`:

| Key       | Rule                                                                                  |
| --------- | ------------------------------------------------------------------------------------- |
| `kind`    | `dialog` or `send`.                                                                   |
| `harness` | The agent program's name: lowercase letters, digits and `-`, 1 to 24 characters. A plain shell, no pane and any other word are `other`. |
| `version` | The agent program's version, semver-like, at most 40 characters, or `null`.            |
| `mux`     | The multiplexer's own name as the bridge reports it: lowercase letters, digits and `-`, 1 to 24 characters; `other` when the phone had none. |
| `screen`  | Optional, `dialog` rows only: 8 lowercase hex characters, `^[0-9a-f]{8}$`. Absent otherwise. |
| `outline` | `v: 4` only. Optional, `dialog` rows only: 8 lowercase hex characters, `^[0-9a-f]{8}$`. Absent otherwise. |
| `stage`   | `v: 4` only. Optional, `send` rows only: one code of the closed list below. Absent otherwise. |
| `linked`  | `v: 3` and `v: 4`: a boolean, `true` when the pane the card came from had the optional data link on at that moment. Rows that differ only in `linked` are separate rows. |
| `count`   | How often since the last ping, 1 to 999.                                               |

A tally holds at most 20 distinct rows; a signal for a 21st is dropped. The tally is cleared when the
ping goes out (in the same write that records the day, so a crash never counts twice and a failure
loses at most one day's tally), and with the install ID the moment the count is off for any reason.
It never carries a pane, a host name, a path, a request id, the screen or anything typed.

The `screen` field is a short hash of the dialog's key-hint row only, never a row with the person's
text, never the screen or what was typed. It is absent unless that row is a short list of key
hints. The phone takes the lowest of the screen's last six non-blank rows that names a way out
(`esc`, `escape`, `⎋`), strips the box glyphs and spaces at its ends and collapses white space. It
hashes that row, with FNV-1a 32 over its UTF-8 bytes, only when all of these hold:

| Rule | Detail |
| --- | --- |
| Length | At most 160 characters. |
| Segments | At least two, split at ` · `, ` • `, ` \| ` or `│`. |
| Segment size | Each at most 6 words and 40 characters. |
| Keys in segments | At least two segments hold a key token, such as `esc`, `⏎`, `↑`, `ctrl+g` or `enter`. |
| A real key | At least one token is a key and nothing else. `enter`, `tab`, `space`, `home` and `end` do not count here. |

Apart from `linked`, a row without `screen` is what 1.27.3 sends. The tally keeps one row per kind,
harness, version, mux, screen, outline, stage and link flag. `bun scripts/trouble-screens.ts` prints the
screen and outline hash of every pane fixture, to look one up (`--outline` sorts by outline).

The `outline` field is a short hash of the dialog's structure, never of its text. The phone takes the
same rows the card was drawn from, the screen's last 12 non-blank rows, and turns each into one class
word: `blank`, `rule` (a rule or box border), `option` (a numbered option, its number dropped), `check`
(a checkbox option), `cursor` (a row marked with a cursor that is no option), `keys` (a row that names
keys, and at least half of whose words, `to` and `or` aside, are keys or listed words) or `text`. A
plain text row right after a `text`, `option`, `check` or `cursor` row adds no word, and key-hint rows
in a row make one `keys` line, together with the text rows after them that still read as key hints when
joined to them, so a wrapped paragraph or footer reads the same at any width.

Words survive in two places only, and only those of this fixed list of interface words: `esc`, `enter`,
`tab`, `space`, `ctrl`, `shift`, `yes`, `no`, `allow`, `deny`, `always`, `cancel`, `select`, `submit`,
`continue`, `back`, `skip`, `approve`, `reject`, `trust`, `exit`, `confirm`. A row is cut at white
space, and a token counts only when, with the non-letters at its ends trimmed and in lower case, it is
exactly a listed word: `Esc:` is `esc`, while `exit-codes.md`, `no_tab_space` and `ctrl+e` are one token
each and never count. A `keys` line keeps the listed words of its rows, in order. An `option` or `check`
line keeps words only when its whole label (after the number, the cursor and the checkbox) is listed
words and separators, such as `Yes`, `No, exit` or `Yes, allow always`; any other label keeps none. Every
other word, number, path and sign is dropped before the hash, so the skeleton holds only those class
words and listed words, and the outline can never hold, or be a hash of, anything a person or an agent
wrote. It is not a secret: anyone can hash a known structure and get the same value, and it is kept
small on purpose. The hash is FNV-1a 32 over the UTF-8 bytes of the line
`outline/2 tail=12 row=160` (the rules' version, the 12-row tail and the longest key-hint row, 160
characters) and then the skeleton's lines, joined by newlines. A change to the rules bumps
the version, so outlines of two rule sets never match. An outline is absent only when the card had no
rows. A person who wants none of this turns the whole ping off in the app, Settings, Privacy and data,
**Telemetry**, or with `COLLIE_TELEMETRY=0`, `telemetry = false` in `config.toml` or `DO_NOT_TRACK=1`.

The `stage` field is the reason code the Send Protocol wrote on the newest failed send of the streak
that showed the card, when it is one of the codes that count toward the card: `not_free`,
`probe_failed`, `unconfirmed`, `stale_surface`, `write_failed`, `menu_open` (the text was not written),
`mismatch`, `changed`, `modal_cue`, `stale_token`, `submit_failed`, `unreadable` (the text went in and
Enter did not follow), `bound`, `crash`, `lost_lock`, `no_evidence`, `interrupted` (Collie lost track of
the send). It is absent when that send named no such code. It is never text. The receiver treats it as
text of the shape `^[a-z_]{1,24}$` and does not enforce the list, which may grow with a release.

A phone paired to a crew lead sees the members' panes through the lead. Its trouble signal goes to
the bridge the phone talks to, so the lead counts a member's trouble under its own install.

Other answers: `404` for another path, `405` for another method, `500` if the database fails. The
body of a refusal is one fixed word such as `bad_os` or `bad_role`. It never repeats what was sent.
