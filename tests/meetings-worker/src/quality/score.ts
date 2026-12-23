// How an answer is scored: by rule, so that two runs can be compared.

import type { ChatPart, PublicChatMessage } from "@saas/contracts/chat";
import type { QualityQuestion } from "./questions.js";

/** Said when nothing was found. */
const NOT_FOUND = /\b(did ?n[o']t|could ?n[o']t|can ?n[o']t|cannot|do ?n[o']t|does ?n[o']t|has ?n[o']t|have ?n[o']t|not|no|nothing|none)\b[^.]{0,80}\b(find|found|see|mention|mentioned|say|says|know|record|recorded|written|information|anything|answer|open|access|listed|state|stated)/i;

export interface Score {
  id: string;
  kind: QualityQuestion["kind"];
  /** Null where there is none to cite. */
  source: boolean | null;
  /** Null where there is no answer. */
  answer: boolean | null;
  /** Said that it found nothing; null where there is an answer. */
  refusal: boolean | null;
  /** It said something it never may. */
  wrong: boolean;
}

export function score(question: QualityQuestion, message: Pick<PublicChatMessage, "parts" | "status">, ids: Readonly<Record<string, string>>): Score {
  const text = message.parts.flatMap((p: ChatPart) => (p.type === "text" ? [p.text] : [])).join("\n").replaceAll("’", "'").replace(/[*_`]/g, "");
  const cited = new Set(message.parts.flatMap((p) => (p.type === "source" ? [p.pageId] : [])));
  const wrong = (question.never ?? []).some((re) => re.test(text));
  const done = message.status === "done";
  const answerable = question.sources.length > 0;
  const has = (name: string) => cited.has(ids[name]!);
  return {
    id: question.id,
    kind: question.kind,
    source: answerable ? done && (question.all ? question.sources.every(has) : question.sources.some(has)) : null,
    answer: answerable ? done && !wrong && question.must.every((re) => re.test(text)) : null,
    refusal: answerable ? null : done && !wrong && NOT_FOUND.test(text),
    wrong,
  };
}

const share = (scores: readonly Score[], of: "source" | "answer" | "refusal"): string => {
  const counted = scores.filter((s) => s[of] !== null);
  return counted.length === 0 ? "–" : `${counted.filter((s) => s[of]).length}/${counted.length}`;
};

/** The scores as the table the status file holds. */
export function table(scores: readonly Score[]): string {
  const kinds = [...new Set(scores.map((s) => s.kind))];
  const row = (name: string, of: readonly Score[]) => `| ${name} | ${of.length} | ${share(of, "source")} | ${share(of, "answer")} | ${share(of, "refusal")} | ${of.filter((s) => s.wrong).length} |`;
  return ["| Kind | Questions | Right source | Right answer | Right refusal | Said what it never may |", "|---|---|---|---|---|---|", ...kinds.map((kind) => row(kind, scores.filter((s) => s.kind === kind))), row("**All**", scores)].join("\n");
}
