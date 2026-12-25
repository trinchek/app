import { useSyncExternalStore } from "react";

/**
 * A world is a group chat led by a Game Master character: the Game Master
 * narrates, names the characters who act next, and those characters answer as
 * their own subagents. The registry lives in local storage, so it survives
 * restarts without touching the synced database.
 */
export interface World {
  id: string;
  name: string;
  premise: string;
  /** Character that plays the Game Master participant of the group. */
  gmCharacterId: string;
  /** Group profile whose chats this world runs. */
  groupId: string;
  /** Ordinary characters in the roster, in the order they were picked. */
  characterIds: string[];
  /** How many characters answer after each Game Master turn. */
  repliesPerTurn: number;
  createdAt: number;
  updatedAt: number;
}

export const WORLDS_KEY = "lettuce.worlds.v1";
export const MAX_REPLIES_PER_TURN = 4;
export const MIN_REPLIES_PER_TURN = 1;

let cache: World[] | null = null;
const listeners = new Set<() => void>();

function clampReplies(value: unknown, fallback = 2): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_REPLIES_PER_TURN, Math.max(MIN_REPLIES_PER_TURN, Math.round(value)));
}

function parse(raw: string | null): World[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const worlds: World[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== "string" || typeof record.name !== "string" || typeof record.gmCharacterId !== "string" || typeof record.groupId !== "string") continue;
      worlds.push({
        id: record.id,
        name: record.name,
        premise: typeof record.premise === "string" ? record.premise : "",
        gmCharacterId: record.gmCharacterId,
        groupId: record.groupId,
        characterIds: Array.isArray(record.characterIds) ? record.characterIds.filter((id): id is string => typeof id === "string") : [],
        repliesPerTurn: clampReplies(record.repliesPerTurn),
        createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
        updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
      });
    }
    return worlds;
  } catch {
    return [];
  }
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function loadWorlds(): World[] {
  if (cache === null) {
    let raw: string | null = null;
    try {
      raw = typeof localStorage === "undefined" ? null : localStorage.getItem(WORLDS_KEY);
    } catch {
      raw = null;
    }
    cache = parse(raw);
  }
  return cache;
}

function persist(worlds: World[]): void {
  cache = worlds;
  try {
    localStorage.setItem(WORLDS_KEY, JSON.stringify(worlds));
  } catch {
    // Storage can be full or blocked; the in-memory registry still works for this session.
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== WORLDS_KEY) return;
    cache = null;
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useWorlds(): World[] {
  return useSyncExternalStore(subscribe, loadWorlds, loadWorlds);
}

export function addWorld(world: World): void {
  persist([...loadWorlds().filter((entry) => entry.id !== world.id), world]);
}

export function updateWorld(id: string, patch: Partial<Pick<World, "name" | "premise" | "repliesPerTurn" | "characterIds" | "groupId" | "gmCharacterId">>): void {
  let changed = false;
  const next = loadWorlds().map((world) => {
    if (world.id !== id) return world;
    changed = true;
    return {
      ...world,
      ...patch,
      ...(patch.repliesPerTurn === undefined ? {} : { repliesPerTurn: clampReplies(patch.repliesPerTurn) }),
      updatedAt: Date.now(),
    };
  });
  if (changed) persist(next);
}

export function removeWorld(id: string): void {
  persist(loadWorlds().filter((world) => world.id !== id));
}

export function worldForGroup(groupId: string | null): World | null {
  if (!groupId) return null;
  return loadWorlds().find((world) => world.groupId === groupId) ?? null;
}
