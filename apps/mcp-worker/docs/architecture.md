# mcp-worker Architecture

- Stateless Streamable HTTP MCP transport (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, `enableJsonResponse: true`).
- `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed`.
- Read tokens expose only the four read tools (`whoami`, `search`, `list_pages`, `get_page`); write tokens expose all ten tools.
- Page content is converted via `@saas/blocks/markdown` and returned inside `<keeper-page id="…" title="…" untrusted-content="true">…</keeper-page>` with any embedded `<keeper-page` / `</keeper-page` tags escaped.
- Write tools require an `idempotencyKey` cached for 24 hours in `MCP_KV` under `idem:<connectionId>:<key>`.
