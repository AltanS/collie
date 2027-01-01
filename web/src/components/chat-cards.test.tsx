import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";

import { registeredAgents } from "@/lib/harness/registry";
import {
  CardWaitingCtx,
  Disclosure,
  ItemView,
  ToolCard,
  ToolGroup,
  groupRuns,
  harnessLabel,
  shortPath,
  stepLine,
  type CardWaiting,
} from "./chat-cards";
import type { ChatItem, ChatToolCall } from "@/lib/chat-items";
import { CHAT_LOOK_BEFORE, ChatLookContext } from "@/lib/chat-look";
import { testFileOpener } from "@/test/file-links";
import { server } from "@/test/setup";
import { __resetAgentViews, __settleAgentViews, showAgentViews } from "@/lib/agent-view/store";
import { FileLinksProvider } from "./file-links";

// The blocks of a session stream. The load-bearing behaviours: a finished run folds to one line and
// a live one does not, a refusal is not drawn like a fault, every string renders as TEXT (the same
// XSS boundary as the mirror), and the host's waiting slot is the ONLY way a dialog reaches a card —
// collie itself has nothing to put there.

const tool = (t: ChatToolCall, over: Partial<Extract<ChatItem, { kind: "tool" }>> = {}): ChatItem => ({
  id: "t1",
  kind: "tool",
  tool: t,
  status: "done",
  ...over,
});

/** Render with a host's waiting slots in place, the way the one host that has any does it. */
function withWaiting(node: ReactNode, waiting: Record<string, CardWaiting>) {
  return render(<CardWaitingCtx.Provider value={waiting}>{node}</CardWaitingCtx.Provider>);
}

describe("groupRuns", () => {
  const t = (id: string): ChatItem => tool({ kind: "read", path: "/a.ts" }, { id });
  const said = (id: string): ChatItem => ({ id, kind: "reply", text: "hi" });

  it("gathers three or more consecutive steps into one run", () => {
    expect(groupRuns([t("a"), t("b"), t("c")]).map((g) => g.length)).toEqual([3]);
  });

  it("leaves a shorter run as single blocks", () => {
    expect(groupRuns([t("a"), t("b")]).map((g) => g.length)).toEqual([1, 1]);
  });

  it("breaks a run on anything that is not a step", () => {
    expect(groupRuns([t("a"), t("b"), t("c"), said("s"), t("d")]).map((g) => g.length)).toEqual([3, 1, 1]);
  });

  it("counts thinking as a step, so reasoning folds with the work around it", () => {
    const items: ChatItem[] = [t("a"), { id: "k", kind: "thinking", text: "hmm" }, t("b")];
    expect(groupRuns(items).map((g) => g.length)).toEqual([3]);
  });

  it("never folds a progress line the agent printed to the person: it splits the run like a reply", () => {
    const items: ChatItem[] = [t("a"), t("b"), t("c"), { id: "k", kind: "thinking", text: "P2 is done", update: true }, t("d")];
    expect(groupRuns(items).map((g) => g.map((i) => i.id).join(""))).toEqual(["abc", "k", "d"]);
  });

  it("never folds an agent call or a question: it stands alone and splits the run around it", () => {
    const x = (id: string): ChatItem => tool({ kind: "execute", command: "ls" }, { id });
    const agent = tool({ kind: "task", agent: "Explore", summary: "Look around" }, { id: "agent" });
    const ask = tool({ kind: "question", name: "question", summary: "Which?", questions: [] }, { id: "ask" });
    const items = [x("a"), x("b"), x("c"), x("d"), x("e"), agent, x("f"), x("g"), x("h"), ask, x("i")];
    expect(groupRuns(items).map((g) => g.map((i) => i.id).join(""))).toEqual(["abcde", "agent", "fgh", "ask", "i"]);
    expect(groupRuns([agent], 1).map((g) => g.length)).toEqual([1]);
    expect(groupRuns([x("a"), agent, x("b")], 1).map((g) => g.length)).toEqual([1, 1, 1]);
  });

  it("never folds a step that returned a picture", () => {
    const shot = tool({ kind: "read", path: "/shot.png" }, { id: "shot", image: "data:image/png;base64,AAAA" });
    expect(groupRuns([t("a"), t("b"), shot, t("c")]).map((g) => g.map((i) => i.id).join(""))).toEqual(["a", "b", "shot", "c"]);
    expect(groupRuns([shot], 1).map((g) => g.length)).toEqual([1]);
  });

  it("never folds the agent's own walky talky send or reply, but folds who, status and inbox", () => {
    const x = (id: string): ChatItem => tool({ kind: "execute", command: "ls" }, { id });
    const walky = (id: string, command: string): ChatItem => tool({ kind: "execute", command }, { id });
    const send = walky("send", 'collie walky send lodge/w6:p3 "Merged."');
    const items = [x("a"), x("b"), send, x("c"), x("d")];
    expect(groupRuns(items, 2).map((g) => g.map((i) => i.id).join(""))).toEqual(["ab", "send", "cd"]);
    expect(groupRuns([x("a"), x("b"), walky("reply", "collie walky reply wt_k3f9x2m8q1a0 ok"), x("c")], 1).map((g) => g.length)).toEqual([2, 1, 1]);
    const quiet = [x("a"), walky("who", "collie walky who"), walky("st", "collie walky status"), walky("in", "collie walky inbox wt_k3f9x2m8q1a0")];
    expect(groupRuns(quiet).map((g) => g.length)).toEqual([4]);
  });

  it("folds a lone step at minRun 1, which is how tool calls off is drawn", () => {
    expect(groupRuns([t("a")], 1).map((g) => g.length)).toEqual([1]);
    expect(groupRuns([t("a"), said("s")], 1).map((g) => g.length)).toEqual([1, 1]);
  });
});

