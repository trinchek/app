import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Globe2, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { Button, confirm, EmptyState, icon, IconButton, ListGroup, ListRowButton, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Page, toast } from "@lettuceai/crisp";
import { useApi } from "@/api/use-api";
import { isApiFailure } from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import { MobileSettingsButton } from "@/shared/ui/MobileSettingsButton";
import { MAX_REPLIES_PER_TURN, removeWorld, updateWorld, useWorlds, type World } from "./data/store";
import { worldCastQuery, worldGroupsQuery, worldLatestChatsQuery } from "./data/queries";
import { WorldResearchSheet } from "./WorldResearchSheet";

const replyChoices = Array.from({ length: MAX_REPLIES_PER_TURN }, (_, index) => index + 1);

export function WorldsPage() {
  const { t, i18n } = useTranslation("worlds");
  const { t: common } = useTranslation();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const worlds = useWorlds();
  const cast = useQuery(worldCastQuery(api));
  const groups = useQuery(worldGroupsQuery(api));
  const latest = useQuery(worldLatestChatsQuery(api));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [researchOpen, setResearchOpen] = useState(false);
  const castNames = useMemo(() => new Map((cast.data ?? []).map((character) => [character.id, character.name])), [cast.data]);
  const knownGroups = useMemo(() => new Set((groups.data ?? []).map((item) => item.group.id)), [groups.data]);
  const latestChats = useMemo(() => new Map((latest.data ?? []).map((item) => [item.source_id, item.conversation.id])), [latest.data]);

  const open = async (world: World) => {
    const existing = latestChats.get(world.groupId);
    if (existing) {
      void navigate({ to: "/chat/$conversationId", params: { conversationId: existing } });
      return;
    }
    setBusyId(world.id);
    try {
      const launched = await api.call("conversationLaunchGroup", { group_id: world.groupId, client_operation_id: crypto.randomUUID() });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.conversations.lists() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.all }),
      ]);
      void navigate({ to: "/chat/$conversationId", params: { conversationId: launched.conversation_id } });
    } catch (error) {
      toast.error(common(`errors.code.${isApiFailure(error) ? error.code : "internal"}`));
    } finally {
      setBusyId(null);
    }
  };
  const remove = async (world: World) => {
    const sure = await confirm({
      title: t("menu.deleteTitle", { name: world.name }),
      message: t("menu.deleteBody"),
      confirmLabel: t("menu.delete"),
      cancelLabel: common("actions.cancel"),
      destructive: true,
    });
    if (!sure) return;
    removeWorld(world.id);
  };
  const description = (world: World): string => {
    if (world.premise.trim()) return world.premise.trim();
    return world.characterIds.map((id) => castNames.get(id)).filter((name): name is string => Boolean(name)).join(", ");
  };

  return (
    <Page
      title={t("title")}
      meta={worlds.length > 0 ? new Intl.NumberFormat(i18n.language).format(worlds.length) : undefined}
      actions={
        <>
          <IconButton label={t("create")} onClick={() => void navigate({ to: "/worlds/new" })}>
            <Plus size={icon.lg} />
          </IconButton>
          <MobileSettingsButton />
        </>
      }
      contentClassName="space-y-6"
    >
      <p className="max-w-2xl text-sm leading-relaxed text-fg-3">{t("subtitle")}</p>
      {worlds.length === 0 ? (
        <EmptyState
          icon={<Globe2 size={icon.xl} />}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          action={<Button variant="primary" leading={<Plus size={icon.md} />} onClick={() => void navigate({ to: "/worlds/new" })}>{t("create")}</Button>}
        />
      ) : (
        <ListGroup>
          {worlds.map((world) => {
            const missing = groups.data !== undefined && !knownGroups.has(world.groupId);
            return (
              <div key={world.id} className="flex min-w-0 items-center gap-1">
                <ListRowButton
                  className="min-w-0 flex-1"
                  icon={<Globe2 size={icon.lg} />}
                  title={world.name}
                  description={description(world) || t("menu.repliesValue", { count: world.repliesPerTurn })}
                  disabled={busyId === world.id || missing}
                  onClick={() => void open(world)}
                />
                <Menu>
                  <MenuTrigger>
                    <IconButton label={t("menu.replies")}>
                      <MoreHorizontal size={icon.lg} />
                    </IconButton>
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuLabel>{t("menu.replies")}</MenuLabel>
                    {replyChoices.map((count) => (
                      <MenuItem key={count} selected={world.repliesPerTurn === count} onSelect={() => updateWorld(world.id, { repliesPerTurn: count })}>
                        {t("menu.repliesValue", { count })}
                      </MenuItem>
                    ))}
                    <MenuSeparator />
                    <MenuItem icon={<Trash2 size={icon.md} />} danger onSelect={() => void remove(world)}>
                      {t("menu.delete")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            );
          })}
        </ListGroup>
      )}
      <ListGroup label={t("research.open")}>
        <ListRowButton
          icon={<Globe2 size={icon.lg} />}
          title={t("research.title")}
          description={t("research.description")}
          onClick={() => setResearchOpen(true)}
        />
      </ListGroup>
      <WorldResearchSheet api={api} open={researchOpen} onClose={() => setResearchOpen(false)} />
    </Page>
  );
}
