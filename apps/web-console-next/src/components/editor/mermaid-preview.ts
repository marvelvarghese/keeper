import {
  DIAGRAM_PICTURE_MESSAGE,
  describeDiagramError,
  diagramSource,
  hasOutsidePicture,
  isLocalAddress,
  isMermaidLanguage,
  isUnsafeDiagramCss,
  sanitizeDiagramCss,
  mermaidConfig,
  nextDiagramId,
} from "@/lib/mermaid";
import { flowchartFromBlockText } from "@/lib/flowchart";

/**
 * Draws a Mermaid diagram under every code block whose language is `mermaid`.
 *
 * It wraps the code block spec's `render` rather than adding a block type: the
 * block stays a plain `codeBlock` (see `lib/mermaid.ts`). BlockNote rebuilds a
 * block's view when its props change (the language select), so the preview is
 * attached or dropped there; edits to the code only change the text, so a
 * MutationObserver on the code element redraws, debounced.
 *
 * Mermaid (about a megabyte) is imported on first use, so a page without a
 * diagram never downloads it.
 */

type MermaidApi = typeof import("mermaid").default;

let mermaidPromise: Promise<MermaidApi> | null = null;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => mod.default);
    mermaidPromise.catch(() => {
      mermaidPromise = null;
    });
  }
  return mermaidPromise;
}

export function isDarkMode(): boolean {
  return document.documentElement.classList.contains("dark");
}

/** Mermaid's config is global: render one diagram at a time. */
let queue: Promise<unknown> = Promise.resolve();

export function renderSvg(source: string, dark: boolean): Promise<string> {
  const job = queue.then(async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize(mermaidConfig(dark));
    // parse first: a failed render can leave a stray element in <body>.
    await mermaid.parse(source);
    // A picture is fetched as it is drawn, so ask before drawing.
    if (hasOutsidePicture((await mermaid.mermaidAPI.getDiagramFromText(source)).db)) throw new Error(DIAGRAM_PICTURE_MESSAGE);
    const { svg } = await mermaid.render(nextDiagramId(), source);
    return svg;
  });
  queue = job.catch(() => undefined);
  return job;
}

/** Elements that show something from an address. */
const LOADS = "img, image, feImage, use, picture, source, video, audio, iframe, object, embed, link";
const ADDRESSES = ["href", "xlink:href", "src", "srcset", "data", "poster"];

/**
 * Puts a rendered SVG into `el`. Mermaid's strict mode sanitizes the SVG it
 * returns (DOMPurify), and `mermaidConfig` says what a label may hold; as a
 * second line, whatever could load something from elsewhere is taken out here,
 * in a template, where nothing loads.
 */
export function setDiagramSvg(el: HTMLElement, svg: string): void {
  const template = document.createElement("template");
  template.innerHTML = svg;
  template.content.querySelectorAll(LOADS).forEach((node) => {
    if (ADDRESSES.some((name) => !isLocalAddress(node.getAttribute(name) ?? ""))) node.remove();
  });
  template.content.querySelectorAll("*").forEach((node) => {
    if (node.localName === "style") {
      const css = node.textContent ?? "";
      if (isUnsafeDiagramCss(css)) node.textContent = sanitizeDiagramCss(css);
    }
    for (const attribute of [...node.attributes]) {
      if (isUnsafeDiagramCss(attribute.value)) node.setAttribute(attribute.name, sanitizeDiagramCss(attribute.value));
    }
  });
  el.replaceChildren(template.content);
}

/** Fired on window when "Edit flowchart" is clicked under a block. */
export const EDIT_FLOWCHART_EVENT = "keeper:edit-flowchart";
export interface EditFlowchartDetail {
  blockId: string;
}

const REDRAW_DELAY_MS = 300;

interface RenderedView {
  dom: HTMLElement | DocumentFragment;
  contentDOM?: HTMLElement;
  ignoreMutation?: (mutation: unknown) => boolean;
  destroy?: () => void;
}

