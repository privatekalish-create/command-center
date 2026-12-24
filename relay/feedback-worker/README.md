# Command Center Feedback Relay (Cloudflare Worker)

A lightweight, free-tier Cloudflare Worker that lets **Command Center** testers automatically file bug reports and feature requests straight into your GitHub Issues **with zero login, token, or setup** — while keeping your GitHub PAT strictly server-side (never bundled inside the `.exe`).

## Security Properties
- Server-side fine-grained GitHub PAT scoped **only** to `Issues: Read & Write` on one repository.
- Hard `32 KB` body limit and per-IP sliding-window rate limit (`15 reports/hour`).
- Defense-in-depth regex scrubbing strips API keys, Bearer tokens, and private keys before creating issues.
- Zero external dependencies.

## 3-Step Deploy

1. **Create a fine-grained GitHub PAT** at GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens:
   - Repository access: *Only select repositories* → pick your repo.
   - Permissions: **Repository permissions → Issues → Read and write**.
2. **Set `GITHUB_REPO` in `wrangler.jsonc`** to `YOUR_GITHUB_USER/command-center`.
3. **Deploy:**
   ```bash
   cd relay/feedback-worker
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN   # paste your fine-grained PAT
   npx wrangler deploy
   ```

Cloudflare prints your relay URL, e.g.:
```text
https://command-center-feedback-relay.<your-subdomain>.workers.dev
```

## Wire Into Command Center
- **Testing live:** Paste that URL into **Global Settings → Advanced → Feedback Relay URL (Zero-Setup for Testers)**.
- **Baking into distributed `.exe` builds:** Set `DEFAULT_FEEDBACK_RELAY_URL` in `packages/shared/src/types.ts` (or set env var `CC_FEEDBACK_RELAY_URL`).

## Endpoints
- `GET /health` — `{ ok, service, configured }`
- `POST /report` — Accepts sanitized report JSON and returns `201 { ok, issueUrl, issueNumber }`
