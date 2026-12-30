import { useCallback, useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import { MonacoEditorLazy } from "@/components/shared/content/monaco-editor-lazy";
import { Button } from "@/components/shared/buttons/button";
import { Input } from "@/components/shared/forms/input";
import { StatusText } from "@/components/shared/feedback/status-text";
import { Spinner } from "@/components/shared/feedback/spinner";
import { useMemoContent } from "@/hooks/use-workspace";
import { useStartAndNavigate } from "@/hooks/use-start-and-navigate";
import { postJson } from "@/lib/api";

const AUTO_SAVE_INTERVAL_MS = 60_000;

/** What was typed and is not known to be saved, by workspace; survives tab switches (component remount). */
const contentCache = new Map<string, string>();

const memoUrl = (workspaceName: string) => `/api/workspaces/${encodeURIComponent(workspaceName)}/memo`;

export function MemoEditor({ workspaceName, workspacePath }: { workspaceName: string; workspacePath: string }) {
  const { content: initialContent, isLoading, refresh } = useMemoContent(workspaceName);
  const startAndNavigate = useStartAndNavigate(workspaceName);

  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const isDirty = useRef(false);
  const isSaving = useRef(false);
  const contentRef = useRef("");
  const initializedRef = useRef(false);

  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [hasSelection, setHasSelection] = useState(false);
  const [askInstruction, setAskInstruction] = useState("");

  const saveMemo = useCallback(async () => {
    if (!isDirty.current || isSaving.current) return;
    isSaving.current = true;
    setSaveStatus("saving");
    const content = contentRef.current;
    try {
      const saved = await postJson(memoUrl(workspaceName), { content });
      setSaveStatus(saved.ok ? "saved" : "failed");
      // What was typed during the save still has to be saved.
      if (saved.ok && contentRef.current === content) {
        isDirty.current = false;
        contentCache.delete(workspaceName);
      }
      setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 2000);
    } catch {
      setSaveStatus("failed");
    }
    isSaving.current = false;
  }, [workspaceName]);

  // Set initial content: prefer module cache (survives tab switch), fall back to API
  useEffect(() => {
    if (!initializedRef.current && initialContent !== undefined) {
      const cached = contentCache.get(workspaceName);
      isDirty.current = cached !== undefined;
      contentRef.current = cached ?? initialContent;
      if (cached != null && editorRef.current) {
        editorRef.current.setValue(cached);
      }
      initializedRef.current = true;
    }
  }, [initialContent, workspaceName]);

  // Auto-save interval + cleanup save on unmount/navigation
  useEffect(() => {
    const interval = setInterval(() => {
      saveMemo();
    }, AUTO_SAVE_INTERVAL_MS);

    return () => {
      clearInterval(interval);
      // Fire-and-forget save on navigation
      if (isDirty.current) {
        const body = JSON.stringify({ content: contentRef.current });
        try {
          navigator.sendBeacon(memoUrl(workspaceName), new Blob([body], { type: "application/json" }));
        } catch {
          // The cache still holds it, and the next visit saves it.
        }
      }
    };
  }, [saveMemo, workspaceName]);

  // beforeunload save
  useEffect(() => {
    const handler = () => {
      if (isDirty.current) {
        const body = JSON.stringify({ content: contentRef.current });
        try {
          navigator.sendBeacon(memoUrl(workspaceName), new Blob([body], { type: "application/json" }));
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [workspaceName]);

  const handleEditorChange = (value: string | undefined) => {
    contentRef.current = value ?? "";
    contentCache.set(workspaceName, contentRef.current);
    isDirty.current = true;
  };

  const handleEditorReady = (ed: editor.IStandaloneCodeEditor) => {
    editorRef.current = ed;
    ed.onDidChangeCursorSelection((e) => {
      const sel = e.selection;
      setHasSelection(!sel.isEmpty());
    });
  };

  const getSelectedText = (): string | null => {
    const editor = editorRef.current;
    if (!editor) return null;
    const selection = editor.getSelection();
    if (!selection || selection.isEmpty()) return null;
    return editor.getModel()?.getValueInRange(selection) ?? null;
  };

  const buildPrompt = (selectedText: string): string => {
    const extra = askInstruction.trim();
    return extra ? `${extra}\n\n---\n${selectedText}` : selectedText;
  };

  const clearInputs = () => {
    setAskInstruction("");
    editorRef.current?.setSelection({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 });
  };

  const handleUpdateTodo = async () => {
    const text = getSelectedText();
    if (!text) return;
    const instruction = buildPrompt(text);
    await saveMemo();
    if (await startAndNavigate("update-todo", { workspace: workspacePath, instruction })) clearInputs();
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
        <Spinner /> Loading memo...
      </div>
    );
  }

  // An empty editor here would replace the memo with what is typed into it.
  if (initialContent === undefined) {
    return (
      <div className="flex items-center gap-2 py-4">
        <StatusText variant="error">Could not load the memo.</StatusText>
        <Button variant="outline" onClick={() => refresh()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col" style={{ height: "calc(100vh - 320px)", minHeight: "400px" }}>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs text-muted-foreground">For selected text:</span>
        <Input
          type="text"
          value={askInstruction}
          onChange={(e) => setAskInstruction(e.target.value)}
          disabled={!hasSelection}
          placeholder="Additional instruction (optional)"
          className="w-64 px-2 py-1 text-xs"
        />
        <Button variant="outline" onClick={handleUpdateTodo} disabled={!hasSelection}>
          Update TODO
        </Button>
        <div className="ml-auto text-xs text-muted-foreground">
          {saveStatus === "saving" && "Saving..."}
          {saveStatus === "saved" && "Saved"}
          {saveStatus === "failed" && "Could not save; it is tried again within a minute."}
        </div>
      </div>

      <div className="flex-1 rounded-md border">
        <MonacoEditorLazy
          language="markdown"
          defaultValue={contentCache.get(workspaceName) ?? initialContent}
          onChange={handleEditorChange}
          onEditorReady={handleEditorReady}
          options={{
            wordWrap: "on",
            lineNumbers: "on",
            renderLineHighlight: "none",
            tabSize: 2,
          }}
        />
      </div>
    </div>
  );
}
