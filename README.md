# Bocco — website, Golden Pass & store operating system

One web application, three faces:

- **Public website** — brand, menu (live from the OS database), Golden Pass marketing. The footer carries the quiet *Staff login* link.
- **Golden Pass portal** — customers sign up, subscribe weekly/monthly, set preferences, upload health reports, and see their approved daily meal plan at `/account`.
- **Bocco OS** at `/os` — the internal operating system: orders, inventory, accounts, menu & recipes, SOPs & checklists, staff, compliance, Golden Pass operations, CCTV, settings and audit log.

## Zero-dependency by design

The runtime has **no npm dependencies**: Node 22's built-in HTTP server, built-in
SQLite (`node:sqlite`), built-in `fetch` for the Claude API, and server-rendered
HTML in the Bocco brand system (Poppins/Inter, `#8D263C` / `#FD5B57` / `#FEB03D`).
It runs anywhere Node ≥ 22.5 is installed — a small VPS is enough for the pilot.
(`@types/node` is the only dev dependency, for compilation.)

## Run it

```bash
npm run build     # compile TypeScript (uses the repo's tsconfig)
npm start         # http://localhost:3000 — seeds the database on first boot
```

Seeded OS logins (**change these passwords in OS → Settings after first login**):

| Role  | Email | Password |
|-------|-------|----------|
| Admin | admin1@bocco.in, admin2@bocco.in | `bocco@123` |
| Staff | staff1@bocco.in, staff2@bocco.in | `bocco@123` |

Environment variables:

| Variable | Purpose |
|----------|---------|
| `PORT` | HTTP port (default 3000) |
| `BOCCO_DATA_DIR` | Where the SQLite DB and uploads live (default `./data`) |
| `ANTHROPIC_API_KEY` | Enables all AI features (invoice reading, budget queries, AI search, meal plans, reorder advice) |
| `ANTHROPIC_MODEL` | Claude model override (default `claude-sonnet-5`) |

Without an API key everything still works — the AI buttons explain what's missing
instead of failing.

## What's inside

| Module | What it does |
|--------|--------------|
| **Orders** | Upload the Pine Labs day-end CSV — columns auto-detected, duplicates skipped. Daily orders with time, items, add-ons, payment mode; sales/AOV stats. |
| **Inventory** | Items with **yield %** (usable weight after peel/cut), par levels and storage notes; purchases (auto-records the day's rate), wastage log with reasons, daily stock entry, and a **closing order list** (below-par items + AI purchase advice). |
| **Accounts** (admin) | Budget heads with monthly limits; every saved expense reports the head's remaining budget. **AI invoice capture**: photograph a bill → date/vendor/amount/head extracted → admin confirms → ledger. Natural-language budget questions. Month view with revenue vs expense, fixed vs variable, spend-by-head chart, bills archive. |
| **Menu & recipes** | Full menu (seeded from the menu card) with prices and availability toggles; per-item recipe cards: ingredients with exact quantities (linked to inventory), ordered steps, prep time, notes. |
| **SOPs & checklists** | SOP library (washing, cutting, FIFO storage, leftovers, ordering, day close). Opening / closing / deep-cleaning / audit checklists run daily with per-user timestamps and history. |
| **Staff** (admin) | Profiles with KYC upload, shifts and weekly off, one-tap daily attendance, salary structure and payment records, published policies. |
| **Compliance** (admin) | FSSAI, GST, fire extinguisher refills, pest control… each with frequency and next-due date; dashboard flags anything due within 15 days. Add new items anytime. |
| **Golden Pass** | Customer side: subscribe, preferences, health report upload. Store side: today's production list, subscriber profiles, **AI-drafted 7-day meal plans that only go live after admin approval**. |
| **CCTV** | Camera registry per store with embedded live view via a go2rtc relay (RTSP → browser). Setup guide is on the page. |
| **AI search** | The bar on every OS page — questions in plain language are answered by Claude querying the database read-only. |
| **Settings** (admin) | Stores (multi-store ready), OS users (add/deactivate/reset password), and the per-user **audit log** of every action. |

## Roles

- **ADMIN** (2 seeded) — everything, each action logged against the individual ID.
- **STAFF** (2 seeded) — daily operations; no accounts, salaries, compliance or settings.
- **CUSTOMER** — self-registered on the website; sees only their own subscription.

## Deploying for the pilot

The app is a persistent Node server with an on-disk SQLite database, so it needs
a host with a **persistent disk** — not a serverless platform (Vercel/Netlify
wipe the filesystem on every deploy, which would erase the database and uploads).

- **Render (recommended, most Vercel-like):** connect the GitHub repo as a
  Blueprint — `render.yaml` in this repo configures the build, the persistent
  disk at `/data`, and the env vars. Paste your `ANTHROPIC_API_KEY` in the
  dashboard. Auto-deploys on every push.
- **Railway / Fly.io / any Docker host:** use the included `Dockerfile` and
  mount a volume at `/data`.
- **Any Linux VPS:** install Node ≥ 22.5, clone, `npm run build`, run
  `node dist/server.js` under systemd/pm2, put Caddy or nginx in front for HTTPS.

Env keys are documented in `.env.example`. Back up the data directory — it
contains the entire database and all uploaded files.

## Roadmap (from the build plan)

- Razorpay subscriptions for online Golden Pass payment (currently pay-at-store).
- Per-store scoping of data views once outlet 2 opens (schema is ready).
- AI daily digest for admins; theoretical usage from recipes × orders.
- Exact go2rtc config for the store's camera/DVR model.
