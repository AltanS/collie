import { isWebUrl, paneSignalCopy, paneSignalPorts, paneSignalProgress, signalPercent } from "./pane-signals";
import type { JsonValue } from "./json";
import type { AgentView } from "./types";

// The pane signals as a row and the pane view read them. A crew member's pane arrives as that machine sent it, so a
// field of the wrong shape reads as absent.

// A body the types forbid and a crew member could send.
function bad<T>(value: JsonValue): T {
  // SAFETY: test only. The point of every case that calls this is that the value is NOT a `T`, to see the reader refuse it.
  return value as T;
}

describe("paneSignalProgress", () => {
  it("reads each state, with its number when it has one", () => {
    expect(paneSignalProgress({ paneProgress: { state: "set", value: 40 } })).toEqual({ state: "set", value: 40 });
    expect(paneSignalProgress({ paneProgress: { state: "pause", value: 10 } })).toEqual({ state: "pause", value: 10 });
    expect(paneSignalProgress({ paneProgress: { state: "error" } })).toEqual({ state: "error", value: null });
    expect(paneSignalProgress({ paneProgress: { state: "set" } })).toEqual({ state: "set", value: null });
  });

  it("gives an indeterminate report no number, whatever it carries", () => {
    expect(paneSignalProgress({ paneProgress: { state: "indeterminate", value: 50 } })).toEqual({ state: "indeterminate", value: null });
  });

  it("is null for no report, an unknown state or a body that is no object", () => {
    expect(paneSignalProgress({})).toBeNull();
    expect(paneSignalProgress({ paneProgress: bad<AgentView["paneProgress"]>({ state: "done" }) })).toBeNull();
    expect(paneSignalProgress({ paneProgress: bad<AgentView["paneProgress"]>("40") })).toBeNull();
    expect(paneSignalProgress({ paneProgress: bad<AgentView["paneProgress"]>(null) })).toBeNull();
  });

  it("drops a number outside 0 to 100 or not a number and keeps the state", () => {
    expect(paneSignalProgress({ paneProgress: { state: "set", value: 140 } })?.value).toBeNull();
    expect(paneSignalProgress({ paneProgress: { state: "set", value: -1 } })?.value).toBeNull();
    expect(paneSignalProgress({ paneProgress: bad<AgentView["paneProgress"]>({ state: "set", value: "40" }) })?.value).toBeNull();
  });

  it("says the percent as a whole number, and none without a number", () => {
    expect(signalPercent({ state: "set", value: 40.4 })).toBe(40);
    expect(signalPercent({ state: "set", value: null })).toBeNull();
    expect(signalPercent(null)).toBeNull();
  });
});

describe("paneSignalPorts", () => {
  it("lists the ports in port order, with the wire's url exactly", () => {
    const ports = paneSignalPorts({
      ports: [{ port: 8080 }, { port: 3000, url: "http://dev.example:3000/" }, { port: 5173, url: "https://dev.example:5173" }],
    });
    expect(ports).toEqual([{ port: 3000, url: "http://dev.example:3000/" }, { port: 5173, url: "https://dev.example:5173" }, { port: 8080 }]);
  });

  it("links only an http or https address: any other url makes the port local", () => {
    const ports = paneSignalPorts({
      ports: [
        { port: 1, url: "javascript:alert(1)" },
        { port: 2, url: "data:text/html,x" },
        { port: 3, url: "//host:3" },
        { port: 4, url: "host:4" },
        { port: 5, url: "ftp://host:5" },
        { port: 6, url: "" },
      ],
    });
    expect(ports.every((port) => port.url === undefined)).toBe(true);
    expect(ports).toHaveLength(6);
    expect(isWebUrl("http://a")).toBe(true);
    expect(isWebUrl("https://a")).toBe(true);
    expect(isWebUrl("HTTP://a")).toBe(false);
  });

  it("is empty for none, and skips an entry that is not a port", () => {
    expect(paneSignalPorts({})).toEqual([]);
    expect(paneSignalPorts({ ports: bad<AgentView["ports"]>("3000") })).toEqual([]);
    expect(paneSignalPorts({ ports: bad<AgentView["ports"]>([null, { port: "3000" }, { port: 0 }, { port: 70000 }, { port: 2.5 }, { port: 4000 }]) })).toEqual([{ port: 4000 }]);
  });

  it("keeps one entry for a port twice, the one that can be opened", () => {
    expect(paneSignalPorts({ ports: [{ port: 3000 }, { port: 3000, url: "http://h:3000" }, { port: 3000 }] })).toEqual([{ port: 3000, url: "http://h:3000" }]);
  });
});

describe("paneSignalCopy", () => {
  it("reads the id and whether it is too large", () => {
    expect(paneSignalCopy({ clipboard: { id: "c1", bytes: 10, at: 1 } })).toEqual({ id: "c1", tooLarge: false, bytes: 10 });
    expect(paneSignalCopy({ clipboard: { id: "c2", bytes: 9_000_000, at: 1, tooLarge: true } })).toEqual({ id: "c2", tooLarge: true, bytes: 9_000_000 });
  });

  it("leaves the size out when the mark's bytes are not a usable number", () => {
    expect(paneSignalCopy({ clipboard: bad<AgentView["clipboard"]>({ id: "c3", bytes: "9", at: 1 }) })).toEqual({ id: "c3", tooLarge: false });
    expect(paneSignalCopy({ clipboard: { id: "c4", bytes: -1, at: 1 } })).toEqual({ id: "c4", tooLarge: false });
  });

  it("is null for none or a mark with no id", () => {
    expect(paneSignalCopy({})).toBeNull();
    expect(paneSignalCopy({ clipboard: { id: "", bytes: 1, at: 1 } })).toBeNull();
    expect(paneSignalCopy({ clipboard: bad<AgentView["clipboard"]>({ bytes: 1 }) })).toBeNull();
  });
});
