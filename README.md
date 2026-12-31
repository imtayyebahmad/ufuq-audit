# Ufuq Audit

Ufuq Audit is an audit platform built as a Next.js / TypeScript monorepo,
with a web app, a worker, shared packages, and Docker plus Vercel/Netlify
deployment configuration.

> Status: work in progress (v0.1.0). The structure and documentation below
> reflect what is in this repository today.

## Repository layout

- `apps/web` — the web application
- `apps/worker` — background worker
- `packages/` — shared packages (including `@ufuq/database`)
- `docs/` — project documentation:
  - [Local setup](docs/LOCAL_SETUP.md)
  - [Structure](docs/STRUCTURE.md)
  - [Checks](docs/CHECKS.md)
  - [Scoring](docs/SCORING.md)
  - [Deployment](docs/DEPLOYMENT.md)
  - [Phase 2](docs/PHASE2.md)
- `docker-compose.yml` — local services
- `vercel.json` / `netlify.toml` — deployment configuration

## Requirements

- Node.js `>=20.11.0 <23.0.0`
- pnpm `9.15.4` (see `packageManager` in `package.json`)

## Getting started

```bash
pnpm install
cp .env.example .env   # then fill in your own values
pnpm dev
```

See [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md) for the full local setup.

## Scripts

```bash
pnpm dev     # run development tasks via Turborepo
pnpm build   # generate the database client, then build the web app
pnpm lint    # lint all workspaces via Turborepo
```

## Maintainer

Maintained by [Tayyeb Ahmad](https://github.com/imtayyebahmad).

## License

MIT — see [LICENSE](LICENSE).
