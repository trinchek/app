import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import type { AudioProviderView, LibraryVoicePreference } from "@/api/generated/bindings";
import {
  plainTextForSpeech,
  playSpeechSentences,
  resolveSpeechVoice,
  splitSpeechSentences,
  type SpeechClip,
} from "./speech";

describe("plainTextForSpeech", () => {
  it("keeps the words and drops Markdown marks, links and code blocks", () => {
    const text = plainTextForSpeech("# Hi\n\nShe **smiles** and waves at [you](https://example.com).\n\n```js\nconst hidden = 1;\n```\n\n- First point\n- Second point");
    expect(text).toBe("Hi She smiles and waves at you. First point Second point");
  });

  it("reads image alt text and turns line breaks into spaces", () => {
    expect(plainTextForSpeech("Look: ![a red fox](fox.png)<br>and *more* text")).toBe("Look: a red fox and more text");
  });

  it("returns an empty string for a reply with nothing to say", () => {
    expect(plainTextForSpeech("```\nonly code\n```")).toBe("");
  });
});

describe("splitSpeechSentences", () => {
  it("splits paragraphs and sentences after their closing punctuation and quotes", () => {
    expect(splitSpeechSentences('Hello there. He said, "Stop!" Then left?\nNew paragraph… done!')).toEqual([
      "Hello there.",
      'He said, "Stop!"',
      "Then left?",
      "New paragraph…",
      "done!",
    ]);
  });

  it("keeps decimals, abbreviations and initials inside their sentence", () => {
    expect(splitSpeechSentences("It costs 3.14 dollars. Dr. Smith agrees with J. K. Rowling. Really?")).toEqual([
      "It costs 3.14 dollars.",
      "Dr. Smith agrees with J. K. Rowling.",
      "Really?",
    ]);
  });

  it("splits a sentence that runs past the limit at the last pause before it", () => {
    const sentence = "She walked slowly through the quiet garden, past the old fountain, and stopped by the gate.";
    const pieces = splitSpeechSentences(sentence, 55);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(55);
    expect(pieces.join(" ")).toBe(sentence);
  });

  it("splits a long sentence without pauses at the limit", () => {
    const pieces = splitSpeechSentences("a".repeat(50), 20);
    expect(pieces.map((piece) => piece.length)).toEqual([20, 20, 10]);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const okClip = (events: string[], name: string): SpeechClip => ({
  play: async () => { events.push(`play:${name}`); },
  release: () => { events.push(`release:${name}`); },
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("playSpeechSentences", () => {
  it("prefetches each following sentence while the current one is being prepared or played", async () => {
    const events: string[] = [];
    const clips = new Map<string, ReturnType<typeof deferred<SpeechClip>>>();
    const synthesize = vi.fn((text: string) => {
      events.push(`synth:${text}`);
      const pending = deferred<SpeechClip>();
      clips.set(text, pending);
      return pending.promise;
    });
    const controller = new AbortController();
    const run = playSpeechSentences(["One.", "Two.", "Three."], synthesize, controller.signal, (index) => events.push(`say:${index}`));
    expect(events).toEqual(["synth:One.", "synth:Two."]);

    clips.get("One.")!.resolve(okClip(events, "One."));
    await flush();
    expect(events).toContain("play:One.");
    expect(events).toContain("synth:Three.");
    expect(events).not.toContain("play:Two.");

    clips.get("Two.")!.resolve(okClip(events, "Two."));
    await flush();
    expect(events).toContain("play:Two.");
    clips.get("Three.")!.resolve(okClip(events, "Three."));
    await run;

    expect(synthesize.mock.calls.map(([text]) => text)).toEqual(["One.", "Two.", "Three."]);
    expect(events.filter((event) => event.startsWith("say:"))).toEqual(["say:0", "say:1", "say:2"]);
    expect(events.filter((event) => event.startsWith("play:"))).toEqual(["play:One.", "play:Two.", "play:Three."]);
    expect(events.filter((event) => event.startsWith("release:"))).toEqual(["release:One.", "release:Two.", "release:Three."]);
  });

  it("stops on abort during playback and releases the clip that was already prefetched", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const pending = deferred<SpeechClip>();
    const synthesize = vi.fn((text: string) => {
      events.push(`synth:${text}`);
      return text === "One."
        ? Promise.resolve<SpeechClip>({
            play: () => new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true })),
            release: () => events.push("release:One."),
          })
        : pending.promise;
    });
    const run = playSpeechSentences(["One.", "Two."], synthesize, controller.signal);
    await flush();
    controller.abort();
    await run;
    expect(events).toContain("release:One.");
    expect(events).not.toContain("play:One.");
    pending.resolve(okClip(events, "Two."));
    await flush();
    expect(events).toContain("release:Two.");
    expect(events).not.toContain("play:Two.");
  });

  it("reports a synthesis failure and releases the clip that was already prefetched", async () => {
    const events: string[] = [];
    const second = deferred<SpeechClip>();
    let call = 0;
    const synthesize = vi.fn(() => (++call === 1 ? Promise.reject(new Error("boom")) : second.promise));
    const run = playSpeechSentences(["One.", "Two."], synthesize, new AbortController().signal);
    await expect(run).rejects.toThrow("boom");
    second.resolve(okClip(events, "Two."));
    await flush();
    expect(events).toContain("release:Two.");
    expect(events).not.toContain("play:Two.");
  });
});

describe("resolveSpeechVoice", () => {
  const provider = (type: string): AudioProviderView => ({
    id: "prov-1",
    label: "Provider",
    configuration: { type } as AudioProviderView["configuration"],
    has_api_key: true,
    revision: 1,
  });

  it("uses the model saved with a provider voice without asking the backend for anything", async () => {
    const call = vi.fn();
    const api = { call } as unknown as ApiClient;
    const preference: LibraryVoicePreference = { kind: "provider", value: { provider_id: "prov-1", voice_id: "v1", model_id: "m1", voice_name: "Voice" } };
    expect(await resolveSpeechVoice(api, preference)).toEqual({ provider_id: "prov-1", model_id: "m1", voice_id: "v1", prompt: null });
    expect(call).not.toHaveBeenCalled();
  });

  it("picks the first provider model when the voice has none, passing the provider id for account-bound providers", async () => {
    const call = vi.fn(async (command: string, request: unknown) => {
      if (command === "audioProvidersList") return [provider("open_router")];
      if (command === "ttsModels") return [{ id: "first-model", name: "First" }, { id: "second", name: "Second" }];
      throw new Error(`unexpected ${command} ${JSON.stringify(request)}`);
    });
    const api = { call } as unknown as ApiClient;
    const preference: LibraryVoicePreference = { kind: "provider", value: { provider_id: "prov-1", voice_id: "v1", model_id: null, voice_name: "Voice" } };
    expect(await resolveSpeechVoice(api, preference)).toEqual({ provider_id: "prov-1", model_id: "first-model", voice_id: "v1", prompt: null });
    expect(call).toHaveBeenCalledWith("ttsModels", { provider_type: "open_router", provider_id: "prov-1" });
  });

  it("resolves a saved voice profile and gives up on unknown or legacy voices", async () => {
    const call = vi.fn(async (command: string) => {
      if (command === "userVoicesList") return [{ id: "voice-1", provider_id: "p", name: "N", model_id: "m", voice_id: "v", prompt: "calm", revision: 1 }];
      throw new Error(`unexpected ${command}`);
    });
    const api = { call } as unknown as ApiClient;
    expect(await resolveSpeechVoice(api, { kind: "voice_profile", value: "voice-1" })).toEqual({ provider_id: "p", model_id: "m", voice_id: "v", prompt: "calm" });
    expect(await resolveSpeechVoice(api, { kind: "voice_profile", value: "missing" })).toBeNull();
    expect(await resolveSpeechVoice(api, { kind: "unresolved_legacy", value: {} as never })).toBeNull();
    expect(await resolveSpeechVoice(api, null)).toBeNull();
  });
});
