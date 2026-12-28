# Contributing to Command Center

Thanks for helping improve **Command Center**! All contributions are submitted under the [Apache License 2.0](./LICENSE).

## Getting Started

- **Node.js:** `>= 22.5.0` (uses built-in `node:sqlite`)
- **Primary platform:** Windows 11 (Linux supported)
- **Optional:** Podman (Apache 2.0) only if working on `isolated_desktop` VM features

```bash
git clone https://github.com/privatekalish-create/command-center.git
cd command-center
npm install
npm run dev
```

## Making Changes

1. Create a feature or fix branch from `main`.
2. Keep changes focused and well-typed across `packages/shared`, `apps/daemon`, `apps/web`, and `apps/desktop`.
3. Never commit secrets, API keys, `.env` files, local `data/` directories, or hardcoded developer machine paths.
4. Security boundaries (policy engine, Vault isolation, path sandboxing, taint checks) must always be enforced in backend TypeScript code rather than prompts.

## Verification

Before opening a pull request, run:

```bash
npm run typecheck
npm run build
npm run verify:settings
npm run verify:updater
npm run verify:approval-modes
npm run verify:tokens
npm run verify:wave5-bugs
npm run verify:wave5-features
```

See [README.md](./README.md#verification-suites) for the full list of subsystem verification scripts.

## Reporting Bugs or Requesting Features

Use the GitHub issue templates for bugs and feature requests. For **security vulnerabilities**, please follow [SECURITY.md](./SECURITY.md) instead of filing a public issue.

## Code of Conduct

By participating, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).
