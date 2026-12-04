import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PortChip, PortMarks } from "./pane-ports";

describe("PortChip", () => {
  it("is a link with the wire's url exactly, in a new tab with no opener, when the bridge sent an http address", () => {
    render(<PortChip port={{ port: 3000, url: "http://dev.example:3000/app?x=1" }} />);
    const link = screen.getByRole("link", { name: ":3000" });
    expect(link).toHaveAttribute("href", "http://dev.example:3000/app?x=1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.querySelector('[data-icon="open-external"]')).not.toBeNull();
    expect(link.className).toContain("font-mono");
  });

  it.each([
    ["https", "https://dev.example/"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,hi"],
    ["a bare host", "dev.example:3000"],
    ["not an address", "not a url"],
    ["ftp", "ftp://dev.example/"],
  ])("is drawn as a local port with no link when the url is %s", (_name, url) => {
    render(<PortChip port={{ port: 443, url }} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: ":443" })).toHaveAttribute("data-local");
  });

  it("is no link when there is no url: a muted button", () => {
    render(<PortChip port={{ port: 8080 }} />);
    expect(screen.queryByRole("link")).toBeNull();
    const chip = screen.getByRole("button", { name: ":8080" });
    expect(chip).toHaveAttribute("data-local");
    expect(chip.className).toContain("text-muted-foreground");
  });

  it("opens the app's sheet with the one sentence when the local chip is tapped", async () => {
    render(<PortChip port={{ port: 8080 }} />);
    expect(screen.queryByText("This port listens on the machine only. The phone cannot open it.")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: ":8080" }));
    expect(screen.getByText("This port listens on the machine only. The phone cannot open it.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("PortMarks, a row's ports", () => {
  it("draws up to two marks in the mono face and no control", () => {
    const { container } = render(<PortMarks ports={[{ port: 3000, url: "http://h:3000" }, { port: 8080 }]} />);
    const marks = container.querySelectorAll('[data-slot="port-mark"]');
    expect([...marks].map((mark) => mark.textContent)).toEqual([":3000", ":8080"]);
    expect(marks[0]!.className).toContain("font-mono");
    expect(container.querySelector("a, button")).toBeNull();
    expect(container.querySelector('[data-slot="port-more"]')).toBeNull();
  });

  it("says +N for the rest after the first two", () => {
    const { container } = render(<PortMarks ports={[{ port: 1 }, { port: 2 }, { port: 3 }, { port: 4 }, { port: 5 }]} />);
    expect(container.querySelectorAll('[data-slot="port-mark"]')).toHaveLength(2);
    expect(container.querySelector('[data-slot="port-more"]')).toHaveTextContent("+3");
  });

  it("draws nothing for no ports", () => {
    const { container } = render(<PortMarks ports={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
