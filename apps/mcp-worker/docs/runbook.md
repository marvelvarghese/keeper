# mcp-worker Runbook

## Health Check
`GET /health` returns `{ ok: true, service: "mcp-worker", environment }`.

## Common Issues
- **401 Unauthorized**: Missing or revoked `kpa_…` token. Verify the connection in Settings → Agents.
- **404 Not Found from tools**: Page does not exist, caller lacks access, or connection is confined to a different root page.
- **Idempotency replay**: Reusing an `idempotencyKey` within 24 hours replays the original tool output without calling `pages-worker`.
