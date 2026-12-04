// Pane signals section of the design reference: what a program in a pane tells its terminal, drawn. A progress
// bar 2px high on the lower edge of a row and of the pane's header, the ports a program listens on, and a text it
// copied. Every card mounts the real components with real fixtures; the pane card is the real pane view.
// FINAL STATES only (ADR 0206).

import { AgentCard } from "@/components/agent-card";
import { NotifyPrefsCard } from "@/components/notify-prefs-control";
import { CopiedTextView } from "@/components/pane-copy-chip";
import { ListGroup } from "@/components/ui/list-group";
import { paneRowKey } from "@/lib/hosts";
import type { AgentView, PaneClipboardMark, PanePort, PaneProgressReport } from "@/lib/types";
import { herd, homeSolo, paneWorking, type PaneFixture } from "../fixtures";
import { PackedRootRouter, PaneRouter } from "../harness";
import { Card, Group, Section, Stage, type SectionDef } from "../layout";
import { PhoneFrameCard } from "./shared";

const SETTING_PREFS = { blocked: true, done: false, individual: true, updates: true, cache: false, machines: true, decisions: true, words: true, program: false };

export const DEF: SectionDef = {
  id: "pane-signals",
  title: "Pane signals",
  intent:
    "What a program in a pane tells its terminal: a progress, the ports it listens on, a text it copied. A 2px bar on the lower edge of a row and of the pane's header, port chips, and the signals strip under the header.",
};

const base: AgentView = herd.find((pane) => pane.status === "working") ?? herd[0]!;

/** A row of a pane with a signal, under a row of the same pane with none: the two are the same height. */
function RowPair({ signal, tag }: { signal: Partial<AgentView>; tag: string }) {
  const plain: AgentView = { ...base, paneId: `${base.paneId}-${tag}-plain`, sessionName: "No signal" };
  const shown: AgentView = { ...base, ...signal, paneId: `${base.paneId}-${tag}`, sessionName: "Dev server" };
  return (
    <PackedRootRouter data={homeSolo}>
      <PhoneFrameCard height={150}>
        <div className="px-4 py-4">
          <ListGroup>
            {[plain, shown].map((pane) => (
              <AgentCard key={paneRowKey(pane)} agent={pane} onClick={() => {}} statusStyle="dot" density="row" />
            ))}
          </ListGroup>
        </div>
      </PhoneFrameCard>
    </PackedRootRouter>
  );
}

const progress = (report: PaneProgressReport): Partial<AgentView> => ({ paneProgress: report });
const linked: PanePort = { port: 3000, url: "http://workshop.example:3000" };
const local: PanePort = { port: 8080 };
const ports = (...list: PanePort[]): Partial<AgentView> => ({ ports: list });

const copyMark: PaneClipboardMark = { id: "copy-1", bytes: 148, at: 1_700_000_000_000 };

/** The pane view with a running dev server, a progress and a copied text, in the real route. */
const paneWithSignals: PaneFixture = {
  ...paneWorking,
  pane: {
    ...paneWorking.pane,
    paneId: `${paneWorking.pane.paneId}-signals`,
    paneProgress: { state: "set", value: 62 },
    ports: [linked, local],
    clipboard: copyMark,
  },
};

export function PaneSignalsSection() {
  return (
    <Section def={DEF}>
      <Group title="Progress on a row">
        <Card state="pane-signal-row-set" label="1 set, with its percent">
          <RowPair tag="set" signal={progress({ state: "set", value: 40 })} />
        </Card>
        <Card state="pane-signal-row-moving" label="2 indeterminate, moving">
          <RowPair tag="moving" signal={progress({ state: "indeterminate" })} />
        </Card>
        <Card state="pane-signal-row-pause" label="3 paused, still">
          <RowPair tag="pause" signal={progress({ state: "pause", value: 40 })} />
        </Card>
        <Card state="pane-signal-row-error" label="4 error">
          <RowPair tag="error" signal={progress({ state: "error", value: 40 })} />
        </Card>
      </Group>

      <Group title="Ports on a row">
        <Card state="pane-signal-row-ports" label="5 linked and local">
          <RowPair tag="ports" signal={ports(linked, local)} />
        </Card>
        <Card state="pane-signal-row-ports-more" label="6 more than two">
          <RowPair tag="ports-more" signal={ports(linked, local, { port: 5173 }, { port: 9229 }, { port: 9300 })} />
        </Card>
      </Group>

      <Group title="The pane view">
        <Card state="pane-signal-header-strip" label="7 header bar and the strip" span={2}>
          <PhoneFrameCard height={760}>
            <PaneRouter home={homeSolo} fixture={paneWithSignals} />
          </PhoneFrameCard>
        </Card>
      </Group>

      <Group title="Copied text">
        <Card state="pane-signal-copy-idle" label="8 copy">
          <Stage height={72}>
            <div className="flex h-full items-center p-4">
              <CopiedTextView state="idle" onCopy={() => {}} />
            </div>
          </Stage>
        </Card>
        <Card state="pane-signal-copy-copied" label="9 copied">
          <Stage height={72}>
            <div className="flex h-full items-center p-4">
              <CopiedTextView state="copied" onCopy={() => {}} />
            </div>
          </Stage>
        </Card>
        <Card state="pane-signal-copy-too-large" label="10 too large">
          <Stage height={72}>
            <div className="flex h-full items-center p-4">
              <CopiedTextView state="too-large" onCopy={() => {}} />
            </div>
          </Stage>
        </Card>
      </Group>

      <Group title="The setting">
        <Card state="pane-signal-setting-off" label="11 program notifications, off">
          <Stage height={150}>
            <div className="p-4">
              <NotifyPrefsCard
                prefs={SETTING_PREFS}
                programOffered
                busy={false}
                onToggle={() => {}}
                entries={[]}
                entriesBusy={false}
                onForget={() => {}}
                only={{ rows: ["updates", "program"], watched: false }}
              />
            </div>
          </Stage>
        </Card>
        <Card state="pane-signal-setting-on" label="12 program notifications, on">
          <Stage height={150}>
            <div className="p-4">
              <NotifyPrefsCard
                prefs={{ ...SETTING_PREFS, program: true }}
                programOffered
                busy={false}
                onToggle={() => {}}
                entries={[]}
                entriesBusy={false}
                onForget={() => {}}
                only={{ rows: ["updates", "program"], watched: false }}
              />
            </div>
          </Stage>
        </Card>
      </Group>
    </Section>
  );
}
