import { render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { Select } from "../src/index";

const make = () => [
  { value: "accounts", label: "accounts" },
  { value: "reports", label: "reports" },
];

describe("Select", () => {
  it("does not report the current value again when the options are replaced", async () => {
    const onChange = vi.fn();
    const [options, setOptions] = createSignal(make());
    render(() => (
      <Select aria-label="Database" options={options()} value="accounts" onChange={onChange} />
    ));

    // Same values, new objects: what a refetch produces.
    setOptions(make());
    flush();
    await waitFor(() => expect(onChange).not.toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onChange).not.toHaveBeenCalled();
  });
});
