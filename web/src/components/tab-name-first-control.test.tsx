import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { __reloadTabNameFirst, __resetTabNameFirst, tabNameFirst } from "@/lib/tab-name-first";
import { TabNameFirstControl } from "./tab-name-first-control";

const KEY = "collie:tab-name-first:v1";
const LABEL = "Tab name first";

beforeEach(() => __resetTabNameFirst());
afterEach(() => {
  cleanup();
  __resetTabNameFirst();
});

describe("TabNameFirstControl", () => {
  it("reads off by default and stores nothing", () => {
    render(<TabNameFirstControl />);
    expect(screen.getByRole("switch", { name: LABEL })).not.toBeChecked();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("stores on with a tap, and clears it with the next", async () => {
    const user = userEvent.setup();
    render(<TabNameFirstControl />);
    const toggle = screen.getByRole("switch", { name: LABEL });
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(localStorage.getItem(KEY)).toBe("1");
    expect(tabNameFirst()).toBe(true);
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("reads on for a device that stored on", () => {
    localStorage.setItem(KEY, "1");
    __reloadTabNameFirst();
    render(<TabNameFirstControl />);
    expect(screen.getByRole("switch", { name: LABEL })).toBeChecked();
  });

  it("follows changes from another browser tab via the storage event", () => {
    render(<TabNameFirstControl />);
    const toggle = screen.getByRole("switch", { name: LABEL });
    expect(toggle).not.toBeChecked();
    act(() => {
      localStorage.setItem(KEY, "1");
      window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: "1" }));
    });
    expect(toggle).toBeChecked();
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(toggle).not.toBeChecked();
  });
});
