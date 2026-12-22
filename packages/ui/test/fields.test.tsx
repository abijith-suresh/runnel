import { render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { Combobox, Switch, TextField } from "../src/index";

describe("TextField", () => {
  it("commits once the value is settled and ties a failure to the input", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(() => (
      <TextField label="Limit" defaultValue="" onCommit={onCommit} error="Enter 1 to 10." />
    ));
    const input = screen.getByLabelText("Limit");
    await user.type(input, "20");
    expect(onCommit).not.toHaveBeenCalled();
    await user.tab();
    expect(onCommit.mock.calls).toEqual([["20"]]);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(input.getAttribute("aria-describedby") ?? "");
    expect(error?.textContent).toBe("Enter 1 to 10.");
  });
});

describe("Combobox", () => {
  it("offers every option, filters while typing and keeps a new name", async () => {
    const user = userEvent.setup();
    const [value, setValue] = createSignal("work");
    render(() => (
      <Combobox
        label="Environment"
        newLabel="New environment"
        options={["personal", "work"]}
        value={value()}
        onChange={setValue}
      />
    ));
    const input = screen.getByRole<HTMLInputElement>("combobox", { name: "Environment" });
    const options = () => screen.queryAllByRole("option").map((o) => o.textContent);
    expect(input.value).toBe("work");
    await user.click(input);
    expect(options()).toEqual(["personal", "work"]);
    await user.clear(input);
    await user.type(input, "per");
    expect(options()).toEqual(["personal", "New environmentper"]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect([value(), input.value, options()]).toEqual(["personal", "personal", []]);
    // Picking what is already chosen keeps it and closes the list, like any other pick.
    await user.click(input);
    await user.click(screen.getByRole("option", { name: "personal" }));
    expect([value(), input.value, options()]).toEqual(["personal", "personal", []]);
    await user.clear(input);
    await user.type(input, "person");
    await user.click(screen.getByRole("option", { name: /New environment/ }));
    expect([value(), input.value, options()]).toEqual(["person", "person", []]);
    await user.clear(input);
    await user.type(input, "staging");
    await user.keyboard("{Enter}");
    expect(options()).toEqual([]);
    await user.tab();
    expect([value(), input.value]).toEqual(["staging", "staging"]);
  });
});

describe("Switch", () => {
  it("is a named switch that the keyboard can flip", async () => {
    const user = userEvent.setup();
    const [on, setOn] = createSignal(true);
    render(() => <Switch aria-label="Keep history" checked={on()} onChange={setOn} />);
    const input = screen.getByRole<HTMLInputElement>("switch", { name: "Keep history" });
    expect(input.checked).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(input);
    await user.keyboard(" ");
    expect(on()).toBe(false);
  });
});
