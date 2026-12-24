import useSWR from "swr";
import { useRouter } from "@/lib/router/navigation";
import { SplitButton } from "../shared/buttons/split-button";
import { fetcher } from "@/lib/api";
import type { ChatStartPrompt } from "@/types/chat-start-prompt";

/**
 * Start Chat with a menu of the saved chat start prompts. The main button opens
 * the plain chat; a menu item starts a session that begins with that prompt.
 * A typed `message` becomes the start prompt on its own, or follows a saved one.
 * `onResumeLatest` heads the menu: it continues the last conversation instead.
 */
export function StartChatButton({
  label,
  message,
  onStart,
  onResumeLatest,
}: {
  label: string;
  message?: string;
  onStart: (startPrompt?: string) => void | Promise<unknown>;
  onResumeLatest?: () => void | Promise<unknown>;
}) {
  const router = useRouter();
  const typed = message?.trim();
  const { data } = useSWR<{ prompts: ChatStartPrompt[] }>("/api/chat-start-prompts", fetcher);

  return (
    <SplitButton
      label={label}
      onClick={() => onStart(typed || undefined)}
      items={[
        ...(onResumeLatest ? [{ label: "Resume latest session", onClick: onResumeLatest }] : []),
        ...(data?.prompts ?? []).map((p) => ({
          label: p.title,
          onClick: () => onStart(typed ? `${p.content}\n\n${typed}` : p.content),
        })),
        { label: "Manage start prompts…", onClick: () => router.push("/settings/snippet/chat") },
      ]}
    />
  );
}
