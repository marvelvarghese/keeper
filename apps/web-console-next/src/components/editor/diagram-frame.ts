import {
  DIAGRAM_LIMIT_MS,
  DIAGRAM_NOT_LOADED,
  DIAGRAM_PICTURE_MESSAGE,
  diagramFrameDocument,
  hasOutsidePicture,
  mermaidConfig,
  nextDiagramId,
  within,
} from "@/lib/mermaid";
import { MERMAID_SCRIPT } from "./mermaid-script";

/**
 * KR-17: where Mermaid draws. It lays a diagram out in a live document, so it
 * gets one of its own: a hidden frame of the same page, with the app's styles
 * and fonts for the same measures, whose policy lets the browser load nothing
 * but those (`diagramFrameDocument`). The SVG comes back as text.
 *
 * Mermaid (about a megabyte) is loaded with the frame, on the first diagram.
 */

type MermaidApi = typeof import("mermaid").default;
type FrameWindow = Window & { mermaid?: MermaidApi };

interface Frame {
  element: HTMLIFrameElement;
  window: FrameWindow;
  mermaid: MermaidApi;
}

let framePromise: Promise<Frame> | null = null;

/** A font that is slow is not waited for longer than this. */
const FONTS_MS = 2_000;

function hasRules(sheet: CSSStyleSheet | null): boolean {
  try {
    return (sheet?.cssRules.length ?? 0) > 0;
  } catch {
    // Another site's sheet, which the frame does not load.
    return false;
  }
}

function openFrame(): Promise<Frame> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.title = "";
  frame.style.cssText = "position:fixed;left:-20000px;top:0;border:0;visibility:hidden;pointer-events:none";
  frame.style.width = `${window.innerWidth}px`;
  frame.style.height = "800px";
  // The styles the page has: one it could not load is not waited for here either.
  const styles = Array.from(document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style'))
    .filter((node) => hasRules(node.sheet))
    .map((node) => (node instanceof HTMLLinkElement ? { href: node.href } : { css: node.textContent ?? "" }));
  frame.srcdoc = diagramFrameDocument({ origin: window.location.origin, script: new URL(MERMAID_SCRIPT, window.location.href).href, styles });
  return new Promise((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      frame.remove();
      reject(new Error(DIAGRAM_NOT_LOADED));
    };
    const timer = setTimeout(fail, DIAGRAM_LIMIT_MS);
    frame.addEventListener("load", () => {
      const own = frame.contentWindow as FrameWindow | null;
      // Without the app's styles it would measure wrongly: a link that failed has no rules.
      const styled = Array.from(own?.document.querySelectorAll("link") ?? []).every((link) => hasRules(link.sheet));
      if (!own?.mermaid || !styled) return fail();
      clearTimeout(timer);
      resolve({ element: frame, window: own, mermaid: own.mermaid });
    });
    document.body.appendChild(frame);
  });
}

/** The frame, opened again when it failed or left the page. */
async function currentFrame(): Promise<Frame> {
  const open = framePromise && (await framePromise.catch(() => null));
  if (open?.element.isConnected) return open;
  framePromise = openFrame();
  return framePromise;
}

/** The fonts the page shows text in, so that it is measured as it will be drawn. */
async function loadFonts(own: Window): Promise<void> {
  const key = (font: FontFace) => `${font.family}|${font.weight}|${font.style}|${font.unicodeRange}`;
  const shown = new Set<string>();
  document.fonts.forEach((font) => {
    if (font.status === "loaded") shown.add(key(font));
  });
  const wanted: Array<Promise<unknown>> = [];
  own.document.fonts.forEach((font) => {
    if (shown.has(key(font))) wanted.push(font.load().catch(() => undefined));
  });
  await Promise.all(wanted);
}

/** Mermaid's config is global: render one diagram at a time. */
let queue: Promise<unknown> = Promise.resolve();

export function renderSvg(source: string, dark: boolean): Promise<string> {
  const job = queue.then(async () => {
    const { element, window: own, mermaid } = await currentFrame();
    // Some diagrams, such as Gantt charts, are as wide as the window.
    element.style.width = `${window.innerWidth}px`;
    own.document.documentElement.className = document.documentElement.className;
    await within(FONTS_MS, "", loadFonts(own)).catch(() => undefined);
    mermaid.initialize(mermaidConfig(dark));
    const draw = async () => {
      // parse first: a failed render can leave a stray element in <body>.
      await mermaid.parse(source);
      // A node's picture that does not load stops the drawing: say why.
      if (hasOutsidePicture((await mermaid.mermaidAPI.getDiagramFromText(source)).db)) throw new Error(DIAGRAM_PICTURE_MESSAGE);
      return (await mermaid.render(nextDiagramId(), source)).svg;
    };
    return within(DIAGRAM_LIMIT_MS, DIAGRAM_NOT_LOADED, draw()).catch((err: unknown) => {
      // One that never answers is not asked again: the next diagram opens another.
      if (err instanceof Error && err.message === DIAGRAM_NOT_LOADED) element.remove();
      throw err;
    });
  });
  queue = job.catch(() => undefined);
  return job;
}
