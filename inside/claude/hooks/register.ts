import type { EngineInterface, PromptSubmitResult, Register } from 'claude-code'

import {
  actionOf,
  answerResult,
  askIdOf,
  COMMAND_SETTLE_MS,
  commandHold,
  DOWN_RETRY_MS,
  draftEvent,
  draftStateEvent,
  DRAFT_REFUSAL,
  DROPPED,
  failDetail,
  failedEvent,
  holdsDraft,
  helloBody,
  isTargetFile,
  NO_PID,
  NOT_MINE_RETRY_MS,
  notMineWaitMs,
  parseCommand,
  parseHelloAnswer,
  phoneAnswerWord,
  POLL_WAIT_MS,
  QUESTION_RETRY_MS,
  QUESTION_TOOL,
  remember,
  REQUEST_MS,
  RESCAN_MS,
  rowEvent,
  seen,
  selfOfStat,
  socketOfTarget,
  STATE_RETRY_MS,
  stateLost,
  TARGETS_MAX,
  targetsDir,
  turnEvent,
  turnIdOf,
  waitOf,
  wordsOf,
  type AnswerCommand,
  type Answers,
  type Command,
  type TurnWord,
} from './core'

// The Collie mod (M99 spec 02). It speaks Collie's inside wire to every Collie bridge on this machine:
// it says hello, takes a prompt or a WalkyTalky message and submits it as the person's own words,
// runs a slash command by its name, reports turns and stored rows as wake events (never their text), and
// answers an open permission dialog or an open question with the phone's answer while the dialog stays
// open at the desk.
//
// What it never does: call anything that runs a completion, start a host command, write a file, or hold
// a tool call in `tool.check` (that hides the desk dialog). The one tool call it hears is the agent's own
// question to the person, and it opens the desk dialog first. Collie's guard test reads this folder for
// those names. With no bridge, or no answer in time, every hook does exactly what the engine would do.

type $ = EngineInterface

/** How the mod reaches the bridge: plain HTTP over the bridge's Unix socket. */
const BASE = 'http://collie'

/** One bridge's socket and where the mod stands with it. Module state: a reload starts it over. */
interface Link {
  readonly socket: string
  part: string | null
  state: 'new' | 'mine' | 'not-mine' | 'down' | 'gone'
  retryAt: number
  failures: number
  /** Bumped on every hello, so an old poll loop of this link stops when a new one starts. */
  loop: number
  /** A hello of this link is on the wire: a second one waits for the next rescan. */
  greeting: boolean
  /** The count of the last draft word and turn word this link's bridge took, under its current part. */
  saidDraft: number | null
  saidTurn: number | null
  /** The part the state words are being said to now, or null: one saying per part at a time. */
  sayingFor: string | null
  /** A retry of the state words is waiting on its timer; how many retries this failure has had. */
  retryWaiting: boolean
  retries: number
  /** How many `no-pid` answers came in a row: the step of the short ladder the next one takes. */
  noPid: number
}

const links = new Map<string, Link>()
let rescanning = false
/** Whether this environment runs the rescan timer. A reload is a new environment, with its timers dropped. */
let ticking = false
/**
 * The count of this module's state words (M100 spec 05): each new turn word or draft word takes the next
 * number, and a word said again keeps its own, so the bridge can drop a word older than one it took. A
 * reload starts it over, with a new hello and so a new part id, whose count the bridge starts over too.
 */
let wordCount = 0

/**
 * The main turn as this module last saw it: its start or its end, as the wake event that said so. Null
 * before the first turn. A link that went down and came back binds a new part, and the bridge knows no
 * turn for it; the last word is said again after each hello, so a send during that turn is still held.
 */
let turnWord: TurnWord | null = null

/**
 * Whether the prompt box holds a draft, as this module last saw it, or null before it knows. Only the
 * boolean is ever sent (`draft.state`), on each flip and after each hello, so Collie holds a WalkyTalky
 * message while the person writes (M99 spec 05, decision of 2026-11-13).
 */
let draftWord: { readonly present: boolean; readonly seq: number } | null = null

/** The count of a new state word. A new word starts every link's retry ladder over: the bound is per word. */
function nextWord(): number {
  wordCount += 1
  for (const link of links.values()) link.retries = 0
  return wordCount
}

