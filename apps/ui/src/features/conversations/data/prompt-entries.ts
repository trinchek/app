import type {
  ConversationSettingsView,
  PromptEntryInput,
  PromptEntryView,
  PromptInput,
  PromptKind,
  PromptView,
} from "@/api/generated/bindings";

/** The prompt kind a chat uses when it has no prompt of its own. */
export function promptKindOf(settings: ConversationSettingsView): PromptKind {
  return settings.companion ? "companion_chat" : "direct_chat";
}

/** System entries of a legacy prompt are always sent and cannot be switched off. */
export function entryIsRequired(entry: PromptEntryView, behavior: PromptInput["behavior"]): boolean {
  return entry.system_prompt && behavior === "legacy_v1";
}

/** The update payload for a prompt, with the given entries switched on or off. */
export function promptInputFromView(view: PromptView, enabled: Readonly<Record<string, boolean>> = {}): PromptInput {
  return {
    name: view.prompt.name,
    kind: view.prompt.kind,
    condense: view.condense,
    behavior: view.behavior,
    entries: view.entries.map((entry): PromptEntryInput => ({
      entry_id: entry.id,
      name: entry.name,
      role: entry.role,
      content: entry.content,
      enabled: enabled[entry.id] ?? entry.enabled,
      position: entry.position,
      depth: entry.depth,
      conditional_min_messages: entry.conditional_min_messages,
      interval_turns: entry.interval_turns,
      system_prompt: entry.system_prompt,
      condition: entry.condition,
      image_slot: entry.image_slot,
    })),
  };
}
