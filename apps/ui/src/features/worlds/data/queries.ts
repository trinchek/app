import { queryOptions } from "@tanstack/react-query";
import type { ApiClient } from "@/api/client";
import type { CharacterPage, CharacterSummary, GroupListItem, GroupPage, LatestConversation, LatestConversationPage, LorebookPage, LorebookSummary } from "@/api/generated/bindings";
import { queryKeys } from "@/api/query-keys";

export function worldCastQuery(api: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.characters.list(),
    queryFn: async () => {
      const items: CharacterSummary[] = [];
      let cursor: string | null = null;
      do {
        const page: CharacterPage = await api.call("charactersList", { cursor, limit: null });
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items;
    },
  });
}

export function worldGroupsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.groups.list(),
    queryFn: async () => {
      const items: GroupListItem[] = [];
      let cursor: string | null = null;
      do {
        const page: GroupPage = await api.call("groupsList", { query: null, sort: "updated_desc", cursor, limit: 100 });
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items.sort((a, b) => b.last_activity_at - a.last_activity_at);
    },
  });
}

export function worldLorebooksQuery(api: ApiClient) {
  return queryOptions({
    queryKey: [...queryKeys.library.all, "lorebooks", "world-picker"] as const,
    queryFn: async () => {
      const items: LorebookSummary[] = [];
      let cursor: string | null = null;
      do {
        const page: LorebookPage = await api.call("lorebooksList", { query: null, lifecycle: "active", cursor, limit: 100 });
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items;
    },
  });
}

export function worldLatestChatsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: [...queryKeys.conversations.lists(), "latest-by-group"] as const,
    queryFn: async () => {
      const items: LatestConversation[] = [];
      let cursor: string | null = null;
      do {
        const page: LatestConversationPage = await api.call("conversationsLatestByGroup", { cursor, limit: null });
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items;
    },
  });
}
