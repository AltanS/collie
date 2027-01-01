import type { AgentView } from "@/lib/types";

/**
 * Whether a program draws this pane's whole screen, so the phone shows its rows unwrapped and from the
 * top one (#977). Shell panes only: an agent pane may run on the alternate screen too, and its
 * conversation is read wrapped, from the tail. A bridge that cannot tell sends nothing, which reads as no.
 */
export function isFullScreen(pane: Pick<AgentView, "kind" | "fullScreen"> | undefined): boolean {
  return pane?.kind === "shell" && pane.fullScreen === true;
}
