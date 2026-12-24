// @vitest-environment happy-dom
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

function Harness({ onChange, initial = null }: { onChange?: (v: string[] | null) => void; initial?: string[] | null }) {
  const [selected, setSelected] = useState<string[] | null>(initial);
  return (
    <div>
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
      <p>outside</p>
    </div>
  );
}

const box = (name: string) => screen.getByRole("checkbox", { name });

describe("CheckboxDropdown", () => {
  it("starts with everything checked, and unchecking one keeps the rest", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /All types/ }));
    for (const name of ["All", "review", "execute", "init"]) expect(box(name)).toBeChecked();

    await user.click(box("execute"));
    expect(onChange).toHaveBeenLastCalledWith(["review", "init"]);
    expect(box("All")).not.toBeChecked();
    await user.click(box("review"));
    expect(onChange).toHaveBeenLastCalledWith(["init"]);
    expect(screen.getByRole("button", { name: /Type: init/ })).toBeInTheDocument();
  });

  it("checks several options one after another, and checking every one is All again", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} initial={[]} />);

    await user.click(screen.getByRole("button", { name: /Type: none/ }));
    await user.click(box("review"));
    await user.click(box("init"));
    expect(onChange).toHaveBeenLastCalledWith(["review", "init"]);
    expect(screen.getByRole("button", { name: /Type: 2 selected/ })).toBeInTheDocument();

    await user.click(box("execute"));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(box("All")).toBeChecked();
  });

  it("turns every option on or off with All", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.click(box("All"));
    expect(onChange).toHaveBeenLastCalledWith([]);
    for (const name of ["review", "execute", "init"]) expect(box(name)).not.toBeChecked();

    await user.click(box("All"));
    expect(onChange).toHaveBeenLastCalledWith(null);
    for (const name of ["review", "execute", "init"]) expect(box(name)).toBeChecked();
  });

  it("closes on Escape or a click outside", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /All types/ }));
    await user.click(screen.getByText("outside"));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
