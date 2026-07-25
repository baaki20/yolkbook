# Yolkbook

Yolkbook is a small egg-sales tracker with a PostgreSQL persistence layer. When deployed, every sale and expense is saved in the database and visible from any device.

## Run locally

1. Install Node.js 20+ and PostgreSQL.
2. Copy `.env.example` to `.env`, then set `DATABASE_URL` to your Prisma Postgres **pooled** connection string.
3. Run `npm install` and then `npm start`.
4. Open `http://localhost:3000`.

## Database migrations

Yolkbook applies ordered migrations automatically at startup. Applied migration IDs are recorded in `yolkbook_schema_migrations`.

To change the database safely, add a new numbered module under `server/migrations/` and register it in `server/migrations/index.js`. Never edit an already-applied migration; create the next migration instead.

## Tests

Run the fast unit suite with `npm test`. Run `npm run test:integration` to exercise migrations and the run/remittance APIs against a disposable schema in a **local** PostgreSQL database. It reads `TEST_DATABASE_URL` when set, otherwise the local `DATABASE_URL`, and refuses non-local hosts. The schema is created with a random name and removed after the test; no business data is used.

Run both before a release with `npm run test:all`.

For a production migration rehearsal, set `PRODUCTION_DATABASE_URL` alongside a local `DATABASE_URL`, then run `npm run validate:production`. It opens production in a repeatable-read, read-only transaction, copies the Yolkbook tables into a newly named local schema, and applies pending migrations only to that schema. It refuses a non-local validation target and never starts the application against production.

## Deploy to Prisma Compute

1. Create your Prisma Postgres database in the Prisma Console. Under **Connect to your database**, generate a connection string and copy the **pooled** URL (`pooled.db.prisma.io`); Prisma recommends the pooled URL for normal application traffic.
2. Authenticate with `bunx @prisma/cli@latest auth login`.
3. Deploy with `bunx @prisma/cli@latest app deploy --framework bun --entry server.js`. Select your project when prompted.

Prisma Compute wires the project primary database into the first deployment. The application applies pending database migrations at startup.

Use the hosted URL (or `http://localhost:3000`) for cross-device access.

## Continuous integration and deployment

GitHub Actions runs the test suite on every pull request and every push. A successful push to `main` then deploys production to Prisma Compute.

To enable deployments, create a Prisma service token in **Prisma Console → Workspace settings → Service Tokens**, then add it to GitHub as the repository secret named `PRISMA_SERVICE_TOKEN`:

1. Open the repository's **Settings → Secrets and variables → Actions**.
2. Create a **New repository secret** named `PRISMA_SERVICE_TOKEN`.
3. Paste the Prisma service token and save it.

The token is encrypted by GitHub and never committed to this repository. Once added, use **Actions → CI and production deployment → Run workflow** for the first deployment, or push to `main`.
