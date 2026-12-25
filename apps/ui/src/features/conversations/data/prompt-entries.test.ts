import { describe, expect, it } from "vitest";
import type { PromptSummary, PromptView } from "@/api/generated/bindings";
import { fallbackPromptId } from "@/entities/prompt";
import { entryIsRequired, promptInputFromView, promptKindOf } from "./prompt-entries";
import type { ConversationSettingsView } from "@/api/generated/bindings";

const summary = (id: string, patch: Partial<PromptSummary> = {}): PromptSummary => ({
  id,
  name: id,
  kind: "direct_chat",
  archived: false,
  app_default: false,
  built_in_update: false,
  origin: { type: "user" },
  revision: 1,
  created_at: 1,
  updated_at: 1,
  ...patch,
});

const view = (): PromptView => ({
  prompt: summary("p1"),
  condense: false,
  behavior: "legacy_v1",
  entries: [
    { id: "e1", built_in_key: null, name: "Main", role: "system", content: "You are {{char}}.", enabled: true, position: "relative", depth: 0, conditional_min_messages: null, interval_turns: null, system_prompt: false, condition: null, image_slot: null },
    { id: "e2", built_in_key: null, name: "Rules", role: "user", content: "Stay in character.", enabled: true, position: "in_chat", depth: 2, conditional_min_messages: 4, interval_turns: null, system_prompt: false, condition: null, image_slot: null },
    { id: "e3", built_in_key: "pinned", name: "Pinned", role: "system", content: "Always.", enabled: true, position: "relative", depth: 0, conditional_min_messages: null, interval_turns: null, system_prompt: true, condition: null, image_slot: null },
  ],
});

describe("prompt entries helpers", () => {
  it("turns a prompt view into an update payload with only the chosen entry switched", () => {
    const input = promptInputFromView(view(), { e1: false });
    expect(input.name).toBe("p1");
    expect(input.kind).toBe("direct_chat");
    expect(input.behavior).toBe("legacy_v1");
    expect(input.entries.map((entry) => entry.entry_id)).toEqual(["e1", "e2", "e3"]);
    expect(input.entries.map((entry) => entry.enabled)).toEqual([false, true, true]);
    expect(input.entries[1]).toMatchObject({ position: "in_chat", depth: 2, conditional_min_messages: 4, interval_turns: null });
    expect(input.entries[2]?.system_prompt).toBe(true);
  });

  it("keeps every entry enabled when no override is given", () => {
    expect(promptInputFromView(view()).entries.every((entry) => entry.enabled)).toBe(true);
  });

  it("treats system entries of a legacy prompt as required but not of a deterministic one", () => {
    const entries = view().entries;
    expect(entryIsRequired(entries[2]!, "legacy_v1")).toBe(true);
    expect(entryIsRequired(entries[2]!, "deterministic_v2")).toBe(false);
    expect(entryIsRequired(entries[0]!, "legacy_v1")).toBe(false);
  });

  it("picks the app default prompt, else the built-in fallback of the chat kind", () => {
    const ownDefault = summary("mine", { app_default: true });
    const builtin = summary("builtin", { origin: { type: "built_in", key: "prompt_app_default", protected: true, required: true, edited: false } });
    const companion = summary("companion", { kind: "companion_chat", origin: { type: "built_in", key: "prompt_app_companion", protected: true, required: true, edited: false } });
    expect(fallbackPromptId([builtin, ownDefault], "direct_chat")).toBe("mine");
    expect(fallbackPromptId([builtin, companion], "direct_chat")).toBe("builtin");
    expect(fallbackPromptId([builtin, companion], "companion_chat")).toBe("companion");
    expect(fallbackPromptId([builtin], "companion_chat")).toBeNull();
  });

  it("asks for the companion prompt kind when the chat is a companion chat", () => {
    expect(promptKindOf({ companion: true, kind: "direct" } as ConversationSettingsView)).toBe("companion_chat");
    expect(promptKindOf({ companion: false, kind: "direct" } as ConversationSettingsView)).toBe("direct_chat");
  });
});
