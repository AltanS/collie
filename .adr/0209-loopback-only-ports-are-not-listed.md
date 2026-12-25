# 0209: Loopback-only ports are not listed

- **Status:** Accepted
- **Date:** 2026-12-21
- **Supersedes in part:** [ADR 0206](./0206-pane-signals-a-program-tells-its-terminal.md), the first sentence of the
  second "Left out, on purpose" bullet ("A port bound to `127.0.0.1` is listed with no link").
- **Trail:** issue 915 (`@waynehoover`: Claude Code's local server on `127.0.0.1` showed an unopenable port chip in
  every Rex session), the operator's approval and counsel review of 2026-12-21. Files:
  `bridge/pane-signals-store.ts`, `bridge/pane-signals.test.ts`, `bridge/pane-signals-hardening.test.ts`,
  `bridge/link-host.test.ts`, `docs/rex.md`, `docs/security.md`, `docs/tokens.md`, `CREW_PROTOCOL.md`.

## Context

ADR 0206 listed every port a program in a Rex block listened on, including `127.0.0.1` and `::1`, with no link.
In practice, agent harnesses such as Claude Code bind internal loopback listeners in every session, filling the
header strip and dashboard rows with muted chips the phone can never open and crowding out real dev servers.

## Decision

1. **Drop ports whose every bind is provably loopback.** In `portRows` (`bridge/pane-signals-store.ts`), sockets
   of the bridge's own process (`entry.pid === ownPid`) are skipped first as before. Each remaining bind is
   normalised with `normalizeIpLiteral(entry.address)` and counts as provably loopback iff
   `plain !== null && isLoopbackIp(plain)` (`127.0.0.0/8`, `::1`, or IPv4-mapped `::ffff:127.x`). A port stays
   listed iff at least one remaining bind on that port is not provably loopback.
2. **Multi-bind and fail-open rules.** A port bound to `127.0.0.1` and `::` stays listed (and linked when the
   proven tailnet host matches); `127.0.0.1` and `192.168.1.4` stays listed unlinked; `127.0.0.1` and `::1` is
   dropped. Link-local (`fe80::/10`) and unparseable addresses are not provably loopback, so they fail open and
   stay listed unlinked.
3. **Filter before the 64-port cap.** Exposed ports are filtered before sorting and slicing to `PANE_PORTS_MAX`
   (64), so lower-numbered loopback ports never crowd out exposed ones. An all-loopback port list leaves the
   pane with no `ports` field and triggers no poke.
4. **What ADR 0206 keeps unchanged.** The second sentence of ADR 0206's second "Left out" bullet stands: Collie
   still never forwards or proxies a loopback port to the tailnet. Decision §7 of ADR 0206 is otherwise
   unchanged: only the port number and a bridge-built link reach clients, and addresses, pids, process names,
   paths and users never leave the machine.
5. **`LocalPortChip` stays.** Unlinked ports still occur legitimately for LAN binds, link-local or unparseable
   addresses, machines with no proven tailnet link name, IPv4/IPv6 DNS family mismatches, and crew members whose
   link host does not match the dial host or that predate this change. `LocalPortChip`
   (`web/src/components/pane-ports.tsx`) and its `pane.signals.port.local*` strings stay untouched.

## Consequences

- A dev server bound only to `localhost` (such as Vite or Next by default) no longer shows a port chip until it
  is started on all addresses (for example with `--host`); `docs/rex.md` notes this.
- Filtering runs in the owning machine's `PaneSignalStore`. In a mixed-version crew, an older member that
  predates this change still sends unlinked loopback port rows until updated, and the lead keeps them as before.
  `CREW_PROTOCOL_VERSION` stays 2.
