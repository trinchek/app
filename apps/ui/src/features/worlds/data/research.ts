import type { ApiClient } from "@/api/client";

export interface ResearchOutcome {
  /** The creator session to open; empty when the search found nothing. */
  workflowId: string;
  sourceCount: number;
}

/**
 * Searches the web for a topic and opens a creator session that fills a new
 * character strictly from the found sources. `onCreator` runs before the
 * creator starts so the caller can update its progress label.
 */
export async function researchCharacter(
  api: ApiClient,
  topic: string,
  context: string,
  language: string,
  buildPrompt: (dossier: string) => string,
  onCreator?: () => void,
): Promise<ResearchOutcome> {
  const result = await api.call("webResearch", { query: topic.trim(), context: context.trim() || null, language: language || null });
  if (result.sources.length === 0) return { workflowId: "", sourceCount: 0 };
  onCreator?.();
  const started = await api.call("creatorStart", { kind: "character", target_id: null, draft: null, client_operation_id: crypto.randomUUID() });
  await api.call("creatorSend", {
    workflow_id: started.summary.id,
    expected_revision: started.revision,
    message: buildPrompt(result.dossier),
    references: [],
    images: [],
    model_profile_id: null,
    client_operation_id: crypto.randomUUID(),
  });
  return { workflowId: started.summary.id, sourceCount: result.sources.length };
}

/** The user's language code without the region, when it is safe for research APIs. */
export function researchLanguage(locale: string): string {
  const code = locale.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return /^[a-z]{2,12}$/.test(code) ? code : "en";
}

/** A readable language name for prompts, such as "Russian" or "русский". */
export function languageDisplayName(locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}
