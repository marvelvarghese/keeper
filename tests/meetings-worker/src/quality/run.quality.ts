// `pnpm quality`: the questions, asked of a real model over the made-up
// workspace, and the scores. Not part of the test suite: it needs
// MEETINGS_LLM_API_KEY in its environment, costs what the answers cost, and is
// not the same twice. QUALITY_DEPTH=deep asks Deep; QUALITY_ONLY=id,id asks some.

import { mkdirSync, writeFileSync } from "node:fs";
import type { ChatDepth } from "@saas/contracts/chat";
import { runtime } from "../conversation-fakes.js";
import { ask } from "./ask.js";
import { QUESTIONS } from "./questions.js";
import { score, table, type Score } from "./score.js";
import { buildWorkspace } from "./workspace.js";

const key = process.env.MEETINGS_LLM_API_KEY;
const depth: ChatDepth = process.env.QUALITY_DEPTH === "deep" ? "deep" : "fast";
const only = process.env.QUALITY_ONLY?.split(",");

it("measures the answers", async () => {
  if (!key) {
    process.stderr.write("\nMEETINGS_LLM_API_KEY is not set: nothing was asked, and there are no scores.\n");
    throw new Error("MEETINGS_LLM_API_KEY is not set");
  }
  const workspace = await buildWorkspace();
  Object.assign(workspace.world.env, { MEETINGS_LLM_API_KEY: key, LIVE_RUNTIME: runtime, ...Object.fromEntries(["MEETINGS_LLM_MODEL", "MEETINGS_CHAT_FAST_MODEL", "MEETINGS_CHAT_DEEP_MODEL"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))) });
  const scores: Score[] = [];
  const answers: unknown[] = [];
  let tokens = 0;
  for (const question of QUESTIONS.filter((q) => !only || only.includes(q.id))) {
    const message = await ask(workspace, question.ask, depth);
    const result = score(question, message, workspace.ids);
    scores.push(result);
    tokens += message.tokens;
    answers.push({ ...result, ask: question.ask, status: message.status, error: message.error, tokens: message.tokens, parts: message.parts });
    process.stdout.write(`${result.answer ?? result.refusal ? "ok   " : "WRONG"} ${question.id}\n`);
  }
  mkdirSync("quality-results", { recursive: true });
  const file = `quality-results/${new Date().toISOString().replace(/[:.]/g, "-")}-${depth}.json`;
  writeFileSync(file, JSON.stringify(answers, null, 2));
  process.stdout.write(`\n${table(scores)}\n\n${depth}, ${tokens} tokens. Every answer: ${file}\n`);
  workspace.world.close();
}, 3 * 60 * 60_000);
