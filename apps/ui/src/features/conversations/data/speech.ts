import { marked } from "marked";
import type { ApiClient } from "@/api/client";
import type { LibraryVoicePreference } from "@/api/generated/bindings";

export interface SpeechVoice {
  provider_id: string;
  model_id: string;
  voice_id: string;
  prompt: string | null;
}

/** Cloud providers whose voices are tied to one account: their model list needs the provider id. */
const accountBoundProviders: readonly string[] = ["open_router", "nano_gpt", "gemini_audio"];

const blockElements = "p, div, li, h1, h2, h3, h4, h5, h6, blockquote, tr, td, th, section, article";

/** Turns a reply written in Markdown into the plain words that should be spoken. */
export function plainTextForSpeech(markdown: string): string {
  const html = marked.parse(markdown, { async: false }) as string;
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const code of body.querySelectorAll("pre")) code.remove();
  for (const image of body.querySelectorAll("img")) image.replaceWith(image.getAttribute("alt") ?? "");
  for (const element of body.querySelectorAll(blockElements)) element.append(" ");
  for (const lineBreak of body.querySelectorAll("br")) lineBreak.replaceWith(" ");
  return (body.textContent ?? "").replace(/\s+/g, " ").trim();
}

const abbreviations = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "т.д", "т.п", "др"]);

function endsWithAbbreviation(text: string, dotIndex: number): boolean {
  const match = /([\p{L}\p{N}.]+)$/u.exec(text.slice(0, dotIndex));
  if (!match) return false;
  const word = match[1]!.toLowerCase();
  if (abbreviations.has(word)) return true;
  // Initials such as "J. K. Rowling" stay inside one sentence.
  return /^\p{L}$/u.test(word);
}

/** Splits a long sentence at the last natural pause before the limit, or at the limit when there is none. */
function pushLongSentence(out: string[], sentence: string, maxLength: number): void {
  let rest = sentence.trim();
  while (rest.length > maxLength) {
    let cut = -1;
    const earliest = Math.floor(maxLength / 2);
    for (let index = Math.min(rest.length - 1, maxLength); index >= earliest; index -= 1) {
      if (/[,;:—–\s]/.test(rest.charAt(index))) {
        cut = index;
        break;
      }
    }
    if (cut <= 0) cut = maxLength;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) out.push(rest);
}

/**
 * Splits text into the shortest natural pieces a speech request can take, so the first sentence
 * can start playing while later ones are still being synthesized. Paragraph breaks always split;
 * sentences split after their closing punctuation; very long sentences split at a pause.
 */
export function splitSpeechSentences(text: string, maxLength = 220): string[] {
  const sentences: string[] = [];
  for (const paragraph of text.split(/\n+/)) {
    const line = paragraph.replace(/\s+/g, " ").trim();
    if (line.length === 0) continue;
    let start = 0;
    for (let index = 0; index < line.length; index += 1) {
      if (!".!?…".includes(line.charAt(index))) continue;
      let end = index + 1;
      while (end < line.length && ".!?…".includes(line.charAt(end))) end += 1;
      while (end < line.length && /["'»”’)\]]/.test(line.charAt(end))) end += 1;
      // A boundary needs whitespace (or the end of the line) after it; "3.14" and "example.com" stay whole.
      if (end < line.length && !/\s/.test(line.charAt(end))) {
        index = end - 1;
        continue;
      }
      if (line.charAt(index) === "." && endsWithAbbreviation(line, index)) {
        index = end - 1;
        continue;
      }
      pushLongSentence(sentences, line.slice(start, end), maxLength);
      start = end;
      while (start < line.length && /\s/.test(line.charAt(start))) start += 1;
      index = start - 1;
    }
    if (start < line.length) pushLongSentence(sentences, line.slice(start), maxLength);
  }
  return sentences;
}

/**
 * Resolves the voice saved on a character into the provider, model and voice a synthesis request needs.
 * Returns null when the voice points at something that no longer exists or has no usable model.
 */
export async function resolveSpeechVoice(api: ApiClient, preference: LibraryVoicePreference | null): Promise<SpeechVoice | null> {
  if (!preference) return null;
  if (preference.kind === "voice_profile") {
    const voices = await api.call("userVoicesList");
    const voice = voices.find((entry) => entry.id === preference.value);
    return voice ? { provider_id: voice.provider_id, model_id: voice.model_id, voice_id: voice.voice_id, prompt: voice.prompt } : null;
  }
  if (preference.kind === "provider") {
    const { provider_id, voice_id, model_id } = preference.value;
    if (model_id) return { provider_id, model_id, voice_id, prompt: null };
    const providers = await api.call("audioProvidersList");
    const provider = providers.find((entry) => entry.id === provider_id);
    if (!provider) return null;
    const type = provider.configuration.type;
    const models = await api.call("ttsModels", { provider_type: type, provider_id: accountBoundProviders.includes(type) ? provider_id : null });
    const picked = models[0]?.id;
    return picked ? { provider_id, model_id: picked, voice_id, prompt: null } : null;
  }
  return null;
}

export interface SpeechClip {
  /** Plays the synthesized clip until it ends or the signal aborts. */
  play: (signal: AbortSignal) => Promise<void>;
  /** Releases whatever the clip holds once it has played or was skipped. */
  release: () => void;
}

export type SpeechSynthesizer = (text: string, signal: AbortSignal) => Promise<SpeechClip>;

/**
 * Synthesizes and plays sentences in order. The next sentence is requested while the current one
 * is still being prepared or spoken, so playback continues without a gap and the first words are
 * heard as soon as the first short request comes back.
 */
export async function playSpeechSentences(
  sentences: readonly string[],
  synthesize: SpeechSynthesizer,
  signal: AbortSignal,
  onSentence?: (index: number) => void,
): Promise<void> {
  const start = (index: number) => {
    const clip = synthesize(sentences[index]!, signal);
    // The rejection is observed where the clip is awaited; this only stops an early abort from reporting it twice.
    clip.catch(() => undefined);
    return clip;
  };
  let next: Promise<SpeechClip> | null = null;
  try {
    for (let index = 0; index < sentences.length; index += 1) {
      if (signal.aborted) return;
      const current = next ?? start(index);
      next = null;
      if (index + 1 < sentences.length) next = start(index + 1);
      let clip: SpeechClip;
      try {
        clip = await current;
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
      if (signal.aborted) {
        clip.release();
        return;
      }
      onSentence?.(index);
      try {
        await clip.play(signal);
      } finally {
        clip.release();
      }
      if (signal.aborted) return;
    }
  } finally {
    if (next) void next.then((clip) => clip.release(), () => undefined);
  }
}
