// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "bun:test";
import { ListSettingsEditor } from "@/components/utilities/list-settings-editor";

describe("ListSettingsEditor", () => {
  it("adds, reorders and removes rows, then saves the list whole", async () => {
    const onSave = vi.fn(async () => null);
    render(
      <ListSettingsEditor
        columns={[{ key: "name", label: "Name" }]}
        rows={[{ name: "+1" }, { name: "eyes" }]}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getAllByRole("textbox", { name: "Name" })[2], { target: { value: "pray" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Move up" })[2]);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]).toEqual([[{ name: "pray" }, { name: "eyes" }]]);
  });

  it("shows why a save was refused", async () => {
    render(
      <ListSettingsEditor
        columns={[{ key: "name", label: "Name" }]}
        rows={[{ name: "x" }]}
        onSave={async () => "bad name"}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("bad name")).toBeTruthy();
  });
});
