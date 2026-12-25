import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantView, TimelineMessage } from "@/api/generated/bindings";
import { pickWorldSpeakers, runWorldTurn, type WorldTurnDeps, type WorldTurnStore } from "./orchestrator";
import { languageDisplayName, researchLanguage } from "./research";
import type { World } from "./store";

const world: World = {
  id: "w1",
  name: "Ashen Crown",
  premise: "A dying empire.",
  gmCharacterId: "char-gm",
  groupId: "g1",
  characterIds: ["char-hero", "char-mage"],
  repliesPerTurn: 2,
  createdAt: 1,
  updatedAt: 1,
};

const participant = (id: string, role: ParticipantView["role"], name: string, characterId: string | null): ParticipantView =>
  ({ id, role, name, character_id: characterId, avatar: null }) as ParticipantView;

const participants: ParticipantView[] = [
  participant("p-user", "user", "Alex", null),
  participant("p-gm", "character", "Game Master", "char-gm"),
  participant("p-hero", "character", "Kael the Bold", "char-hero"),
  participant("p-mage", "character", "Mira", "char-mage"),
];

const assistant = (id: string, author: string, text: string): TimelineMessage =>
  ({ id, role: "assistant", author_participant_id: author, parts: [{ type: "text", text }], reasoning: null, created_at: 1, effective_time: 1, candidate_index: null, candidate_count: 1, pinned: false, scene_image: null }) as TimelineMessage;

const userMessage = (id: string, text: string): TimelineMessage =>
  ({ id, role: "user", author_participant_id: "p-user", parts: [{ type: "text", text }], reasoning: null, created_at: 1, effective_time: 1, candidate_index: null, candidate_count: 1, pinned: false, scene_image: null }) as TimelineMessage;

describe("world speaker picking", () => {
  const roster = [
    { participantId: "p-hero", characterId: "char-hero", name: "Kael the Bold" },
    { participantId: "p-mage", characterId: "char-mage", name: "Mira" },
    { participantId: "p-rogue", characterId: "char-rogue", name: "Sil" },
  ];

  it("picks the characters the Game Master named, in the order they were mentioned", () => {
    expect(pickWorldSpeakers({ gmText: "Mira gasps. Kael the Bold steps forward.", roster, replies: 2, lastSpeakerId: null })).toEqual(["p-mage", "p-hero"]);
    expect(pickWorldSpeakers({ gmText: "Mira gasps. Kael steps forward. Sil grins.", roster, replies: 1, lastSpeakerId: null })).toEqual(["p-mage"]);
  });

  it("recognises a character written with only their first name", () => {
    expect(pickWorldSpeakers({ gmText: "Kael draws his sword.", roster, replies: 2, lastSpeakerId: null })).toEqual(["p-hero"]);
  });

  it("falls back to taking turns after the last character who spoke when nobody is named", () => {
    expect(pickWorldSpeakers({ gmText: "The rain keeps falling.", roster, replies: 2, lastSpeakerId: "p-hero" })).toEqual(["p-mage", "p-rogue"]);
    expect(pickWorldSpeakers({ gmText: "The rain keeps falling.", roster, replies: 2, lastSpeakerId: "p-rogue" })).toEqual(["p-hero", "p-mage"]);
    expect(pickWorldSpeakers({ gmText: "The rain keeps falling.", roster, replies: 3, lastSpeakerId: null })).toEqual(["p-hero", "p-mage", "p-rogue"]);
  });

  it("never picks more than the roster holds", () => {
    expect(pickWorldSpeakers({ gmText: "Nobody.", roster, replies: 4, lastSpeakerId: null })).toEqual(["p-hero", "p-mage", "p-rogue"]);
    expect(pickWorldSpeakers({ gmText: "Nobody.", roster: [], replies: 2, lastSpeakerId: null })).toEqual([]);
  });
});

function fakeStore(): WorldTurnStore & { begin: () => void; finish: () => void; fail: () => void; getMeta: () => { active: boolean; failure: { code: string } | null } } {
  let meta: { active: boolean; failure: { code: string } | null } = { active: false, failure: null };
  const listeners = new Set<() => void>();
  const set = (next: { active: boolean; failure: { code: string } | null }) => {
    meta = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getMeta: () => meta,
    subscribeMeta: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    begin: () => set({ active: true, failure: null }),
    finish: () => set({ active: false, failure: null }),
    fail: () => set({ active: false, failure: { code: "provider_error" } }),
  };
}

