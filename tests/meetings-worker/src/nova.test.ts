// KV-1: the Nova-3 transcriber — what it sends, how it reads the answer, and
// what it does with an answer that is not a transcript.

import { createNovaTranscriber, NOVA_MODEL, parseNovaOutput, snapTurns } from "@meetings-worker/stt/nova";
import { resolveTranscriber, type AiBinding } from "@meetings-worker/stt/transcriber";
import type { Env } from "@meetings-worker/env";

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
      language: "es-MX",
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
    expect(segments.map(({ words: _words, ...rest }) => rest)).toEqual([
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
    expect(segments.map(({ words: _words, ...rest }) => rest)).toEqual([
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
    expect(parseNovaOutput({ results: { channels: [{ alternatives: [{ transcript: "ok", words }] }] } }).segments).toMatchObject([{ startMs: 1000, endMs: 1000, text: "ok" }]);
  });

  it.each([null, "error", {}, { results: {} }, { results: { channels: [] } }, { results: { channels: [{}] } }, { results: { channels: [{ alternatives: [] }] } }, { results: { channels: [{ alternatives: [{}] }] } }, { results: { channels: [{ alternatives: [{ transcript: "", words: [{}] }] }] } }])("throws on %j rather than call it silence", (output) => {
    expect(() => parseNovaOutput(output)).toThrow("no transcript");
  });

  it("lets a provider error through, so the chunk stays pending", async () => {
    const nova = createNovaTranscriber(binding(new Error("400 bad audio")));
    await expect(nova.transcribe(AUDIO, { contentType: "audio/webm" })).rejects.toThrow("400");
  });
});

describe("a language Nova does not have", () => {
  it("goes to Whisper; any other refusal does not", async () => {
    const calls: string[] = [];
    const ai = (message: string): AiBinding => ({
      run(model) {
        calls.push(model);
        if (model === NOVA_MODEL) return Promise.reject(new Error(message));
        return Promise.resolve({ text: "salve", transcription_info: { duration: 1 } });
      },
    });
    const result = await createNovaTranscriber(ai("8007: Bad Request: No such model/language/tier combination found.")).transcribe(AUDIO, {
      contentType: "audio/webm",
      language: "la",
    });
    expect(result.segments).toEqual([{ startMs: 0, endMs: 1000, text: "salve" }]);
    await expect(createNovaTranscriber(ai("3040: Capacity temporarily exceeded")).transcribe(AUDIO, { contentType: "audio/webm" })).rejects.toThrow("3040");
    expect(calls).toEqual([NOVA_MODEL, "@cf/openai/whisper-large-v3-turbo", NOVA_MODEL]);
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

describe("snapTurns (KV-8)", () => {
  /** `0:Shall 0:we 1:start?` a word every 0.3 s; back as the text of each turn. */
  const turns = (line: string) => {
    const words = line.split(" ").map((part, i) => ({ start: i * 0.3, speaker: Number(part.split(":")[0]), text: part.slice(part.indexOf(":") + 1) }));
    const out: string[] = [];
    let last: number | undefined;
    for (const { speaker, text } of snapTurns(words)) {
      if (speaker === last) out[out.length - 1] += ` ${text}`;
      else out.push(`${speaker}: ${text}`);
      last = speaker!;
    }
    return out;
  };

  it("gives the end of a sentence back to who began it", () => {
    expect(turns("0:the 0:page 0:for 1:Orin 1:Base? 1:Yeah. 1:I 1:finished 2:it. 2:Fine, 2:good.")).toEqual(["0: the page for Orin Base?", "1: Yeah. I finished it.", "2: Fine, good."]);
  });

  it("and its beginning to who goes on with it", () => {
    expect(turns("0:All 0:done. 0:I 1:still 1:have 1:a 1:question.")).toEqual(["0: All done.", "1: I still have a question."]);
  });

  it("leaves a change at a sentence's end, an interruption, and a turn of one sentence", () => {
    expect(turns("0:Ready? 1:Yes. 0:Then 0:go.")).toEqual(["0: Ready?", "1: Yes.", "0: Then go."]);
    expect(turns("0:so 0:what 0:we 0:need 0:is 0:more 1:no 1:wait 1:that 1:is 1:not 1:what 1:they 1:said")).toHaveLength(2);
    expect(turns("0:and 0:then 1:Yes. 0:we 0:go")).toEqual(["0: and then", "1: Yes.", "0: we go"]);
  });
});
