# Done: private rooms on the live site

Applied on 2026-12-23 to the remote D1 database `chesstatic-db`:

- `0002_analytics.sql`
- `0003_multiplayer.sql`

Checks passed:

- `npx wrangler d1 migrations list chesstatic-db --remote` shows no migrations to apply.
- The tables `player_ratings`, `online_games`, `analytics_salts`, `visitor_days`, and `view_days` exist in the remote database.

No redeploy was needed. If private rooms still fail, run `npx wrangler tail` and read the Worker error line.
