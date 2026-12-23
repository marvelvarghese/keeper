"use client";

import * as React from "react";
import { ArrowDown, ArrowRight, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import {
  FLOW_SHAPES,
  MAX_FLOW_LABEL,
  MAX_FLOW_LINKS,
  MAX_FLOW_STEPS,
  addLink,
  addStepAfter,
  flowchartFits,
  flowchartToMermaid,
  removeStep,
  type FlowchartModel,
  type FlowShape,
} from "@/lib/flowchart";
import { DIAGRAM_WAIT_MS, describeDiagramError, whenSlow } from "@/lib/mermaid";
import { renderSvg } from "./diagram-frame";
import { isDarkMode, setDiagramSvg } from "./mermaid-preview";

/**
 * Build a flowchart without writing Mermaid: steps with a shape and a label,
 * connections with an optional label, a direction, and a live preview. Saving
 * hands back the model; the editor writes it as a mermaid code block.
 */

export interface FlowchartBuilderProps {
  open: boolean;
  /** "insert" for a new flowchart, "save" when editing one on the page. */
  mode: "insert" | "save";
  initial: FlowchartModel;
  onCancel: () => void;
  onSave: (model: FlowchartModel) => void;
}

const fieldClass =
  "h-8 rounded-[4px] border border-border bg-background px-2 text-sm text-foreground placeholder:text-faint focus:border-primary focus:outline-none";

export function FlowchartBuilder({ open, mode, initial, onCancel, onSave }: FlowchartBuilderProps) {
  const [model, setModel] = React.useState<FlowchartModel>(initial);
  const [focusStep, setFocusStep] = React.useState<string | null>(null);
  const inputs = React.useRef(new Map<string, HTMLInputElement>());

  React.useEffect(() => {
    if (open) setModel(initial);
  }, [open, initial]);

  React.useEffect(() => {
    if (!focusStep) return;
    inputs.current.get(focusStep)?.focus();
    setFocusStep(null);
  }, [focusStep, model]);

  const update = (fn: (m: FlowchartModel) => FlowchartModel) => setModel((m) => fn(m));

  const setStep = (id: string, patch: { label?: string; shape?: FlowShape }) =>
    update((m) => ({ ...m, steps: m.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));

  const setLink = (id: string, patch: { from?: string; to?: string; label?: string }) =>
    update((m) => ({ ...m, links: m.links.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));

  const addAfter = (id?: string) => {
    const next = addStepAfter(model, id);
    const added = next.steps.find((s) => !model.steps.some((old) => old.id === s.id));
    setModel(next);
    if (added) setFocusStep(added.id);
  };

  const stepName = (id: string) => {
    const i = model.steps.findIndex((s) => s.id === id);
    const step = model.steps[i];
    return step ? `${i + 1}. ${step.label.trim() || "Untitled"}` : "—";
  };

  const fits = flowchartFits(model);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onCancel())}>
      <DialogContent className="max-h-[calc(100vh-48px)] w-[min(960px,calc(100vw-24px))] max-w-none grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
        <div className="space-y-1 pr-8">
          <DialogTitle>{mode === "save" ? "Edit flowchart" : "New flowchart"}</DialogTitle>
          <DialogDescription>
            Add steps and connect them. The preview updates as you type.
          </DialogDescription>
        </div>

        <div className="grid min-h-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-h-0 space-y-5 overflow-y-auto pr-1">
            <section className="space-y-2">
              <div className="text-xs font-medium uppercase tracking-wide text-faint">Direction</div>
              <div className="inline-flex rounded-[6px] border border-border p-0.5" role="radiogroup" aria-label="Direction">
                {(
                  [
                    { value: "TD", label: "Top to bottom", icon: ArrowDown },
                    { value: "LR", label: "Left to right", icon: ArrowRight },
                  ] as const
                ).map(({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={model.direction === value}
                    onClick={() => update((m) => ({ ...m, direction: value }))}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2.5 text-xs font-medium transition-colors",
                      model.direction === value
                        ? "bg-selected text-foreground"
                        : "text-muted-foreground hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-2">
              <div className="text-xs font-medium uppercase tracking-wide text-faint">Steps</div>
              <ol className="space-y-1.5">
                {model.steps.map((step, i) => (
                  <li key={step.id} className="flex items-center gap-1.5">
                    <span className="w-5 shrink-0 text-right text-xs tabular-nums text-faint">{i + 1}</span>
                    <select
                      aria-label={`Shape of step ${i + 1}`}
                      value={step.shape}
                      onChange={(e) => setStep(step.id, { shape: e.target.value as FlowShape })}
                      className={cn(fieldClass, "w-[124px] shrink-0 pr-1")}
                    >
                      {FLOW_SHAPES.map((shape) => (
                        <option key={shape.value} value={shape.value}>
                          {shape.label}
                        </option>
                      ))}
                    </select>
                    <input
                      ref={(el) => {
                        if (el) inputs.current.set(step.id, el);
                        else inputs.current.delete(step.id);
                      }}
                      aria-label={`Label of step ${i + 1}`}
                      value={step.label}
                      maxLength={MAX_FLOW_LABEL}
                      placeholder="What happens here?"
                      onChange={(e) => setStep(step.id, { label: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          addAfter(step.id);
                        }
                      }}
                      className={cn(fieldClass, "min-w-0 flex-1")}
                    />
                    <button
                      type="button"
                      aria-label={`Add a step after step ${i + 1}`}
                      title="Add a step after this one"
                      disabled={model.steps.length >= MAX_FLOW_STEPS}
                      onClick={() => addAfter(step.id)}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
                    >
                      <Plus className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove step ${i + 1}`}
                      title="Remove this step"
                      onClick={() => update((m) => removeStep(m, step.id))}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-hover hover:text-foreground"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                onClick={() => addAfter()}
                disabled={model.steps.length >= MAX_FLOW_STEPS}
                className="inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                Add step
              </button>
              <p className="text-xs text-faint">Press Enter in a label to add the next step.</p>
            </section>

            <section className="space-y-2">
              <div className="text-xs font-medium uppercase tracking-wide text-faint">Connections</div>
              {model.links.length === 0 ? (
                <p className="text-xs text-faint">No connections yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {model.links.map((link, i) => (
                    <li key={link.id} className="flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label={`Connection ${i + 1} from`}
                        value={link.from}
                        onChange={(e) => setLink(link.id, { from: e.target.value })}
                        className={cn(fieldClass, "w-[132px] min-w-0 flex-1")}
                      >
                        {model.steps.map((s) => (
                          <option key={s.id} value={s.id}>
                            {stepName(s.id)}
                          </option>
                        ))}
                      </select>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                      <select
                        aria-label={`Connection ${i + 1} to`}
                        value={link.to}
                        onChange={(e) => setLink(link.id, { to: e.target.value })}
                        className={cn(fieldClass, "w-[132px] min-w-0 flex-1")}
                      >
                        {model.steps.map((s) => (
                          <option key={s.id} value={s.id}>
                            {stepName(s.id)}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={`Connection ${i + 1} label`}
                        value={link.label}
                        maxLength={MAX_FLOW_LABEL}
                        placeholder="Label (optional)"
                        onChange={(e) => setLink(link.id, { label: e.target.value })}
                        className={cn(fieldClass, "w-[120px] min-w-0 flex-1")}
                      />
                      <button
                        type="button"
                        aria-label={`Remove connection ${i + 1}`}
                        title="Remove this connection"
                        onClick={() => update((m) => ({ ...m, links: m.links.filter((l) => l.id !== link.id) }))}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-hover hover:text-foreground"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={() => update(addLink)}
                disabled={model.steps.length < 2 || model.links.length >= MAX_FLOW_LINKS}
                className="inline-flex h-7 items-center gap-1.5 rounded-[4px] px-2 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
                Add connection
              </button>
            </section>
          </div>

          <FlowchartPreview model={model} />
        </div>

        <DialogFooter className="items-center">
          {fits ? null : (
            <p className="mr-auto text-xs text-faint">
              This flowchart is too large to draw. Remove some steps or shorten labels.
            </p>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-[6px] px-3 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={model.steps.length === 0 || !fits}
            onClick={() => onSave(model)}
            className="h-8 rounded-[6px] bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {mode === "save" ? "Save flowchart" : "Insert flowchart"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FlowchartPreview({ model }: { model: FlowchartModel }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  const source = React.useMemo(() => flowchartToMermaid(model), [model]);
  const empty = model.steps.length === 0;
  const tooLarge = !flowchartFits(model);

  React.useEffect(() => {
    if (empty || tooLarge) return;
    let alive = true;
    const timer = setTimeout(() => {
      const drawing = renderSvg(source, isDarkMode());
      whenSlow(DIAGRAM_WAIT_MS, drawing, () => alive && setError("Still loading the preview."));
      drawing.then(
        (svg) => {
          if (!alive || !ref.current) return;
          setError(null);
          setDiagramSvg(ref.current, svg);
        },
        (err: unknown) => alive && setError(describeDiagramError(err).replace(" Its text is above.", "")),
      );
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [source, empty, tooLarge]);

  return (
    <div
      className="flex min-h-[220px] flex-col overflow-hidden rounded-[6px] border border-border bg-background"
      aria-label="Flowchart preview"
      role="img"
    >
      <div className="border-b border-border px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-faint">
        Preview
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto p-4">
        {empty ? (
          <p className="text-sm text-faint">Add a step to see the flowchart.</p>
        ) : null}
        {error ? <p className="mb-2 text-xs text-faint">{error}</p> : null}
        <div
          ref={ref}
          className={cn("keeper-flowchart-preview flex justify-center [&_svg]:h-auto [&_svg]:max-w-full", empty && "hidden")}
        />
      </div>
    </div>
  );
}
