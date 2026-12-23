-- Phase 3: realtime multiplayer ratings (Glicko-2) and finished online games.
-- Room state and clocks live in Durable Objects; D1 keeps the durable rating
-- ledger and game archive.

CREATE TABLE "player_ratings" (
  "user_id" text PRIMARY KEY NOT NULL,
  "rating" real NOT NULL DEFAULT 1500,
  "rd" real NOT NULL DEFAULT 350,
  "volatility" real NOT NULL DEFAULT 0.06,
  "games" integer NOT NULL DEFAULT 0,
  "wins" integer NOT NULL DEFAULT 0,
  "losses" integer NOT NULL DEFAULT 0,
  "draws" integer NOT NULL DEFAULT 0,
  "updated_at" integer NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE TABLE "online_games" (
  "id" text PRIMARY KEY NOT NULL,
  "room_code" text NOT NULL,
  "time_initial" integer NOT NULL,
  "time_increment" integer NOT NULL,
  "rated" integer NOT NULL DEFAULT 0,
  "white_id" text,
  "black_id" text,
  "white_name" text NOT NULL,
  "black_name" text NOT NULL,
  "white_rating_before" real,
  "black_rating_before" real,
  "white_rating_after" real,
  "black_rating_after" real,
  "result" text NOT NULL,
  "result_reason" text NOT NULL,
  "plies" integer NOT NULL DEFAULT 0,
  "created_at" integer NOT NULL,
  "ended_at" integer NOT NULL
);

CREATE INDEX "online_games_white_idx" ON "online_games" ("white_id", "ended_at" DESC);
CREATE INDEX "online_games_black_idx" ON "online_games" ("black_id", "ended_at" DESC);
