// A run written in advance (KH-1): the platform probe, and how the tools are
// checked where no model key is set. It stands in for the model and nothing
// else: its calls go through the same loop, tools and access checks, as the
// member who sent it. Never on prod (src/handlers/chat.ts).

import { CHAT_MAX_STEPS, type ChatScript } from "@saas/contracts/chat";
import { ChatModelError, type ChatModel, type ChatModelBlock } from "./model.js";

const MAX_CALLS = 16;
const MAX_ANSWER = 8_000;
const MAX_DELAY_MS = 500;

export function parseScript(value: unknown): ChatScript | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.steps) || raw.steps.length > CHAT_MAX_STEPS) return null;
  if (typeof raw.answer !== "string" || raw.answer.length > MAX_ANSWER) return null;
  const steps: ChatScript["steps"] = [];
  for (const step of raw.steps as unknown[]) {
    const calls = (step as { calls?: unknown } | null)?.calls;
    if (!Array.isArray(calls) || calls.length === 0 || calls.length > MAX_CALLS) return null;
    const parsed: ChatScript["steps"][number]["calls"] = [];
    for (const call of calls as unknown[]) {
      const { tool, input } = (call ?? {}) as { tool?: unknown; input?: unknown };
      if (typeof tool !== "string" || !input || typeof input !== "object" || Array.isArray(input)) return null;
      parsed.push({ tool, input: input as Record<string, unknown> });
    }
    steps.push({ calls: parsed });
  }
  const delay = typeof raw.delayMs === "number" && raw.delayMs > 0 ? Math.min(raw.delayMs, MAX_DELAY_MS) : 0;
  return { steps, answer: raw.answer, ...(delay ? { delayMs: delay } : {}), ...(raw.uncapped === true ? { uncapped: true } : {}) };
}

export function createScriptedModel(script: ChatScript, step: number): ChatModel {
  return {
    async turn({ signal, onText }) {
      const usage = { model: "script", inputTokens: 0, outputTokens: 0 };
      const planned = script.steps[step];
      if (planned) {
        const content = planned.calls.map((call, i) => ({
          type: "tool_use",
          id: `call_${step}_${i}`,
          name: call.tool,
          input: call.input,
        }));
        return { content: content as unknown as ChatModelBlock[], wantsTools: true, usage };
      }
      for (const word of script.answer.match(/\S+\s*|\s+/g) ?? []) {
        if (signal.aborted) throw new ChatModelError("aborted", "Stopped", usage);
        onText(word);
        if (script.delayMs) await new Promise((resolve) => setTimeout(resolve, script.delayMs));
      }
      return { content: [{ type: "text", text: script.answer, citations: null }] as ChatModelBlock[], wantsTools: false, usage };
    },
  };
}
