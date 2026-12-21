import { describe, expect, test } from "bun:test";

import { LINK_HOST_LOOKUP_TIMEOUT_MS, LINK_HOST_RECHECK_MS, LINK_HOST_RETRY_MS, LinkHostProof, linkHostCandidates } from "./link-host.ts";
import { POKE_WINDOW_MS } from "./pane-signals-mux.ts";
import { fakeTimers, pane, rig } from "./pane-signals.rig.ts";

// A port's link names this machine, proven, or there is no link (ADR 0206, addendum "Counsel round"). Every test
// passes a fake resolver and fake interfaces: no test does a real DNS lookup.

const OWN = new Set(["100.101.2.3", "fd7a:115c::9", "192.168.1.4", "127.0.0.1", "::1"]);
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function proof(dns: Record<string, readonly string[] | "throw" | "reject" | "hang">, names: readonly string[]) {
  const clock = fakeTimers();
  const asked: string[] = [];
  let changes = 0;
  const own = { addresses: OWN };
  const p = new LinkHostProof({
    names,
    resolve: (name) => {
      asked.push(name);
      const answer = dns[name];
      if (answer === "throw") throw new Error("resolver");
      if (answer === "reject" || answer === undefined) return Promise.reject(new Error("ENOTFOUND"));
      if (answer === "hang") return new Promise(() => undefined);
      return Promise.resolve(answer);
    },
    ownAddresses: () => own.addresses,
    setTimer: clock.timers.setTimer,
    onChange: () => void (changes += 1),
  });
  return { p, clock, asked, changes: () => changes, own };
}

describe("the candidates", () => {
  test("every dotted DNS name of the hosts list, lower case, once, with no port; IPs and bare words are none", () => {
    expect(linkHostCandidates(["Box.Example-Tailnet.test", "proxy.example-tailnet.test:443", "100.101.2.3", "[fd7a::1]", "box", "box.example-tailnet.test."])).toEqual([
      "box.example-tailnet.test",
      "proxy.example-tailnet.test",
    ]);
  });
});

