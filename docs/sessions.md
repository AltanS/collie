# Sessions

A **session** is one agent conversation: you ask, the agent works, and a question may wait on you.
Collie shows each session on your phone in a pane. Chat reads the session from the agent's own
record, so you can read it and answer it from your phone. The terminal view is one more way
to look at the same pane.

Herdr, tmux, zellij and Rex use the word "session" for a grouping of their own. Collie calls a Herdr
session a group, and a tmux, zellij or Rex session a space. This page uses "session" only for the
conversation.

## Where sessions come from

Sessions come from two places:

- **A terminal.** Herdr, the Herdr core, tmux, zellij, tuios, Tern or Rex holds your shells, and an agent runs in one of
  them. Collie reads the panes from it and finds the agent's session. This is how most people use
  Collie. [Terminals](multiplexers.md) says how to point Collie at yours.
- **A durable agent.** One that you wrote or run has no screen, and each of its
  conversations is a session with Chat and nothing else. This is experimental.
  [Durable agents](durable-agents.md) has the steps.

## What the phone shows

Your phone has one URL. Under it, a **group** holds spaces. A Herdr session is a group, and so is each
durable agent, with its own name. On tmux, zellij and Rex an instance has one group, and the phone does
not show it. A space holds tabs, and a tab holds panes. A pane shows one session. A
durable agent appears in its own Durable agents section, with its name, its runtime and an Experimental badge,
the count of its open conversations, and how many of them wait on you. The section moves above
your spaces when a question waits.

A terminal group draws exactly what it always drew. A durable agent opens on its list of
conversations, and a control appears only when that durable agent says it can do it.

