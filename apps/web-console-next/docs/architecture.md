# web-console-next — architecture

A `cloudflare-workers-assets-turbo` component: TypeScript built by the turbo pipeline
from `apps/web-console-next`, deployed per environment by its CI lane.

## Bindings and wiring


## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.

## Diagrams

A code block in the language `mermaid` is drawn under its text (KB-8). Mermaid
runs in a hidden frame of the page (`components/editor/diagram-frame.ts`,
KR-17) with the app's styles and fonts, and a Content-Security-Policy that
loads those and nothing else. Its file is a static asset, fetched with the
first diagram. The SVG is cleaned in a template before it is shown. A picture
is drawn when it is written out in the diagram (`data:image/…`); for any other
the block says so. Exported and published pages have a diagram's text.
