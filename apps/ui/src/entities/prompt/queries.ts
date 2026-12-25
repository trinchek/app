import { queryOptions } from "@tanstack/react-query";
import type { ApiClient } from "@/api/client";
import type { PromptKind, PromptPage, PromptSummary } from "@/api/generated/bindings";
import { queryKeys } from "@/api/query-keys";

export function promptsQuery(api: ApiClient, kind: PromptKind) {
  return queryOptions({
    queryKey: queryKeys.prompts.list(kind),
    queryFn: async (): Promise<PromptSummary[]> => {
      const items: PromptSummary[] = [];
      let cursor: string | null = null;
      do {
        const page: PromptPage = await api.call("promptsList", {
          kind,
          lifecycle: "active",
          cursor,
          limit: null,
        });
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items;
    },
  });
}

export function promptDetailQuery(api: ApiClient, promptId: string | null) {
  return queryOptions({
    queryKey: [...queryKeys.prompts.all, "detail", promptId ?? ""] as const,
    queryFn: () => api.call("promptGet", { prompt_id: promptId ?? "" }),
    enabled: promptId !== null,
  });
}

/** The built-in prompt a chat falls back to when neither it nor its character chose one. */
const builtInFallbackKey: Partial<Record<PromptKind, string>> = {
  direct_chat: "prompt_app_default",
  companion_chat: "prompt_app_companion",
};

/** Picks the prompt a chat uses when it has no prompt of its own: the app default, else the built-in template. */
export function fallbackPromptId(prompts: readonly PromptSummary[], kind: PromptKind): string | null {
  const defaultPrompt = prompts.find((prompt) => prompt.app_default);
  if (defaultPrompt) return defaultPrompt.id;
  const key = builtInFallbackKey[kind];
  if (!key) return null;
  return prompts.find((prompt) => prompt.origin.type === "built_in" && prompt.origin.key === key)?.id ?? null;
}