The words are in [Terminology](terminology.md), and its [levels](terminology.md#the-levels) order them from crew to pane.

## Find a session

On a list of more than five sessions, the pane switcher starts with a **Filter sessions** field. The
switcher is the Switch pane sheet that a drag up on the belt opens, and the sidebar on a large
screen. Type a few letters and the list narrows. A loose match finds a session by its name, space, tab,
branch, folder, agent or machine, and the matched letters are marked. The list keeps its order and its
sections. When a session matched in a field its row does not show, such as its branch, the row's
second line shows that field. Enter opens the first session shown. The field is empty again the next
time the switcher opens.
[Actions](#actions) searches the same panes, with commands.

The Dashboard has the same filter. With more than five sessions, a magnifier at the right end of its
controls opens the field. The filter works together with the workspace choice and the needs-you
switch, and says how many rows are left, such as `3 of 14`. The query stays while you visit a session
and come back. It is never stored on the device.

## Actions

Actions is one list that you search for what Collie can do on this screen, and for the panes to go to.
Open it with the Actions button, or with `Ctrl+B` and then `g` on a keyboard. The button stands at
the right end of the belt, in the header of the dashboard, and in the space header of a large
screen. The list opens at the top of the screen, so the soft keyboard does not cover it.

Before you type, Actions shows three groups. **Recent** is the last four panes you opened on this
device. **Suggested** is four commands for this screen. **All panes** is the same list that the Switch
pane sheet shows, so you can scroll to any pane. When you type, one list ranks commands, spaces and
panes together. Enter runs the first row, or the one you moved to with the arrow keys.

A command shows only where it works, so the list on the dashboard is not the list in a pane. Close
pane and Close tab never come first, and running one opens the menu with Close ready: nothing closes
until one more tap. Every command is also a keyboard action, so you can give it a key
([Keyboard shortcuts](keyboard-shortcuts.md#the-actions)). There is no setting for Actions: it is
always on.

## Show agents that start agents as a tree

When one agent starts and directs others, the Tree order draws each session under the one that started it.

```bash
herdr pane report-metadata "$PANE" --source my-orchestrator \
  --token collie_id=4f2a9c1e5b7d --token collie_parent=b81d07aa3c90 \
  --token collie_role=worker
```

Whatever starts the agents, an orchestrating agent or a script, puts these Herdr pane tokens on each
pane it opens. Collie only reads them. `--source` is any name of your own.

| Token | What it holds |
| --- | --- |
| `collie_id` | This pane's node id: letters, digits, `-` and `_`, at most 64 characters |
| `collie_parent` | The node id of the pane that started this one |
| `collie_role` | A short word for what the pane does, such as `worker`, at most 24 characters |

A value that breaks these rules is dropped, never repaired. A pane needs `collie_id` to be a parent,
and `collie_parent` to be a child; a pane can carry both.

### Pick ids that are unique across the crew

Use the first 12 hex characters of the agent's own session id, which Herdr reports for the pane.

```bash
session=$(herdr pane get "$PANE" | jq -r '.result.pane.agent_session.value // empty')
id=$(printf '%s' "$session" | tr -d '-' | cut -c1-12)
```

The session id is unique on every machine, so a parent on another machine of the crew is found by id
alone, and no machine name goes in a token. The id also survives a restart that moves the pane: tag
the pane again with the same id and the tree comes back.

Tokens are display metadata, and a Herdr server restart can drop them. An orchestrator that keeps its
own record of the tags can put them back after one.

### Read the tree

Tree appears in the Dashboard's order select and in the switcher only while a session sits in a tree.

- **One list.** Each child is indented under the session that started it, with its role beside its
  name. Sessions in no tree come after the trees.
- **Orphans stay.** A child whose parent closed stays in the list, at the left.
- **Pins stay.** A pinned session shows in Pinned and also in its place in the tree, so its children
  keep their parent row.

### Fold a branch

Tap the chevron beside a session that started others to fold its branch. A folded session shows how
many sessions inside wait on you, at any depth, and how many it hides. Opening it also opens the
folded branches on the way to a session that waits. Folds are kept on this device. A new branch
starts open, and a search shows every row.

### Move through the tree from a session

In an open session that sits in a tree, the tree button in the header lists its parent, the sessions
either side of it, and the ones it started. A tap moves there.

| Keys | Moves to |
| --- | --- |
| prefix, then `Shift` + `←` | The parent |
| prefix, then `Shift` + `→` | The first child |
| prefix, then `Shift` + `↑` / `↓` | The previous / next sibling |

The prefix is `Ctrl+B` unless you changed it ([Keyboard shortcuts](keyboard-shortcuts.md)). The four
moves are also rows of Actions, and you can give them other keys in `shortcuts.toml`.

> **Note.** Only Herdr keeps pane tokens today, so the Tree order reads Herdr panes only.

## One machine, or several

One [instance](terminology.md#instance) carries a terminal and durable agents together. A machine with Herdr and a durable agent needs no
second instance and no crew. Both appear under the same URL.

Several machines need a crew. A crew puts every machine's Collie behind one lead and one URL
([Crews](crew.md)). A machine in the crew can carry its own terminal and its own durable agents.

## List the sessions from a terminal

`collie sessions` prints every agent session the running Collie sees, one row each. It reads this
instance's own snapshot and changes nothing.

```text
$ collie sessions
MEMBER   MUX         SEAT         HARNESS                 STATE    SESSION  ACTIVE
lodge    herdr       collie (t1)  claude claude-opus-5-5  blocked  yes      3m
lodge    herdr       docs (t2)    codex gpt-9             working  yes      2h
lodge    durable     -            desk                    working  yes      1m
lab      herdr-core  api (p9)     claude                  idle     yes      12m

4 sessions: 1 blocked, 2 working, 1 idle
```

- **MEMBER** is the machine in the crew, by its name, or by its id when it has no name. Rows are sorted by member, then workspace.
- **MUX** is the terminal program that holds the pane. A durable agent shows its own program. Every other row shows the program the lead reads from that machine. It shows `-` where Collie has no name for it, for example for a member on an older build.
- **SEAT** is the workspace and the pane. A durable agent has no pane, so it shows `-`.
- **HARNESS** is the agent program, with its model when Collie knows it. A durable agent shows its own name.
- **STATE** is what the agent is doing: `working`, `blocked`, `idle`, `done` or `unknown`.
- **SESSION** says `yes` when Collie knows the agent's session, so Chat can read it, and `no` when it does not.
- **ACTIVE** is the time since you last opened or drove the pane from Collie.

Run it on the lead to see the whole crew. On a member it lists that member's own panes, and the
last line says so.

| Flag | What it does |
| ---- | ------------ |
| `--state <state>` | Keep one state, for example `blocked`. |
| `--member <member>` | Keep one member, by its id or its name. |
| `--all` | Add the panes that hold no agent, such as a plain shell. |
| `--json` | Print `{ "rows": [...] }`. Each row has the snapshot's own fields, such as `paneId`, `host`, `agent`, `status`, `cwd`, `workspaceLabel`, `hasSession`, `lastActiveAt` and `model`, and the columns above as `member` (the id), `memberName` (the name the table shows), `mux`, `seat`, `harness`, `state`, `session` and `active`. |

With no Collie running the command prints one line and exits 1. If Collie refuses the read, it
prints the same advice as `collie doctor` and exits 1.
