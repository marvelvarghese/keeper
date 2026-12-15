# mcp-worker

Internal Cloudflare Worker serving Keeper's stateless Model Context Protocol (MCP) server over Streamable HTTP for AI agents.

- **Access**: Internal only (`workers_dev: false`). Reached via Cloudflare service binding from `api-edge` (wired in KM-7).
- **Bindings**: `PAGES_WORKER`, `MEMBERSHIP_WORKER`, `MEETINGS_WORKER` (KG-9), `MCP_KV`.
- **Tools**: 10 page tools (keeper-mcp design §6) and 3 meeting tools (KG-9, keeper-meetings design §7): `list_meetings` and `get_transcript` (read), `enhance_meeting` (write; registered only for write connections).
- **Auth**: Resolves `Bearer kpa_…` agent tokens via `PAGES_WORKER` internal endpoint (`POST /v1/internal/pages/agent-connections/resolve`); forwards `x-actor-id`, `x-actor-type`, and `x-agent-connection-id` on every call.
