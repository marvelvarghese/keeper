// KV-1: the Nova-3 transcriber — what it sends, how it reads the answer, and
// what it does with an answer that is not a transcript. And the stage probe's
// gate.

import type { PublicMeeting } from "@saas/contracts/meetings";
import { createNovaTranscriber, NOVA_MODEL, parseNovaOutput } from "@meetings-worker/stt/nova";
import { resolveTranscriber, type AiBinding } from "@meetings-worker/stt/transcriber";
import type { Env } from "@meetings-worker/env";
import { createWorld, ORG_A_PUBLIC, OUTSIDER } from "./harness.js";

interface W {
  word: string;
  start: number;
  end: number;
  punctuated_word?: string;
  speaker?: number;
}

function answer(words: W[], extra: Record<string, unknown> = {}) {
  return {
    metadata: { duration: 12 },
    results: { channels: [{ alternatives: [{ transcript: words.map((w) => w.word).join(" "), confidence: 0.9, words }], ...extra }] },
  };
}

function binding(output: unknown): AiBinding & { calls: Array<{ model: string; inputs: Record<string, unknown> }> } {
  const calls: Array<{ model: string; inputs: Record<string, unknown> }> = [];
  return {
    calls,
    run(model, inputs) {
      calls.push({ model, inputs });
      return output instanceof Error ? Promise.reject(output) : Promise.resolve(output);
    },
  };
}

const AUDIO = new TextEncoder().encode("opus").buffer as ArrayBuffer;

describe("what Nova is sent", () => {
  it("the audio as a stream with its type, the language, the key terms and diarize", async () => {
    const ai = binding(answer([]));
    await createNovaTranscriber(ai).transcribe(AUDIO, {
      contentType: "audio/webm",
      language: "es",
      keyterms: ["Orunbase", "Priya"],
      diarize: true,
    });
    const { model, inputs } = ai.calls[0]!;
    expect(model).toBe(NOVA_MODEL);
    expect(inputs).toMatchObject({ language: "es", keyterm: ["Orunbase", "Priya"], diarize: true });
    expect(inputs).not.toHaveProperty("detect_language");
    const audio = inputs.audio as { body: ReadableStream; contentType: string };
    expect(audio.contentType).toBe("audio/webm");
    expect(await new Response(audio.body).text()).toBe("opus");
  });

  it("asks it to detect the language when none is set, and sends nothing not asked for", async () => {
    const ai = binding(answer([]));
    await createNovaTranscriber(ai).transcribe(AUDIO, { contentType: "audio/webm", keyterms: [] });
    expect(ai.calls[0]!.inputs).toMatchObject({ detect_language: true });
    for (const key of ["language", "keyterm", "diarize"]) expect(ai.calls[0]!.inputs).not.toHaveProperty(key);
  });
});

describe("how Nova's answer is read", () => {
  it("speaker numbers become segment keys, and a change of speaker a new segment", () => {
    const { segments, language } = parseNovaOutput(
      answer(
        [
          { word: "hello", punctuated_word: "Hello", start: 0.1, end: 0.4, speaker: 0 },
          { word: "there", punctuated_word: "there.", start: 0.45, end: 0.8, speaker: 0 },
          { word: "hi", punctuated_word: "Hi!", start: 0.9, end: 1.2, speaker: 1 },
        ],
        { detected_language: "en" },
      ),
    );
    expect(segments).toEqual([
      { startMs: 100, endMs: 800, text: "Hello there.", speaker: "s1" },
      { startMs: 900, endMs: 1200, text: "Hi!", speaker: "s2" },
    ]);
    expect(language).toBe("en");
  });

  it("without diarize there is no speaker; a pause or a long sentence's end splits", () => {
    const { segments } = parseNovaOutput(
      answer([
        { word: "one", start: 0, end: 0.5 },
        { word: "two.", start: 2, end: 6 },
        { word: "three.", start: 6.1, end: 8.5 },
        { word: "four", start: 8.6, end: 9 },
      ]),
    );
    expect(segments).toEqual([
      { startMs: 0, endMs: 500, text: "one" },
      { startMs: 2000, endMs: 8500, text: "two. three." },
      { startMs: 8600, endMs: 9000, text: "four" },
    ]);
  });

  it("a run-on without pauses or sentences is cut at 30 seconds", () => {
    const words = Array.from({ length: 80 }, (_, i) => ({ word: "la", start: i / 2, end: i / 2 + 0.5 }));
    const { segments } = parseNovaOutput(answer(words));
    expect(segments.map((s) => [s.startMs, s.endMs])).toEqual([[0, 30000], [30000, 40000]]);
  });

  it("a text without word times is one segment over the audio; silence is none", () => {
    const text = { metadata: { duration: 3.5 }, results: { channels: [{ alternatives: [{ transcript: " Bonjour. " }] }] } };
    expect(parseNovaOutput(text).segments).toEqual([{ startMs: 0, endMs: 3500, text: "Bonjour." }]);
    expect(parseNovaOutput(answer([])).segments).toEqual([]);
  });

  it("drops words it cannot place", () => {
    const words = [{ word: "x" }, null, { word: " ", start: 1, end: 2 }, { word: "ok", start: 1, end: 0.5, speaker: -1 }];
    expect(parseNovaOutput({ results: { channels: [{ alternatives: [{ transcript: "ok", words }] }] } }).segments).toEqual([{ startMs: 1000, endMs: 1000, text: "ok" }]);
  });

  it.each([null, "error", {}, { results: {} }, { results: { channels: [] } }, { results: { channels: [{}] } }, { results: { channels: [{ alternatives: [] }] } }, { results: { channels: [{ alternatives: [{}] }] } }, { results: { channels: [{ alternatives: [{ transcript: "", words: [{}] }] }] } }])("throws on %j rather than call it silence", (output) => {
    expect(() => parseNovaOutput(output)).toThrow("no transcript");
  });

  it("lets a provider error through, so the chunk stays pending", async () => {
    const nova = createNovaTranscriber(binding(new Error("400 bad audio")));
    await expect(nova.transcribe(AUDIO, { contentType: "audio/webm" })).rejects.toThrow("400");
  });
});