describe("the proof", () => {
  test("a name whose every address this machine holds is proven; a proxy name before it is passed over", async () => {
    const { p } = proof({ "proxy.example-tailnet.test": ["100.64.10.5"], "box.example-tailnet.test": ["100.101.2.3", "fd7a:115c::9"] }, ["proxy.example-tailnet.test", "box.example-tailnet.test"]);
    expect(p.current()).toBeUndefined();
    p.start();
    await settle();
    expect(p.current()).toBe("box.example-tailnet.test");
  });

  test("a name with one address of another machine among its own is not proven", async () => {
    const { p } = proof({ "box.example-tailnet.test": ["100.101.2.3", "100.64.10.5"] }, ["box.example-tailnet.test"]);
    p.start();
    await settle();
    expect(p.current()).toBeUndefined();
  });

  test("a name that resolves to loopback proves nothing", async () => {
    const { p } = proof({ "box.example-tailnet.test": ["127.0.0.1"], "two.example-tailnet.test": ["::1"] }, ["box.example-tailnet.test", "two.example-tailnet.test"]);
    p.start();
    await settle();
    expect(p.current()).toBeUndefined();
  });

  test("a v4-mapped or zoned spelling of an own address counts as that address and keeps its real family", async () => {
    const dotted = proof({ "box.example-tailnet.test": ["::ffff:100.101.2.3"] }, ["box.example-tailnet.test"]);
    dotted.p.start();
    await settle();
    expect(dotted.p.current()).toBe("box.example-tailnet.test");
    expect(dotted.p.families()).toEqual({ v4: true, v6: false });

    const hex = proof({ "box.example-tailnet.test": ["::ffff:6465:203"] }, ["box.example-tailnet.test"]);
    hex.p.start();
    await settle();
    expect(hex.p.current()).toBe("box.example-tailnet.test");
    expect(hex.p.families()).toEqual({ v4: true, v6: false });
  });

  test("link-local IPv6, unspecified wildcards, and invalid DNS records never prove a name or widen its families", async () => {
    const withLinkLocal = new Set([...OWN, "fe80::1", "fe80::1%utun4", "fe80::1%12", "0.0.0.0", "::"]);
    const cases: readonly (readonly string[])[] = [
      ["fe80::1"],
      ["fe80::1%utun4"],
      ["fe80::1%12"],
      ["100.101.2.3", "fe80::1"],
      ["0.0.0.0"],
      ["::"],
      ["100.101.2.3", "not-an-ip"],
    ];
    for (const answer of cases) {
      const { p, own } = proof({ "box.example-tailnet.test": answer }, ["box.example-tailnet.test"]);
      own.addresses = withLinkLocal;
      p.start();
      await settle();
      expect(p.current()).toBeUndefined();
      expect(p.families()).toBeUndefined();
    }
  });

  test("a resolver that throws, rejects or never answers proves nothing and throws nothing; a hang ends at its deadline", async () => {
    const { p, clock, asked } = proof({ "a.example-tailnet.test": "throw", "b.example-tailnet.test": "reject", "c.example-tailnet.test": "hang", "box.example-tailnet.test": ["100.101.2.3"] }, [
      "a.example-tailnet.test",
      "b.example-tailnet.test",
      "c.example-tailnet.test",
      "box.example-tailnet.test",
    ]);
    expect(() => p.start()).not.toThrow();
    await settle();
    expect(asked).toEqual(["a.example-tailnet.test", "b.example-tailnet.test", "c.example-tailnet.test"]);
    expect(p.current()).toBeUndefined();
    clock.advance(LINK_HOST_LOOKUP_TIMEOUT_MS);
    await settle();
    expect(p.current()).toBe("box.example-tailnet.test");
  });

  test("with no name proven it checks again every 10 minutes; a proven name is checked again every hour, and drops when it stops holding", async () => {
    const { p, clock, asked, changes, own } = proof({ "box.example-tailnet.test": ["100.64.10.5"] }, ["box.example-tailnet.test"]);
    p.start();
    await settle();
    expect(asked).toHaveLength(1);
    // The interface comes up: the next check, ten minutes on, proves the name.
    own.addresses = new Set([...OWN, "100.64.10.5"]);
    clock.advance(LINK_HOST_RETRY_MS - 1);
    await settle();
    expect(asked).toHaveLength(1);
    clock.advance(1);
    await settle();
    expect(asked).toHaveLength(2);
    expect(p.current()).toBe("box.example-tailnet.test");
    expect(changes()).toBe(1);
    // Proven: the next check is an hour on, not ten minutes.
    clock.advance(LINK_HOST_RETRY_MS);
    await settle();
    expect(asked).toHaveLength(2);
    own.addresses = OWN;
    clock.advance(LINK_HOST_RECHECK_MS - LINK_HOST_RETRY_MS);
    await settle();
    expect(asked).toHaveLength(3);
    expect(p.current()).toBeUndefined();
    expect(p.families()).toBeUndefined();
    expect(changes()).toBe(2);
    p.stop();
    clock.advance(10 * LINK_HOST_RECHECK_MS);
    await settle();
    expect(asked).toHaveLength(3);
  });
});

