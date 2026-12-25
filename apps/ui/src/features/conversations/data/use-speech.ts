import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, type ApiClient } from "@/api/client";
import { AudioSource } from "@/api/audio-source";
import type { LibraryVoicePreference } from "@/api/generated/bindings";
import { watchJob } from "@/entities/job";
import { plainTextForSpeech, playSpeechSentences, resolveSpeechVoice, splitSpeechSentences, type SpeechClip, type SpeechVoice } from "./speech";

export interface SpeechProgress {
  messageId: string;
  /** Index of the sentence being spoken, from zero. */
  index: number;
  total: number;
  /** False while the first sentence is still being synthesized. */
  speaking: boolean;
}

function playAudioUrl(url: string, signal: AbortSignal): Promise<void> {
  const audio = new Audio(url);
  return new Promise((resolve, reject) => {
    const finish = () => {
      audio.onended = null;
      audio.onerror = null;
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      audio.pause();
      finish();
      resolve();
    };
    audio.onended = () => {
      finish();
      resolve();
    };
    audio.onerror = () => {
      finish();
      reject(new ApiFailure("unavailable", "audio playback failed", null));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    audio.play().catch((error: unknown) => {
      finish();
      reject(error);
    });
  });
}

async function synthesizeClip(api: ApiClient, voice: SpeechVoice, text: string, signal: AbortSignal): Promise<SpeechClip> {
  const accepted = await api.call("ttsSynthesize", {
    request_id: crypto.randomUUID(),
    provider_id: voice.provider_id,
    model_id: voice.model_id,
    voice_id: voice.voice_id,
    prompt: voice.prompt,
    text,
    retained: false,
  });
  const job = await watchJob(api, accepted.job_id, () => undefined, signal);
  if (job.state !== "succeeded" || job.result?.type !== "asset") {
    throw new ApiFailure(job.state === "cancelled" ? "cancelled" : "unavailable", "speech synthesis did not produce audio", null);
  }
  const source = new AudioSource(job.result.asset.url);
  const url = await source.load();
  return { play: (playSignal) => playAudioUrl(url, playSignal), release: () => source.release() };
}

/**
 * Reads replies aloud through the character's voice. Sentences are synthesized and played one after
 * another with the next one prefetched; calling `speak` for the message that is already playing
 * stops it, and `stop` interrupts playback at any point.
 */
export function useSpeechPlayback(api: ApiClient) {
  const [progress, setProgress] = useState<SpeechProgress | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const activeRef = useRef<string | null>(null);

  const stop = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    activeRef.current = null;
    setProgress(null);
  }, []);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const speak = useCallback(async (messageId: string, markdown: string, preference: LibraryVoicePreference): Promise<void> => {
    if (activeRef.current === messageId && controllerRef.current) {
      stop();
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    activeRef.current = messageId;
    const sentences = splitSpeechSentences(plainTextForSpeech(markdown));
    if (sentences.length === 0) {
      controllerRef.current = null;
      activeRef.current = null;
      return;
    }
    setProgress({ messageId, index: 0, total: sentences.length, speaking: false });
    try {
      const voice = await resolveSpeechVoice(api, preference);
      if (!voice) throw new ApiFailure("invalid_input", "no usable voice is configured", null);
      await playSpeechSentences(
        sentences,
        (text, signal) => synthesizeClip(api, voice, text, signal),
        controller.signal,
        (index) => {
          if (!controller.signal.aborted) setProgress({ messageId, index, total: sentences.length, speaking: true });
        },
      );
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        activeRef.current = null;
        setProgress(null);
      }
    }
  }, [api, stop]);

  return { speak, stop, progress };
}
