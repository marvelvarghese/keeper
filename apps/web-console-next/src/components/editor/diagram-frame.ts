import { mermaidConfig, DIAGRAM_PICTURE_MESSAGE, diagramFrameDocument, hasOutsidePicture, nextDiagramId } from "@/lib/mermaid";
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

let framePromise: Promise<{ window: FrameWindow; mermaid: MermaidApi }> | null = null;

function openFrame(): Promise<{ window: FrameWindow; mermaid: MermaidApi }> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.title = "";
  frame.style.cssText = "position:fixed;left:-20000px;top:0;border:0;visibility:hidden;pointer-events:none";
  frame.style.width = `${Math.max(window.innerWidth, 800)}px`;
  frame.style.height = "800px";
  const styles = Array.from(document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style'), (node) =>
    node instanceof HTMLLinkElement ? { href: node.href } : { css: node.textContent ?? "" },
  );
  frame.srcdoc = diagramFrameDocument({ origin: window.location.origin, script: new URL(MERMAID_SCRIPT, window.location.href).href, styles });
  return new Promise((resolve, reject) => {
    frame.addEventListener("load", () => {
      const own = frame.contentWindow as FrameWindow | null;
      if (own?.mermaid) resolve({ window: own, mermaid: own.mermaid });
      else {
        frame.remove();
        reject(new Error("Mermaid did not load"));
      }
    });
    document.body.appendChild(frame);
  });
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
    if (!framePromise) {
      framePromise = openFrame();
      framePromise.catch(() => {
        framePromise = null;
      });
    }
    const { window: own, mermaid } = await framePromise;
    own.document.documentElement.className = document.documentElement.className;
    await loadFonts(own);
    mermaid.initialize(mermaidConfig(dark));
    // parse first: a failed render can leave a stray element in <body>.
    await mermaid.parse(source);
    // A node's picture that does not load stops the drawing: say why.
    if (hasOutsidePicture((await mermaid.mermaidAPI.getDiagramFromText(source)).db)) throw new Error(DIAGRAM_PICTURE_MESSAGE);
    const { svg } = await mermaid.render(nextDiagramId(), source);
    return svg;
  });
  queue = job.catch(() => undefined);
  return job;
}
