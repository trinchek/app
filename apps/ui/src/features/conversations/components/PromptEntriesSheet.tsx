import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Badge, ListGroup, ListRow, Sheet, Skeleton, Switch } from "@lettuceai/crisp";
import type { ApiClient } from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import type { ConversationSettingsView, PromptEntryView } from "@/api/generated/bindings";
import { fallbackPromptId, promptDetailQuery, promptsQuery } from "@/entities/prompt";
import { FailureState } from "@/shared/ui/FailureState";
import { entryIsRequired, promptInputFromView, promptKindOf } from "../data/prompt-entries";

const roleKey = { system: "System", user: "User", assistant: "Assistant" } as const;

function entrySummary(entry: PromptEntryView): string {
  return entry.content.replace(/\s+/g, " ").trim();
}

export function PromptEntriesSheet({
  api,
  settings,
  open,
  onClose,
}: {
  api: ApiClient;
  settings: ConversationSettingsView | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("conversations");
  const { t: promptT } = useTranslation("prompts");
  const client = useQueryClient();
  const [failed, setFailed] = useState<{ promptId: string | null; error: unknown } | null>(null);
  const kind = settings && settings.kind !== "group" ? promptKindOf(settings) : null;
  const ownPromptId = settings?.prompt.id ?? null;
  const needsFallback = open && kind !== null && ownPromptId === null;
  const list = useQuery({ ...promptsQuery(api, kind ?? "direct_chat"), enabled: needsFallback });
  const fallbackId = kind !== null && needsFallback && list.data ? fallbackPromptId(list.data, kind) : null;
  const promptId = ownPromptId ?? fallbackId;
  const detail = useQuery({ ...promptDetailQuery(api, open ? promptId : null), enabled: open && promptId !== null });
  const toggle = useMutation({
    mutationFn: async ({ entry, on }: { entry: PromptEntryView; on: boolean }) => {
      const view = detail.data;
      if (!view) throw new Error("the prompt is not loaded");
      return api.call("promptUpdate", {
        client_operation_id: crypto.randomUUID(),
        prompt_id: view.prompt.id,
        expected_revision: view.prompt.revision,
        prompt: promptInputFromView(view, { [entry.id]: on }),
      });
    },
    onSuccess: (result) => {
      client.setQueryData(promptDetailQuery(api, result.prompt.id).queryKey, result);
      void client.invalidateQueries({ queryKey: queryKeys.prompts.all });
      setFailed(null);
    },
    onError: (error) => {
      setFailed({ promptId: detail.data?.prompt.id ?? null, error });
      void detail.refetch();
    },
  });

  const view = detail.data;
  const failedHere = failed && failed.promptId === promptId ? failed.error : null;
  const error = failedHere ?? detail.error ?? list.error;
  const resolving = needsFallback && list.isPending;

  return (
    <Sheet
      open={open}
      onClose={() => { setFailed(null); onClose(); }}
      size="sm"
      title={t("promptEntries.title")}
      description={view ? t("promptEntries.scope", { name: view.prompt.name }) : undefined}
    >
      <div className="space-y-3 pb-1">
        {!settings || settings.kind === "group" ? (
          <p className="px-1 py-2 text-sm text-fg-3">{t("promptEntries.directOnly")}</p>
        ) : error && !detail.isFetching ? (
          <FailureState error={error} onRetry={() => { setFailed(null); void (list.isError ? list.refetch() : detail.refetch()); }} />
        ) : promptId === null && !resolving ? (
          <p className="px-1 py-2 text-sm text-fg-3">{t("promptEntries.unavailable")}</p>
        ) : !view ? (
          <div className="space-y-2" aria-hidden="true">
            <Skeleton height={52} />
            <Skeleton height={52} />
            <Skeleton height={52} />
          </div>
        ) : view.entries.length === 0 ? (
          <p className="px-1 py-2 text-sm text-fg-3">{t("promptEntries.empty")}</p>
        ) : (
          <>
            <ListGroup>
              {view.entries.map((entry) => {
                const required = entryIsRequired(entry, view.behavior);
                const summary = entrySummary(entry);
                return (
                  <ListRow
                    key={entry.id}
                    title={entry.name}
                    description={
                      <span className="block min-w-0">
                        <span className="block text-xs text-fg-3">{promptT(roleKey[entry.role])}</span>
                        {summary !== "" && <span className="mt-0.5 line-clamp-2 block wrap-anywhere text-xs text-fg-2">{summary}</span>}
                      </span>
                    }
                    trailing={
                      required ? (
                        <Badge>{t("promptEntries.required")}</Badge>
                      ) : (
                        <Switch
                          checked={entry.enabled}
                          disabled={toggle.isPending}
                          onChange={(on) => toggle.mutate({ entry, on })}
                          aria-label={t("promptEntries.entryIncluded", { name: entry.name })}
                        />
                      )
                    }
                  />
                );
              })}
            </ListGroup>
            {failed !== null && <FailureState error={failed} size="sm" />}
          </>
        )}
      </div>
    </Sheet>
  );
}
