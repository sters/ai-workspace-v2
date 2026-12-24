import { useEffect, useRef, useState } from "react";

export interface CheckboxOption {
  value: string;
  label: string;
}

/**
 * A trigger that opens a list of checkboxes, for picking any number of values,
 * headed by an All box that turns every one on or off. `selected` is null when
 * everything is picked — no narrowing — which is also what checking every
 * option by hand gives, so values added later are included too. It stays open
 * while values are toggled and closes on Escape or a click outside.
 */
export function CheckboxDropdown({
  label,
  allLabel,
  options,
  selected,
  onChange,
}: {
  label: string;
  allLabel: string;
  options: CheckboxOption[];
  selected: string[] | null;
  /** The new selection in `options` order, or null for all of them. */
  onChange: (selected: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const isChecked = (value: string) => selected === null || selected.includes(value);

  const toggle = (value: string) => {
    const next = options.map((o) => o.value).filter((v) => (v === value ? !isChecked(v) : isChecked(v)));
    onChange(next.length === options.length ? null : next);
  };

  const summary =
    selected === null
      ? allLabel
      : selected.length === 0
        ? `${label}: none`
        : selected.length === 1
          ? `${label}: ${options.find((o) => o.value === selected[0])?.label ?? selected[0]}`
          : `${label}: ${selected.length} selected`;

  return (
    <div ref={wrapperRef} className="relative inline-flex">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-sm"
      >
        {summary}
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          ▾
        </span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-80 min-w-[200px] overflow-y-auto rounded-md border bg-background py-1 shadow-md">
          <label className="flex cursor-pointer items-center gap-2 border-b px-3 py-1 pb-1.5 text-sm font-medium hover:bg-accent">
            <input
              type="checkbox"
              checked={selected === null}
              onChange={() => onChange(selected === null ? [] : null)}
            />
            All
          </label>
          {options.map((o) => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent">
              <input type="checkbox" checked={isChecked(o.value)} onChange={() => toggle(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