describe("stepLine", () => {
  it("names the act and the thing it acted on, and says which face the subject wears", () => {
    expect(stepLine({ kind: "edit", path: "/home/me/a.ts", added: 1, removed: 0 })).toEqual({
      verb: "Edited",
      subject: "~/a.ts",
      mono: true,
    });
    expect(stepLine({ kind: "edit", path: "/a.ts", added: 1, removed: 0, created: true }).verb).toBe("Created");
    expect(stepLine({ kind: "read", path: "/a.ts" }).verb).toBe("Read");
    expect(stepLine({ kind: "search", query: "todo" })).toEqual({ verb: "Searched", subject: "todo", mono: true });
    expect(stepLine({ kind: "fetch", url: "https://x.test" }).verb).toBe("Fetched");
    expect(stepLine({ kind: "delete", path: "/a.ts" }).verb).toBe("Deleted");
    expect(stepLine({ kind: "move", path: "/a.ts", to: "/b.ts" }).verb).toBe("Moved");
  });

  it("reads an agent call that names no type as plain Agent", () => {
    expect(stepLine({ kind: "task", summary: "Read the corpus" })).toEqual({
      verb: "Agent:",
      subject: "Read the corpus",
      mono: false,
    });
  });

  it("prefers a command's own description, and falls back to its first line in mono", () => {
    expect(stepLine({ kind: "execute", command: "ls -la", description: "List files" })).toEqual({
      verb: "",
      subject: "List files",
      mono: false,
    });
    expect(stepLine({ kind: "execute", command: "ls -la\necho hi" })).toEqual({
      verb: "$",
      subject: "ls -la",
      mono: true,
    });
  });

  it("draws an agent's own words as prose, never as a path", () => {
    expect(stepLine({ kind: "task", agent: "explore", summary: "Read the corpus" })).toEqual({
      verb: "explore:",
      subject: "Read the corpus",
      mono: false,
    });
    expect(stepLine({ kind: "other", name: "Weird", summary: "line one\nline two" }).subject).toBe("line one");
  });
});

describe("shortPath", () => {
  it("shortens a home directory under either root, and leaves anything else alone", () => {
    expect(shortPath("/var/home/dev/x/a.ts")).toBe("~/x/a.ts");
    expect(shortPath("/home/dev/x/a.ts")).toBe("~/x/a.ts");
    expect(shortPath("/etc/hosts")).toBe("/etc/hosts");
  });
});

describe("harnessLabel", () => {
  it("gives a harness its own name, and hands back anything it has not been taught", () => {
    expect(harnessLabel("claude")).toBe("Claude Code");
    expect(harnessLabel("not-a-harness")).toBe("not-a-harness");
  });

  // Settings → Chat and terminal names its rows with this table. The lower-case brands are written
  // that way by their products and in this repo; every other registry key needs a name of its own.
  it("names every registered adapter, keeping only the lower-case brands as they are", () => {
    const lowerCaseBrands = new Set(["opencode", "pi", "omp"]);
    for (const key of registeredAgents()) {
      if (lowerCaseBrands.has(key)) expect(harnessLabel(key)).toBe(key);
      else expect(harnessLabel(key), key).not.toBe(key);
    }
    expect(harnessLabel("hermes")).toBe("Hermes Agent");
  });
});

