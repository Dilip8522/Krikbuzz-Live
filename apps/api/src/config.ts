import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env if present, then local .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export interface AppConfig {
  port: number;
  nodeEnv: string;
  instanceId: string;
  databaseUrl: string;
  dbDriver: 'auto' | 'prisma' | 'pglite';
  pgliteDataDir: string | null;
  redisUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  geminiApiKey: string;
  geminiModel: string;
  simIntervalMs: number;
  demoOversPerInnings: number;
  demoIntermissionMs: number;
  autoStartSimulator: boolean;
  corsOrigins: string[];
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbDriverRaw = (process.env.DB_DRIVER ?? 'auto').toLowerCase();
  const dbDriver: AppConfig['dbDriver'] =
    dbDriverRaw === 'prisma' || dbDriverRaw === 'pglite' ? dbDriverRaw : 'auto';

  const corsOriginEnv = process.env.CORS_ORIGIN ?? 'http://localhost:3000,http://127.0.0.1:3000';
  const corsOrigins = corsOriginEnv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv: process.env.NODE_ENV ?? 'development',
    instanceId: process.env.INSTANCE_ID ?? `api-${process.pid}`,
    databaseUrl: process.env.DATABASE_URL ?? 'postgresql://krikbuzz:krikbuzz@localhost:5432/krikbuzz?schema=public',
    dbDriver,
    pgliteDataDir: process.env.PGLITE_DATA_DIR ?? path.resolve(__dirname, '../../../.pglite-data'),
    redisUrl: process.env.REDIS_URL ?? '',
    jwtSecret: process.env.JWT_SECRET ?? 'krikbuzz-dev-jwt-secret-change-in-production-min-32',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '24h',
    adminEmail: (process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live').toLowerCase().trim(),
    adminPassword: process.env.ADMIN_PASSWORD ?? 'AdminPass123!',
    adminName: process.env.ADMIN_NAME ?? 'Match Admin',
    geminiApiKey: process.env.GEMINI_API_KEY ?? '',
    geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.0-flash',
    simIntervalMs: Math.max(250, Number(process.env.SIM_INTERVAL_MS ?? 2500)),
    demoOversPerInnings: Math.max(1, Math.min(20, Number(process.env.DEMO_OVERS_PER_INNINGS ?? 5))),
    demoIntermissionMs: Math.max(1000, Number(process.env.DEMO_INTERMISSION_MS ?? 6000)),
    autoStartSimulator: (process.env.AUTO_START_SIMULATOR ?? 'true') !== 'false',
    corsOrigins,
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? '',
    vapidSubject: process.env.VAPID_SUBJECT ?? 'mailto:admin@krikbuzz.live',
    ...overrides,
  };
}
