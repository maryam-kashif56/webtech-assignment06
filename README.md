# Splitwisem

Splitwisem is a shared expense manager for roommates, friends and trips. Create a group, invite people with a link, log who paid for what, and Splitwisem works out balances and the fewest payments needed to settle up.

## Features

- Email/password accounts (sign up, email confirmation, log in, log out)
- Groups with shareable invite links
- Expenses with categories, dates, payer, and equal or exact custom splits (edit and delete supported)
- Live member balances and simplified "who pays whom" suggestions
- Recorded settlements (payments between members)
- History with category, member and date filters
- Spending analytics: by category (doughnut) and by month (bar)
- CSV export of a group's expenses and settlements
- All amounts in PKR, stored as integer paisa to avoid rounding errors

## Tech stack

- **Frontend:** plain HTML, CSS and JavaScript bundled with Vite; Chart.js for charts
- **Accounts:** Netlify Identity via `@netlify/identity`
- **API:** Netlify Server (`netlify/server/index.ts`) serving `/api/*`
- **Database:** Netlify Database (managed Postgres) with Drizzle ORM
- **Images:** logo served through the Netlify Image CDN

## Running locally

```bash
npm install
npm run dev   # netlify dev on http://localhost:8889
```

Netlify Identity does not run under `netlify dev`, so signing in only works on a deployed preview or production site.

## Database changes

The schema lives in `db/schema.ts`. After changing it, generate a migration:

```bash
npx drizzle-kit generate --name <describe_the_change>
```

Migrations in `netlify/database/migrations/` are applied automatically on deploy.