describe("ToolCard", () => {
  it("draws an edit with its path and the lines that moved", () => {
    render(<ToolCard callId="call-1" tool={{ kind: "edit", path: "/home/me/src/a.ts", added: 4, removed: 2 }} status="done" />);
    expect(screen.getByText("Edit")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("−2")).toBeInTheDocument();
  });

  it("says Create for a new file", () => {
    render(<ToolCard callId="call-1" tool={{ kind: "edit", path: "/a.ts", added: 9, removed: 0, created: true }} status="done" />);
    expect(screen.getByText("Create")).toBeInTheDocument();
  });

  it("draws a command and opens its output on a tap", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCard callId="call-1" tool={{ kind: "execute", command: "ls -la", output: "one\ntwo" }} status="done" />,
    );
    expect(screen.getByText("ls -la")).toBeInTheDocument();
    const fold = screen.getByRole("button", { expanded: false });
    expect(fold).toHaveTextContent("2");
    expect(container.querySelector("pre")).toBeNull();
    await user.click(fold);
    expect(container.querySelector("pre")).toHaveTextContent("one two");
  });

  // The bridge keeps the first 2,000 characters of a result. A card that said nothing showed lines 491
  // to 500 of 800 as "the last 10".
  it("says when a command's output was cut, in both views, and not when it is whole", async () => {
    const user = userEvent.setup();
    const output = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join("\n");
    const build = { kind: "execute", command: "build", output } as const;
    const cut = render(<ToolCard callId="call-1" tool={{ ...build, outputTruncated: true }} status="done" />);
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(cut.container.querySelector("pre")!.textContent).toMatch(/^line 21\n[\s\S]*line 30\n… output truncated$/);
    await user.click(screen.getByRole("button", { name: /show all/i }));
    expect(cut.container.querySelector("pre")!.textContent).toMatch(/^line 1\n[\s\S]*line 30\n… output truncated$/);
    cut.unmount();
    const whole = render(<ToolCard callId="call-1" tool={build} status="done" />);
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(whole.container.querySelector("pre")!.textContent).toMatch(/line 30$/);
  });

  it("says when a search's output was cut", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCard callId="call-1" tool={{ kind: "search", query: "total", output: "a.ts:1:total", outputTruncated: true }} status="done" />,
    );
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(container.querySelector("pre")!.textContent).toBe("a.ts:1:total\n… output truncated");
  });

  it("draws a read as one line with its range", () => {
    render(<ToolCard callId="call-1" tool={{ kind: "read", path: "/a.ts", range: [10, 20] }} status="done" />);
    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("lines 10–20")).toBeInTheDocument();
  });

  // Every state a card can show lives in ONE reserved grid cell (`ui/one-of.tsx`), so all of them
  // are in the DOM at once and only the active layer is marked. Asking "which is shown" therefore
  // means asking the slot, not asking whether a word exists.
  it("tells a refusal apart from a fault", () => {
    const denied = render(<ToolCard callId="call-1" tool={{ kind: "read", path: "/a.ts" }} status="denied" />);
    expect(denied.container.querySelector("[data-active]")).toHaveTextContent("denied");
    denied.unmount();
    const failed = render(<ToolCard callId="call-1" tool={{ kind: "read", path: "/a.ts" }} status="failed" />);
    expect(failed.container.querySelector("[data-active]")).toHaveTextContent("failed");
  });

  it("names a non-zero exit code, and says nothing about a zero one", () => {
    const bad = render(<ToolCard callId="call-1" tool={{ kind: "execute", command: "false", exitCode: 1 }} status="done" />);
    expect(bad.container.querySelector("[data-active]")).toHaveTextContent("exit 1");
    bad.unmount();
    const good = render(<ToolCard callId="call-1" tool={{ kind: "execute", command: "true", exitCode: 0 }} status="done" />);
    expect(good.container.querySelector("[data-active]")).toBeNull();
  });

  it("renders agent text as text, never as markup", () => {
    render(<ToolCard callId="call-1" tool={{ kind: "other", name: "Weird", summary: "<img src=x onerror=alert(1)>" }} status="done" />);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("the host's waiting slot", () => {
  const card = <ToolCard callId="call-1" tool={{ kind: "execute", command: "rm -rf /tmp/x" }} status="running" />;

  it("draws nothing of its own when no host supplied anything", () => {
    const { container } = render(card);
    expect(container.querySelector("[data-waiting]")).toBeNull();
  });

  it("anchors the card and draws what the host gave it", () => {
    const { container } = render(
      <ToolCard
        callId="call-1"
        tool={{ kind: "execute", command: "rm -rf /tmp/x" }}
        status="running"
        waiting={{ id: "ask-7", body: <p>Allow this?</p> }}
      />,
    );
    expect(container.querySelector('[data-waiting="ask-7"]')).not.toBeNull();
    expect(screen.getByText("Allow this?")).toBeInTheDocument();
  });

  it("draws the host's note in the body's place once the body is gone", () => {
    render(
      <ToolCard
        callId="call-1"
        tool={{ kind: "execute", command: "rm -rf /tmp/x" }}
        status="running"
        waiting={{ note: "The dialog moved to the terminal." }}
      />,
    );
    expect(screen.getByText("The dialog moved to the terminal.")).toBeInTheDocument();
  });

  it("reaches a card inside a run through the context, keyed by the item's own id", () => {
    const items: ChatItem[] = [
      tool({ kind: "read", path: "/a.ts" }, { id: "a" }),
      tool({ kind: "read", path: "/b.ts" }, { id: "b" }),
      tool({ kind: "execute", command: "rm -rf /tmp/x" }, { id: "c", status: "running" }),
    ];
    const { container } = withWaiting(<ToolGroup items={items} />, { c: { id: "ask-9", body: <p>Allow this?</p> } });
    expect(screen.getByText("Allow this?")).toBeInTheDocument();
    expect(container.querySelector('[data-waiting="ask-9"]')).not.toBeNull();
  });
});

describe("an agent card", () => {
  it("is labelled Agent · name with a name, and plain Agent without one", () => {
    const named = render(<ToolCard callId="call-1" tool={{ kind: "task", agent: "Explore", summary: "Look" }} status="done" />);
    expect(screen.getByText("Agent · Explore")).toBeInTheDocument();
    named.unmount();
    render(<ToolCard callId="call-1" tool={{ kind: "task", summary: "Look" }} status="done" />);
    expect(screen.getByText("Agent")).toBeInTheDocument();
    expect(screen.queryByText(/Agent · /)).toBeNull();
  });
});

describe("a question card", () => {
  const asked: Extract<ChatToolCall, { kind: "question" }> = {
    kind: "question",
    name: "question",
    summary: "Which color?",
    questions: [
      {
        header: "Color choice",
        question: "Which color?",
        multiple: false,
        options: [
          { label: "Red", description: "The color red" },
          { label: "Blue", description: "The color blue" },
        ],
      },
    ],
  };
  /** The marked rows: the question draws its chosen options with `aria-current`. */
  const marked = (container: HTMLElement) =>
    [...container.querySelectorAll("li[aria-current]")].map((li) => li.textContent);

  it("shows the header, the question and every option with its description", () => {
    render(<ToolCard callId="call-1" tool={asked} status="running" />);
    expect(screen.getByText("Color choice")).toBeInTheDocument();
    expect(screen.getByText("Which color?")).toBeInTheDocument();
    expect(screen.getByText("Red")).toBeInTheDocument();
    expect(screen.getByText("The color red")).toBeInTheDocument();
    expect(screen.getByText("Blue")).toBeInTheDocument();
    expect(screen.getByText("The color blue")).toBeInTheDocument();
  });

  it("names itself Question when the call sent no header", () => {
    const bare = { ...asked, questions: [{ ...asked.questions[0]!, header: undefined }] };
    render(<ToolCard callId="call-1" tool={bare} status="running" />);
    expect(screen.getByText("Question")).toBeInTheDocument();
  });

  it("draws no button: answering lives in the dock", () => {
    render(<ToolCard callId="call-1" tool={asked} status="running" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("waits with the waiting dot and its own sentence", () => {
    const { container } = render(<ToolCard callId="call-1" tool={asked} status="running" />);
    expect(screen.getByText("Waiting for an answer")).toBeInTheDocument();
    expect(container.querySelector("[data-active] [aria-label='running']")).not.toBeNull();
  });

  it("says what the host's note says in that sentence's place, once", () => {
    withWaiting(<ToolCard callId="call-1" tool={asked} status="running" waiting={{ id: "q1", note: "Answer in the card below" }} />, {});
    expect(screen.getByText("Answer in the card below")).toBeInTheDocument();
    expect(screen.queryByText("Waiting for an answer")).toBeNull();
  });

  it("reads the note through the context when it sits in a stream", () => {
    const { container } = withWaiting(<ItemView item={tool(asked, { id: "q1", status: "running" })} />, {
      q1: { id: "q1", note: "Answer in the card below" },
    });
    expect(screen.getByText("Answer in the card below")).toBeInTheDocument();
    expect(container.querySelector('[data-waiting="q1"]')).not.toBeNull();
  });

  it("marks the chosen label once answered, and only that one", () => {
    const { container } = render(<ToolCard callId="call-1" tool={{ ...asked, answers: [["Blue"]] }} status="done" />);
    expect(marked(container)).toEqual(["BlueThe color blue"]);
    expect(screen.queryByText("Waiting for an answer")).toBeNull();
    expect(container.querySelector("svg.text-status-done")).not.toBeNull();
  });

  it("shows a free-text answer as its own marked row", () => {
    const { container } = render(<ToolCard callId="call-1" tool={{ ...asked, answers: [["Teal"]] }} status="done" />);
    expect(marked(container)).toEqual(["Teal"]);
    // The two real options are still listed, unmarked.
    expect(screen.getByText("Red")).toBeInTheDocument();
    expect(screen.getByText("Blue")).toBeInTheDocument();
  });

  it("marks every pick of a multiple question and says so", () => {
    const multi = {
      ...asked,
      questions: [{ ...asked.questions[0]!, multiple: true }],
      answers: [["Red", "Blue"]],
    };
    const { container } = render(<ToolCard callId="call-1" tool={multi} status="done" />);
    expect(screen.getByText("Pick any that apply")).toBeInTheDocument();
    expect(marked(container)).toHaveLength(2);
  });

  it("says nothing about a pick when the call completed without answers", () => {
    const { container } = render(<ToolCard callId="call-1" tool={asked} status="done" />);
    expect(marked(container)).toEqual([]);
    expect(screen.queryByText("Waiting for an answer")).toBeNull();
    expect(screen.queryByText("Dismissed")).toBeNull();
  });

  it("says Dismissed when the reader closed it", () => {
    const { container } = render(<ToolCard callId="call-1" tool={asked} status="denied" />);
    expect(screen.getByText("Dismissed")).toBeInTheDocument();
    expect(container.querySelector("[data-active]")).toHaveTextContent("denied");
  });

  it("gives each question its own header when the call carried several", () => {
    const two = {
      ...asked,
      questions: [
        asked.questions[0]!,
        { header: "Size", question: "Which size?", multiple: false, options: [{ label: "S" }] },
      ],
    };
    render(<ToolCard callId="call-1" tool={two} status="running" />);
    expect(screen.getByText("Question")).toBeInTheDocument();
    expect(screen.getByText("Color choice")).toBeInTheDocument();
    expect(screen.getByText("Size")).toBeInTheDocument();
    expect(screen.getByText("Which size?")).toBeInTheDocument();
  });

  it("renders the agent's words as text, never as markup", () => {
    const hostile = {
      ...asked,
      questions: [{ question: "<img src=x onerror=alert(1)>", multiple: false, options: [{ label: "<b>x</b>" }] }],
    };
    render(<ToolCard callId="call-1" tool={hostile} status="running" />);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(screen.getByText("<b>x</b>")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("reads as the first question in a folded run, and counts among the other steps", async () => {
    expect(stepLine(asked)).toEqual({ verb: "question:", subject: "Which color?", mono: false });
    const items: ChatItem[] = [
      tool(asked, { id: "a" }),
      tool({ kind: "read", path: "/a.ts" }, { id: "b" }),
      tool({ kind: "read", path: "/b.ts" }, { id: "c" }),
    ];
    render(<ToolGroup items={items} />);
    expect(screen.getByText("2 reads, 1 other step")).toBeInTheDocument();
  });
});

describe("ToolGroup", () => {
  const finished: ChatItem[] = [
    tool({ kind: "execute", command: "ls" }, { id: "a" }),
    tool({ kind: "edit", path: "/a.ts", added: 1, removed: 1 }, { id: "b" }),
    tool({ kind: "read", path: "/b.ts" }, { id: "c" }),
  ];

  it("folds a finished run to one summary line, and opens it on a tap", async () => {
    const user = userEvent.setup();
    render(<ToolGroup items={finished} />);
    const fold = screen.getByRole("button", { expanded: false });
    expect(fold).toHaveTextContent("1 command, 1 edit, 1 read");
    expect(screen.queryByText("Edit")).not.toBeInTheDocument();
    await user.click(fold);
    expect(screen.getByText("Edit")).toBeInTheDocument();
  });

  it("counts the faults in a run on its folded row", () => {
    const items = finished.map((i, k) => (k === 0 ? { ...i, status: "failed" as const } : i));
    render(<ToolGroup items={items} />);
    expect(screen.getByText("1 failed")).toBeInTheDocument();
  });

  /** The same run with its last step still in flight, built once — three cases below need it. */
  const running: ChatItem[] = finished.map((i, k) =>
    k === 2 ? Object.assign({}, i, { status: "running" as const }) : i,
  );

  it("stays open while a step is still running, so nothing hides work in flight", () => {
    render(<ToolGroup items={running} />);
    expect(screen.getByText("Edit")).toBeInTheDocument();
  });

  it("stays open while a host has something waiting on a step, because hiding it hides the question", () => {
    withWaiting(<ToolGroup items={finished} />, { b: { id: "ask-1", body: <p>Allow this?</p> } });
    expect(screen.getByText("Allow this?")).toBeInTheDocument();
  });

  // Tool calls OFF is the reader's standing answer to "do I want to see the steps", and a step that
  // starts running is not a reason to overrule it. Until 2026-09-30 it was: `groupRuns(items, 1)`
  // grouped every run, and then a running step opened the group anyway and `held` latched it there,
  // so a live session drew full cards with the setting off.
  it("a running step does not open the run once the reader has turned tool calls off", () => {
    render(<ToolGroup items={running} liveOpens={false} />);
    expect(screen.queryByText("Edit")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { expanded: false })).toHaveTextContent(
      "1 command, 1 edit, 1 read",
    );
  });

  it("a reader's own tap still opens it, because a tap is not a tool asking for itself", async () => {
    const user = userEvent.setup();
    render(<ToolGroup items={running} liveOpens={false} />);
    await user.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("Edit")).toBeInTheDocument();
  });

  // The memo comparator answers for `items` alone, so the prop had to be added to it. Without that,
  // a run that mounted while tool calls were on would keep drawing open after they were turned off.
  it("folds a run that latched open when the reader turns tool calls off", () => {
    const { rerender } = render(<ToolGroup items={running} liveOpens />);
    expect(screen.getByText("Edit")).toBeInTheDocument();
    rerender(<ToolGroup items={running} liveOpens={false} />);
    expect(screen.queryByText("Edit")).not.toBeInTheDocument();
  });
});

describe("ItemView", () => {
  it("draws the reader's own turn as a well that hugs its text, named for the screen reader alone", () => {
    render(<ItemView item={{ id: "u", kind: "user", text: "please continue" }} />);
    const well = screen.getByText("please continue").parentElement!;
    expect(well).toHaveClass("w-fit", "ml-auto", "max-w-[85%]", "bg-status-working/8");
    // The caption row is gone: the one "You" is the visually hidden first child of the well.
    const you = screen.getAllByText("You");
    expect(you).toHaveLength(1);
    expect(you[0]).toHaveClass("sr-only");
    expect(well.firstElementChild).toBe(you[0]);
  });

  it("draws the caption row of the look before 1.29.0 under that look's provider", () => {
    render(
      <ChatLookContext.Provider value={CHAT_LOOK_BEFORE}>
        <ItemView item={{ id: "u", kind: "user", text: "please continue" }} />
      </ChatLookContext.Provider>,
    );
    const you = screen.getByText("You");
    expect(you).not.toHaveClass("sr-only");
    expect(you.closest(".sr-only")).toBeNull();
    expect(screen.getByText("please continue").parentElement).not.toHaveClass("w-fit");
  });

  it("keeps thinking behind a fold", async () => {
    const user = userEvent.setup();
    render(<ItemView item={{ id: "k", kind: "thinking", text: "weighing it up" }} />);
    expect(screen.queryByText("weighing it up")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Thinking/ }));
    expect(screen.getByText("weighing it up")).toBeInTheDocument();
  });

  it("draws a progress line the agent printed to the person as speech, not behind a fold", () => {
    render(<ItemView item={{ id: "k", kind: "thinking", text: "P2 is done, waiting on P1", update: true }} />);
    expect(screen.getByText("P2 is done, waiting on P1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Thinking/ })).not.toBeInTheDocument();
  });

  it("draws a progress line quieter than a reply, behind a dot", () => {
    const { container } = render(<ItemView item={{ id: "k", kind: "thinking", text: "P2 is done", update: true }} />);
    expect(container.querySelector('[data-progress-line="true"]')).not.toBeNull();
    expect(screen.getByText("P2 is done").closest(".text-muted-foreground")).not.toBeNull();
  });

  it("draws a recap under its own label, apart from a reply", () => {
    const { container } = render(<ItemView item={{ id: "r", kind: "reply", text: "Next: your word.", recap: true }} />);
    expect(container.querySelector('[data-recap="true"]')).not.toBeNull();
    expect(screen.getByText("Recap")).toBeInTheDocument();
    expect(screen.getByText("Next: your word.")).toBeInTheDocument();
  });

  it("sets a notice apart from speech", () => {
    render(<ItemView item={{ id: "n", kind: "notice", text: "Image: /api/image/7" }} />);
    expect(screen.getByText("Image: /api/image/7")).toBeInTheDocument();
  });
});

describe("a compaction", () => {
  const recap = "This session is being continued from a previous conversation. ".repeat(6);

  it("draws one marker line and no recap when the recap is withheld", () => {
    render(<ItemView item={{ id: "s", kind: "compacted", ts: "2026-09-30T08:00:00.000Z" }} />);
    expect(screen.getByText(/Context compacted/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("folds the recap behind its label and opens on a tap when it is kept", async () => {
    const user = userEvent.setup();
    render(<ItemView item={{ id: "s", kind: "compacted", text: recap }} />);
    expect(screen.queryByText(/continued from a previous/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Context compacted/ }));
    expect(screen.getByText(/continued from a previous/)).toBeInTheDocument();
  });
});

describe("a long machine note", () => {
  it("folds behind the System label, and a short one stays inline", async () => {
    const user = userEvent.setup();
    render(<ItemView item={{ id: "n", kind: "notice", text: "x ".repeat(100), note: true }} />);
    await user.click(screen.getByRole("button", { name: /System/ }));
    expect(screen.getByText(/x x x/)).toBeInTheDocument();
  });

  it("leaves a short note inline", () => {
    render(<ItemView item={{ id: "n", kind: "notice", text: "Interrupted", note: true }} />);
    expect(screen.getByText("Interrupted")).toBeInTheDocument();
  });
});

describe("Disclosure", () => {
  it("keeps its body out of the DOM until it is opened", async () => {
    const user = userEvent.setup();
    render(
      <Disclosure label="Details" icon="disclosure">
        {() => <p>the body</p>}
      </Disclosure>,
    );
    expect(screen.queryByText("the body")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("the body")).toBeInTheDocument();
  });
});

// A tool's path opens the file in Files when it resolves under the Changes root (ADR 0088).
describe("ToolCard paths", () => {
  const withLinks = (ui: ReactNode, opened: string[]) =>
    render(<FileLinksProvider value={testFileOpener(opened)}>{ui}</FileLinksProvider>);

  it("an Edit's path opens the file, a Read's at the first line it read", () => {
    const opened: string[] = [];
    const edit = withLinks(
      <ToolCard callId="call-1" tool={{ kind: "edit", path: "/home/you/webapp/src/cart.ts", added: 1, removed: 0 }} status="done" />,
      opened,
    );
    expect(edit.container.querySelector("a")!.getAttribute("href")).toBe("/pane/w1%3Ap1/changes/files?path=src%2Fcart.ts");
    edit.unmount();
    const read = withLinks(
      <ToolCard callId="call-1" tool={{ kind: "read", path: "/home/you/webapp/README.md", range: [40, 60] }} status="done" />,
      opened,
    );
    const link = read.container.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("/pane/w1%3Ap1/changes/files?path=README.md&line=40");
    fireEvent.click(link);
    expect(opened).toEqual(["/pane/w1%3Ap1/changes/files?path=README.md&line=40"]);
  });

  it("a path outside the root draws the plain label", () => {
    const { container } = withLinks(<ToolCard callId="call-1" tool={{ kind: "read", path: "/etc/hosts" }} status="done" />, []);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("hosts");
  });

  it("a search's output links the files it found, and its toggle stays one button", async () => {
    const user = userEvent.setup();
    const output = "src/cart.ts:3:const total\n/etc/hosts:1:localhost";
    const { container } = withLinks(
      <ToolCard callId="call-1" tool={{ kind: "search", query: "total", where: "/home/you/webapp", output }} status="done" />,
      [],
    );
    const fold = container.querySelector("button")!;
    expect(fold.querySelector("a")).toBeNull();
    await user.click(fold);
    const links = [...container.querySelectorAll("pre a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/pane/w1%3Ap1/changes/files?path=src%2Fcart.ts&line=3"]);
    expect(container.querySelector("pre")!.textContent).toBe(output);
  });
});

describe("a plan card", () => {
  const plan: Extract<ChatToolCall, { kind: "plan" }> = {
    kind: "plan",
    name: "todo",
    tasks: [
      { title: "Write the ADR", status: "done" },
      { title: "Bridge reducer", status: "in_progress" },
      { title: "Web card", status: "pending" },
      { title: "Needs a decision", status: "blocked" },
      { title: "Old idea", status: "dropped" },
    ],
  };

  it("draws the label, done/total and one row per task with its status glyph", () => {
    render(<ToolCard callId="call-1" tool={plan} status="done" />);
    expect(screen.getByText("Plan")).toBeInTheDocument();
    expect(screen.getByText("1/5")).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(plan.tasks.map((x) => x.title));
    expect(rows.map((r) => r.getAttribute("data-status"))).toEqual(["done", "in_progress", "pending", "blocked", "dropped"]);
    expect(screen.getByRole("img", { name: "done" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "in progress" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "blocked" })).toBeInTheDocument();
  });

  it("strikes a dropped task through, in the content face", () => {
    render(<ToolCard callId="call-1" tool={plan} status="done" />);
    const dropped = screen.getByText("Old idea");
    expect(dropped).toHaveClass("line-through", "font-content");
    expect(screen.getByText("Web card")).not.toHaveClass("line-through");
  });

  it("draws a short muted line for an empty list", () => {
    render(<ToolCard callId="call-1" tool={{ ...plan, tasks: [] }} status="done" />);
    expect(screen.getByText("No tasks")).toHaveClass("text-muted-foreground");
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("renders a task title as text", () => {
    render(<ToolCard callId="call-1" tool={{ ...plan, tasks: [{ title: "<img src=x onerror=alert(1)>", status: "pending" }] }} status="done" />);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(document.querySelector("img[src]")).toBeNull();
  });

  it("reads as the plan label and done/total in a folded run, and counts among the other steps", () => {
    expect(stepLine(plan)).toEqual({ verb: "Plan", subject: "1/5", mono: false });
    const items: ChatItem[] = [
      tool(plan, { id: "a" }),
      tool({ kind: "read", path: "/a.ts" }, { id: "b" }),
      tool({ kind: "read", path: "/b.ts" }, { id: "c" }),
    ];
    render(<ToolGroup items={items} />);
    expect(screen.getByText("2 reads, 1 other step")).toBeInTheDocument();
  });
});

describe("a background command", () => {
  it("shows a background marker in its head, and none on an ordinary command", () => {
    const { rerender } = render(<ToolCard callId="call-1" tool={{ kind: "execute", command: "sleep 9", background: true }} status="running" />);
    expect(screen.getByText("background")).toBeInTheDocument();
    rerender(<ToolCard callId="call-1" tool={{ kind: "execute", command: "sleep 9" }} status="running" />);
    expect(screen.queryByText("background")).toBeNull();
  });
});

describe("a quiet other tool", () => {
  it("is a muted line: lower-contrast label and summary, still one row", () => {
    const { container, rerender } = render(<ToolCard callId="call-1" tool={{ kind: "other", name: "mem_save", summary: "saved a note", quiet: true }} status="done" />);
    expect(container.querySelector("[data-quiet]")).not.toBeNull();
    expect(screen.getByText("mem_save")).toHaveClass("opacity-60");
    expect(screen.getByText("saved a note")).toHaveClass("opacity-60");
    rerender(<ToolCard callId="call-1" tool={{ kind: "other", name: "mem_save", summary: "saved a note" }} status="done" />);
    expect(container.querySelector("[data-quiet]")).toBeNull();
    expect(screen.getByText("mem_save")).not.toHaveClass("opacity-60");
  });
});

describe("a user turn the bridge typed for an agent view", () => {
  const ADDRESS = "lodge/w1:p1#ab12";
  const LINE = '[view:morph lodge/w1:p1#ab12] from operator: tapped "Fast" in "Speed" [rules: /bin/collie trick view morph help --session lodge/w1:p1#ab12]';

  /** The bridge lists LINE as sent through the view of ADDRESS, and the screen shows that session. */
  async function seed(): Promise<() => void> {
    server.use(http.get("/api/trick-views", () => HttpResponse.json({ rev: 2, views: [{ trick: "morph", session: ADDRESS, on: true, sent: [{ rid: "r1", at: "2026-11-10T10:00:00.000Z", kind: "tap", line: LINE }] }] })));
    const stop = showAgentViews(ADDRESS);
    await act(async () => {
      await __settleAgentViews();
    });
    return stop;
  }

  afterEach(() => __resetAgentViews());

  it("is drawn without the head and the tail when the bridge lists the line as sent through the view", async () => {
    const stop = await seed();
    const { container } = render(<ItemView item={{ id: "u", kind: "user", text: LINE }} />);
    expect(container.textContent).toContain('tapped "Fast" in "Speed"');
    expect(container.textContent).not.toContain("[view:");
    expect(container.textContent).not.toContain("rules");
    stop();
  });

  it("is drawn whole when the bridge did not send it through the view, even with the same head", async () => {
    const stop = await seed();
    const lookAlike = "[view:morph lodge/w1:p1#ab12] from operator: show the plan";
    const { container, rerender } = render(<ItemView item={{ id: "u", kind: "user", text: lookAlike }} />);
    expect(container.textContent).toContain("[view:morph");
    rerender(<ItemView item={{ id: "u", kind: "user", text: "please continue" }} />);
    expect(container.textContent).toContain("please continue");
    stop();
  });
});
