import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Alert, Button, Field, Input, Sheet, Text, Textarea } from "@lettuceai/crisp";
import type { ApiClient } from "@/api/client";
import { languageDisplayName, researchCharacter, researchLanguage } from "./data/research";

type Phase = "idle" | "searching" | "starting";

/**
 * Researches a character on the internet and hands the dossier to the creator
 * AI, which fills a new character from those facts only.
 */
export function WorldResearchSheet({ api, open, onClose }: { api: ApiClient; open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation("worlds");
  const navigate = useNavigate();
  const [topic, setTopic] = useState("");
  const [context, setContext] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState<"needTopic" | "noSources" | "failed" | null>(null);
  const busy = phase !== "idle";
  const close = () => {
    if (!busy) onClose();
  };
  const run = async () => {
    if (busy) return;
    if (!topic.trim()) {
      setProblem("needTopic");
      return;
    }
    setProblem(null);
    setPhase("searching");
    const locale = i18n.language || "en";
    try {
      const outcome = await researchCharacter(
        api,
        topic,
        context,
        researchLanguage(locale),
        (dossier) => t("research.prompt", { language: languageDisplayName(locale), dossier }),
        () => setPhase("starting"),
      );
      if (!outcome.workflowId) {
        setPhase("idle");
        setProblem("noSources");
        return;
      }
      setPhase("idle");
      setTopic("");
      setContext("");
      onClose();
      void navigate({ to: "/creator/$workflowId", params: { workflowId: outcome.workflowId } });
    } catch {
      setPhase("idle");
      setProblem("failed");
    }
  };
  return (
    <Sheet open={open} onClose={close} dismissible={!busy} size="sm" title={t("research.title")} description={t("research.description")}>
      <div className="space-y-5 pb-1">
        <Field label={t("research.topic")} required>
          <Input value={topic} onChange={(event) => { setTopic(event.target.value); setProblem(null); }} placeholder={t("research.topicPlaceholder")} disabled={busy} />
        </Field>
        <Field label={t("research.context")} hint={t("research.creatorHint")}>
          <Textarea value={context} onChange={(event) => setContext(event.target.value)} placeholder={t("research.contextPlaceholder")} rows={2} disabled={busy} />
        </Field>
        {problem !== null && <Alert tone="danger" title={t(`research.${problem}`)} />}
        <Button variant="primary" block loading={busy} disabled={!topic.trim()} onClick={() => void run()}>
          {t(phase === "searching" ? "research.searching" : phase === "starting" ? "research.starting" : "research.run")}
        </Button>
        <Text variant="hint">{t("research.creatorHint")}</Text>
      </div>
    </Sheet>
  );
}
