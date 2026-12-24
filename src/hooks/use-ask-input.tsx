import { useState } from "react";
import type { AskQuestion } from "@/types/claude";
import { whilePending } from "@/lib/while-pending";

export function useAskInput({
  operationId,
  toolUseId,
  questions,
}: {
  operationId: string;
  toolUseId: string;
  questions: AskQuestion[];
}) {
  const [submitting, setSubmitting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [freeTexts, setFreeTexts] = useState<Record<string, string>>({});
  // Single-select: question → selected label
  const [singleSelected, setSingleSelected] = useState<Record<string, string>>({});
  // Multi-select: question → set of selected labels
  const [multiSelected, setMultiSelected] = useState<Record<string, Set<string>>>({});

  const submit = async (answers: Record<string, string>) => {
    await whilePending(setSubmitting, async () => {
      try {
        const res = await fetch("/api/operations/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operationId, toolUseId, answers }),
        });
        if (res.status === 404) {
          // Operation no longer running or ask already answered — dismiss
          setDismissed(true);
        }
      } catch {
        // ignore network errors
      }
    });
  };

  const setFreeText = (questionText: string, value: string, isMultiSelect: boolean) => {
    setFreeTexts((prev) => ({ ...prev, [questionText]: value }));
    if (value && !isMultiSelect) {
      setSingleSelected((prev) => {
        const next = { ...prev };
        delete next[questionText];
        return next;
      });
    }
  };

  const handleSingleSelect = (questionText: string, label: string) => {
    setSingleSelected((prev) => ({ ...prev, [questionText]: label }));
    setFreeTexts((prev) => ({ ...prev, [questionText]: "" }));
  };

  const toggleMultiSelect = (questionText: string, label: string) => {
    setMultiSelected((prev) => {
      const current = new Set(prev[questionText] ?? []);
      if (current.has(label)) {
        current.delete(label);
      } else {
        current.add(label);
      }
      return { ...prev, [questionText]: current };
    });
  };

  const buildAnswers = (): Record<string, string> | null => {
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const ft = freeTexts[q.question]?.trim();
      if (q.options.length > 0 && q.multiSelect) {
        const parts: string[] = [];
        const selected = multiSelected[q.question];
        if (selected && selected.size > 0) {
          parts.push(...Array.from(selected));
        }
        if (ft) parts.push(ft);
        if (parts.length === 0) return null;
        answers[q.question] = parts.join(", ");
      } else if (ft) {
        answers[q.question] = ft;
      } else if (q.options.length > 0) {
        const selected = singleSelected[q.question];
        if (!selected) return null;
        answers[q.question] = selected;
      }
    }
    return Object.keys(answers).length > 0 ? answers : null;
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const answers = buildAnswers();
    if (!answers) return;
    submit(answers);
    setFreeTexts({});
  };

  const canSubmit = !submitting && buildAnswers() !== null;

  return {
    submitting,
    dismissed,
    freeTexts,
    singleSelected,
    multiSelected,
    setFreeText,
    handleSingleSelect,
    toggleMultiSelect,
    handleSubmit,
    canSubmit,
  };
}