describe("which provider runs", () => {
  it("nova-3 only when named; whisper otherwise", async () => {
    const ai = binding(answer([]));
    await resolveTranscriber({ ENVIRONMENT: "prod", AI: ai, MEETINGS_STT_PROVIDER: "nova-3" } as Env)!.transcribe(AUDIO, { contentType: "audio/webm" });
    await resolveTranscriber({ ENVIRONMENT: "prod", AI: ai } as Env)!.transcribe(AUDIO, { contentType: "audio/webm" });
    expect(ai.calls.map((c) => c.model)).toEqual([NOVA_MODEL, "@cf/openai/whisper-large-v3-turbo"]);
    expect(resolveTranscriber({ ENVIRONMENT: "prod", MEETINGS_STT_PROVIDER: "nova-3" } as Env)).toBeNull();
  });
});

describe("the stage probe", () => {
  async function probe(env: Partial<Env>, outsider = false) {
    const world = createWorld();
    try {
      const created = await world.call("POST", "/meetings", { body: { title: "Probe" } });
      const meeting = created.body.data.meeting as PublicMeeting;
      const ai = binding(answer([]));
      Object.assign(world.env, { AI: ai }, env);
      const query = encodeURIComponent(JSON.stringify({ options: { diarize: true, redact: "x" } }));
      const res = await world.call("PUT", `/meetings/${meeting.id}/audio/0?probe=${query}`, {
        bytes: "opus",
        headers: { "content-type": "audio/webm", "content-length": "4", "x-audio-duration-ms": "1000" },
        ...(outsider ? { actor: OUTSIDER } : {}),
      });
      return { res, ai, chunks: world.database.count("kg_audio_chunks"), objects: world.audio.objects.size };
    } finally {
      world.close();
    }
  }

  it("answers what the model said and stores nothing", async () => {
    const { res, ai, chunks, objects } = await probe({ ENVIRONMENT: "stage", MEETINGS_STT_PROBE: ORG_A_PUBLIC });
    expect(res.status).toBe(200);
    expect(res.body.data.output).toEqual(answer([]));
    expect(ai.calls[0]!.inputs).toMatchObject({ diarize: true });
    expect(ai.calls[0]!.inputs).not.toHaveProperty("redact");
    expect(chunks).toBe(0);
    expect(objects).toBe(0);
  });

  it("is an ordinary upload for a workspace it does not name, or with none named", async () => {
    for (const named of [undefined, "", "on", "org_other"]) {
      const { res, chunks } = await probe({ ENVIRONMENT: "stage", ...(named === undefined ? {} : { MEETINGS_STT_PROBE: named }) });
      expect(res.status).toBe(201);
      expect(chunks).toBe(1);
    }
  });

  it("is an ordinary upload anywhere but stage, and 404 to who cannot write the meeting", async () => {
    const prod = await probe({ ENVIRONMENT: "prod", MEETINGS_STT_PROBE: ORG_A_PUBLIC });
    expect(prod.res.status).toBe(201);
    expect(prod.chunks).toBe(1);
    const outsider = await probe({ ENVIRONMENT: "stage", MEETINGS_STT_PROBE: ORG_A_PUBLIC }, true);
    expect(outsider.res.status).toBe(404);
    expect(outsider.ai.calls).toHaveLength(0);
  });
});
