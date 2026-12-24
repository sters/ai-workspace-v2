import { useState } from "react";
import { ArrowUp, X } from "lucide-react";
import { Button } from "@/components/shared/buttons/button";
import { StatusText } from "@/components/shared/feedback/status-text";
import { Input } from "@/components/shared/forms/input";
import { whilePending } from "@/lib/while-pending";

export interface ListColumn {
  key: string;
  label: string;
  placeholder?: string;
}

type Row = Record<string, string>;

/**
 * An ordered list of rows edited in place and saved whole. `rows` seeds the
 * editor once; give it a `key` that changes when a fresh list should replace
 * the edits. `onSave` returns an error to show, or null.
 */
export function ListSettingsEditor({
  columns,
  rows: initial,
  onSave,
}: {
  columns: ListColumn[];
  rows: Row[];
  onSave: (rows: Row[]) => Promise<string | null>;
}) {
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const edit = (next: Row[]) => {
    setRows(next);
    setSaved(false);
  };
  const blank = () => Object.fromEntries(columns.map((c) => [c.key, ""]));

  async function save() {
    setError(null);
    await whilePending(setSaving, async () => {
      const err = await onSave(rows);
      setError(err);
      setSaved(err === null);
    });
  }

  return (
    <div className="space-y-2">
      <ul className="space-y-1.5">
        {rows.map((row, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            {columns.map((c) => (
              <Input
                key={c.key}
                aria-label={c.label}
                placeholder={c.placeholder ?? c.label}
                value={row[c.key] ?? ""}
                onChange={(e) => edit(rows.map((r, j) => (j === i ? { ...r, [c.key]: e.target.value } : r)))}
                className="min-w-0 flex-1"
              />
            ))}
            <Button
              variant="ghost-toggle"
              aria-label="Move up"
              disabled={i === 0}
              onClick={() => edit([...rows.slice(0, i - 1), rows[i], rows[i - 1], ...rows.slice(i + 1)])}
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button variant="ghost-toggle" aria-label="Remove" onClick={() => edit(rows.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => edit([...rows, blank()])}>
          Add
        </Button>
        <Button disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {saved && <StatusText>Saved.</StatusText>}
      </div>
      {error && <StatusText variant="error">{error}</StatusText>}
    </div>
  );
}
