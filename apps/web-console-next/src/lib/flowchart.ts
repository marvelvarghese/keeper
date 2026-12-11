/**
 * The visual flowchart builder's model, and the Mermaid it writes (no DOM).
 *
 * A builder-made flowchart is an ordinary mermaid code block. Its first line
 * is a Mermaid comment carrying the model as JSON, so the builder can reopen
 * it exactly as it was; anyone may still edit the Mermaid by hand, and a
 * block whose comment is missing or broken simply has no "Edit flowchart".
 */

import { MAX_DIAGRAM_SOURCE } from "./mermaid";

export type FlowShape = "process" | "decision" | "terminal" | "io";
export type FlowDirection = "TD" | "LR";

export interface FlowStep {
  id: string;
  label: string;
  shape: FlowShape;
}

export interface FlowLink {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface FlowchartModel {
  direction: FlowDirection;
  steps: FlowStep[];
  links: FlowLink[];
}

export const FLOW_SHAPES: readonly { value: FlowShape; label: string }[] = [
  { value: "process", label: "Step" },
  { value: "decision", label: "Decision" },
  { value: "terminal", label: "Start / end" },
  { value: "io", label: "Input / output" },
];

export const MAX_FLOW_STEPS = 60;
export const MAX_FLOW_LINKS = 120;
export const MAX_FLOW_LABEL = 120;

/** The comment that marks a builder-made flowchart and carries its model. */
export const FLOWCHART_MARKER = "%% keeper-flowchart ";

let idCounter = 0;
/** A short local id for a new step or link. */
export function newFlowId(prefix: "s" | "l"): string {
  idCounter += 1;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}`;
}

/** What the builder opens with: a start, one step, an end, joined up. */
export function starterFlowchart(): FlowchartModel {
  const start = { id: newFlowId("s"), label: "Start", shape: "terminal" as const };
  const step = { id: newFlowId("s"), label: "Do the thing", shape: "process" as const };
  const end = { id: newFlowId("s"), label: "Done", shape: "terminal" as const };
  return {
    direction: "TD",
    steps: [start, step, end],
    links: [
      { id: newFlowId("l"), from: start.id, to: step.id, label: "" },
      { id: newFlowId("l"), from: step.id, to: end.id, label: "" },
    ],
  };
}

/**
 * Adds a step after `afterId` (or at the end), spliced into the chain: the
 * step it follows now leads to it, and what that step led to now follows it.
 */
export function addStepAfter(model: FlowchartModel, afterId?: string): FlowchartModel {
  if (model.steps.length >= MAX_FLOW_STEPS) return model;
  const step: FlowStep = { id: newFlowId("s"), label: "", shape: "process" };
  const at = afterId ? model.steps.findIndex((s) => s.id === afterId) : -1;
  const from = at >= 0 ? model.steps[at] : model.steps[model.steps.length - 1];
  const steps =
    at >= 0
      ? [...model.steps.slice(0, at + 1), step, ...model.steps.slice(at + 1)]
      : [...model.steps, step];
  if (!from || model.links.length >= MAX_FLOW_LINKS) return { ...model, steps };
  const links = model.links.map((l) => (l.from === from.id ? { ...l, from: step.id } : l));
  links.push({ id: newFlowId("l"), from: from.id, to: step.id, label: "" });
  return { ...model, steps, links };
}

/** Removes a step and every connection that touches it. */
export function removeStep(model: FlowchartModel, stepId: string): FlowchartModel {
  return {
    ...model,
    steps: model.steps.filter((s) => s.id !== stepId),
    links: model.links.filter((l) => l.from !== stepId && l.to !== stepId),
  };
}

/** Adds a connection between the last two steps (none with fewer than two). */
export function addLink(model: FlowchartModel): FlowchartModel {
  if (model.links.length >= MAX_FLOW_LINKS || model.steps.length < 2) return model;
  const from = model.steps[Math.max(0, model.steps.length - 2)]!;
  const to = model.steps[model.steps.length - 1]!;
  return { ...model, links: [...model.links, { id: newFlowId("l"), from: from.id, to: to.id, label: "" }] };
}

/**
 * Label text made safe inside a quoted Mermaid label: one line, no quote,
 * no `%` (which could start a comment or a directive), and no characters
 * Mermaid treats as markup, written as Mermaid's own `#code;` entities.
 */
export function escapeFlowLabel(label: string): string {
  const oneLine = label.replace(/\s+/g, " ").trim().slice(0, MAX_FLOW_LABEL);
  return oneLine.replace(/[#"%<>{}|`\\[\]();]/g, (ch) => `#${ch.charCodeAt(0)};`);
}

function nodeShape(shape: FlowShape, text: string): string {
  switch (shape) {
    case "decision":
      return `{"${text}"}`;
    case "terminal":
      return `(["${text}"])`;
    case "io":
      return `[/"${text}"/]`;
    default:
      return `["${text}"]`;
  }
}

/** The Mermaid for a flowchart model, without the model comment. */
export function flowchartToMermaid(model: FlowchartModel): string {
  const ids = new Map<string, string>();
  model.steps.forEach((step, i) => ids.set(step.id, `n${i + 1}`));
  const lines = [`flowchart ${model.direction === "LR" ? "LR" : "TD"}`];
  for (const step of model.steps) {
    const text = escapeFlowLabel(step.label) || "Untitled";
    lines.push(`  ${ids.get(step.id)}${nodeShape(step.shape, text)}`);
  }
  for (const link of model.links) {
    const from = ids.get(link.from);
    const to = ids.get(link.to);
    if (!from || !to) continue;
    const label = escapeFlowLabel(link.label);
    lines.push(label ? `  ${from} -->|"${label}"| ${to}` : `  ${from} --> ${to}`);
  }
  return lines.join("\n");
}

/** The code block text for a builder-made flowchart: model comment + Mermaid. */
export function flowchartBlockText(model: FlowchartModel): string {
  const json = JSON.stringify(normalizeFlowchart(model))
    // Keep the comment a plain comment: no `%` to open a directive, no newline.
    .replace(/%/g, "\\u0025");
  return `${FLOWCHART_MARKER}${json}\n${flowchartToMermaid(model)}`;
}

const SHAPES = new Set<FlowShape>(["process", "decision", "terminal", "io"]);

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** A model clamped to the builder's limits, with unknown fields dropped. */
export function normalizeFlowchart(input: unknown): FlowchartModel {
  const obj = (input ?? {}) as Record<string, unknown>;
  const direction: FlowDirection = obj.direction === "LR" ? "LR" : "TD";
  const seen = new Set<string>();
  const steps: FlowStep[] = [];
  for (const raw of Array.isArray(obj.steps) ? obj.steps.slice(0, MAX_FLOW_STEPS) : []) {
    const s = (raw ?? {}) as Record<string, unknown>;
    const id = str(s.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const shape = SHAPES.has(s.shape as FlowShape) ? (s.shape as FlowShape) : "process";
    steps.push({ id, label: str(s.label, MAX_FLOW_LABEL), shape });
  }
  const links: FlowLink[] = [];
  const linkIds = new Set<string>();
  for (const raw of Array.isArray(obj.links) ? obj.links.slice(0, MAX_FLOW_LINKS) : []) {
    const l = (raw ?? {}) as Record<string, unknown>;
    const from = str(l.from, 64);
    const to = str(l.to, 64);
    if (!seen.has(from) || !seen.has(to)) continue;
    let id = str(l.id, 64);
    if (!id || linkIds.has(id)) id = newFlowId("l");
    linkIds.add(id);
    links.push({ id, from, to, label: str(l.label, MAX_FLOW_LABEL) });
  }
  return { direction, steps, links };
}

/**
 * The model of a builder-made flowchart block, or null for any other text.
 * The Mermaid under the marker must still be exactly what the model writes:
 * once someone edits it by hand, reopening the builder would throw their
 * edits away, so the block is no longer treated as builder-made.
 */
export function flowchartFromBlockText(text: string | null | undefined): FlowchartModel | null {
  const raw = (text ?? "").replace(/\r\n?/g, "\n");
  const newline = raw.indexOf("\n");
  const firstLine = newline < 0 ? raw : raw.slice(0, newline);
  if (!firstLine.startsWith(FLOWCHART_MARKER)) return null;
  let model: FlowchartModel;
  try {
    model = normalizeFlowchart(JSON.parse(firstLine.slice(FLOWCHART_MARKER.length)));
  } catch {
    return null;
  }
  if (model.steps.length === 0) return null;
  const body = newline < 0 ? "" : raw.slice(newline + 1);
  return body.trim() === flowchartToMermaid(model) ? model : null;
}

/** True when the builder can save this model as a diagram that still draws. */
export function flowchartFits(model: FlowchartModel): boolean {
  return flowchartToMermaid(model).length <= MAX_DIAGRAM_SOURCE;
}
