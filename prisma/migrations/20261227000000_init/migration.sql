-- Initial migration for Krikbuzz Live (PostgreSQL)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
  CREATE TYPE "Role" AS ENUM ('fan', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "MatchStatus" AS ENUM ('live', 'intermission', 'completed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ExtraType" AS ENUM ('none', 'wide', 'noball', 'bye', 'legbye');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ChatStatus" AS ENUM ('approved', 'blocked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "users" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "role" "Role" NOT NULL DEFAULT 'fan',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "users_email_key" UNIQUE ("email")
);

CREATE TABLE IF NOT EXISTS "matches" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "team_a" TEXT NOT NULL,
  "team_b" TEXT NOT NULL,
  "overs_per_innings" INTEGER NOT NULL DEFAULT 5,
  "current_cycle" INTEGER NOT NULL DEFAULT 1,
  "last_seq" INTEGER NOT NULL DEFAULT 0,
  "status" "MatchStatus" NOT NULL DEFAULT 'live',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "matches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "balls" (
  "id" BIGSERIAL NOT NULL,
  "match_id" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "cycle_id" INTEGER NOT NULL,
  "innings" INTEGER NOT NULL,
  "over_number" INTEGER NOT NULL,
  "ball_in_over" INTEGER NOT NULL,
  "is_legal" BOOLEAN NOT NULL,
  "runs_off_bat" INTEGER NOT NULL,
  "extra_runs" INTEGER NOT NULL,
  "extra_type" "ExtraType" NOT NULL DEFAULT 'none',
  "total_runs_on_ball" INTEGER NOT NULL,
  "is_wicket" BOOLEAN NOT NULL DEFAULT false,
  "wicket_type" TEXT,
  "batter" TEXT NOT NULL,
  "non_striker" TEXT NOT NULL,
  "bowler" TEXT NOT NULL,
  "commentary" TEXT,
  "scorecard_snapshot" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "balls_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "balls_match_id_seq_key" UNIQUE ("match_id", "seq"),
  CONSTRAINT "balls_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_balls_match_cycle_innings"
  ON "balls" ("match_id", "cycle_id", "innings", "over_number");

CREATE TABLE IF NOT EXISTS "predictions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "match_id" TEXT NOT NULL,
  "cycle_id" INTEGER NOT NULL,
  "user_id" UUID NOT NULL,
  "innings" INTEGER NOT NULL,
  "over_number" INTEGER NOT NULL,
  "bucket" TEXT NOT NULL,
  "actual_runs" INTEGER,
  "points_awarded" INTEGER,
  "scored_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "predictions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "predictions_user_match_cycle_innings_over_key" UNIQUE ("user_id", "match_id", "cycle_id", "innings", "over_number"),
  CONSTRAINT "predictions_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE,
  CONSTRAINT "predictions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "predictions_match_cycle_innings_over_idx"
  ON "predictions" ("match_id", "cycle_id", "innings", "over_number");

CREATE TABLE IF NOT EXISTS "chat_messages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "match_id" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "user_name" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "status" "ChatStatus" NOT NULL DEFAULT 'approved',
  "moderation_reason" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_messages_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE,
  CONSTRAINT "chat_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_chat_match_created"
  ON "chat_messages" ("match_id", "status", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "innings_summaries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "match_id" TEXT NOT NULL,
  "cycle_id" INTEGER NOT NULL,
  "innings" INTEGER NOT NULL,
  "summary" TEXT NOT NULL,
  "highlights" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "innings_summaries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "innings_summaries_match_cycle_innings_key" UNIQUE ("match_id", "cycle_id", "innings"),
  CONSTRAINT "innings_summaries_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "match_events" (
  "id" BIGSERIAL NOT NULL,
  "match_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "seq" INTEGER,
  "payload" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "match_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "match_events_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "match_events_match_created_idx"
  ON "match_events" ("match_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "push_subscriptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE ("endpoint"),
  CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
