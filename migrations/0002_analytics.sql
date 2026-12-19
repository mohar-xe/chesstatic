-- Phase 2: first-party, cookieless site analytics.
-- A "visitor" is an HMAC of IP + User-Agent with a random monthly salt stored
-- in analytics_salts; raw IPs and User-Agents are never written to the DB.
-- Unique visitors are exact within a calendar month and approximate across
-- month boundaries (the salt rotates each month).

CREATE TABLE "analytics_salts" (
  "month" text PRIMARY KEY NOT NULL,
  "salt" text NOT NULL,
  "created_at" integer NOT NULL
);

CREATE TABLE "visitor_days" (
  "day" text NOT NULL,
  "visitor" text NOT NULL,
  PRIMARY KEY ("day", "visitor")
);

CREATE INDEX "visitor_days_visitor_idx" ON "visitor_days" ("visitor");

CREATE TABLE "view_days" (
  "day" text PRIMARY KEY NOT NULL,
  "views" integer NOT NULL DEFAULT 0
);
