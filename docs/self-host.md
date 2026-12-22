# Running your own Keeper

This guide takes a clean Cloudflare account and a clean Orunbase workspace
to a working **stage** you can sign in to. It is how this repository was
stood up; [`ai/context/operations.md`](../ai/context/operations.md) is the
operating contract it relies on.

> Status: written from the repository's own procedure; not yet followed end
> to end by someone with a clean account (keeper-release KR-8). Fixes found
> on that run belong here.

## What you need

- A **Cloudflare account**. The free plan runs stage; sending email
  (sign-in codes on prod) needs **Workers Paid** and a domain in the account.
- An **Orunbase workspace** with a **Cloudflare connection** to that account.
  CI signs in to it over GitHub OIDC and is given short-lived Cloudflare
  credentials per run; nothing provider-shaped is stored in GitHub.
- A **GitHub** account or organization for your fork, with Actions enabled.
- Locally: Node.js 20+, pnpm 10, `git`, `gh`, and the `orun` CLI at the
  version `.github/workflows/ci.yml` pins.

## 1. Fork and name it

Fork the repository into your account (or organization) and clone it.
Edit `.rebrand/values.json`, the product's identity, which every build
phase reads:

| Key | What to put |
|---|---|
| `reponame` | your repository's name |
| `productname` | the name people see |
| `githuborg` | your GitHub user or organization |
| `orunWorkspace` | your Orunbase workspace id (`ws_…`) |
| `subdomain` | your account's `workers.dev` subdomain |
| `productdomain` | leave empty until you set a domain (step 6) |

Then point `intent.yaml`'s `execution.state.workspace` at your workspace
(the one file where hand-editing it is right: on a fork, it is yours).

## 2. Link the workspace

In Orunbase, link the fork to your workspace and connect Cloudflare. Then,
locally, sign the CLI in and check readiness:

```bash
orun integrations list --org <ws> --json
orun cloud check --org <ws>
```

## 3. Stand the product up

The deployment phases (data plane, Workers, console, docs) come from the
baseline this product was built from. List what your workspace can build,
then place and run the phases into your checkout:

```bash
orun baseline list
orun baseline new <baseline> --local --out <your-checkout> --run-hooks \
  --phase <phase> --values <your-checkout>/.rebrand/values.json
```

Run the phases in the order the baseline's blueprint lists them; each one is
idempotent, and `--run-hooks` makes it land and verify rather than only
place files. The last, `08-docs`, writes `ai/context/deployment.md` with
your live URLs. Alternatively, Orunbase's console can run the whole
bootstrap for a linked repository.

## 4. Check it is alive

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://<reponame>-api-edge-stage.<subdomain>.workers.dev/health
orun secrets list --org <ws> --env stage     # names only
```

2xx–4xx means deployed (401 is "deployed, unauthorized"); 5xx or a timeout
means it is not. A green CI run that planned no lanes deployed nothing:
check the URLs, not the run's colour.

## 5. Secrets and sign-in

Runtime secrets are set in the workspace, never in the repository:

```bash
orun secrets set <KEY> --org <ws> --env <env>
```

- **Stage** signs in with a six-digit email code that the API returns
  (`DEBUG_DELIVERY` is on there): enough to try everything. Never turn it on
  for prod: it hands sign-in codes to anyone who asks.
- **Prod by email**: put your domain in the Cloudflare account, verify
  `mail.<domain>` in Cloudflare Email Service (add the SPF, DKIM and DMARC
  records it lists), and set `EMAIL_FROM_ADDRESS` in
  `apps/notifications-worker/wrangler.template.jsonc` to an address on it.
- **Prod with Google**: create an OAuth web client whose redirect URI is
  `https://<reponame>-api-edge-prod.<subdomain>.workers.dev/v1/auth/oauth/google/callback`,
  put its client id in `apps/identity-worker/wrangler.template.jsonc`, and
  set `GOOGLE_OAUTH_CLIENT_SECRET` and `OAUTH_STATE_SECRET` with
  `orun secrets set … --env prod`.
- Optional: billing (Polar) and meeting notes (an LLM key); the header
  comments of each Worker's `wrangler.template.jsonc` name what it reads.

## 6. Your own domain (optional)

Follow "Setting the domain later" in
[`ai/context/operations.md`](../ai/context/operations.md): one pull request
that sets `productdomain`, replaces the placeholder domain and turns on
`infra/terraform/cloudflare-domain`.

## 7. Sign in

Open `https://<reponame>-web-console-next-stage.<subdomain>.workers.dev`,
sign up with any address, and type the code shown under the field. Your
first sign-in creates your workspace.

## Without Orunbase

Deploying with plain `wrangler` and no Orunbase workspace is not documented
yet; each Worker's `wrangler.template.jsonc` and `component.yaml` say what it
needs if you want to try.
