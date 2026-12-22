# sync-worker-tests

sync-worker's tests: the `PageRoom` Durable Object driven in Node with fake sockets and storage (the hibernation API, the alarm), against a stand-in pages-worker. Each client is a real `Y.Doc` speaking y-protocols. CI runs the suite on dev (profile `verify`).

```bash
pnpm --filter @saas/sync-worker-tests test
```
