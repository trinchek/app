import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/api/client";
import type { ConversationSettingsView, PromptSummary, PromptUpdateRequest, PromptView } from "@/api/generated/bindings";
import { createMockTransport } from "@/api/mock-transport";
import { createTestI18n } from "@/shared/testing/i18n";
import { PromptEntriesSheet } from "./PromptEntriesSheet";

afterEach(cleanup);
const ok = <T,>(data: T) => ({ status: "ok" as const, data });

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

const view = (enabled: [boolean, boolean] = [true, true], revision = 3): PromptView => ({
  prompt: { ...summary("p1", { name: "Slow burn" }), revision },
  condense: false,
  behavior: "legacy_v1",
  entries: [
    { id: "e1", built_in_key: null, name: "Main", role: "system", content: "You are {{char}}.", enabled: enabled[0], position: "relative", depth: 0, conditional_min_messages: null, interval_turns: null, system_prompt: false, condition: null, image_slot: null },
    { id: "e2", built_in_key: null, name: "Rules", role: "user", content: "Stay in character.", enabled: enabled[1], position: "in_chat", depth: 2, conditional_min_messages: null, interval_turns: null, system_prompt: false, condition: null, image_slot: null },
    { id: "e3", built_in_key: "pinned", name: "Pinned", role: "system", content: "Always.", enabled: true, position: "relative", depth: 0, conditional_min_messages: null, interval_turns: null, system_prompt: true, condition: null, image_slot: null },
  ],
});

const settings = (promptId: string | null): ConversationSettingsView =>
  ({ conversation_id: "c1", kind: "direct", companion: false, prompt: { id: promptId, source: promptId ? "character" : "app_default" } }) as unknown as ConversationSettingsView;

async function mount(options: { settings: ConversationSettingsView; prompt?: PromptView }) {
  let current = options.prompt ?? view();
  const promptGet = vi.fn(() => ok(current));
  const promptUpdate = vi.fn((request: PromptUpdateRequest) => {
    current = view([request.prompt.entries[0]?.enabled ?? true, request.prompt.entries[1]?.enabled ?? true], request.expected_revision + 1);
    return ok(current);
  });
  const promptsList = vi.fn(() => ok({ items: [summary("p-default", { app_default: true, name: "Default" })], next_cursor: null }));
  const api = createApiClient(createMockTransport({ calls: { promptGet, promptUpdate, promptsList } }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const i18n = await createTestI18n();
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <PromptEntriesSheet api={api} settings={options.settings} open onClose={() => undefined} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { promptGet, promptUpdate, promptsList };
}

describe("PromptEntriesSheet", () => {
  it("lists every entry and saves a switch toggle against the loaded prompt revision", async () => {
    const { promptGet, promptUpdate } = await mount({ settings: settings("p1") });
    expect(await screen.findByText("Main")).toBeTruthy();
    expect(promptGet).toHaveBeenCalledWith({ prompt_id: "p1" });
    expect(screen.getByText("Pinned")).toBeTruthy();
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Pinned included" })).toBeNull();

    fireEvent.click(screen.getByRole("switch", { name: "Main included" }));
    await waitFor(() => expect(promptUpdate).toHaveBeenCalledTimes(1));
    const request = promptUpdate.mock.calls[0]![0];
    expect(request.prompt_id).toBe("p1");
    expect(request.expected_revision).toBe(3);
    expect(request.prompt.entries.map((entry) => [entry.entry_id, entry.enabled])).toEqual([
      ["e1", false],
      ["e2", true],
      ["e3", true],
    ]);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Main included" }).getAttribute("aria-checked")).toBe("false"));
  });

  it("falls back to the app default prompt when the chat and character have none", async () => {
    const { promptGet, promptsList } = await mount({ settings: settings(null) });
    expect(await screen.findByText("Main")).toBeTruthy();
    expect(promptsList).toHaveBeenCalled();
    expect(promptGet).toHaveBeenCalledWith({ prompt_id: "p-default" });
  });

  it("shows an error state when loading the prompt fails", async () => {
    const promptGet = vi.fn(() => ({ status: "error" as const, error: { code: "not_found" as const, message: "missing", details: null } }));
    const api = createApiClient(createMockTransport({ calls: { promptGet } }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const i18n = await createTestI18n();
    render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <PromptEntriesSheet api={api} settings={settings("gone")} open onClose={() => undefined} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: /try again|retry/i })).toBeTruthy();
  });
});
