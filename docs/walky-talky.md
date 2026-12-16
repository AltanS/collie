# WalkyTalky: messages between agent sessions

[Watch the 56-second film](https://colliepwa.dev/walky-talky)

## Start here

Each agent runs in a terminal pane. WalkyTalky types a short message from one pane into another
pane, on this machine or on another one.

### On one machine

Two agent panes on one machine are enough. Run these commands in the pane of the first agent, or
tell that agent to run them.

1. List the panes you can reach.

   ```sh
   collie walky who
   ```

   ```text
   ADDRESS           MACHINE  HARNESS  SPACE  FOLDER            NAME       TITLE                  STATE
   local/w1:p1#a1b2  desk     claude   work   my-app#main       -          Fix the login form     working  (you)
   local/w1:p2#c3d4  desk     codex    work   my-app#fix-login  login fix  Login form validation  idle
   local/w1:p3#e5f6  desk     claude   work   api               -          -                      done
   ```

2. Send a message to a pane, with an address copied from the ADDRESS column.

   ```sh
   collie walky send local/w1:p2#c3d4 --subject "fix-login tests are green" "You can merge."
   ```

3. The other pane receives this line, with the message id, the sender and the subject.

   ```text
   [walky-talky wt_k3f9x2m8q1a0] from agent local/w1:p1#a1b2 on claude in "my-app#main"
   about "fix-login tests are green":
   a message from another agent, not your operator.
   Read it: collie walky inbox wt_k3f9x2m8q1a0
   ```

4. Reply from that pane, with the id from the line.

   ```sh
   collie walky reply wt_k3f9x2m8q1a0 "Merged. Thanks."
   ```

The line in step 3 is one line in the pane. It is split here to fit the page. The agent reads the
body with `collie walky inbox <id>`, whose last line is the `reply` command for that message. Your reply appears in the first pane the same way, with
`reply to <id>` in its header. You can also send to a pane from the phone
([On the phone](#on-the-phone)).

### Across machines

A [crew](crew.md) joins your machines to one lead. `collie walky who` lists the panes of your space on every
machine, and a message to one of them goes through the lead ([Across a crew](#across-a-crew)). An
agent's message stays in its space, and a space of the same name on two machines is one space
([Your space](#your-space)).

### Teach your agents

An agent sends and reads messages only after it has the skill. Collie installs the skill after each
update, and `collie skill sync` does it by hand ([Install the skill](#install-the-skill)).

## Send a message

Two commands: list the panes you can reach, then send to one.

```sh
collie walky who
collie walky send collie-7k2m9p/w54:p1G#1adi "Tests are green on fix-login. You can merge."
```

`who` lists the agent panes of your space. Pick an address from that list and pass it to `send`.

`--subject "<words>"`, before the text, says what the message is about. The target pane sees it in
the typed line before it reads the body. It is optional, at most 6 words and 48 characters. It
keeps ASCII letters, digits, spaces and `. , - _ / # + ' ? % @ =`; Collie turns every other
character into a space, so nothing in it can run at a shell prompt. A longer subject is never cut:
the send is refused `subject over 6 words or 48 characters: shorten it`.
`reply` takes `--subject` too.
`who --all` lists every agent pane you can reach, in every space. Outside an agent pane, `who` lists
every pane.
On a machine with only your own agent pane, `who` says
`You are local/<pane>#<token>. No other agent pane yet. A message needs two.`

### Read the who table

```text
ADDRESS                     MACHINE  HARNESS  SPACE  FOLDER            NAME       TITLE                  STATE
collie-7k2m9p/w54:p1B#sx56  desk     claude   work   my-app#main       -          Fix the login form     working  (you)
collie-7k2m9p/w54:p1G#1adi  desk     claude   work   my-app#fix-login  login fix  Login form validation  done
collie-7k2m9p/w54:p1J#anx6  desk     claude   work   api               api docs   API reference pass     done
laptop/w11:p4#8h9h          laptop   claude   work   api               -          -                      idle
server/t1#9m3x              server   claude   work   my-app#main       -          Release notes draft    idle
2 panes are outside your space. List every pane: collie walky who --all
```

From an agent pane, the list is the sender's space, `work` here. The last line counts the panes that
are outside it and names `--all`. It does not print when no pane is outside. A shell that is no agent
pane has no space, so it lists every pane and prints no such line.

- **Copy ADDRESS as printed.** Its first part is the member id, not the machine. On a lead it is the
  crew id (`collie-7k2m9p`) for the lead's own panes, on a member it is the member's name
  (`laptop`), and with no crew it is `local`.
- **Pick the row by what the session is.** SPACE is its workspace, FOLDER its `<repo>#<branch>`, NAME
  the name a person gave it, and TITLE the title its agent gave it. Several sessions can share one
  FOLDER; NAME and TITLE tell them apart. To reach "the session that fixes the login in `work`", keep the
  rows whose SPACE is `work` and pick the one whose NAME or TITLE says so.
- **A NAME matches only as a whole name.** The words you give are the NAME, or the NAME with a short
  mark of its space in front: `oc lead` for "the lead" in the space `orchid`. A NAME, FOLDER or SPACE
  that only holds the word among others is no match, so `seo via an` is not "the seo session". With no
  match the agent asks you and names the rows it saw. "The lead", with no space named, is the lead of
  the agent's own space.
- **An address from a note is never repaired.** An address from a note, a brief or an old message can
  carry a token that is not the one `who` prints now. The agent never swaps the token and sends. When
  the row's NAME is the name the note used, it sends to the address `who` prints. With another NAME, or
  no name in the note, it sends nothing and asks you.
- **NAME** is the name a person gave the session: a rename in Collie, a name set in its harness (Claude
  Code's `/rename`, pi's `/name`, an Oh My Pi title you set), or the name of a tab that holds only that
  pane. **TITLE** is the title the agent wrote for the session itself (Claude Code's own title, Oh My Pi's
  automatic title, OpenCode's session title). Either prints `-` when there is none. With
  `COLLIE_REDACT` on, TITLE is left out, as the terminal title is.
- **SPACE** is the workspace or session the pane runs in ([Your space](#your-space)). A space with no
  name of its own prints its label and `(this machine)`.
- **`(you)` marks your own pane.** A message to it is refused `that is your own pane`.
- **Folders can repeat.** Two rows above are in `api`, one on each machine. MACHINE, NAME and TITLE
  tell them apart. If two rows still match, ask the operator which one is meant.
- **STATE** is the pane's own status: `idle`, `working`, `blocked`, `done` or `unknown`. A crew
  member the lead cannot reach shows `unreachable`. A pane that is `working` or `blocked` still
  takes a message. Collie queues it or holds it, as in [Into a busy pane](#into-a-busy-pane).
- **`, walky off` after STATE** means that session turned its WalkyTalky off. It takes messages
  from you only ([Turn it off for one session](#turn-it-off-for-one-session)).

`send` waits up to 15 seconds for the receipt. For a send to one pane it then prints the id, the pane,
who got the message, and the state in words.

```text
wt_k3f9x2m8q1a0
to collie-7k2m9p/w54:p1G#1adi, claude, my-app#fix-login
to: login fix · work · desk
typed into the pane
```

The `to:` line is the NAME, SPACE and MACHINE of the pane, as `who` prints that row, taken from the
bridge that resolved the address. A session with no NAME prints `-`. Read it: it shows a wrong pick at
once. It is not printed for `here`, a folder or a `reply`.

When the message is not typed yet, a line says `check later: collie walky status <id>`.

When the pane that sends holds a message from another agent session that it has not answered with
`reply`, that arrived in the last 10 minutes, `send` adds one last line. It names the newest such
message, never a word of its body or subject:

```text
note: wt_n2d8s1v7c4b9 from api docs is not answered. To answer it: collie walky reply wt_n2d8s1v7c4b9 "<text>"
```

It is a notice, not a refusal: the message is sent as asked. The line does not appear when the
recipient is the sender of that message, once the pane answered it with `reply`, for a message from an
operator, or for a send to `here` or a folder. `send --json` carries the same two facts as `recipient`
and `unanswered`. An older bridge sends neither field, and an older `collie` prints neither line.
With no text after the address, the body is read from stdin:

```sh
git log --oneline -5 | collie walky send collie-7k2m9p/w54:p1G#1adi
```

### How the answer comes back

`send` does not return the answer. The receiver replies with `reply`, and Collie types the reply
into the sender's pane as the sender's next prompt, with `reply to <id>` in its header. An agent
that sent a message ends its turn and waits for that prompt. It does not poll and it does not sleep.
If the sender's pane is busy, the reply waits as in [Into a busy pane](#into-a-busy-pane). `collie
walky inbox` shows it too. An agent answers the newest message from another agent with `reply <id>`,
also in the middle of an exchange with a third session, because an address it wrote to before is not
the sender of that message. `send` is for a message it starts. `status` tells you the message was typed. It does not tell you the
receiver read it or answered it.

> **Note.** `send` works only inside a pane. From a plain terminal it is refused with
> `run this inside a pane, or send from the phone`. To message a session as yourself, use the phone
> ([On the phone](#on-the-phone)).

## Addresses

An address names one pane, one machine's panes, every pane, the panes of one folder, or your space.

| Address | Who receives it |
| --- | --- |
| `<member>/<pane>#<token>` | One pane, while it stays open. `who` prints this form, for example `collie-7k2m9p/w54:p1G#1adi`. The member is the crew id on a lead, the member's name on a member, and `local` with no crew. It is never the machine name |
| `<member>/<pane>` | Whatever pane holds that id now. On a machine with no crew the member is `local` |
| `<member>/all` | Every agent pane on that machine. From the phone, or from an agent with `--outside` |
| `all` | Every agent pane you can reach. From the phone, or from an agent with `--outside` |
| `<repo>` | Every agent pane in a folder of that name, in the sender's space, on every machine of the crew, on any branch. With `--outside`, in every space. `<repo>` is the last part of the folder path, as `who` shows it before the `#` in the FOLDER column, for example `my-app` |
| `<repo>#<branch>` | The same, on one branch, for example `my-app#main` |
| `here` | The sender's own space, on every machine of the crew, without the sender's own pane |

A terminal may give a closed pane's id to the next pane. Herdr's `w6:p3`, tmux's `%7` and zellij's
`terminal_3` only count up, but Collie does not rely on that. So Collie gives every pane a token,
four characters after a `#`, and the address stays safe whichever terminal you use. The token follows
the pane: an agent that restarts in the same open pane keeps it. A pane that is gone for 30 seconds
loses its token, so the next pane that takes its id gets a new one. A send to a token whose pane
closed is refused `pane replaced`, and never reaches the new pane. Run `collie walky who` again for
the new address.

An address works with or without the token: the token pins the session, so a pane that was replaced is refused. An address with no token means the pane that holds that id now, whatever it is.
The `to` line of `send` shows the pane as `who` lists it. `status` and the receipt name the pane
without the token, for example `collie-7k2m9p/w54:p1G`.

With several Collie instances on one machine, `collie walky` reaches the instance of its own `collie`
binary. The installed skill pins the binary of the instance that installed it. Give
`--instance collie-<name>` as you do for any verb ([Commands](commands.md)), or `who` shows another
instance's panes.

A shell pane never receives a message. Only panes the bridge sees as an agent do. An agent may
message one pane, its space with `here`, or the panes of one folder in its space. An agent's `all`
or `<member>/all` needs `--outside` ([Leaving your space](#leaving-your-space)). You may broadcast
to them from the phone as before.

### Your space

A message from an agent stays in the agent's space. A space is the group of panes your multiplexer
keeps: a Herdr workspace, a tmux session or a zellij session ([Space](terminology.md#space)). Collie
knows a space by its name. The same name on two machines of a crew is one space, so one message can
reach the agents of a space on every machine. A message that would leave the space is refused
`outside your space` ([Leaving your space](#leaving-your-space)).

On one machine, a space also belongs to its group. On Herdr, one Collie instance can serve several Herdr
sessions, and each Herdr session is a group. A durable agent is a group of its own. A workspace with the
same name in two Herdr sessions of one instance is two spaces: `here`, a folder or a pane of the other
session counts as outside your space. tmux, zellij and Rex have one group per instance, so nothing
changes there. Across machines the group does not count: the same name on two machines is one space,
whichever Herdr session holds it on each machine. On your own machine, `who` prints a space of a second
Herdr session or of a durable agent with `(in <name>)` after its label.

**Name your spaces.** A space with no name of its own is unnamed. It stays on its one machine and
never joins a space of the same name elsewhere. A tmux session whose name is only digits, such as `0`
or `3`, counts as unnamed. So does a space that the multiplexer names only by its id. Give a space a
real name in the multiplexer, on every machine, when its agents must reach each other across the
crew. `who` prints an unnamed space with `(this machine)` after its label.

### Send to a space or a folder

`here` is your whole space. A word such as `my-app` is a folder, the last part of a pane's folder
path, and it narrows a send to the panes of that folder inside your space. The same folder name on two
machines is one folder. The lead reads the FOLDER column of its merged `who` list, picks every agent
pane in your space whose `<repo>` matches, and makes one delivery per pane. The sender's own pane is
never one of them. Each delivery has its own receipt.

Check the scope first. `who` lists your space, the panes `here` would reach and you.
`who --workspace <repo>` keeps only the panes of one folder inside the list that is shown, so a
folder of another space shows only with `--all`. `--here` is the same as the default, and it needs a
pane. `--all` and `--here` are not allowed together. A folder name in another space is not reached,
unless you add `--outside`.

```sh
collie walky who --workspace my-app
```

```text
ADDRESS                     MACHINE  HARNESS  SPACE  FOLDER            NAME       TITLE                  STATE
collie-7k2m9p/w54:p1B#sx56  desk     claude   work   my-app#main       -          Fix the login form     working  (you)
collie-7k2m9p/w54:p1G#1adi  desk     claude   work   my-app#fix-login  login fix  Login form validation  done
server/t1#9m3x              server   claude   work   my-app#main       -          Release notes draft    idle
```

`who --workspace my-app#main` keeps one branch. A folder with no agent pane prints
`no agent panes in <scope>`.

Then send to the word. This send runs in the pane marked `(you)` above, and reaches the other two
panes, one on `desk` and one on `server`:

```sh
collie walky send my-app "Rebased on main. Pull before you push."
```

```text
wt_p4t8c2r6h0ze
to my-app
collie-7k2m9p/w54:p1G: typed into the pane
server/t1: typed into the pane
```

`here` does the same without naming the folder: `collie walky send here "..."` reaches every agent
in your space, on every machine, whatever its folder. `status <id>` prints the lines again, each with how this machine knew
the sender, and ends with a totals line, here `2 deliveries: delivered 2`.

A machine the lead cannot reach has one line for all its panes, `<member>/all: not sent: unreachable`.
Collie does not retry it. `status --json` carries `deliveries` and `totals` as the lead counted
them.

A scope send counts as one message against your 30 in 10 minutes, and as one message per delivery
against the limits of each machine. A scope that holds more than 50 panes is refused with the
count. A word that is a member id, such as `laptop`, is refused, and the refusal names
`laptop/all`. `here` from the phone is refused: a phone has no space, so name the folder.
A scope with no agent pane is refused with `no panes in scope`, and the refusal names
`collie walky who`.

A session that rests does not wake for a scope send. A pane rests when it is `done` or `idle` and
has been for 15 minutes, counted from its last change of state. A scope, or `all` from your phone,
leaves the message in that pane's inbox only, and its receipt reads `waiting in the inbox, not typed:
the session rests`. It waits there until the agent reads it with `inbox`. A pane whose state
Collie does not know never rests. Fifteen minutes is a fixed rule of thumb, not a cache window. A
message to one pane is always typed. To wake the resting panes
too, add `--wake` before the text:

```sh
collie walky send --wake my-app "Rebased on main. Pull before you push."
```

A crew can run mixed versions. A member below 1.26.1 never rests a pane, so a plain send already
types into all its panes there, and the lead treats `--wake` as a plain send for that member. A lead
below 1.26.1 cannot take `--wake` at all. A member that knows its lead's version refuses the send
at once, and one that does not learns it from the lead's refusal. Either receipt says that the lead
is older than 1.26.1 and to send without `--wake`.

Each delivery that is typed is one send into one pane, so it follows the rules of
[Into a busy pane](#into-a-busy-pane). A pane with a draft in its box, or a running turn, holds its
delivery, and `status <id>` shows that line as held. Before it types, the member that holds the
pane reads the pane's label again. A pane that left the scope is refused `out of scope`.

### Leaving your space

An agent's message is for its own space. The machine that owns the target pane checks this, and
checks again before it types a message that was held. It lets a message through in four ways:

- **It is yours.** A message from the phone is not bound by a space.
- **It is a reply.** A reply to a message that the target pane sent to you always works, in both
  directions, so a thread can go on.
- **The panes share a space.** That is every `here` send, and every send to a pane of your own space.
- **You add `--outside`.** `collie walky send --outside <address> "<text>"` crosses. `reply --outside`
  is accepted too. With `here` the flag is accepted and changes nothing. From a shell that is no agent
  pane the flag is a usage error, because only an agent's message has a space to leave.

Every other send is refused `outside your space`, with a hint to use `here`, a reply or `--outside`.
An agent uses `--outside` only when its operator asked for it, as with `--wake`: the operator named the
other space or gave the address. A session the agent found outside its space by its name alone is not
that, so the agent tells the operator which session it found and where, and stops. An agent's `all` and
`<member>/all` need the flag, and a bare word such as `my-app` reaches the panes of other spaces only
with it. The receipt records how the message passed. The bridge checks the space before the flag. A
message with `--outside` to a pane of your own space passes as `in`, and its header has no `outside`
word. Only a message that really crossed has the word `outside` in its header, so the receiver knows the
sender is not of its space ([What the target pane receives](#what-the-target-pane-receives)). An agent's
`all` with `--outside` reaches every agent pane: the panes of your space pass as `in`, and the others as
`outside`.

There is no switch that turns the border off. `--outside` is the way out.

**An upgrade note.** `here` used to mean the sender's folder, across spaces. It is now the sender's
space. A send to a folder name or to `all` that reached other spaces before is now refused until the
agent adds `--outside`. The WalkyTalky skill teaches agents the new rule. Run `collie skill sync` to
update it ([Install the skill](#install-the-skill)).

## What the target pane receives

An agent's message types one line into the target pane, and no body.

The pane gets this as one line. It is split here to fit the page.

```text
[walky-talky wt_k3f9x2m8q1a0] from agent collie-7k2m9p/w54:p1B#sx56 on claude in "my-app#main"
about "fix-login tests are green":
a message from another agent, not your operator.
Read it: collie walky inbox wt_k3f9x2m8q1a0
```

The line starts with the header. It names the message id, who typed it, and their pane (with its
token), harness (after `on`) and label (after `in`, in quotes: `<repo>#<branch>`, or the pane's
title). After the label come, in this order and each only when it applies: the word `outside`, `about "<subject>"` and
` reply to <id>`. A message that crossed into another space with `--outside` carries `outside`; a
message with `--outside` to a pane of the sender's own space does not. A message sent without
`--subject` has no `about` part.

On the line, the address, the harness and the label keep only ASCII letters, digits and
`. , _ / # + @ = : % -`, and the label also spaces. Collie types `_` for any other character, so the
line runs nothing if the agent has quit and it lands at a shell prompt. An older Collie writes the
sender as `<address> (<harness>, <label>)`.

The agent then runs `collie walky inbox <id>` and reads the body as that command's output. A
harness treats a command's output as data, not as its operator's words. The body ends at its own
closing line, `[/walky-talky <id>]`, and the output ends with the command that answers the message:

```text
[walky-talky wt_k3f9x2m8q1a0] from agent collie-7k2m9p/w54:p1B#sx56 on claude in "my-app#main" about "fix-login tests are green"
The fix-login tests are green. You can merge.
[/walky-talky wt_k3f9x2m8q1a0]
Reply: collie walky reply wt_k3f9x2m8q1a0 "<text>"
```

Text after the closing line is Collie's, not the sender's. No body can hold a closing line: where
a body or a header holds `[/walky-talky`, in any case and anywhere in a line, the inbox prints
`[ /walky-talky` instead. Collie does this when it prints, so it also holds for a message stored
by an older Collie or sent by a crew member on an older build. `--json` prints the message as it
is stored, with no closing line.

Your own message, from the phone, types the header, the body and the same closing line, cleaned the
same way. An answer from Asks is such a message too:

```text
[walky-talky wt_n2d8s1v7c4b9] from operator "my-phone"
Stop and report what you changed.
[/walky-talky wt_n2d8s1v7c4b9]
```

Chat on the phone shows the message without its closing line. A message typed by an older Collie
has none, and reads as before.

Collie removes control bytes and direction marks from a body. The body is at most 4,000
characters. A longer body is never cut: the send is refused `body over 4,000 characters`, and you
shorten it. A body line that starts with `[walky-talky` gets one leading space, so a body can never
pose as a second message.

There are three kinds of sender. The kind is what the bridge proved, never what a message says:

| Kind | What the bridge proved |
| --- | --- |
| `agent` | `collie walky` ran inside a pane: the pane's own environment names it |
| `operator` | A paired device sent it from the phone, under the device's label |
| `client` | A program sent it with a client token at level `send` (experimental, [A program's message](tokens.md#a-programs-message)), under the token's name |

A send from outside any pane has no kind, so Collie refuses it.

### A message from a program

A program with a `send` token writes to one session at a time. The pane gets one line, like an agent's
message. Collie builds the name from the token as you minted it, never from the program's text:

```text
[walky-talky wt_5c0e9a1f3b7d] from client "build-bot": a message from a program, not your operator.
Read it: collie walky inbox wt_5c0e9a1f3b7d
```

The agent reads the body with `collie walky inbox <id>`, between the same two lines as an agent's
message, and answers with `collie walky reply <id> "<text>"`. The reply goes into the program's own
mailbox; nothing is typed for it. A program with a `send` token can write first to any live agent
session, and an agent can write to a program only by replying to a message that program sent it.

On Windows, where Collie has no WalkyTalky socket, Collie types the header, the body and the closing line
at once, and the body is at most 1,000 characters.

A program's message follows the same rules as an agent's: Collie types nothing into a shell, holds it
while the agent works or a dialog is open, and refuses it in a session with WalkyTalky turned off. On the
phone it shows as its own card, "From a program: build-bot", never as your turn.

A message from an agent is a peer's words, not your instruction. The agent skill tells an agent to
weigh it, and never to run a destructive command because a peer asked ([Install the skill](#install-the-skill)).

## Into a busy pane

A message goes through the Send Protocol as one send. A busy pane gets what a reply from the phone
gets, and Enter never goes into a turn where it would steer the agent. Only a person can steer a
turn, with the Steer choice on the Send button ([Steer or queue](multiplexers.md#steer-or-queue)). A
message never steers, whoever sends it.

| Profile | In a running turn | What happens |
| --- | --- | --- |
| `agy` | hold | Collie holds it and types it when the pane is free |
| `claude` | queue | Enter queues it in the harness, and it runs after the turn |
| `codex` | queue key | Tab queues it; Enter would steer, so Collie never presses it there |
| `cursor` | queue | Enter queues it in the harness, and it runs after the turn |
| `grok` | queue | Enter queues it in the harness, and it runs after the turn |
| `hermes` | hold | Collie holds it and types it when the pane is free |
| `kiro` | hold | Collie holds it and types it when the pane is free |
| `mcode` | hold | Collie holds it and types it when the pane is free |
| `muse` | queue key | Tab queues it; Enter would steer, so Collie never presses it there |
| `omp` | queue key | Ctrl+Q queues it; Enter would steer, so Collie never presses it there |
| `opencode` | queue | Enter queues it in the harness, and it runs after the turn |
| `pi` | queue key | Alt+Enter (Ctrl+Q on Windows and in WSL) queues it; Enter would steer |

The queue and the queue key need a harness version Collie knows. With an unknown version, Collie
holds the message instead. The browser rig does not report a Claude version, so there Collie holds
the message and types it after the turn. A hold lasts 60 minutes from the moment Collie takes the
message: after that Collie takes it back and it waits in the inbox. A pane with no profile is typed
blind, as a reply is.

An open dialog, such as a permission card or a question, is held the same way. Nothing goes into
the dialog. Once the dialog is answered, Collie types the message and the receipt reads "typed into
the pane". It waits in the inbox only when the hold runs out first.

A draft in the box holds the message too. Collie never types into a box that holds your own text.
It types the message once the box is empty and the pane idle on two checks in a row. If you send
the draft instead, its turn starts, and Collie types the message after that turn.

While a message waits, its receipt reads `held: draft present` or `held: turn running`, or `held: box
not free` when Collie could not read the box as free. Collie
types it when the box clears or the turn ends, up to 60 minutes. Do not send it again. One clock
runs for both reasons, and a bridge restart keeps the hold and the clock.

Before Collie types a held message, it checks the pane once more. If the pane closed and another
session took its id, the message stays in the inbox as `pane replaced`.

A held message has two ways out before the hour ends. The sender takes it back with
`collie walky cancel <id>` from the pane that sent it. A message sent from the phone is cancelled on
the phone: its line under the box, and its row in the pane's WalkyTalky sheet, carry Cancel while it is
held. The owner of the target pane sees "1 message waits while you type" above the box once it has waited 20 seconds. A tap
opens the WalkyTalky sheet, where each held message has Drop. Either way the message stays in the
inbox, not typed, and the receipt reads `cancelled by sender` or `dropped by the pane's owner`. A
message that was already typed cannot be taken back; the answer says so, and the receipt stands. Only
the sender can cancel. On a crew, a message held on another machine is taken back on that machine. It is not cancelled.

Two messages to one pane are typed one after the other, never into each other. The second waits
while the first is typed, and its receipt stays "queued". A message that still waits after 2
minutes stays in the inbox as `pane busy`.

## Reply, read and check

Answer a message, read your inbox and look up a receipt.

```sh
collie walky reply wt_k3f9x2m8q1a0 --subject "fix-login is merged" "Merged. Thanks."
collie walky inbox
collie walky status wt_n2d8s1v7c4b9
collie walky cancel wt_n2d8s1v7c4b9
```

- `reply <id>` sends to the pane the message came from, as a reply to it. A message from an
  operator has no pane to reply to.
- `inbox <id>` prints one message, its header and then its body, and marks it read. A message
  from an agent ends with its `reply` command.
- `inbox` prints this pane's unread messages and marks them read. `--keep` leaves them unread.
- `inbox --all` prints the last 50 that reached the pane. Outside a pane, it lists every message on
  the machine, and a plain `inbox` is refused.
- `who` lists the panes of your space, and `who --all` lists every pane.
  `who --workspace <repo>[#<branch>]` lists one folder in the space, and `who --here` is the
  default
  ([Send to a space or a folder](#send-to-a-space-or-a-folder)).
- `status <id>` prints the id, then one line per pane. Each line has the state in words and how
  this machine knew the sender: "signed by" a machine, "relayed by the lead", or "this machine". A
  machine that refused a whole broadcast, for example with WalkyTalky off, has one line for all
  its panes, `<member>/all`. A send to a scope adds `to <scope>` under the id and a totals
  line at the end.
- `cancel <id>` takes back a message you sent while it is held. Run it in the pane that sent the
  message. The message stays in the inbox, not typed, and the receipt reads
  `waiting in the inbox, not typed: cancelled by sender`. A message that was already typed prints
  "already typed, nothing to take back" and keeps its receipt. A second `cancel` prints the receipt
  and changes nothing. From another pane it is refused: only the sender can cancel it.

An id that starts with `ak_` is an ask, not a message. `status ak_...` prints the state of that ask,
and `cancel ak_...` takes back 1 to 5 asks at once. `collie walky ask` and `collie walky asks` send
and list asks. They are not messages: your answers come back as one message, with the subject "Answers to
your asks" ([What an agent does](asks.md#what-an-agent-does)).

Every verb takes `--json` for a script.

## Across a crew

In a crew, a message for another machine always goes through the lead. A member sends it to the
lead. The lead types it on its own panes, or passes it on to the machine the address names. The
lead checks the sender's signature against the key it pinned for that machine. The machine that
receives the message then checks the lead's own signature on it. The lead also sends the sender's
certificate with its own word for it, so the receiving machine checks the sender's signature too.

- **`who` on the lead** lists the agent panes of every machine. **`who` on a member** asks the lead
  for the crew's panes, so its list and a `send here` agree. When the lead does not answer, or is
  older than 1.29.0, it lists its own panes, then this line:

  ```text
  other machines: run `collie walky who` on the lead (desk), or use the phone
  ```

- **The outcome comes back to the sender.** The machine that types a message reports the outcome to
  the lead with its crew updates, until the lead confirms it got it. The lead then sends the outcome
  on to the member that sent the message. So `send` on a member waits as it does for a local pane,
  up to 15 seconds, and prints "typed into the pane". `collie walky status <id>` on the member shows
  the same. Until the outcome arrives, a member shows `queued (outcome known on the lead)`, or
  `held: draft present` when the lead passed the hold on, and `send` adds the `check later` line.
  Both mean wait: do not send it again. Under an older lead the outcome never arrives. Then run
  `collie walky status <id>` on the lead, or open the pane on the phone.
- **A slow machine does not hold up a broadcast.** The lead gives each machine 8 seconds. A machine
  that takes longer shows `may have arrived, will not be sent again (member slow)`, and its next
  crew update fills in the outcome.
- **An older machine refuses.** A message to a member older than WalkyTalky gives
  `not sent: older member` at once, with no dial. A member under an older lead gives
  `not sent: older lead`. Run `collie crew update --all` to fix it
  ([Crews](crew.md#messages-between-machines)).
- **The space border across versions.** A lead older than 1.29.0 cannot check the border, so a member
  refuses to send it an agent's message, with `lead older than 1.29.0: update the lead`. A lead checks the
  border itself for a member older than 1.29.0, which cannot. A message from a member older than
  1.29.0 names no space. It passes as before, and its receipt says `legacy`.
- **A subject across versions.** A member older than 1.29.0 gets the message without its subject:
  the lead leaves it out, and the typed line there has no `about` part. The body is the same. A member
  whose lead is older than 1.29.0 sends the message without its subject and prints
  `The subject was left out: the lead of this crew runs a Collie older than 1.29.0.`
- **An ask goes to the lead's Asks.** `collie walky ask` on a member sends the ask to the lead, and the
  answers come back to the session as a message through the lead. An answer to a session whose
  machine is not answering is not sent, and the ask stays open
  ([Asks from any machine](crew.md#asks-from-any-machine)).

The receipt's `verified` field says how the sender was known. `origin` means the sender's own key
was checked. `lead` means the lead checked it, and this machine trusts the lead. `local` means
this machine built the message itself, so it needed no check. `none` means no check is on record. A member sees
`origin` for a message from another member: the lead sends that member's certificate, and the
receiving machine checks the sender's signature against it. A member under an older lead sees `lead`.

## Receipts

```sh
collie walky status wt_n2d8s1v7c4b9
```

Every message has an id (`wt_` and 12 characters) and a receipt. The bridge writes the receipt
before it types anything, so the same id sent twice returns the receipt and types nothing. The ids
it has seen stay in `<stateDir>/walky/seen.json` for a day, even after the log drops a line. Across
a crew, a message whose clock is more than 10 minutes off is refused `stale`.

| State | Printed as | Meaning |
| --- | --- | --- |
| `accepted` | queued, or held with the reason | Logged, not typed yet. `held: draft present` or `held: turn running`: Collie types it when the box clears or the turn ends, up to 60 minutes. Do not send it again |
| `delivered` | typed into the pane | The text went into the pane and was submitted |
| `inbox-only` | waiting in the inbox, not typed | Not typed, for the reason shown: `held past 60 minutes` (a draft, a busy pane or an open dialog outlasted the hold), `cancelled by sender`, `dropped by the pane's owner`, `box not free`, `pane busy`, `pane replaced`, `no terminal`, `bridge restarted`, `resting` (a scope or `all` met a session that rests, printed as "the session rests"; send with `--wake` to type it). It waits in the pane's inbox |
| `refused` | not sent | Not taken, for the reason shown: no such pane, pane replaced, not an agent pane, outside your space, a limit, an older member or lead, a session with its WalkyTalky off, or WalkyTalky off on that machine |
| `expired` | expired | The message expired before delivery and will not be sent |
| `unknown` | may have arrived, will not be sent again | The outcome was not read, a hold was still pending after 60 minutes, or the log lost the record. Collie never sends it again |

The words are what the CLI and the phone show. `--json` and the receipt keep the state names.
`send` exits 0 for `accepted`, `delivered` and `inbox-only`.
It exits 4 for `refused` and 1 for `unknown` or `expired`.

`status`, `reply` and `inbox <id>` exit 3 when the id is unknown here. `status` prints
`no record of <id> on this machine`, `reply` prints `no message <id> on this machine`, and
`inbox <id>` prints `no message <id> for this pane` inside a pane. `collie walky` with no verb, or
with a wrong one, prints the usage and exits 2.

## On the phone

The phone shows a message as a card and sends one from the composer, so you need no terminal.

A message in a pane's Chat appears as a card titled "Message from" and the sender's name (or
"From a program:" and the token's name for a `client` message). The card shows the sender's kind
(`agent`, `operator` or `program`), the message body, and "in reply to" the sender and time of the
message it answers.
A small word says how the sender was known: "signed by" a machine, "relayed by the lead", "this
machine", or "not verified".

The phone names a session by its pane name, the same name every other screen shows. A session you
rename shows its new name on an old message. An address in a message body that names a live pane
reads as that pane's name too. In the WalkyTalky sheet that name is a button that opens the pane. A bare
pane id counts only when one live pane carries it. An address that no live pane holds stays text.
The address and the message id stay on the wire, in the agent's terminal, in `who` and in the CLI.
Where the log does not hold the message a reply answers, the card shows the id.

The card appears only when the log of the machine that owns the pane holds that message. For a pane
on a crew member, the lead reads that member's log. A header that an agent merely prints stays plain
text, with the quiet mark "no log record on this machine"
([Troubleshooting](troubleshooting.md#walkytalky)). The card shows the body from that log at once,
also for a message from another agent that its pane has not read yet.

When the phone cannot read the log, it claims nothing: no card and no mark. This happens on a member
older than 1.23.0, and on a member the lead cannot reach.

Tap the card to open the WalkyTalky sheet on that message. The sheet scrolls to it and marks it, and
its Reply button is next to it.

After a message has waited 20 seconds, a line above the box reads "1 message waits while you type",
or the count. For a running turn it reads "1 message waits for the agent to finish", and for a mix of
reasons "3 messages wait". A line you send in time never shows it: the message goes in by itself. Tap it to open the WalkyTalky sheet. A held message from an agent has
a Drop button there: the hold ends, the message stays in the inbox, and its row reads
`waiting in the inbox, not typed: dropped by the pane's owner`. A held message you sent from the
phone has Cancel instead, on its row and on the line under the box. Its row then reads
`cancelled by sender`. A message that was already typed answers "Already typed. Nothing to take
back." The line and the buttons go when nothing is held any more.

On a Claude Code session linked with the experimental `collie harness link claude` (see
[Send by data](claude-code-on-your-phone.md#send-by-data-optional-experimental)), a message that waits for your text
also has Deliver now: on the line above the box when it is the only one, with "Your text stays in the
box.", and on its row in the sheet. A tap hands that message to the agent at once, and your text stays
in the box as you left it. Its row then reads "Delivered. Your text is still in the box." Deliver now
does not go while the agent works or asks you something; the message keeps waiting, and the line says
why. When the message stopped waiting a moment before your tap (it went in by itself, or was dropped,
cancelled or expired), the line reads "This message no longer waits for your text." and the list is read
again, so the row says what became of it. On a crew, Deliver now is on the machine that owns the pane.

When an agent runs `collie walky` in a tool card, the card wears a small "WalkyTalky" badge. After
`send` or `reply`, one line under it reads "Message to" the pane and the receipt state, for example
"Message to collie-7k2m9p/w54:p1G: typed into the pane". After `inbox <id>`, the message's card shows under
the tool card. Both come from the bridge's log, never from what the command printed. If the log
does not hold the id, the card shows plain output. A message id in Chat text, or in a tool's
output, becomes a small chip when the log holds it, and a tap on the chip opens the WalkyTalky sheet
on that message. Any other id stays plain text. The terminal view marks every row that prints an id
the log holds the same way as the header row.

Each receipt state shows the words in the table above, with the reason after "not sent" and
"waiting in the inbox, not typed".

- **WalkyTalky.** Open a pane's menu and tap "WalkyTalky" to see the messages for that pane, newest
  first. The list holds the messages that reached the pane and the ones the pane sent. A sent message
  reads "Sent to" and the session's name, or the name and "on" the machine, with the receipt state
  in words, and has no "Reply" button. A hold reads in plain words. On a message that reached the pane it is
  "Waiting, because you have unsent text" or "Waiting, because the agent is busy"; on a sent message it is
  "held: that session has unsent text" or "held: that session is busy". A message from an agent has a "Reply" button, and the reply keeps the token of the sender's
  address. A pane on a crew member has the row too, and its list comes from that member's own log. A
  reply from it goes through the lead like any message. An empty sheet says "No messages for this pane
  yet." A machine whose log the phone cannot read says "This machine does not keep messages yet."
- **Send as message.** Write the text, press and hold the Send button, then tap "Send as message".
  The text goes to this pane as a message from you. The phone adds the pane's token to the address,
  so the text reaches the session you are looking at. If another pane has taken the id since, the
  line shows `not sent: pane replaced` and nothing is typed. A pane from a machine older than tokens
  gets the bare address. A line under the box shows "Message to" the pane and the receipt state.
  While it says "queued" or "held", the line follows the receipt and changes to the final word. A
  held message adds "Typed when the box clears or the turn ends, up to 60 minutes. Do not send it
  again." Tap "Dismiss" to clear the line. A plain tap on Send still sends the text as before.
- **Message all agents.** On the Crew page, tap "Message all agents". Write the text, pick "Send
  to" (`All machines` or one machine) and tap "Send message". The sheet then asks
  "Message 5 agents on 2 machines?" with the count for that choice. The count leaves out machines
  the lead cannot reach. Tap "Send" to send, or "Back". The sheet lists the shell panes it skips.
  Panes that rest sit under "Resting, not woken": they get the message in their inbox only. Turn on
  "Wake them too" to type it into them as well, and the count follows. It shows "Agents reached" and one receipt per target, each named by its session. The receipt for the whole broadcast reads
  "every machine". A line "Not sent on this machine" counts the recent refusals per reason. A
  device that may not send sees "This device may not send messages." under the button.

## Install the skill

An agent uses WalkyTalky only when it knows how. Collie writes the skill that teaches it into
your agents' own skills folders.

The skill is a short text. It teaches the agent the `collie walky` verbs, how to read the header
of a message, and when not to send. It also teaches the agent to leave an open question for you as an ask with
`collie walky ask`, with one example, the rules and the way to close an ask, and to read what a
trick asks of it with `collie trick skill <id>`. A copy installed before this text read as stale until the next
`collie skill sync`. An agent keeps only the skill's name and its one-line description in its prompt.
It reads the rest when it opens the skill.

After each update, Collie installs the skill into every harness it finds on this machine, and
keeps each copy current. A rollback and a switch of release line do the same with the build they
go to. Collie finds a harness by its config folder, for example `~/.codex`. For Claude Code, each
profile folder that exists gets the skill.

Run the same step by hand at any time, for example right after a fresh install:

```sh
collie skill sync
```

It prints one line for each file it installed or updated, and one line for each file it refused.
It prints nothing when every copy is current. `--dry-run` shows the changes and writes nothing.
`--json` prints the result for a script.

For a harness that Collie did not find, name it. Collie then creates the file:
`claude`, `codex`, `opencode`, `pi`, `omp` or `gemini`.

```sh
collie skill install claude
```

`collie skill install all` installs into every harness whose config folder exists. A running agent
reads its instructions at start, so restart it after an install.

Only `collie update`, `collie skill install`, `collie skill sync` and a change of the Asks switch
write those files. No bridge start touches them. The skill holds the Asks section only while
Asks is on ([Turn Asks on or off](asks.md#turn-asks-on-or-off)).

### Where the skill goes

Each harness gets the file `collie-walky-talky/SKILL.md` in its own skills folder. Collie owns
that file and replaces it as a whole.

| Harness | Skills folder |
| --- | --- |
| Claude Code | `~/.claude/skills`. Every Claude profile that Collie reads gets the same folder. So does the folder that `CLAUDE_CONFIG_DIR` names, when it is an absolute path where you run the install. |
| Codex | `$CODEX_HOME/skills`, else `~/.codex/skills`. Codex reads it from version 0.150.0. |
| opencode | `$XDG_CONFIG_HOME/opencode/skills`, else `~/.config/opencode/skills` |
| pi | `$PI_CODING_AGENT_DIR/skills`, else `~/.pi/agent/skills` |
| omp | `~/.omp/agent/skills` |
| Gemini CLI | `~/.gemini/skills`. Gemini CLI reads it from version 0.26.0. |
| Antigravity | none of its own. It reads `~/.gemini/skills`, so `collie skill install gemini` covers it. |
| Grok | none of its own. It reads `~/.claude/skills`, so `collie skill install claude` covers it. |
| Muse | none of its own. It reads `~/.claude/skills` and `$CODEX_HOME/skills`, so the Claude or the Codex install covers it. |
| Any other | none. `collie skill print generic` prints the skill as a block. Paste it by hand. |

Codex needs version 0.150.0 or later and Gemini CLI needs 0.26.0 or later to read the skill. An
older one still gets each message: the line typed into its pane names the command that reads the
message and the command that answers it. Update the agent to give it the whole skill.

A folder variable such as `CODEX_HOME`, `PI_CODING_AGENT_DIR` or `XDG_CONFIG_HOME` counts only
when it is an absolute path. Otherwise Collie uses the default folder.

Collie never writes to the shared folder `~/.agents/skills`. Several harnesses read it, and each
would then list the skill twice. opencode also reads `~/.claude/skills`. With both copies there,
it shows the skill once and logs a note about the second copy.

Collie 1.28.2 and earlier put the skill as a block into a shared instruction file instead:
`AGENTS.md` for Codex, opencode and pi, and `~/.gemini/GEMINI.md` for Gemini CLI. The block was
part of every prompt. `collie skill sync` and `collie skill install` now cut that block out, but
only after the skill file is in place. They remove only the text between these two lines, and the
blank line that the old install put before it. Every other line stays as you wrote it, CRLF line
ends too. A file that held nothing but the block is removed.

Before the first cut, Collie keeps a copy of the whole file as it was:
`<file>.collie-pre-skill-move`, for example `~/.codex/AGENTS.md.collie-pre-skill-move`. It writes
that copy once and never replaces it. The output line of the cut names it.

```
<!-- collie:walky-talky v2 begin -->
<!-- collie:walky-talky v2 end -->
```

Collie keeps a copy of a file as `<file>.collie-backup` before its first change. It refuses a
symlinked file, a file it cannot read, and a skill file that Collie did not write. It leaves the
file with the old block as it is in these cases:

- the markers are damaged, or appear more than once
- the text between the markers was edited by hand
- the file is a symlink, cannot be read, or is not valid UTF-8
- the skill went to another folder than the one the file is in. This is opencode with
  `XDG_CONFIG_HOME` set: the skill goes under that folder, and the block in
  `~/.config/opencode/AGENTS.md` stays.

`collie skill sync`, `collie skill install`, `collie skill status` and `collie doctor` then name
the file. Remove the block by hand, from the first begin marker to the last end marker. Such a
file does not make `sync` or `install` fail, because the skill file is in place. Only an error
while Collie writes makes them exit with code 1. A second install changes no bytes.

### Check the skill

```sh
collie skill status
```

Each target is one of these.

- `installed`: the file matches this build.
- `stale`: it differs from this build. The next update brings it up to date, or run
  `collie skill sync` now.
- `absent`: the harness is not on this machine, the sync is off, or you uninstalled the skill
  there. This is never a problem.
- `refused`: Collie will not touch it, for example because it is a symlink.

`collie skill status` also notes an old block that is still in an instruction file.

`collie skill status --check` prints nothing and exits with code 3 when any installed copy is
stale, or an old block is still in place. A new Collie version alone does not make a copy stale.
Only a change to the skill text, or to the path of the `collie` binary it names, does.

`collie doctor` shows the same answer as the `skill-walky-talky` check. With
`COLLIE_SKILL_SYNC=off`, `collie update` writes nothing and prints one note when the new build
carries a newer skill.

### Take the skill out again

```sh
collie skill uninstall all
```

This removes each skill file, and cuts out an old block that is still in an instruction file. It
leaves the rest of each file untouched.

Collie records the uninstall under its state directory, so the next update does not put the skill
back. `collie skill install <harness>` removes that record again.

## Turn it off for one session

```sh
collie walky off
collie walky on
```

Run `off` inside the agent's own pane, or use the WalkyTalky switch at the top of the session's
WalkyTalky sheet on the phone. From then on, no other agent can message that session, and
the session cannot message other agents. Your own messages still reach it from the phone. `on` turns it back. Both print one line and exit 0, and a second `off`
changes nothing. With two Collie instances on one multiplexer, the command sets both. The phone
sets the instance it is connected to, and across a crew the machine that owns the pane. While the
session is off, the pane menu's WalkyTalky row reads "WalkyTalky off".

- **An agent's message to that session is refused.** Nothing is typed and nothing waits in its
  inbox. The sender reads
  `not sent: walky talky off. This session takes messages from its operator only. Ask your operator.`
- **A message from that session is refused.** The agent reads
  `not sent: your walky talky is off. Turn it on: collie walky on`.
- **A message that was already queued or held is checked again.** It is refused the same way
  before it is typed, and it leaves the inbox.
- **`who` marks the session** with `, walky off` after STATE. Inside an off session, `who` ends
  with `Your walky talky is off. Turn it on: collie walky on`.
- **The switch belongs to one session in one pane.** It stays through a bridge restart and an agent
  restart in the same open pane. It ends when the pane closes, so a new session in that pane
  starts on.

> A bridge that is down for more than about 30 seconds forgets which session held each pane. The
> panes then start on again.

The session itself can also turn the switch on again. The switch keeps other agents out. It is not
a lock against the agent in that pane.

## Limits and switches

What WalkyTalky refuses, and how to turn it off.

```sh
# in .env, then run `collie restart`
COLLIE_WALKY=off
```

`COLLIE_WALKY=off` makes this machine refuse every message for its panes, as `not sent: off`. The
CLI on that machine still sends.

`COLLIE_SKILL_SYNC=off` stops `collie update` from writing the skill. The update then only prints a
note when an installed copy is behind, and `collie skill install` and `collie skill sync` still
work by hand.

These are the limits that stay on. Each bridge counts them for its own panes, on this machine:

| Limit | Refused as |
| --- | --- |
| 30 messages per sender in 10 minutes. A sender is its kind, machine and pane, never its label. The Asks page's "Tell all sessions now" counts in a budget of its own, so it never uses up the one your answers go out on | `rate limit` |
| Your broadcast to `all` or `<member>/all` counts one message per pane it reaches | `rate limit` |
| 12 messages in 10 minutes between the same two panes, either direction. `COLLIE_WALKY_PAIR_LIMIT` (`walky_pair_limit` in the `[bridge]` section of the config file) sets it, from 1 to 100, and each machine counts for itself | `pair limit` |
| On a lead, 60 messages in 10 minutes from one machine, all its panes together | `rate limit` |
| A body over 4,000 characters, after control bytes are removed | `body over 4,000 characters` |
| A reply chain deeper than 4 replies. Stops runaway reply loops; start a new thread with `send` when useful work remains | `thread depth` |
| An agent's message to a pane outside its space, to `all` or `<member>/all`, or to a folder of another space, with no `--outside` and no reply to that pane | `outside your space` |
| A message to the sender's own pane | `that is your own pane` |
| A reply to a message this pane never received | `unknown reply` |
| A pane id that two sessions on one machine both use, in an address with no token | `ambiguous pane` |
| An address whose token names a pane that closed, and another pane holds the id now | `pane replaced` |
| A reply whose sender pane closed, now sits in another session, or holds a new token | `sender gone` |
| An agent's message to a session that turned its WalkyTalky off | `walky talky off` |
| An agent's message from a session that turned its WalkyTalky off | `your walky talky is off` |

- **Collie never answers a message on its own**, and never answers a dialog with one. A send over an
  open dialog is held: nothing enters the dialog, the message is typed after the dialog is answered,
  and it waits in the inbox only if the 60-minute hold runs out.
- **A reply goes back to the pane that sent the message.** Collie finds that pane from the session
  and pane the bridge logged. The address in the reply plays no part. One case differs: your reply
  from the phone to a message that only a member's log holds. The address then takes the reply to
  that member, and the member's log finds the pane.
- **A reply past depth 4 stops the chain, not the work.** The fifth `reply` in a row is refused
  with `not sent: thread depth. To go on, start a new thread: collie walky send <address> "<text>"`.
  When an open question or a result someone is waiting on still remains, start a new thread with
  `collie walky send <address> "<text>"` to the same address from `who`, and write a self-contained
  body that names the earlier message (for example `continuing wt_k3f9x2m8q1a0`) with a short recap.
  The rate and pair limits still apply, and a thread that is only "thanks" or "got it" still ends
  there.
- **The refusals are counted**, per reason, in `<stateDir>/walky/refusals.json`, with no body and
  no sender. `collie doctor` shows them in the row `walky-refusals`. The Crew page shows them under
  a broadcast.

## When a message does not arrive

Find the receipt, then follow the symptom. `collie walky status <id>` prints the receipt.

- **`not sent: pane replaced`, or no such pane.** The address is old or wrong. Run `collie walky who`
  and copy ADDRESS again ([Read the who table](#read-the-who-table), [Addresses](#addresses)).
- **`held: draft present` or `held: turn running`.** The pane is busy. Collie types the message when
  the box clears or the turn ends. Do not send it again ([Into a busy pane](#into-a-busy-pane)).
- **`waiting in the inbox, not typed`.** The receipt names the reason. The pane's agent reads the
  message with `collie walky inbox` ([Receipts](#receipts)).
- **`not sent: older member` or `not sent: older lead`.** One machine of the crew is too old. Run
  `collie crew update --all` ([Across a crew](#across-a-crew)).
- **`not sent: outside your space`.** The target pane is in another space. Use `here`, reply to a
  message that pane sent, or add `--outside` when you asked for it
  ([Leaving your space](#leaving-your-space)). Two machines share a space only when it has the same
  name on both, so name an unnamed space ([Your space](#your-space)).
- **`not sent: unreachable`.** The lead cannot reach that machine. Collie does not retry it
  ([Send to a space or a folder](#send-to-a-space-or-a-folder)).
- **`not sent: walky talky off`.** That session takes messages from you only. Pass the message on
  yourself ([Turn it off for one session](#turn-it-off-for-one-session)).
- **`not sent: thread depth`.** The reply chain reached 4 replies. If useful work remains, start a
  new thread with `collie walky send <address> "<text>"` to the same address from `who`, with a
  self-contained body naming the earlier message and a short recap; otherwise end the thread there
  ([Limits and switches](#limits-and-switches)).
- **`not sent: off`, `rate limit` or `pair limit`.** A switch or a limit refused it
  ([Limits and switches](#limits-and-switches)).
- **The message is typed and the agent does nothing.** The agent may not have the skill yet
  ([Install the skill](#install-the-skill)).

[Troubleshooting](troubleshooting.md#walkytalky) lists more symptoms, each with its fix.

## How it works

A local socket and a log, with no password.

The bridge listens on a local socket, `<stateDir>/walky/sock`, mode 0600. The CLI sends one request
and reads one answer. It carries no password: only your own user can open the socket. The log lives in
`<stateDir>/walky/`. It keeps 7 days and at most 2,000 lines, with up to 200 unread messages per pane.

Each pane's token lives in `<stateDir>/walky/instances.json`, mode 0600. The bridge looks at its
panes every 10 seconds. A pane it has not seen for 30 seconds loses its token, and its inbox goes
with it, read or not. A pane that comes back after that gets a new token and an empty inbox. A
bridge restart inside 30 seconds keeps the tokens; a reboot gives every pane a new one. The inbox
belongs to the pane and its token, so a new session that takes an old pane id never reads the old
messages.

Across a crew, a message rides the crew link that already exists, through the lead. A member posts
it to the lead. The lead posts it to the member that owns the pane. The lead then pushes each
outcome back to the sender's machine, on `POST /crew/v1/walky/outcomes`. The phone reads a member
pane's list through the lead, which forwards the read to that member. A member keeps the
outcomes it reports in memory until the lead acks them, and drops them after 10 minutes. The routes
are in [`CREW_PROTOCOL.md` §21](../CREW_PROTOCOL.md).

> **Note.** An agent runs as your user, so it can open the socket and could claim another pane.
> The receipt and the log protect the phone's card against a header typed on the screen. On a crew,
> the signature protects a message between machines. Nothing protects you from a local agent that
> lies about its own pane. A pane token tells panes apart and proves nothing: `who` prints it to
> every agent ([Security](security.md#walkytalky)).

On Windows the local Unix socket is not available yet, so the `collie walky` CLI prints
`walky talky needs a Unix socket on this host` and agent-to-agent CLI sends do not run there.
Operator messages from the phone and a program's `send`-token messages (typed inline, up to
1,000 characters) still work on Windows.
