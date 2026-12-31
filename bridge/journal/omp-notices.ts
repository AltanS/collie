// Oh My Pi's own notices (`custom_message` rows of its own types), as the short rows its terminal draws.
//
// Each is a machine's word to the MODEL that omp also shows the person: a background job ended, a
// watched line was printed, another agent wrote, a skill was loaded. The row's `content` is the text the
// model got, tags and instructions included; `details` is what omp's own card is drawn from, and what is
// read here. Shapes from omp 19.9.0's source; the older one-job `async-result` too.

import type { JsonObject, JsonValue } from "../json.ts";
import { MAX_RESULT_CHARS, stripAnsi } from "./text.ts";
import { asRecord } from "./cache-probe.ts";

/** One notice as a row: what it is, its gist, and the full text behind a tap. */
export interface NoticeRow {
  name: string;
  summary: string;
  text: string;
  failed: boolean;
}

/** Types drawn from their text: the row says which, its first line is the gist. */
const PLAIN_NOTICES: ReadonlyMap<string, string> = new Map([
  ["advisor", "Advisor"],
  ["lsp-late-diagnostic", "Late diagnostics"],
  ["background-tan-dispatch", "Tangent started"],
  ["tan-result", "Tangent result"],
  ["handoff", "Handoff"],
]);

/** The tags omp wraps a whole notice in for the model. */
const WRAPPERS = /^\s*<(?:system-notice|irc)>\n?|\n?<\/(?:system-notice|irc)>\s*$/g;

/** The tags of a sub-agent's result. Looked for only there: a command may print the same ones. */
const TASK_WRAPPERS =
  /<\/?(?:task-result|output|preview|meta|error|abort-reason|handed-off-jobs|merge-summary)(?:\s[^<>]*)?>\n?/g;

function rowsOf(value: JsonValue | undefined): JsonObject[] {
  return Array.isArray(value) ? value.map(asRecord).filter((row) => row !== null) : [];
}

function word(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function exitOf(row: JsonObject): number | undefined {
  return typeof row.exitCode === "number" ? row.exitCode : undefined;
}

/** `completed`, `failed`, `cancelled`, or the harness's own word; a bad exit code fails a finished one. */
function ending(status: string, exit: number | undefined): string {
  if (status === "" || status === "completed" || status === "exited") return exit === undefined || exit === 0 ? "completed" : "failed";
  return status;
}

/** One job's part of a notice that reports several (`── Job <id> … ──`), else the whole text. */
function jobText(text: string, id: string, many: boolean): string {
  const from = many ? text.search(new RegExp(`^── Job ${RegExp.escape(id)}(?: |$)`, "m")) : -1;
  if (from === -1) return text;
  const next = text.indexOf("\n── Job ", from);
  return text.slice(from, next === -1 ? undefined : next).trim();
}

/**
 * The rows of one notice, or `undefined` for a type this build does not know or a shape it cannot
 * read: the caller then draws the text itself, so nothing said is lost.
 */
export function ompNotice(
  type: string,
  details: JsonValue | undefined,
  content: string,
  statusOf: (content: string, jobId: string) => string,
): NoticeRow[] | undefined {
  const d = asRecord(details ?? null) ?? {};
  const bare = content.replace(WRAPPERS, "");
  const text = (content.includes("<task-result ") ? bare.replace(TASK_WRAPPERS, "") : bare).trim();
  let rows: NoticeRow[] = [];
  if (type === "async-result") {
    const jobs = rowsOf(d.jobs);
    const listed = jobs.length > 0 ? jobs : [d];
    rows = listed.flatMap((job) => {
      const id = word(job.jobId);
      if (id === "") return [];
      const end = ending(word(job.status) || statusOf(content, id), exitOf(job));
      const said = word(job.intent) || word(job.label);
      const kind = word(job.type);
      const summary = `${kind === "" ? "" : `[${kind}] `}${id}${said === "" || said === id ? "" : `: ${said}`}`;
      return [{ name: `Background job ${end}`, summary, text: jobText(text, id, listed.length > 1), failed: end === "failed" }];
    });
  } else if (type === "async-notify") {
    rows = rowsOf(d.reports).flatMap((report) => {
      const id = stripAnsi(word(report.id));
      if (id === "" || !Array.isArray(report.lines)) return [];
      const lines = report.lines.filter((line) => typeof line === "string").map((line) => stripAnsi(line));
      const omitted = typeof report.omitted === "number" && Number.isFinite(report.omitted) && report.omitted > 0 ? Math.trunc(report.omitted) : 0;
      const count = lines.length + omitted;
      const trailer = omitted > 0 ? `… plus ${omitted} not shown` : "";
      let body = lines.join("\n");
      if (trailer !== "") {
        const room = Math.max(0, MAX_RESULT_CHARS - trailer.length - 1);
        if (body.length > room) body = body.slice(0, room).trimEnd();
        body = body === "" ? trailer : `${body}\n${trailer}`;
      }
      return [
        {
          name: report.type === "service" ? "Supervised process output" : "Background job output",
          summary: `${id} (${count} ${count === 1 ? "line" : "lines"})`,
          text: body,
          failed: false,
        },
      ];
    });
  } else if (type === "launch-completion") {
    rows = rowsOf(d.daemons).flatMap((daemon) => {
      const id = word(daemon.name) || word(daemon.key);
      if (id === "") return [];
      const exit = exitOf(daemon);
      const end = ending(word(daemon.state), exit);
      // One line per process; a notice with no line of its own for this one is shown whole.
      const own = text.split("\n").find((line) => line.startsWith(`Supervised process ${word(daemon.key) || id} `));
      return [{ name: `Supervised process ${end}`, summary: exit === undefined ? id : `${id} (exit ${exit})`, text: own ?? text, failed: end === "failed" }];
    });
  } else if (type.startsWith("irc:")) {
    const body = stripAnsi(word(d.message) || word(d.body));
    const from = stripAnsi(word(d.fromLabel) || word(d.from)) || "?";
    const to = stripAnsi(word(d.to)) || "?";
    const heads = new Map([
      ["irc:incoming", `IRC ← ${from}`],
      ["irc:autoreply", `IRC → ${to}`],
      ["irc:relay", `IRC ${from} → ${to}`],
      ["irc:workpool", `Pool ${stripAnsi(word(d.pool)) || "?"} → ${to}`],
    ]);
    const name = heads.get(type);
    if (name !== undefined && body !== "") rows = [{ name, summary: body, text: body, failed: false }];
  } else if (type === "skill-prompt") {
    const skill = word(d.name);
    const args = word(d.args);
    if (skill !== "") rows = [{ name: "Skill", summary: args === "" ? skill : `${skill} ${args}`, text: content, failed: false }];
  } else {
    const name = PLAIN_NOTICES.get(type);
    if (name !== undefined && text !== "") rows = [{ name, summary: text.split("\n")[0] ?? "", text, failed: type === "tan-result" && d.failed === true }];
  }
  return rows.length > 0 ? rows : undefined;
}
