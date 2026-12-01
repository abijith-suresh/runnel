import { render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { SecretField } from "../src/index";

describe("SecretField", () => {
  it("masks the value until the toggle is pressed, then masks it again", async () => {
    const user = userEvent.setup();
    render(() => <SecretField label="Connection string" defaultValue="mongodb://u:p@h/db" />);
    const input = screen.getByLabelText("Connection string") as HTMLInputElement;
    const toggle = screen.getByRole("button", { name: "Show value" });

    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    await user.click(toggle);
    expect(input.type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    await user.click(toggle);
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("turns off browser autofill and spellcheck", () => {
    render(() => <SecretField label="Connection string" />);
    const input = screen.getByLabelText("Connection string");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");
  });

  it("reports typed values and shows an error", async () => {
    const user = userEvent.setup();
    const [value, setValue] = createSignal("");
    render(() => (
      <SecretField
        label="Connection string"
        value={value()}
        onChange={setValue}
        error={value() && !value().startsWith("mongodb") ? "Expected mongodb://" : null}
      />
    ));
    await user.type(screen.getByLabelText("Connection string"), "postgres://x");
    expect(value()).toBe("postgres://x");
    expect(await screen.findByText("Expected mongodb://")).toBeTruthy();
    expect(screen.getByLabelText("Connection string").getAttribute("aria-invalid")).toBe("true");
  });
});
