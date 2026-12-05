import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "bun:test";
import { useState } from "react";
import { CheckboxDropdown } from "@/components/shared/menus/checkbox-dropdown";

const OPTIONS = [
  { value: "review", label: "review" },
  { value: "execute", label: "execute" },
  { value: "init", label: "init" },
];

function Harness({ onChange }: { onChange?: (v: string[]) => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <CheckboxDropdown
      label="Type"
      allLabel="All types"
      options={OPTIONS}
      selected={selected}
      onChange={(v) => {
        setSelected(v);
        onChange?.(v);
      }}
    />
  );
}

describe("CheckboxDropdown", () => {
  it("toggles several options without closing, and names what is picked on the trigger", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.click(screen.getByRole("checkbox", { name: "review" }));
    expect(screen.getByRole("button", { name: /Type: review/ })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "init" }));
    expect(onChange).toHaveBeenLastCalledWith(["review", "init"]);
    expect(screen.getByRole("button", { name: /Type: 2 selected/ })).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "review" }));
    expect(onChange).toHaveBeenLastCalledWith(["init"]);
  });

  it("clears the selection, and closes on Escape or a click outside", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <div>
        <Harness onChange={onChange} />
        <p>outside</p>
      </div>,
    );
    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.click(screen.getByRole("checkbox", { name: "execute" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenLastCalledWith([]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.click(screen.getByText("outside"));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
