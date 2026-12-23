# Next step: fix private rooms on the live site

Private rooms show "Internal server error" for signed-in players because the live
D1 database is missing the `player_ratings` and `online_games` tables.

Run these commands in the project folder with a logged-in Cloudflare account:

```bash
npx wrangler login
npm run db:migrate:remote
```

Confirm `0003_multiplayer.sql` when asked. Then check:

```bash
npx wrangler d1 migrations list chesstatic-db --remote
```

The migration must not show under "Migrations to be applied". Retry private
rooms after that. No redeploy is needed.

If the error continues, run `npx wrangler tail` and read the Worker error line.
