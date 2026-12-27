import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { logger } from '../logger.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface QueryExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number }>;
}

export interface Database extends QueryExecutor {
  readonly driver: 'postgres' | 'pglite';
  transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  healthCheck(): Promise<boolean>;
  close(): Promise<void>;
}

const SCHEMA_SQL = `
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
  "id" TEXT NOT NULL,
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
  "id" TEXT NOT NULL,
  "match_id" TEXT NOT NULL,
  "cycle_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL,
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
  "id" TEXT NOT NULL,
  "match_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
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
  "id" TEXT NOT NULL,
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
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE ("endpoint"),
  CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
`;

class PostgresDatabase implements Database {
  readonly driver = 'postgres' as const;
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT 1');
      // Apply Prisma migration file if available (for fresh DBs without manual migrate step)
      const migPath = path.resolve(__dirname, '../../../../prisma/migrations/20261227000000_init/migration.sql');
      if (fs.existsSync(migPath)) {
        const sql = fs.readFileSync(migPath, 'utf-8');
        await client.query(sql);
      }
    } finally {
      client.release();
    }
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<{ rows: T[]; rowCount: number }> {
    const res = await this.pool.query(text, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }

  async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const executor: QueryExecutor = {
        query: async <R extends Record<string, unknown> = Record<string, unknown>>(
          text: string,
          params: unknown[] = [],
        ) => {
          const res = await client.query(text, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(executor);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteDatabase implements Database {
  readonly driver = 'pglite' as const;
  private db: PGlite;
  private txLock: Promise<void> = Promise.resolve();

  constructor(dataDir?: string | null) {
    if (dataDir) {
      fs.mkdirSync(dataDir, { recursive: true });
      this.db = new PGlite(dataDir);
    } else {
      this.db = new PGlite();
    }
  }

  async init(): Promise<void> {
    await this.db.waitReady;
    await this.db.exec(SCHEMA_SQL);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<{ rows: T[]; rowCount: number }> {
    const res = await this.db.query<T>(text, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }

  async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    // Serialize transactions on the single-connection WASM PGlite engine
    const prev = this.txLock;
    let release!: () => void;
    this.txLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await this.db.transaction(async (rawTx) => {
        const executor: QueryExecutor = {
          query: async <R extends Record<string, unknown> = Record<string, unknown>>(
            text: string,
            params: unknown[] = [],
          ) => {
            const res = await rawTx.query<R>(text, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
        };
        return fn(executor);
      });
    } finally {
      release();
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.db.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export async function createDatabase(options: {
  driver: 'auto' | 'prisma' | 'pglite';
  databaseUrl: string;
  pgliteDataDir?: string | null;
}): Promise<Database> {
  if (options.driver === 'pglite') {
    const pglite = new PGliteDatabase(options.pgliteDataDir);
    await pglite.init();
    logger.info('Database initialized using embedded PostgreSQL (PGlite)', {
      storage: options.pgliteDataDir ?? 'memory',
    });
    return pglite;
  }

  try {
    const pgDb = new PostgresDatabase(options.databaseUrl);
    await pgDb.init();
    logger.info('Database initialized using PostgreSQL');
    return pgDb;
  } catch (err) {
    if (options.driver === 'prisma') {
      throw err;
    }
    logger.warn('PostgreSQL server unreachable; falling back to embedded PostgreSQL (PGlite)', {
      reason: err instanceof Error ? err.message : String(err),
    });
    const pglite = new PGliteDatabase(options.pgliteDataDir);
    await pglite.init();
    return pglite;
  }
}
