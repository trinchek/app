import type { ParticipantView, TimelineMessage } from "@/api/generated/bindings";
import type { World } from "./store";
import { MAX_REPLIES_PER_TURN, MIN_REPLIES_PER_TURN } from "./store";

export interface RosterMember {
  participantId: string;
  characterId: string | null;
  name: string;
}

/** The characters a world can call on: every character participant except the Game Master. */
export function worldRoster(participants: readonly ParticipantView[], world: World): RosterMember[] {
  return participants
    .filter((participant) => participant.role === "character" && participant.character_id !== null && participant.character_id !== world.gmCharacterId)
    .map((participant) => ({ participantId: participant.id, characterId: participant.character_id, name: participant.name }));
}

function mentionIndex(text: string, name: string): number {
  const normalized = name.trim().toLocaleLowerCase();
  if (!normalized) return -1;
  const full = text.indexOf(normalized);
  if (full >= 0) return full;
  if (!normalized.includes(" ")) return -1;
  // A full name written without its surname still counts when the first name is distinctive enough.
  const first = normalized.split(/\s+/)[0] ?? "";
  if (first.length < 3) return -1;
  return text.indexOf(first);
}

/**
 * Decides which characters act after a Game Master reply: the ones it named,
 * in the order they were mentioned, up to the world's reply count. When it
 * named nobody, the roster takes turns starting after the last character who spoke.
 */
export function pickWorldSpeakers({
  gmText,
  roster,
  replies,
  lastSpeakerId,
}: {
  gmText: string;
  roster: readonly RosterMember[];
  replies: number;
  lastSpeakerId: string | null;
}): string[] {
  if (roster.length === 0) return [];
  const limit = Math.min(MAX_REPLIES_PER_TURN, Math.max(MIN_REPLIES_PER_TURN, Math.round(replies)));
  const text = gmText.toLocaleLowerCase();
  const mentioned = roster
    .map((member, order) => ({ member, index: mentionIndex(text, member.name), order }))
    .filter((entry) => entry.index >= 0)
    .sort((left, right) => left.index - right.index || left.order - right.order)
    .map((entry) => entry.member.participantId);
  if (mentioned.length > 0) return mentioned.slice(0, limit);
  const previous = lastSpeakerId === null ? -1 : roster.findIndex((member) => member.participantId === lastSpeakerId);
  const start = (previous + 1) % roster.length;
  return Array.from({ length: Math.min(limit, roster.length) }, (_, offset) => roster[(start + offset) % roster.length]!.participantId);
}

export interface WorldTurnStore {
  getMeta: () => { active: boolean; failure: { code: string } | null };
  subscribeMeta: (listener: () => void) => () => void;
}

export interface WorldTurnDeps {
  store: WorldTurnStore;
  participants: readonly ParticipantView[];
  world: World;
  readMessages: () => TimelineMessage[];
  addUser: (text: string) => Promise<boolean>;
  continueReply: (participantId: string | null) => Promise<boolean>;
  signal: AbortSignal;
  onProgress?: (participantId: string) => void;
}

/** Resolves once the generation store reports no live turn, or when the signal aborts. */
export function waitForIdle(store: WorldTurnStore, signal: AbortSignal): Promise<void> {
  if (!store.getMeta().active) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const finish = () => {
      unsubscribe?.();
      unsubscribe = null;
      signal.removeEventListener("abort", finish);
      resolve();
    };
    unsubscribe = store.subscribeMeta(() => {
      if (!store.getMeta().active) finish();
    });
    signal.addEventListener("abort", finish, { once: true });
    if (!store.getMeta().active) finish();
  });
}

function lastMessageId(messages: readonly TimelineMessage[]): string | null {
  return messages[messages.length - 1]?.id ?? null;
}

function messageText(message: TimelineMessage): string {
  return message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

/** The participant of the most recent character reply, ignoring the Game Master and the user. */
function lastCharacterSpeaker(messages: readonly TimelineMessage[], rosterIds: ReadonlySet<string>): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant" && message.author_participant_id && rosterIds.has(message.author_participant_id)) return message.author_participant_id;
  }
  return null;
}

/**
 * Runs one world turn through existing generation commands: the user's message
 * is saved, the Game Master answers, then the characters it named answer as
 * their own subagents. Stops quietly when the user cancels, a turn fails, or
 * the signal aborts.
 */
export async function runWorldTurn(deps: WorldTurnDeps, text: string): Promise<boolean> {
  const { store, participants, world, signal } = deps;
  const gm = participants.find((participant) => participant.role === "character" && participant.character_id === world.gmCharacterId);
  if (!gm) throw new Error("gm_missing");
  if (!(await deps.addUser(text))) return false;
  if (signal.aborted) return true;
  const roster = worldRoster(participants, world);
  const rosterIds = new Set(roster.map((member) => member.participantId));
  const replyOf = async (participantId: string): Promise<TimelineMessage | null> => {
    const before = lastMessageId(deps.readMessages());
    deps.onProgress?.(participantId);
    if (!(await deps.continueReply(participantId))) return null;
    await waitForIdle(store, signal);
    if (signal.aborted || store.getMeta().failure) return null;
    const messages = deps.readMessages();
    const last = messages[messages.length - 1];
    // A cancelled turn can leave the history unchanged; that ends the chain without a reply.
    if (!last || last.id === before || last.role !== "assistant" || last.author_participant_id !== participantId) return null;
    return last;
  };
  const gmReply = await replyOf(gm.id);
  if (!gmReply) return true;
  const earlier = deps.readMessages();
  const speakers = pickWorldSpeakers({
    gmText: messageText(gmReply),
    roster,
    replies: world.repliesPerTurn,
    lastSpeakerId: lastCharacterSpeaker(earlier.slice(0, -1), rosterIds),
  });
  for (const participantId of speakers) {
    if (signal.aborted) break;
    if (!(await replyOf(participantId))) break;
  }
  return true;
}