function harness(gmText: string, reply: (participantId: string, call: number) => "reply" | "cancel" | "fail" = () => "reply") {
  const store = fakeStore();
  const messages: TimelineMessage[] = [assistant("m0", "p-hero", "Earlier.")];
  const calls: (string | null)[] = [];
  let counter = 1;
  const deps: WorldTurnDeps = {
    store,
    participants,
    world,
    readMessages: () => [...messages],
    addUser: async (text) => {
      messages.push(userMessage(`u${counter++}`, text));
      return true;
    },
    continueReply: async (participantId) => {
      calls.push(participantId);
      store.begin();
      const outcome = participantId === null ? "reply" : reply(participantId, calls.length);
      queueMicrotask(() => {
        if (outcome === "fail") {
          store.fail();
          return;
        }
        if (outcome === "reply") {
          const text = participantId === "p-gm" ? gmText : `Reply from ${participantId}`;
          messages.push(assistant(`m${counter++}`, participantId ?? "p-hero", text));
        }
        store.finish();
      });
      return true;
    },
    signal: new AbortController().signal,
  };
  return { deps, calls, messages, store };
}

describe("world turn orchestration", () => {
  it("runs the Game Master first, then the characters it named, as forced speakers", async () => {
    const { deps, calls } = harness("Kael the Bold and Mira, what do you do?");
    expect(await runWorldTurn(deps, "I open the door.")).toBe(true);
    expect(calls).toEqual(["p-gm", "p-hero", "p-mage"]);
    expect(deps.readMessages()[0]?.id).toBe("m0");
    expect(deps.readMessages()[1]?.role).toBe("user");
  });

  it("stops the chain when a turn fails", async () => {
    const { deps, calls } = harness("Kael and Mira act.", (participantId) => (participantId === "p-hero" ? "fail" : "reply"));
    expect(await runWorldTurn(deps, "Go.")).toBe(true);
    expect(calls).toEqual(["p-gm", "p-hero"]);
  });

  it("stops quietly when the Game Master turn is cancelled before a reply is saved", async () => {
    const { deps, calls } = harness("Kael acts.", () => "cancel");
    expect(await runWorldTurn(deps, "Go.")).toBe(true);
    expect(calls).toEqual(["p-gm"]);
  });

  it("throws when the Game Master is missing from the group", async () => {
    const { deps } = harness("none");
    deps.participants = participants.filter((entry) => entry.character_id !== "char-gm");
    await expect(runWorldTurn(deps, "Go.")).rejects.toThrow("gm_missing");
  });
});

describe("world store", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("adds, updates and removes worlds and keeps them across a reload", async () => {
    const store = await import("./store");
    store.addWorld(world);
    expect(store.loadWorlds()).toHaveLength(1);
    expect(store.worldForGroup("g1")?.name).toBe("Ashen Crown");
    expect(store.worldForGroup("other")).toBeNull();
    store.updateWorld("w1", { repliesPerTurn: 9 });
    expect(store.loadWorlds()[0]?.repliesPerTurn).toBe(4);
    store.removeWorld("w1");
    expect(store.loadWorlds()).toHaveLength(0);
    // A fresh module instance reads what was persisted.
    vi.resetModules();
    const reloaded = await import("./store");
    expect(reloaded.loadWorlds()).toHaveLength(0);
  });

  it("ignores broken stored data and repairs missing fields", async () => {
    localStorage.setItem("lettuce.worlds.v1", "{not json");
    const broken = await import("./store");
    expect(broken.loadWorlds()).toEqual([]);
    vi.resetModules();
    localStorage.setItem("lettuce.worlds.v1", JSON.stringify([{ id: "w2", name: "Partial", gmCharacterId: "gm", groupId: "g2", repliesPerTurn: "three" }, { nope: true }]));
    const repaired = await import("./store");
    expect(repaired.loadWorlds()).toEqual([{ id: "w2", name: "Partial", premise: "", gmCharacterId: "gm", groupId: "g2", characterIds: [], repliesPerTurn: 2, createdAt: 0, updatedAt: 0 }]);
  });
});

describe("research helpers", () => {
  it("normalises the language for research and names it for prompts", () => {
    expect(researchLanguage("ru-RU")).toBe("ru");
    expect(researchLanguage("EN")).toBe("en");
    expect(researchLanguage("weird code!")).toBe("en");
    expect(languageDisplayName("en")).toMatch(/english/i);
  });
});
