import { render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { Button, Dialog, TextField } from "../src/index";

function Harness() {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Rename…</Button>
      <Dialog
        open={open()}
        onOpenChange={setOpen}
        title="Rename connection"
        footer={<Button onClick={() => setOpen(false)}>Cancel</Button>}
      >
        <TextField label="Name" defaultValue="atlas-main" />
      </Dialog>
    </>
  );
}

describe("Dialog", () => {
  it("focuses the first field on open and returns focus to the opener on Escape", async () => {
    const user = userEvent.setup();
    render(() => <Harness />);
    const trigger = screen.getByRole("button", { name: "Rename…" });

    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Rename connection" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("leaves the focus alone when someone was quicker than the opening", async () => {
    render(() => <Harness />);
    const trigger = screen.getByRole("button", { name: "Rename…" });
    trigger.focus();
    trigger.click();
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    cancel.focus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(cancel);

    cancel.click();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("keeps Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(() => <Harness />);
    await user.click(screen.getByRole("button", { name: "Rename…" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });
});