describe("the store's links follow the proof", () => {
  test("until a name is proven a reachable port shows no link; once proven its pane is poked and the link appears", async () => {
    let name: string | undefined;
    const { send, inner, paneOf, store, changed, advance } = rig(undefined, { tailnet: { addresses: new Set(["100.101.2.3"]) }, linkName: () => name });
    inner.snap = { panes: [pane("p"), pane("q"), pane("r")], spaces: [], tabs: [] };
    send("p", { kind: "ports", status: "ok", ports: [{ port: 3000, address: "0.0.0.0" }] });
    send("q", { kind: "ports", status: "ok", ports: [{ port: 4000, address: "192.168.1.4" }] });
    send("r", { kind: "ports", status: "ok", ports: [{ port: 5000, address: "127.0.0.1" }] });
    expect((await paneOf("p"))?.ports).toEqual([{ port: 3000 }]);
    advance(POKE_WINDOW_MS);
    changed.length = 0;
    name = "box.example-tailnet.test";
    store.relink();
    // Only the pane with a reachable port is poked; an unlinked LAN pane and a loopback-only pane have nothing to link.
    expect(changed).toEqual(["p"]);
    expect((await paneOf("p"))?.ports).toEqual([{ port: 3000, url: "http://box.example-tailnet.test:3000" }]);
    expect((await paneOf("q"))?.ports).toEqual([{ port: 4000 }]);
    expect((await paneOf("r"))?.ports).toBeUndefined();
  });

  test("an IPv6-only proven name links IPv6 binds and notifies onChange automatically when IPv4 arrives or leaves", async () => {
    let records: readonly string[] = ["fd7a:115c::9"];
    let onChangeCount = 0;
    const clock = fakeTimers();
    let relink: () => void = () => undefined;
    const p = new LinkHostProof({
      names: ["box.example-tailnet.test"],
      resolve: () => Promise.resolve(records),
      ownAddresses: () => OWN,
      setTimer: clock.timers.setTimer,
      onChange: () => {
        onChangeCount += 1;
        relink();
      },
    });
    const { send, inner, paneOf, store, changed, advance } = rig(undefined, {
      tailnet: { addresses: new Set(["100.101.2.3", "fd7a:115c::9"]) },
      linkName: () => p.current(),
      linkFamilies: () => p.families(),
    });
    relink = () => store.relink();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", {
      kind: "ports",
      status: "ok",
      ports: [
        { port: 3000, address: "::ffff:0.0.0.0" },
        { port: 3001, address: "fd7a:115c::9%utun4" },
        { port: 3002, address: "fd7a:115c::9%12" },
      ],
    });
    advance(POKE_WINDOW_MS);
    changed.length = 0;
    p.start();
    await settle();
    expect(p.current()).toBe("box.example-tailnet.test");
    expect(p.families()).toEqual({ v4: false, v6: true });
    expect(onChangeCount).toBe(1);
    expect(changed).toEqual(["p"]);
    expect((await paneOf("p"))?.ports).toEqual([
      { port: 3000 },
      { port: 3001, url: "http://box.example-tailnet.test:3001" },
      { port: 3002, url: "http://box.example-tailnet.test:3002" },
    ]);
    // Once DNS gains an IPv4 record for this machine, onChange fires without changing the name and links port 3000.
    records = ["100.101.2.3", "fd7a:115c::9"];
    advance(POKE_WINDOW_MS);
    changed.length = 0;
    clock.advance(LINK_HOST_RECHECK_MS);
    await settle();
    expect(p.families()).toEqual({ v4: true, v6: true });
    expect(onChangeCount).toBe(2);
    expect(changed).toEqual(["p"]);
    expect((await paneOf("p"))?.ports).toEqual([
      { port: 3000, url: "http://box.example-tailnet.test:3000" },
      { port: 3001, url: "http://box.example-tailnet.test:3001" },
      { port: 3002, url: "http://box.example-tailnet.test:3002" },
    ]);
    // Dropping IPv6 leaves IPv4-only binds linked and unlinks IPv6-only binds automatically.
    records = ["100.101.2.3"];
    advance(POKE_WINDOW_MS);
    changed.length = 0;
    clock.advance(LINK_HOST_RECHECK_MS);
    await settle();
    expect(p.families()).toEqual({ v4: true, v6: false });
    expect(onChangeCount).toBe(3);
    expect(changed).toEqual(["p"]);
    expect((await paneOf("p"))?.ports).toEqual([
      { port: 3000, url: "http://box.example-tailnet.test:3000" },
      { port: 3001 },
      { port: 3002 },
    ]);
  });

  test("an IPv4-only proven name links IPv4 and wildcard binds but leaves IPv6-only binds unlinked", async () => {
    const clock = fakeTimers();
    let relink: () => void = () => undefined;
    const p = new LinkHostProof({
      names: ["box.example-tailnet.test"],
      resolve: () => Promise.resolve(["100.101.2.3"]),
      ownAddresses: () => OWN,
      setTimer: clock.timers.setTimer,
      onChange: () => relink(),
    });
    const { send, inner, paneOf, store } = rig(undefined, {
      tailnet: { addresses: new Set(["100.101.2.3", "fd7a:115c::9"]) },
      linkName: () => p.current(),
      linkFamilies: () => p.families(),
    });
    relink = () => store.relink();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", {
      kind: "ports",
      status: "ok",
      ports: [
        { port: 3000, address: "0.0.0.0" },
        { port: 3001, address: "::ffff:0.0.0.0" },
        { port: 3002, address: "100.101.2.3" },
        { port: 3003, address: "::" },
        { port: 3004, address: "fd7a:115c::9" },
        { port: 3005, address: "fd7a:115c::9%utun4" },
      ],
    });
    p.start();
    await settle();
    expect(p.families()).toEqual({ v4: true, v6: false });
    expect((await paneOf("p"))?.ports).toEqual([
      { port: 3000, url: "http://box.example-tailnet.test:3000" },
      { port: 3001, url: "http://box.example-tailnet.test:3001" },
      { port: 3002, url: "http://box.example-tailnet.test:3002" },
      { port: 3003, url: "http://box.example-tailnet.test:3003" },
      { port: 3004 },
      { port: 3005 },
    ]);
  });
});

describe("start", () => {
  test("a second start runs no second round", async () => {
    const { p, asked } = proof({ "box.example-tailnet.test": ["100.101.2.3"] }, ["box.example-tailnet.test"]);
    p.start();
    p.start();
    await settle();
    expect(asked).toEqual(["box.example-tailnet.test"]);
  });
});
