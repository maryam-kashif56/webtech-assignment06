# AGENTS.md

## What this is
Splitwisem — a shared-expense splitter (groups, expenses, settlements, balances, charts, CSV export). The UI intentionally mirrors a reference design pixel-for-pixel; keep the markup in `index.html` and styles in `src/styles.css` consistent with it unless asked to redesign.

## Architecture
- `index.html` — all static markup (auth view, dashboard, three `<dialog>` modals). Entry for Vite.
- `src/main.js` — all client logic: Identity auth, `api()` fetch helper, rendering, balance math (`calculateBalances`, `simplifyDebts`), charts, CSV export.
- `src/styles.css` — the full stylesheet (DM Sans + Manrope from Google Fonts).
- `public/` — logo (`splitwisem-icon.png`, 512px master), `favicon.png`, `apple-touch-icon.png`. The header logo is served via `/.netlify/images?url=/splitwisem-icon.png&w=96&fm=webp`.
- `netlify/server/index.ts` — Netlify Server handling `/api/*` (path set via exported `config`). One small router function; no framework.
- `db/schema.ts`, `db/index.ts` — Drizzle schema and client (`drizzle-orm/netlify-db`). Migrations in `netlify/database/migrations/`.

## API
All routes require a Netlify Identity session (`nf_jwt` cookie or `Authorization: Bearer`). The server verifies the token by calling `/.netlify/identity/user` on the same origin, cached for 60s per instance.
- `GET /api/groups`, `POST /api/groups`
- `GET /api/groups/:id` → `{ group, members, expenses, settlements }`
- `POST /api/groups/:id/expenses`, `PUT|DELETE /api/expenses/:id`
- `POST /api/groups/:id/settlements`
- `POST /api/join` `{ code }`

Responses use snake_case field names (`amount_paisa`, `paid_by`, …) to match the client.

## Conventions and decisions
- Money is always integer paisa (`amount_paisa`); format only at render time.
- Expense splits are stored as a JSONB array `[{ user_id, amount_paisa }]` on the expense row. The server validates that payer and split users are group members and that splits sum exactly to the total.
- Members are keyed by Netlify Identity user id; `display_name` defaults to the email local part (set at signup as `user_metadata.display_name`).
- Every group endpoint checks membership and returns 404 (not 403) for non-members.
- Non-GET requests with a foreign `Origin` are rejected (cookie auth CSRF guard).
- Invite codes from `?join=` are stashed in localStorage so they survive the sign-up → email confirmation round trip.
- Never edit applied migrations; change `db/schema.ts` and run `npx drizzle-kit generate --name <name>`.
