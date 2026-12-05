import { useEffect, useRef, useState } from "react";

export interface CheckboxOption {
  value: string;
  label: string;
}

/**
 * A trigger that opens a list of checkboxes, for picking any number of values.
 * It stays open while values are toggled and closes on Escape or a click
 * outside. Nothing picked means no narrowing, which the trigger shows as `allLabel`.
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
  selected: string[];
  /** The new selection, in `options` order. */
  onChange: (selected: string[]) => void;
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

  const toggle = (value: string) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(options.map((o) => o.value).filter((v) => next.has(v)));
  };

  const summary =
    selected.length === 0
      ? allLabel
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
        <span aria-hidden="true" className="text-xs text-muted-foreground">▾</span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-80 min-w-[200px] overflow-y-auto rounded-md border bg-background py-1 shadow-md">
          {options.map((o) => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent">
              <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label}
            </label>
          ))}
          {selected.length > 0 && (
            <div className="mt-1 border-t px-3 pt-1">
              <button type="button" onClick={() => onChange([])} className="text-xs text-muted-foreground hover:underline">
                Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
