import { render, screen, waitFor, within } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AppShell, Wordmark } from "../src/index";

const nav = [
  { href: "#/", label: "Connections", icon: "database" as const, current: true },
  { href: "#/history", label: "History", icon: "history" as const },
  { href: "#/settings", label: "Settings", icon: "settings" as const },
];

function Shell() {
  return (
    <AppShell brand={<Wordmark href="#/" />} nav={nav} footer="Runnel 1.0.0">
      <p>Page</p>
    </AppShell>
  );
}

describe("AppShell", () => {
  it("marks only the current page in the sidebar", () => {
    render(() => <Shell />);
    const sidebar = screen.getByRole("navigation", { name: "Main" });
    const links = within(sidebar).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Connections", "History", "Settings"]);
    expect(links.map((l) => l.getAttribute("aria-current"))).toEqual(["page", null, null]);
  });

  it("skips to the content without changing the address", async () => {
    const user = userEvent.setup();
    location.hash = "#/history";
    render(() => <Shell />);
    await user.click(screen.getByRole("button", { name: "Skip to content" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(location.hash).toBe("#/history");
  });

  it("opens the navigation drawer from the menu button and closes it on navigation", async () => {
    const user = userEvent.setup();
    render(() => <Shell />);
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const drawer = await screen.findByRole("dialog", { name: "Navigation" });
    await user.click(within(drawer).getByRole("link", { name: "History" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes the drawer on Escape and returns focus to the menu button", async () => {
    const user = userEvent.setup();
    render(() => <Shell />);
    const menu = screen.getByRole("button", { name: "Open navigation" });
    await user.click(menu);
    const drawer = await screen.findByRole("dialog", { name: "Navigation" });
    await waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it("collapses the sidebar to a rail from the keyboard and expands it again", async () => {
    const user = userEvent.setup();
    render(() => <Shell />);
    const sidebar = document.getElementById("sidebar");
    const collapse = screen.getByRole("button", { name: "Collapse sidebar" });
    collapse.focus();
    await user.keyboard("{Enter}");
    // The same button stays focused and now expands; links keep their names as tooltips.
    expect(document.activeElement).toBe(collapse);
    expect(collapse.getAttribute("aria-label")).toBe("Expand sidebar");
    expect(sidebar?.hasAttribute("data-collapsed")).toBe(true);
    const rail = within(sidebar as HTMLElement).getByRole("navigation", { name: "Main" });
    const links = within(rail).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("title"))).toEqual([
      "Connections",
      "History",
      "Settings",
    ]);
    expect(within(rail).getByRole("link", { name: "History" })).toBeTruthy();
    expect(within(sidebar as HTMLElement).queryByRole("link", { name: "runnel" })).toBeNull();
    expect(within(sidebar as HTMLElement).queryByText("Runnel 1.0.0")).toBeNull();
    await user.keyboard(" ");
    expect(collapse.getAttribute("aria-label")).toBe("Collapse sidebar");
    expect(sidebar?.hasAttribute("data-collapsed")).toBe(false);
    expect(links.map((l) => l.getAttribute("title"))).toEqual([null, null, null]);
  });

  it("keeps labels in the narrow-screen drawer while the sidebar is collapsed", async () => {
    const user = userEvent.setup();
    render(() => <Shell />);
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const drawer = await screen.findByRole("dialog", { name: "Navigation" });
    expect(within(drawer).queryByRole("button", { name: /sidebar/ })).toBeNull();
    expect(within(drawer).getByText("Runnel 1.0.0")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "History" }).textContent).toBe("History");
    for (const link of within(drawer).getAllByRole("link"))
      expect(link.getAttribute("title")).toBeNull();
  });
});
