/**
 * The address of Mermaid as one script, for the frame that runs it
 * (`diagram-frame.ts`). The build puts the file with the other static assets,
 * under a name that changes with its content.
 */
export const MERMAID_SCRIPT = new URL("mermaid/dist/mermaid.min.js", import.meta.url).toString();
