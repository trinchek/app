import type { QueryClient } from "@tanstack/react-query";
import type { ApiClient } from "@/api/client";
import type { CharacterDraft_Serialize, GroupDraft_Serialize, LibraryGroupStartingSceneDraft_Serialize } from "@/api/generated/bindings";
import { queryKeys } from "@/api/query-keys";
import { addWorld, type World } from "./store";

export interface NewWorldInput {
  name: string;
  premise: string;
  gmName: string;
  gmDescription: string;
  gmDefinition: string;
  replyCount: number;
  characterIds: string[];
  lorebookIds: string[];
  openingScene: string | null;
  dynamicMemory: boolean;
}

function startingScene(text: string): LibraryGroupStartingSceneDraft_Serialize {
  return {
    scene: {
      id: crypto.randomUUID(),
      ordinal: 0,
      content: { format_version: 1, parts: [{ kind: "text", text }] },
      direction: null,
      selected_variant_id: null,
      assets: [],
    },
    variants: [],
  };
}

/**
 * Creates a world: a Game Master character, the roleplay group led by it with
 * the chosen roster and lorebooks, the world registry entry, and its first chat.
 */
export async function createWorld(api: ApiClient, queryClient: QueryClient, input: NewWorldInput): Promise<{ world: World; conversationId: string }> {
  const base = await api.call("characterDraftDefault", "roleplay");
  const gmDraft: CharacterDraft_Serialize = {
    ...base,
    profile: { ...base.profile, name: input.gmName, nickname: null, description: input.gmDescription, definition: input.gmDefinition, scenario: null, design_description: null },
    provenance: { ...base.provenance, creator: null, creator_notes: null, tags: [] },
    defaults: {
      ...base.defaults,
      interaction_mode: "roleplay",
      memory_policy: input.dynamicMemory ? "dynamic" : "manual",
      model_profile_id: null,
      default_scene_id: null,
      default_starter_id: null,
      direct_prompt_id: null,
      group_roleplay_prompt_id: null,
      voice: null,
      voice_autoplay: false,
      companion_soul: null,
      time_awareness: true,
    },
    scenes: [],
    variants: [],
    starters: [],
    image_recommendation: null,
    media: [],
  };
  const gm = await api.call("characterSave", { character_id: null, draft: gmDraft, expected_revision: null, client_operation_id: crypto.randomUUID() });
  const groupDraft: GroupDraft_Serialize = {
    name: input.name,
    persona: { kind: "inherit" },
    speaker_selection: "llm",
    memory_policy: input.dynamicMemory ? "dynamic" : "manual",
    disable_character_lorebooks: false,
    time_awareness: true,
    disable_character_notes: false,
    companion_mode: false,
    group_roleplay_prompt_id: null,
    presentation: base.presentation.chat_appearance,
    presentation_overrides: [],
    members: [gm.id, ...input.characterIds].map((character_id, ordinal) => ({ character_id, ordinal, muted: false, model_profile_override: null })),
    background_asset_id: null,
    starting_scene: input.openingScene?.trim() ? startingScene(input.openingScene.trim()) : null,
  };
  const group = await api.call("groupSave", { group_id: null, expected_revision: null, draft: groupDraft, client_operation_id: crypto.randomUUID() });
  let revision = group.revision;
  for (const [index, lorebookId] of input.lorebookIds.entries()) {
    const bound = await api.call("groupLorebooksBind", {
      group_id: group.id,
      lorebook_id: lorebookId,
      expected_revision: revision,
      client_operation_id: `${crypto.randomUUID()}:book:${index}`,
      target_ordinal: null,
    });
    revision = bound.owner_revision;
  }
  const now = Date.now();
  const world: World = {
    id: crypto.randomUUID(),
    name: input.name,
    premise: input.premise,
    gmCharacterId: gm.id,
    groupId: group.id,
    characterIds: [...input.characterIds],
    repliesPerTurn: input.replyCount,
    createdAt: now,
    updatedAt: now,
  };
  addWorld(world);
  const launched = await api.call("conversationLaunchGroup", { group_id: group.id, client_operation_id: crypto.randomUUID() });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.characters.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.groups.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.conversations.lists() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.home.all }),
  ]);
  return { world, conversationId: launched.conversation_id };
}
