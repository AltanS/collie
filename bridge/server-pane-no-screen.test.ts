import { describe, expect, test } from "bun:test";

import { loadConfig } from "./config.ts";
import { apiError } from "./error-codes.ts";
import { muxGone, muxUnreachable, muxUnsupported, type MuxAdapter, type MuxRefusalOutcome } from "./mux/types.ts";
import { readPane } from "./server.ts";

/** A screen read that answers with `refusal`, the way an adapter does. Only `mux` and `readGrid` are reached. */
function adapterRefusing(refusal: MuxRefusalOutcome): MuxAdapter {
  const stub: Partial<MuxAdapter> = {
    mux: "durable",
    readGrid: () => Promise.resolve(refusal),
  };
  // SAFETY: `readPane` reaches `mux` for its error text and `readGrid`, both present above.
  return stub as MuxAdapter;
}

async function readWith(refusal: MuxRefusalOutcome): Promise<Response> {
  const url = new URL("http://x/api/pane/conversation-1");
  return readPane(adapterRefusing(refusal), loadConfig({}), "conversation-1", url, new Request(url));
}

describe("readPane: a pane with no screen", () => {
  test("a refusal as unsupported answers 409 with the code pane.no_screen", async () => {
    const res = await readWith(muxUnsupported("paneGrid", "A durable conversation has no terminal screen."));
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({
      ok: false,
      code: "pane.no_screen",
      error: "this pane has no terminal screen",
      detail: { capability: "paneGrid" },
    });
  });

  test("the body is the catalogue's own sentence and code", async () => {
    const body = await (await readWith(muxUnsupported("paneGrid", "x"))).json();
    expect(body).toEqual({ ok: false, ...apiError("pane.no_screen", { capability: "paneGrid" }) });
  });

  test("any other refusal keeps the 502 text, byte for byte", async () => {
    const unreachable = await readWith(muxUnreachable("the program did not answer"));
    expect(unreachable.status).toBe(502);
    expect(await unreachable.text()).toBe("durable read failed: the program did not answer");

    const gone = await readWith(muxGone("The conversation is not in the durable agent's layout."));
    expect(gone.status).toBe(502);
    expect(await gone.text()).toBe("durable read failed: The conversation is not in the durable agent's layout.");
  });
});
