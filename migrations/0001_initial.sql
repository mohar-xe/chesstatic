-- Phase 2: Better Auth core tables + user profile fields + saved games/reviews.

CREATE TABLE "user" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "email" text NOT NULL,
  "emailVerified" integer NOT NULL DEFAULT 0,
  "image" text,
  "bio" text NOT NULL DEFAULT '',
  "createdAt" text NOT NULL,
  "updatedAt" text NOT NULL
);

CREATE UNIQUE INDEX "user_email_uidx" ON "user" ("email");

CREATE TABLE "session" (
  "id" text PRIMARY KEY NOT NULL,
  "expiresAt" text NOT NULL,
  "token" text NOT NULL,
  "createdAt" text NOT NULL,
  "updatedAt" text NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL,
  FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE UNIQUE INDEX "session_token_uidx" ON "session" ("token");
CREATE INDEX "session_userId_idx" ON "session" ("userId");

CREATE TABLE "account" (
  "id" text PRIMARY KEY NOT NULL,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" text,
  "refreshTokenExpiresAt" text,
  "scope" text,
  "password" text,
  "createdAt" text NOT NULL,
  "updatedAt" text NOT NULL,
  FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE INDEX "account_userId_idx" ON "account" ("userId");

CREATE TABLE "verification" (
  "id" text PRIMARY KEY NOT NULL,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" text NOT NULL,
  "createdAt" text NOT NULL,
  "updatedAt" text NOT NULL
);

CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");

-- kind = 'review' for Game Review history, 'game' for games saved from Play.
CREATE TABLE "saved_games" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('review', 'game')),
  "label" text NOT NULL,
  "pgn" text NOT NULL,
  "depth" integer,
  "plies" integer NOT NULL DEFAULT 0,
  "accuracy_w" real,
  "accuracy_b" real,
  "opening" text,
  "result" text,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE INDEX "saved_games_user_kind_updated_idx" ON "saved_games" ("user_id", "kind", "updated_at" DESC);