/** Take a new draft word when the box flipped; the same word keeps its count. */
function setDraft(present: boolean): void {
  if (draftWord?.present !== present) draftWord = { present, seq: nextWord() }
}

/**
 * Note the box's text after a change, and say the state words a bridge has not taken yet: a flip, or a
 * word whose post failed (its dedupe is per bridge, on what the bridge took, never on what was tried).
 * Never throws.
 */
function noteDraft($: $, text: string): void {
  setDraft(holdsDraft(text))
  sayAll($)
}

/** Say the state words each bound link's bridge has not taken yet. */
function sayAll($: $): void {
  for (const link of links.values()) if (link.state === 'mine' && link.part !== null) void sayState($, link)
}

/** The next state word this link's bridge has not taken, the box first (a turn word may release a held message), or null. */
function unsaid(link: Link, part: string): { readonly body: string; readonly took: () => void } | null {
  const draft = draftWord
  if (draft !== null && link.saidDraft !== draft.seq) return { body: draftStateEvent(part, draft.present, draft.seq), took: () => void (link.saidDraft = draft.seq) }
  const turn = turnWord
  if (turn !== null && link.saidTurn !== turn.seq) return { body: turnEvent(part, turn), took: () => void (link.saidTurn = turn.seq) }
  return null
}

/** The most posts one saying makes before it hands the rest to the retry ladder. */
const SAY_ROUNDS = 4

/**
 * Say the state words this link's bridge has not taken, one post at a time. A post that failed (no answer
 * in time, a 429, a 5xx) is said again after {@link STATE_RETRY_MS}, then no more until the next word,
 * the next edit of the box or the next hello: the bridge reads a word it has not heard for a while as
 * unknown and takes the screen road, so a give-up costs a road, never a stuck send. Never throws.
 */
async function sayState($: $, link: Link): Promise<void> {
  const part = link.part
  if (part === null || link.sayingFor === part || link.retryWaiting) return
  link.sayingFor = part
  try {
    // Bounded: each round takes one word. Words that keep coming during slow posts can outlast the
    // rounds; a call made meanwhile returned at once (`sayingFor`), so the exit schedules one follow-up
    // through the same ladder, and the word is said without waiting for another event.
    for (let round = 0; round < SAY_ROUNDS; round += 1) {
      if (link.state !== 'mine' || link.part !== part) return
      const next = unsaid(link, part)
      if (next === null) {
        link.retries = 0
        return
      }
      const answer = await post($, link, next.body)
      // A new hello (a 410 included) said every word again under its own part.
      if (link.part !== part) return
      if (stateLost(answer?.status ?? null)) {
        retryLater($, link)
        return
      }
      next.took()
    }
    if (link.state === 'mine' && link.part === part && unsaid(link, part) !== null) retryLater($, link)
  } catch {
    // An engine fault: the next word, edit or hello says it again.
  } finally {
    if (link.sayingFor === part) link.sayingFor = null
  }
}

/** Schedule the next retry of the state words, while the ladder lasts. */
function retryLater($: $, link: Link): void {
  const wait = STATE_RETRY_MS[link.retries]
  if (wait === undefined) return
  link.retries += 1
  link.retryWaiting = true
  $.clock.after(wait, () => {
    link.retryWaiting = false
    void sayState($, link)
  })
}

const TAKEN = { plugin: 'collie', key: 'taken' } as const
/** The read and write of the taken list, one at a time: two commands must not both read it before either writes. */
let marking: Promise<unknown> = Promise.resolve()

type Answer = { status: number; text: string }

/**
 * One request to a bridge, with a time limit: a bridge that stopped answering (a frozen process) must
 * never hang a poll loop or a hook. Null for no answer in time, a refused connection, or an abort.
 * `$.http.fetch` takes no signal, so the call is raced against a timer and the signal; a late answer is dropped.
 */
