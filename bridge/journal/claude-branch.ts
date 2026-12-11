// Claude Code's own name for a `/branch` copy of a session (observed on 2.1.345, 2026-12-11).
//
// `/branch` names the new session after the old one: its name, or the start of a prompt when it had
// none, then " (Branch)", or " (Branch 2)" and up for a later branch. Claude Code writes that name in
// the rows a `/rename` writes (`custom-title`, `agent-name`) and paints it into its input box, so it
// looks like a name the person chose. It is not: a person who named nothing gets the start of
// whatever they typed first, a pasted note or a WalkyTalky header. Collie reads such a name as no
// name, so the tab's name or the agent's own title names the session instead.
//
// KNOWN LIMIT, accepted: a name a person typed that ends in "(Branch)" reads as Claude Code's own.

/** Claude Code's branch suffix, as its own code matches it. */
const BRANCH_SUFFIX = / \(Branch(?: \d+)?\)$/u;

/** Whether `name` is the name Claude Code gave a `/branch` copy, not one a person chose. */
export function isClaudeBranchName(name: string): boolean {
  return BRANCH_SUFFIX.test(name.trimEnd());
}
