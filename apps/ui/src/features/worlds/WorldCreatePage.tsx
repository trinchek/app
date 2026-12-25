import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Alert, Avatar, Button, Field, icon, Input, ListGroup, ListRowButton, Page, Segmented, Textarea, toast } from "@lettuceai/crisp";
import { BookOpen, Check, Globe2, Sparkles } from "lucide-react";
import { useApi } from "@/api/use-api";
import { isApiFailure } from "@/api/client";
import { queryKeys } from "@/api/query-keys";
import { worldCastQuery, worldLorebooksQuery } from "./data/queries";
import { createWorld } from "./data/world-actions";
import { WorldResearchSheet } from "./WorldResearchSheet";

const replyChoices = ["1", "2", "3", "4"] as const;
const DRAFT_KEY = "lettuce.worlds.new.v1";

interface WorldDraft {
  name: string;
  premise: string;
  scene: string;
  rules: string;
  replies: string;
  roster: string[];
  lorebookIds: string[];
}

function loadDraft(): Partial<WorldDraft> {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return value && typeof value === "object" ? (value as Partial<WorldDraft>) : {};
  } catch {
    return {};
  }
}

export function WorldCreatePage() {
  const { t } = useTranslation("worlds");
  const { t: common } = useTranslation();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const cast = useQuery(worldCastQuery(api));
  const lorebooks = useQuery(worldLorebooksQuery(api));
  const settings = useQuery({ queryKey: queryKeys.settings.detail(), queryFn: () => api.call("settingsGet") });
  const [initial] = useState(loadDraft);
  const [name, setName] = useState(initial.name ?? "");
  const [premise, setPremise] = useState(initial.premise ?? "");
  const [scene, setScene] = useState(initial.scene ?? "");
  const [rules, setRules] = useState(initial.rules ?? "");
  const [replies, setReplies] = useState(replyChoices.includes((initial.replies ?? "2") as (typeof replyChoices)[number]) ? (initial.replies ?? "2") : "2");
  const [roster, setRoster] = useState<string[]>(Array.isArray(initial.roster) ? initial.roster : []);
  const [lorebookIds, setLorebookIds] = useState<string[]>(Array.isArray(initial.lorebookIds) ? initial.lorebookIds : []);
  const [researchOpen, setResearchOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Keeps the form when the creator opens from the research sheet and the chat is generated in another screen.
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name, premise, scene, rules, replies, roster, lorebookIds }));
    } catch {
      // Private or full storage simply keeps the draft in memory.
    }
  }, [name, premise, scene, rules, replies, roster, lorebookIds]);
  const characters = cast.data ?? [];
  const books = lorebooks.data ?? [];
  const dynamicMemory = settings.data?.global.dynamic_memory.enabled ?? false;
  const canSubmit = name.trim().length > 0 && roster.length > 0 && !saving;

  const toggle = (list: string[], setList: (next: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]);
  };
  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const worldName = name.trim();
      const premiseText = premise.trim() || t("gm.unknownPremise");
      const definition = [
        t("gm.definition", { name: worldName, premise: premiseText, replies }),
        rules.trim() ? t("gm.extraRules", { rules: rules.trim() }) : "",
      ].join("");
      const created = await createWorld(api, queryClient, {
        name: worldName,
        premise: premise.trim(),
        gmName: t("gm.name"),
        gmDescription: t("gm.shortDescription", { name: worldName }),
        gmDefinition: definition,
        replyCount: Number(replies),
        characterIds: roster,
        lorebookIds,
        openingScene: scene.trim() || null,
        dynamicMemory,
      });
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        // Nothing to clear when storage is unavailable.
      }
      void navigate({ to: "/chat/$conversationId", params: { conversationId: created.conversationId }, replace: true });
    } catch (error) {
      toast.error(isApiFailure(error) ? common(`errors.code.${error.code}`) : t("errors.createFailed"));
      setSaving(false);
    }
  };

  return (
    <Page
      title={t("createTitle")}
      onBack={() => void navigate({ to: "/worlds" })}
      contentClassName="@container space-y-7 pb-10"
    >
      <p className="max-w-2xl text-sm leading-relaxed text-fg-3">{t("subtitle")}</p>

      <section className="space-y-4">
        <Field label={t("fields.name")} required>
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t("fields.namePlaceholder")} disabled={saving} />
        </Field>
        <Field label={t("fields.premise")}>
          <Textarea value={premise} onChange={(event) => setPremise(event.target.value)} placeholder={t("fields.premisePlaceholder")} rows={4} disabled={saving} />
        </Field>
        <Field label={t("fields.scene")}>
          <Textarea value={scene} onChange={(event) => setScene(event.target.value)} placeholder={t("fields.scenePlaceholder")} rows={2} disabled={saving} />
        </Field>
        <Field label={t("fields.rules")}>
          <Textarea value={rules} onChange={(event) => setRules(event.target.value)} placeholder={t("fields.rulesPlaceholder")} rows={2} disabled={saving} />
        </Field>
        <Field label={t("fields.replies")} hint={t("fields.repliesHint")} inline>
          <Segmented
            aria-label={t("fields.replies")}
            value={replies}
            options={replyChoices.map((value) => ({ value, label: t("repliesOption", { count: value }) }))}
            onChange={setReplies}
          />
        </Field>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3 px-1">
          <h2 className="text-sm font-medium text-fg-3">{t("fields.roster")}</h2>
          <Button variant="secondary" size="sm" leading={<Sparkles size={icon.sm} />} onClick={() => setResearchOpen(true)}>
            {t("research.open")}
          </Button>
        </div>
        <p className="px-1 text-sm text-fg-3">{t("fields.rosterHint")}</p>
        {cast.isPending ? null : characters.length === 0 ? (
          <Alert
            tone="info"
            title={t("needCharacters")}
            action={<Button size="sm" variant="ghost" onClick={() => void navigate({ to: "/characters/new" })}>{t("createCharacter")}</Button>}
          />
        ) : (
          <ListGroup>
            {characters.map((character) => {
              const selected = roster.includes(character.id);
              return (
                <ListRowButton
                  key={character.id}
                  icon={<Avatar src={character.avatar?.url ?? null} name={character.name} size="sm" />}
                  title={character.name}
                  {...(character.description ? { description: character.description } : {})}
                  chevron={false}
                  aria-pressed={selected}
                  disabled={saving}
                  trailing={selected ? <Check size={icon.md} className="text-accent" /> : undefined}
                  onClick={() => toggle(roster, setRoster, character.id)}
                />
              );
            })}
          </ListGroup>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="px-1 text-sm font-medium text-fg-3">{t("fields.lorebooks")}</h2>
        <p className="px-1 text-sm text-fg-3">{t("fields.lorebooksHint")}</p>
        {lorebooks.isPending ? null : books.length === 0 ? (
          <p className="px-1 text-sm text-fg-3">{t("noLorebooks")}</p>
        ) : (
          <ListGroup>
            {books.map((book) => {
              const selected = lorebookIds.includes(book.id);
              return (
                <ListRowButton
                  key={book.id}
                  icon={<BookOpen size={icon.lg} />}
                  title={book.name}
                  chevron={false}
                  aria-pressed={selected}
                  disabled={saving}
                  trailing={selected ? <Check size={icon.md} className="text-accent" /> : undefined}
                  onClick={() => toggle(lorebookIds, setLorebookIds, book.id)}
                />
              );
            })}
          </ListGroup>
        )}
      </section>

      <Button variant="primary" disabled={!canSubmit} loading={saving} leading={saving ? undefined : <Globe2 size={icon.md} />} onClick={() => void submit()}>
        {t(saving ? "submitting" : "submit")}
      </Button>

      <WorldResearchSheet api={api} open={researchOpen} onClose={() => setResearchOpen(false)} />
    </Page>
  );
}
