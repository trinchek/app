import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/api/client";
import type { CharacterDraft_Serialize, GroupSaveRequest_Serialize } from "@/api/generated/bindings";
import { createMockTransport } from "@/api/mock-transport";
import { createWorld } from "./world-actions";
import { loadWorlds, removeWorld } from "./store";

const ok = <T,>(data: T) => ({ status: "ok" as const, data });

const baseDraft = {
  profile: { name: "", nickname: null, description: null, definition: null, design_description: null, scenario: null },
  provenance: { creator: null, creator_notes: null, localized_creator_notes: {}, sources: [], tags: [] },
  defaults: { interaction_mode: "roleplay", memory_policy: "manual", model_profile_id: null, default_scene_id: null, default_starter_id: null, direct_prompt_id: null, group_roleplay_prompt_id: null, voice: null, voice_autoplay: false, companion_soul: null, time_awareness: false },
  media: [],
  presentation: { chat_appearance: { format_version: 1 } },
  image_recommendation: null,
  scenes: [],
  variants: [],
  starters: [],
} as unknown as CharacterDraft_Serialize;

afterEach(() => {
  for (const world of loadWorlds()) removeWorld(world.id);
});

describe("createWorld", () => {
  it("creates the Game Master, the group with roster and lorebooks, and the first chat", async () => {
    const order: string[] = [];
    const characterSave = vi.fn((request: { character_id: string | null; draft: CharacterDraft_Serialize }) => {
      order.push("characterSave");
      expect(request.character_id).toBeNull();
      expect(request.draft.profile.name).toBe("Game Master");
      expect(request.draft.profile.definition).toContain("You are the Game Master of the world \"Ashen Crown\".");
      expect(request.draft.profile.definition).toContain("Extra rules from the world's author:\nKeep it grim.");
      return ok({ id: "gm-1", archived: false, draft: request.draft, assets: [], revision: 1, created_at: 1, updated_at: 1 });
    });
    let savedDraft: GroupSaveRequest_Serialize["draft"] | null = null;
    const groupSave = vi.fn((request: GroupSaveRequest_Serialize) => {
      order.push("groupSave");
      savedDraft = request.draft;
      return ok({ id: "group-1", draft: request.draft, assets: [], revision: 7, archived: false, created_at: 1, updated_at: 1 });
    });
    const groupLorebooksBind = vi.fn((request: { group_id: string; lorebook_id: string; expected_revision: number; target_ordinal: number | null }) => {
      order.push(`bind:${request.lorebook_id}:${request.expected_revision}`);
      return ok({ bindings: [], owner_revision: request.expected_revision + 1 });
    });
    const conversationLaunchGroup = vi.fn(() => {
      order.push("launch");
      return ok({ conversation_id: "chat-1" });
    });
    const api = createApiClient(createMockTransport({
      calls: {
        characterDraftDefault: () => ok(baseDraft),
        characterSave: characterSave as never,
        groupSave: groupSave as never,
        groupLorebooksBind: groupLorebooksBind as never,
        conversationLaunchGroup: conversationLaunchGroup as never,
        charactersList: () => ok({ items: [], next_cursor: null }),
        groupsList: () => ok({ items: [], next_cursor: null }),
        conversationsLatestByGroup: () => ok({ items: [], next_cursor: null }),
      },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const created = await createWorld(api, client, {
      name: "Ashen Crown",
      premise: "A dying empire.",
      gmName: "Game Master",
      gmDescription: "Game Master of Ashen Crown",
      gmDefinition: "You are the Game Master of the world \"Ashen Crown\".\n\nWorld premise:\nA dying empire.\n\nExtra rules from the world's author:\nKeep it grim.",
      replyCount: 3,
      characterIds: ["hero", "mage"],
      lorebookIds: ["book-a", "book-b"],
      openingScene: " Rain on the cobblestones. ",
      dynamicMemory: true,
    });

    expect(created.conversationId).toBe("chat-1");
    expect(created.world).toMatchObject({ name: "Ashen Crown", gmCharacterId: "gm-1", groupId: "group-1", characterIds: ["hero", "mage"], repliesPerTurn: 3 });
    expect(order).toEqual(["characterSave", "groupSave", "bind:book-a:7", "bind:book-b:8", "launch"]);
    expect(savedDraft).toMatchObject({
      name: "Ashen Crown",
      speaker_selection: "llm",
      memory_policy: "dynamic",
      time_awareness: true,
      group_roleplay_prompt_id: null,
      starting_scene: { scene: { content: { parts: [{ kind: "text", text: "Rain on the cobblestones." }] } }, variants: [] },
    });
    expect(savedDraft!.members.map((member) => [member.character_id, member.ordinal])).toEqual([["gm-1", 0], ["hero", 1], ["mage", 2]]);
    expect(loadWorlds().map((world) => world.id)).toContain(created.world.id);
  });

  it("does not register a world when the group cannot be created", async () => {
    const api = createApiClient(createMockTransport({
      calls: {
        characterDraftDefault: () => ok(baseDraft),
        characterSave: (request: { draft: CharacterDraft_Serialize }) => ok({ id: "gm-1", archived: false, draft: request.draft, assets: [], revision: 1, created_at: 1, updated_at: 1 }) as never,
        groupSave: () => ({ status: "error" as const, error: { code: "unsupported" as const, message: "unsupported", details: null } }),
      },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const before = loadWorlds().length;
    await expect(createWorld(api, client, {
      name: "Broken", premise: "", gmName: "GM", gmDescription: "", gmDefinition: "", replyCount: 2, characterIds: ["hero"], lorebookIds: [], openingScene: null, dynamicMemory: false,
    })).rejects.toBeTruthy();
    expect(loadWorlds()).toHaveLength(before);
  });
});