async function send($: $, socket: string, path: string, body: string | null, limitMs: number, signal?: AbortSignal): Promise<Answer | null> {
  if (signal?.aborted === true) return null
  const init = body === null
    ? { method: 'GET', socketPath: socket }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body, socketPath: socket }
  const call = $.http.fetch(`${BASE}${path}`, init).then(
    (response): Answer | null => ({ status: response.status, text: response.text }),
    () => null,
  )
  // A timer, not a `$.clock.sleep`: a sleep would spend the hook's own budget while it waits.
  let end: (value: null) => void = () => undefined
  const stopped = new Promise<null>((resolve) => {
    end = resolve
  })
  const timer = $.clock.after(limitMs, () => end(null))
  const onAbort = (): void => end(null)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([call, stopped])
  } finally {
    timer.cancel()
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Post one event to a link; a 410 means the bridge forgot the part, so the link says hello again. */
async function post($: $, link: Link, body: string, signal?: AbortSignal): Promise<Answer | null> {
  const answer = await send($, link.socket, '/v1/event', body, REQUEST_MS, signal)
  if (answer?.status === 410) {
    link.part = null
    link.state = 'down'
    link.retryAt = 0
    void hello($, link)
  }
  return answer
}

/** Post a wake event (built per part) to every bridge that owns this session's pane. Never awaited by a hook. */
function wakeAll($: $, build: (part: string) => string | null): void {
  for (const link of links.values()) {
    if (link.state !== 'mine' || link.part === null) continue
    const body = build(link.part)
    if (body !== null) void post($, link, body)
  }
}

async function markerEnv($: $): Promise<Record<string, string>> {
  const values: [string, string | undefined][] = [
    ['TMUX_PANE', await $.env.get('TMUX_PANE')],
    ['TMUX', await $.env.get('TMUX')],
    ['TERN_PANE', await $.env.get('TERN_PANE')],
    ['TERN_PANE_SOCKET', await $.env.get('TERN_PANE_SOCKET')],
    ['ZELLIJ_PANE_ID', await $.env.get('ZELLIJ_PANE_ID')],
    ['ZELLIJ_SESSION_NAME', await $.env.get('ZELLIJ_SESSION_NAME')],
    ['HERDR_PANE_ID', await $.env.get('HERDR_PANE_ID')],
    ['HERDR_SOCKET_PATH', await $.env.get('HERDR_SOCKET_PATH')],
    ['HC_TERMINAL_ID', await $.env.get('HC_TERMINAL_ID')],
    ['HC_TERMINAL_SOCKET', await $.env.get('HC_TERMINAL_SOCKET')],
    ['REX_BLOCK', await $.env.get('REX_BLOCK')],
    ['REX_SERVER', await $.env.get('REX_SERVER')],
  ]
  const env: Record<string, string> = {}
  for (const [name, value] of values) if (value !== undefined && value !== '') env[name] = value
  return env
}

async function partVersion($: $): Promise<string | null> {
  try {
    const manifest = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

async function helloText($: $): Promise<string | null> {
  let self: { pid: number; start: number } | null = null
  try {
    self = selfOfStat(await $.fs.read('/proc/self/stat'))
  } catch {
    self = null
  }
  const session = await $.session.id().catch(() => null)
  // No /proc (macOS): the mod has no other way to its pid, so the hello names none and the bridge takes
  // the pid this session's own hook edges named (WIRE.md). No pid and no session: nothing to place it by,
  // and the screen path stays.
  if (self === null && session === null) return null
  const version = await $.session.version().catch(() => null)
  return helloBody({
    harnessVersion: version?.version ?? null,
    partVersion: await partVersion($),
    session,
    cwd: await $.session.cwd().catch(() => null),
    pid: self?.pid ?? null,
    pidStartTime: self?.start ?? null,
    env: await markerEnv($),
  })
}

/** Say hello on one link; on "mine" start its poll loop. */
async function hello($: $, link: Link): Promise<void> {
  const now = await $.clock.now()
  if (link.state === 'gone' || link.greeting || now < link.retryAt) return
  link.greeting = true
  try {
    await greet($, link, now)
  } finally {
    link.greeting = false
  }
}

async function greet($: $, link: Link, now: number): Promise<void> {
  link.loop += 1
  const loop = link.loop
  const body = await helloText($)
  if (link.loop !== loop) return
  if (body === null) {
    link.state = 'not-mine'
    link.noPid = 0
    link.retryAt = now + NOT_MINE_RETRY_MS
    return
  }
  const answer = await send($, link.socket, '/v1/hello', body, REQUEST_MS)
  // A newer hello (or the link's end) came while this one was on the wire: its answer is stale.
  if (link.loop !== loop) return
  const parsed = answer === null ? null : parseHelloAnswer(answer.status, answer.text)
  if (parsed === null) {
    link.noPid = 0
    down($, link, now)
    return
  }
  if (!parsed.mine) {
    notMine($, link, now, loop, parsed.reason)
    return
  }
  link.state = 'mine'
  link.part = parsed.part
  link.failures = 0
  link.noPid = 0
  // A new part knows no word: every state word is said again, the box first, then the turn (unsaid).
  link.saidDraft = null
  link.saidTurn = null
  link.retries = 0
  link.retryWaiting = false
  const box = await $.prompt.read().catch(() => null)
  if (box !== null) setDraft(holdsDraft(box.text))
  if (link.loop !== loop) return
  await sayState($, link)
  $.clock.after(0, () => poll($, link, loop))
}

/**
 * The bridge said "not mine". Most reasons leave it alone for five minutes (or until the next session start).
 * `no-pid` is asked again soon, on the ladder of {@link NO_PID_RETRY_MS}: on macOS the hello is said in
 * process at the session start, before the hook edge that names the session has reached the bridge, so
 * its first answer is usually that one. The ask is a timer, as for a link that is down: the rescan comes
 * only once a minute, and nothing else calls a hello for a link that is quiet. The timer asks only if the
 * link is still waiting on this very hello: a newer hello, a session start or a bridge that stopped ends it.
 */
function notMine($: $, link: Link, now: number, loop: number, reason: string): void {
  const wait = notMineWaitMs(reason, link.noPid)
  link.state = 'not-mine'
  link.part = null
  link.retryAt = now + wait
  link.noPid = reason === NO_PID ? link.noPid + 1 : 0
  if (wait >= NOT_MINE_RETRY_MS) return
  $.clock.after(wait, () => {
    if (link.loop === loop && link.state === 'not-mine') void hello($, link)
  })
}

/**
 * The link is down: no part on it until a hello binds one again, at `retryAt`. The hello is scheduled
 * for then, not left to the next rescan: while the link is down, turn events do not reach the bridge,
 * and a rescan can be a minute away. The hello says the turn again (greet).
 */
function down($: $, link: Link, now: number): void {
  link.state = 'down'
  link.part = null
  const wait = DOWN_RETRY_MS[Math.min(link.failures, DOWN_RETRY_MS.length - 1)] ?? 60_000
  link.retryAt = now + wait
  link.failures += 1
  $.clock.after(wait, () => hello($, link))
}

/** One long poll of a link, then the next. A newer hello on the link ends this loop. */
async function poll($: $, link: Link, loop: number): Promise<void> {
  if (link.loop !== loop || link.state !== 'mine' || link.part === null) return
  const part = link.part
  const answer = await send($, link.socket, `/v1/next?part=${encodeURIComponent(part)}&wait=${String(POLL_WAIT_MS)}`, null, POLL_WAIT_MS + REQUEST_MS)
  if (link.loop !== loop) return
  if (answer === null || answer.status >= 500) {
    down($, link, await $.clock.now())
    return
  }
  if (answer.status === 410) {
    link.part = null
    link.state = 'down'
    link.retryAt = 0
    void hello($, link)
    return
  }
  if (answer.status === 200) {
    const command = parseCommand(answer.text)
    if (command !== null) void handleSafely($, link, part, command)
  }
  // A 429 waits a second; everything else polls again at once.
  $.clock.after(answer.status === 429 ? 1000 : 0, () => poll($, link, loop))
}

/**
 * {@link handle}, where a throw is reported as the command's failure, never lost: reason `error`, and the
 * error's class and message as the detail, never the command's text (`failDetail`).
 */
async function handleSafely($: $, link: Link, part: string, command: Command): Promise<void> {
  try {
    await handle($, link, part, command)
  } catch (cause) {
    await post($, link, failedEvent(part, command.id, 'error', failDetail(cause, wordsOf(command))))
  }
}

/** Whether the id is new; it is remembered in the same step. One step at a time across all links. */
async function firstTime($: $, id: string): Promise<boolean> {
  const step = marking.then(async () => {
    const held = await $.state.get(TAKEN)
    if (seen(held.value, id)) return false
    await $.state.set(TAKEN, remember(held.value, id))
    return true
  })
  marking = step.catch(() => undefined)
  return step
}

/** How many slash commands run or hold a panel open now: the person's own, and the phone's. */
let openCommands = 0

/**
 * Run a slash command as the engine runs the person's own: the box and its draft are not touched. One that
 * cannot run by its name is `dropped` with nothing run, and the bridge types it on the screen. The engine
 * refuses at once or not at all, so a command still going after {@link COMMAND_SETTLE_MS} is sent.
 */
async function runCommand($: $, link: Link, part: string, id: string, command: { readonly name: string; readonly args: string }): Promise<void> {
  const listed = await listedCommands($)
  const hold = commandHold(command.name, listed, openCommands > 0)
  if (hold !== null) {
    await post($, link, failedEvent(part, id, DROPPED, hold))
    return
  }
  openCommands += 1
  const run = $.command.run({ command: command.name, args: command.args }).then(
    () => null,
    (cause: unknown) => ({ cause }),
  ).finally(() => {
    openCommands -= 1
  })
  const refused = await Promise.race([run, pause($, COMMAND_SETTLE_MS).then(() => null)])
  await post($, link, refused === null ? JSON.stringify({ part, kind: 'sent', cmd: id }) : failedEvent(part, id, 'submit', failDetail(refused.cause, command.args)))
}

/** The names of the commands the person can run now, or null on a Claude Code that cannot list them. */
async function listedCommands($: $): Promise<readonly string[] | null> {
  try {
    return (await $.command.list()).map(({ name }) => name)
  } catch {
    return null
  }
}

/** Wait on a timer, or until the signal aborts. Not a `$.clock.sleep`: see {@link send}. */
function pause($: $, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const timer = $.clock.after(ms, () => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    })
    const onAbort = (): void => {
      timer.cancel()
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Act on one command, once. The id is remembered in `$.state`, which a reload keeps. */
async function handle($: $, link: Link, part: string, command: Command): Promise<void> {
  if (!(await firstTime($, command.id))) return
  await post($, link, JSON.stringify({ part, kind: 'taken', cmd: command.id }))
  const action = actionOf(command)
  if (action.do === 'refuse') {
    await post($, link, JSON.stringify({ part, kind: 'failed', cmd: command.id, reason: action.reason }))
    return
  }
  if (action.do === 'run') {
    await runCommand($, link, part, command.id, action)
    return
  }
  if (action.do === 'read-draft') {
    const box = await $.prompt.read()
    await post($, link, draftEvent(part, command.id, box))
    return
  }
  if (command.kind === 'mail' && command.overDraft !== true) {
    // Another agent's words never go in over the person's draft (spec 05): the box is read right before
    // the submit, and a draft, or a box that cannot be read, sends the message back with nothing submitted.
    // Deliver now (`overDraft`) is the person's own choice: the box is not read, and the submit leaves it.
    const box = await $.prompt.read().catch(() => null)
    if (box === null || holdsDraft(box.text)) {
      if (box !== null) noteDraft($, box.text)
      await post($, link, JSON.stringify({ part, kind: 'failed', cmd: command.id, reason: DRAFT_REFUSAL }))
      return
    }
  }
  // As the person's own words (decision 7). It resolves when the turn starts, not when it ends. Only
  // the submit is inside the try: a fault after it must never read as a submit that failed.
  let result: PromptSubmitResult
  try {
    result = await $.prompt.submit({ text: action.text, asUser: true })
  } catch (cause) {
    // The contract does not say a rejected submit entered nothing: the bridge reads it as "may have arrived".
    await post($, link, failedEvent(part, command.id, 'submit', failDetail(cause, action.text)))
    return
  }
  // A drop is the contract's "the prompt did not enter" (a hook's refusal, a settings hook's block, the
  // engine's own). Its reason goes along as the detail, checked like an error's.
  const word = result.drop === undefined
    ? JSON.stringify({ part, kind: 'sent', cmd: command.id })
    : failedEvent(part, command.id, DROPPED, failDetail(result.drop, action.text))
  await post($, link, word)
}

/** Read the hook target folder and say hello to every bridge not linked yet, or due again. */
async function rescan($: $): Promise<void> {
  if (rescanning) return
  rescanning = true
  try {
    const dir = targetsDir(await $.env.get('HOME'), await $.env.get('XDG_STATE_HOME'))
    if (dir === null) return
    const entries = await $.fs.list(dir).catch(() => [])
    const sockets = new Set<string>()
    for (const entry of entries.filter((item) => item.kind === 'file' && isTargetFile(item.name)).slice(0, TARGETS_MAX)) {
      const socket = socketOfTarget(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))
      if (socket !== null) sockets.add(socket)
    }
    for (const [socket, link] of links) {
      if (sockets.has(socket)) continue
      // A bridge that stopped: its loop ends at the next turn of it.
      link.state = 'gone'
      link.loop += 1
      links.delete(socket)
    }
    for (const socket of sockets) {
      const link = links.get(socket) ?? { socket, part: null, state: 'new', retryAt: 0, failures: 0, loop: 0, greeting: false, saidDraft: null, saidTurn: null, sayingFor: null, retryWaiting: false, retries: 0, noPid: 0 }
      links.set(socket, link)
      if (link.state !== 'mine') await hello($, link)
    }
  } finally {
    rescanning = false
  }
}

/** Start, or start again: every link says hello now, "not mine" ones included. */
function start($: $): void {
  for (const link of links.values()) {
    link.retryAt = 0
    link.noPid = 0
  }
  $.clock.after(0, () => rescan($))
}

/** Wait on one ask for the phone's answer, for as long as the bridge said. Null for none, or a desk that was first. */
async function waitForAnswer($: $, link: Link, part: string, ask: string, waitMs: number, signal: AbortSignal): Promise<AnswerCommand | null> {
  const deadline = (await $.clock.now()) + waitMs
  for (let round = 0; round < 64; round += 1) {
    const left = deadline - (await $.clock.now())
    if (left < 1000 || signal.aborted) return null
    const wait = Math.min(POLL_WAIT_MS, left)
    const answer = await send($, link.socket, `/v1/next?part=${encodeURIComponent(part)}&ask=${encodeURIComponent(ask)}&wait=${String(wait)}`, null, wait + REQUEST_MS, signal)
    if (answer === null || (answer.status !== 200 && answer.status !== 204)) return null
    if (answer.status === 204) continue
    const command = parseCommand(answer.text)
    if (command?.kind !== 'answer' || command.ask !== ask) continue
    // The desk may have decided while this answer was on its way: then the phone's answer did nothing.
    const word = phoneAnswerWord(part, command.id, signal.aborted)
    void post($, link, word.event)
    return word.decides ? command : null
  }
  return null
}

async function askPhone($: $, tool: string, input: unknown, signal: AbortSignal): Promise<'allow' | 'deny' | null> {
  const ask = askIdOf('perm', await $.clock.now(), crypto.randomUUID())
  for (const link of links.values()) {
    if (link.state !== 'mine' || link.part === null) continue
    const part = link.part
    const opened = await post($, link, JSON.stringify({ part, kind: 'ask.open', ask, askKind: 'permission', tool, input }), signal)
    if (opened === null) continue
    const waitMs = waitOf(opened.status, opened.text)
    // Every ask the bridge heard of is closed again, a wait refused too, so it holds nothing for it.
    if (waitMs === null) {
      void post($, link, JSON.stringify({ part, kind: 'ask.close', ask, how: 'no-wait' }))
      continue
    }
    const answer = await waitForAnswer($, link, part, ask, waitMs, signal)
    const decision = answer !== null && 'decision' in answer ? answer.decision : null
    const how = decision !== null ? 'phone' : signal.aborted ? 'desk' : 'timeout'
    void post($, link, JSON.stringify({ part, kind: 'ask.close', ask, how }))
    return decision
  }
  return null
}

/** The bridge that owns this session's pane now, with its part, or null while none is linked. */
function ownLink(): { readonly link: Link; readonly part: string } | null {
  for (const link of links.values()) if (link.state === 'mine' && link.part !== null) return { link, part: link.part }
  return null
}

/**
 * Offer an open question to the phone until it is answered there or `signal` says the desk was first. The
 * ask keeps its id, so a wait that ran out, or a bridge that came back, goes on with the same question.
 * Null with no answer from the phone: a bridge that does not want the question leaves it to the screen.
 */
async function askPhoneQuestion($: $, questions: unknown, signal: AbortSignal): Promise<Answers | null> {
  const ask = askIdOf('quest', await $.clock.now(), crypto.randomUUID())
  while (!signal.aborted) {
    const own = ownLink()
    if (own !== null) {
      const { link, part } = own
      const opened = await post($, link, JSON.stringify({ part, kind: 'ask.open', ask, askKind: 'question', tool: QUESTION_TOOL, input: { questions } }))
      const lost = opened === null || opened.status === 410 || stateLost(opened.status)
      const waitMs = opened === null ? null : waitOf(opened.status, opened.text)
      const answer = waitMs === null ? null : await waitForAnswer($, link, part, ask, waitMs, signal)
      const answers = answer !== null && 'answers' in answer ? answer.answers : null
      const how = answers !== null ? 'phone' : signal.aborted ? 'desk' : waitMs === null && !lost ? 'no-wait' : null
      if (how !== null) {
        void post($, link, JSON.stringify({ part, kind: 'ask.close', ask, how }))
        return answers
      }
    }
    await pause($, QUESTION_RETRY_MS, signal)
  }
  // After an Esc the engine cuts this hook's calls and the post is lost: the turn's end closes the ask then.
  const own = ownLink()
  if (own !== null) void post($, own.link, JSON.stringify({ part: own.part, kind: 'ask.close', ask, how: 'desk' }))
  return null
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    start($)
    if (!ticking) {
      ticking = true
      $.clock.every(RESCAN_MS, () => rescan($))
    }
    return started
  })

  on('session.end', async ($, e, next) => {
    // A /clear ends the conversation, not the program: the pane keeps its part.
    if (e.reason !== 'clear') wakeAll($, (part) => JSON.stringify({ part, kind: 'bye' }))
    return next(e)
  })

  // The person's edits and every other change of the box (a clear, a submit, a recalled entry): only
  // whether it holds a draft is kept, and only a flip is said. The edit goes through untouched.
  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    noteDraft($, box.text)
    return box
  })

  on('prompt.change', ($, e, next) => {
    noteDraft($, e.text)
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      turnWord = { kind: 'turn.start', turn: turnIdOf(e.turnId), seq: nextWord() }
      sayAll($)
    }
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) {
      turnWord = { kind: 'turn.end', turn: turnIdOf(e.turnId), reason: e.reason, seq: nextWord() }
      sayAll($)
    }
    return next(e)
  })

  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    // After the store: the wake says "read the file now", so the row must be in it.
    wakeAll($, (part) => rowEvent(part, e.door, stored.uuid ?? e.uuid, e.agentId))
    return stored
  }).catch((_$, e, next) => next(e))

  // The open desk dialog stays open while the phone may answer; the first answer wins (decision 9).
  // With no bridge that wants to wait, or no answer in time, the chain goes on as if this hook were not here.
  on('classic.PermissionRequest', async ($, e, next) => {
    // A question asks for no permission: the hook below offers it.
    if (e.agent_id !== undefined || e.tool_name === QUESTION_TOOL) return next(e)
    const decision = await askPhone($, e.tool_name, e.tool_input, next.signal)
    return decision === null ? next(e) : answerResult(decision)
  }).catch((_$, e, next) => next(e))

  // The agent's question to the person. The desk dialog opens as without this hook and stays open beside the
  // phone's card; the first answer wins. The desk's own result goes back untouched. A subagent's question
  // stays at the desk.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const ended = new AbortController()
    const end = (): void => ended.abort()
    next.signal.addEventListener('abort', end, { once: true })
    const desk = next(e).finally(end)
    const phone = askPhoneQuestion($, e.questions, ended.signal).catch(() => null)
    const answers = await Promise.race([desk.then(() => null), phone])
    if (answers === null) return desk
    return { result: { questions: e.questions, answers } }
  }).catch((_$, e, next) => next(e))

  // The person's own command: one that runs, or holds its panel open, keeps the phone's next one on the screen.
  on('command.run', async (_$, e, next) => {
    openCommands += 1
    try {
      return await next(e)
    } finally {
      openCommands -= 1
    }
  }).catch((_$, e, next) => next(e))
}
