# vanshavali

[![CI](https://github.com/aakarshsingh/vanshavali/actions/workflows/ci.yml/badge.svg)](https://github.com/aakarshsingh/vanshavali/actions/workflows/ci.yml)
[![CodeQL](https://github.com/aakarshsingh/vanshavali/actions/workflows/codeql.yml/badge.svg)](https://github.com/aakarshsingh/vanshavali/actions/workflows/codeql.yml)
[![Dependency review](https://github.com/aakarshsingh/vanshavali/actions/workflows/dependency-review.yml/badge.svg)](https://github.com/aakarshsingh/vanshavali/actions/workflows/dependency-review.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

वंशावली: a bilingual (English/Hindi) multi-village family tree web platform in the style of a traditional Indian vamshavali, with moderated edits, optional village passcodes, a browser-only demo mode, and print-ready PNG/PDF export.

**Live demo:** [vanshavali.aakarsh.app/mock](https://vanshavali.aakarsh.app/mock) ([admin view](https://vanshavali.aakarsh.app/mock/admin)). Changes stay in your browser.

## Architecture

- **Backend:** Node.js 24, Express 5, PostgreSQL (multi-tenant village isolation by URL slug)
- **Frontend:** Vanilla ES-module SVG application (zero framework, zero bundler) with self-hosted Devanagari fonts and icons
- **Demo Mode:** `/mock` and `/mock/admin` run strictly in the browser (`sessionStorage` + static `public/demo/seed.json`) with zero database or server write traffic
- **Real Villages:** Isolated per village at `/:slug` and `/:slug/admin`, provisioned by a super-admin at `/admin`

## Quick Start

```bash
npm install
npm run dev:mock
```

## Scripts

- `npm start` — start the Express server
- `npm run migrate` — run versioned transactional PostgreSQL migrations
- `npm run dev:mock` — run local server backed by the fictional demo dataset
- `npm run create-superadmin` — bootstrap an initial super-admin account via CLI
- `npm test` — run Jest unit and `pg-mem` SQL integration tests
- `npm run test:e2e` — run Playwright desktop and mobile end-to-end tests

## Configuration

Copy `.env.example` to `.env` and set the required environment variables:

- `DATABASE_URL` — PostgreSQL connection string
- `SESSION_SECRET` — random secret (at least 32 bytes in production)
- `ANTHROPIC_API_KEY` — optional key for English-to-Hindi transliteration suggestions on real villages
- `BOOTSTRAP_TOKEN` — optional one-time token for initial super-admin setup; delete it afterwards
- `PORT` — HTTP listen port (defaults to `3000`)

## CI

Every pull request is checked before it merges, and `main` is checked again before it deploys:

- **CI** — Jest suite and Playwright end-to-end tests on desktop and phone sizes
- **CodeQL** — security scan of the code and workflows
- **Dependency review** — blocks pull requests that add a high-severity vulnerability
- **Dependabot** — opens weekly npm and monthly Actions updates

## Deployment

The live site runs on Railway and deploys from `main` once CI passes. The app, database and domain are defined in [`.railway/railway.ts`](.railway/railway.ts), and migrations run before each deploy.

```bash
railway config plan     # preview changes; expect 0 to destroy
railway config apply    # apply them
```

On Windows, run these in PowerShell. Set secrets in Railway, never in the file. To deploy your own copy, change the repository and domain there first.

## License

MIT — see [LICENSE](LICENSE).