function attachPreview(view: RenderedView, blockId: string | undefined): RenderedView {
  const code = view.contentDOM;
  if (!code) return view;

  const preview = document.createElement("div");
  preview.className = "keeper-mermaid";
  preview.contentEditable = "false";
  preview.setAttribute("role", "img");
  preview.setAttribute("aria-label", "Diagram");

  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastKey = "";
  let destroyed = false;

  // A builder-made flowchart reopens in the builder, whether or not it draws.
  const addEditButton = () => {
    if (!blockId || !flowchartFromBlockText(code.textContent)) return;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "keeper-mermaid-edit";
    edit.textContent = "Edit flowchart";
    edit.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      // Bubbles to the editor that owns this block, and only that editor.
      preview.dispatchEvent(
        new CustomEvent<EditFlowchartDetail>(EDIT_FLOWCHART_EVENT, { bubbles: true, detail: { blockId } }),
      );
    });
    preview.appendChild(edit);
  };

  const showMessage = (text: string) => {
    preview.dataset.state = "message";
    preview.replaceChildren();
    const line = document.createElement("div");
    line.className = "keeper-mermaid-message";
    line.textContent = text;
    preview.appendChild(line);
    addEditButton();
  };

  const draw = () => {
    timer = null;
    if (destroyed) return;
    const dark = isDarkMode();
    const source = diagramSource(code.textContent);
    const key = `${dark ? "d" : "l"}:${source.kind === "ok" ? source.text : `${source.kind}:${code.textContent}`}`;
    if (key === lastKey) return;
    lastKey = key;
    const mine = ++seq;
    if (source.kind === "empty") {
      showMessage("Write Mermaid above to draw a diagram.");
      return;
    }
    if (source.kind === "too-large") {
      showMessage("This diagram is too large to draw.");
      return;
    }
    preview.dataset.state = "drawing";
    renderSvg(source.text, dark).then(
      (svg) => {
        if (destroyed || mine !== seq) return;
        preview.dataset.state = "ok";
        setDiagramSvg(preview, svg);
        addEditButton();
      },
      (err: unknown) => {
        if (destroyed || mine !== seq) return;
        preview.dataset.state = "error";
        showMessage(describeDiagramError(err));
      },
    );
  };

  const schedule = (delay: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(draw, delay);
  };

  const codeObserver = new MutationObserver(() => schedule(REDRAW_DELAY_MS));
  codeObserver.observe(code, { characterData: true, childList: true, subtree: true });

  // Redraw in the other theme when the app switches light/dark.
  const themeObserver = new MutationObserver(() => schedule(0));
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  // ProseMirror fills the code element after render returns.
  schedule(0);

  view.dom.appendChild(preview);

  const previousIgnore = view.ignoreMutation;
  return {
    ...view,
    // The preview is ours, not document content.
    ignoreMutation: (mutation: unknown) => {
      const target = (mutation as { target?: Node } | null)?.target;
      if (target && preview.contains(target)) return true;
      return previousIgnore ? previousIgnore(mutation) : false;
    },
    destroy: () => {
      destroyed = true;
      if (timer !== null) clearTimeout(timer);
      codeObserver.disconnect();
      themeObserver.disconnect();
      view.destroy?.();
    },
  };
}

/**
 * Returns the code block spec with a diagram preview for `mermaid` blocks.
 * Typed loosely: BlockNote's spec generics do not survive this repo's
 * `exactOptionalPropertyTypes`, and the spec's shape is unchanged.
 */
export function withMermaidPreview<S>(spec: S): S {
  const loose = spec as unknown as {
    implementation: { render: (this: unknown, ...args: unknown[]) => RenderedView };
  };
  const render = loose.implementation.render;
  return {
    ...loose,
    implementation: {
      ...loose.implementation,
      // BlockNote calls render with a `this` (the render context, e.g.
      // blockContentDOMAttributes) and may pass more than (block, editor):
      // forward both untouched.
      render: function (this: unknown, ...args: unknown[]) {
        const view = render.apply(this, args);
        // Only the live editor gets a preview: other renders (e.g. HTML
        // export, renderType "dom") never call destroy.
        const renderType = (this as { renderType?: unknown } | undefined)?.renderType;
        if (renderType !== "nodeView") return view;
        const block = args[0] as { id?: unknown; props?: { language?: unknown } } | undefined;
        const blockId = typeof block?.id === "string" ? block.id : undefined;
        return isMermaidLanguage(block?.props?.language) ? attachPreview(view, blockId) : view;
      },
    },
  } as unknown as S;
}
