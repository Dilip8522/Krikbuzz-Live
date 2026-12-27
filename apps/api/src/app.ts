import http from 'node:http';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { z } from 'zod';
import type { MatchSummary } from '@krikbuzz/shared';
import type { AppConfig } from './config.js';
import type { Database } from './db/database.js';
import { isUniqueViolation, mapUser, Repositories } from './db/repositories.js';
import type { RealtimeBus } from './services/bus.js';
import { AuthService } from './services/auth.js';
import type { LLMService } from './services/ai.js';
import { MatchEngine } from './services/matchEngine.js';
import { BallSimulator } from './services/simulator.js';
import { MatchWsHub } from './services/wsHub.js';
import { PushService } from './services/push.js';
import { buildMatchFactsSnapshot, computeScorecardFromBalls } from './services/matchStats.js';
import { logger } from './logger.js';

const signupSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(128),
});

const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(300, 'Message max length is 300 characters'),
});

const askSchema = z.object({
  question: z.string().trim().min(2, 'Question is too short').max(300, 'Question is too long'),
});

const simulateSchema = z
  .object({
    count: z.coerce.number().int().min(1).max(12).optional(),
    runsOffBat: z.coerce.number().int().min(0).max(6).optional(),
    extraRuns: z.coerce.number().int().min(0).max(5).optional(),
    extraType: z.enum(['none', 'wide', 'noball', 'bye', 'legbye']).optional(),
    isWicket: z.boolean().optional(),
    wicketType: z.string().max(40).nullable().optional(),
    batter: z.string().max(80).optional(),
    bowler: z.string().max(80).optional(),
  })
  .optional();

const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

export interface AppRuntime {
  app: express.Express;
  server: http.Server;
  repos: Repositories;
  auth: AuthService;
  engine: MatchEngine;
  simulator: BallSimulator;
  wsHub: MatchWsHub;
  push: PushService;
  close(): Promise<void>;
}

export function createAppRuntime(deps: {
  config: AppConfig;
  db: Database;
  bus: RealtimeBus;
  llm: LLMService;
}): AppRuntime {
  const { config, db, bus, llm } = deps;
  const repos = new Repositories(db);
  const auth = new AuthService(config, repos);
  const push = new PushService(config, repos);
  const engine = new MatchEngine(repos, bus, llm, push);
  const simulator = new BallSimulator(config, repos, bus, engine);

  const app = express();
  const server = http.createServer(app);
  const wsHub = new MatchWsHub(server, repos, bus);

  app.use(helmet({ crossOriginResourcePolicy: false }));
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) {
          return cb(null, true);
        }
        if (config.nodeEnv !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
          return cb(null, true);
        }
        return cb(new Error('Origin not allowed by CORS'));
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '64kb' }));

  // Lightweight request logging
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      logger.debug('HTTP request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - start,
      });
    });
    next();
  });

  // ---- Health ----
  app.get('/api/health', async (_req: Request, res: Response) => {
    const dbOk = await db.healthCheck();
    if (!dbOk) {
      res.status(503).json({ status: 'error', database: 'unreachable' });
      return;
    }
    res.json({
      status: 'ok',
    });
  });

  app.get('/api/status', async (_req: Request, res: Response) => {
    const dbOk = await db.healthCheck();
    res.json({
      status: dbOk ? 'ok' : 'degraded',
      instanceId: config.instanceId,
      dbDriver: db.driver,
      busMode: bus.mode,
      wsClients: wsHub.getActiveClientCount(),
      aiProvider: config.geminiApiKey ? 'gemini' : 'deterministic-fallback',
      pushEnabled: push.enabled,
    });
  });

  // ---- Auth (M1) ----
  app.post('/api/auth/signup', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid signup data', details: parsed.error.flatten().fieldErrors });
        return;
      }
      const email = parsed.data.email.toLowerCase().trim();
      const existing = await repos.findUserByEmail(email);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      const passwordHash = await auth.hashPassword(parsed.data.password);
      // Public signup ALWAYS assigns role = "fan" (ignores any role passed in request body)
      const user = await repos.createUser({
        email,
        passwordHash,
        name: parsed.data.name,
        role: 'fan',
      });
      const token = auth.signToken(user);
      res.status(201).json({ token, user: mapUser(user) });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      next(err);
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid login credentials format' });
        return;
      }
      const user = await repos.findUserByEmail(parsed.data.email);
      if (!user) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const ok = await auth.verifyPassword(parsed.data.password, user.password_hash);
      if (!ok) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const token = auth.signToken(user);
      res.status(200).json({ token, user: mapUser(user) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', auth.requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await repos.findUserById(req.user!.sub);
      if (!user) {
        res.status(401).json({ error: 'User no longer exists' });
        return;
      }
      res.json({ user: mapUser(user) });
    } catch (err) {
      next(err);
    }
  });

  // ---- Matches & Balls (M2) ----
  app.get('/api/matches', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await repos.listMatches();
      const matches: MatchSummary[] = await Promise.all(
        rows.map(async (m) => {
          const cycleBalls = await repos.getBallsForCycle(m.id, Number(m.current_cycle));
          const scorecard = computeScorecardFromBalls(m, cycleBalls);
          return {
            id: m.id,
            title: m.title,
            teamA: m.team_a,
            teamB: m.team_b,
            oversPerInnings: Number(m.overs_per_innings),
            currentCycle: Number(m.current_cycle),
            lastSeq: Number(m.last_seq),
            status: m.status,
            scorecard,
          };
        }),
      );
      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await repos.findMatchById(matchId);
      if (!match) {
        res.status(404).json({ error: `Match '${matchId}' not found` });
        return;
      }
      const cycleBalls = await repos.getBallsForCycle(matchId, Number(match.current_cycle));
      const facts = buildMatchFactsSnapshot(match, cycleBalls);
      const [summaries, chat, leaderboard] = await Promise.all([
        repos.getInningsSummaries(matchId, Number(match.current_cycle)),
        repos.getRecentChat(matchId, 50),
        repos.getLeaderboard(matchId),
      ]);
      res.json({
        match: {
          id: match.id,
          title: match.title,
          teamA: match.team_a,
          teamB: match.team_b,
          oversPerInnings: Number(match.overs_per_innings),
          currentCycle: Number(match.current_cycle),
          lastSeq: Number(match.last_seq),
          status: match.status,
          scorecard: facts.scorecard,
        },
        facts,
        summaries,
        chat,
        leaderboard,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id/balls', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await repos.findMatchById(matchId);
      if (!match) {
        res.status(404).json({ error: `Match '${matchId}' not found` });
        return;
      }
      const sinceRaw = req.query.since;
      let since = 0;
      if (sinceRaw !== undefined && sinceRaw !== '') {
        const parsed = Number(sinceRaw);
        if (!Number.isInteger(parsed) || parsed < 0) {
          res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer' });
          return;
        }
        since = parsed;
      }
      const balls = await repos.getBallsSince(matchId, since, 500);
      res.json({ balls });
    } catch (err) {
      next(err);
    }
  });

  // ---- Predictions & Leaderboard (M4) ----
  app.post(
    '/api/matches/:id/predictions',
    auth.requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await repos.findMatchById(matchId);
        if (!match) {
          res.status(404).json({ error: `Match '${matchId}' not found` });
          return;
        }
        const parsed = predictionSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'Invalid prediction. Provide innings (1|2), over (>=1), and bucket ("0-5"|"6-10"|"11+").',
            details: parsed.error.flatten().fieldErrors,
          });
          return;
        }
        const { innings, over, bucket } = parsed.data;
        if (over > Number(match.overs_per_innings)) {
          res.status(400).json({
            error: `Over must be between 1 and ${match.overs_per_innings} for this match`,
          });
          return;
        }

        const cycleId = Number(match.current_cycle);
        const cycleBalls = await repos.getBallsForCycle(matchId, cycleId);
        const scorecard = computeScorecardFromBalls(match, cycleBalls);

        // Lock rule: rejected if target over has already started (any delivery recorded, legal OR illegal)
        // or if innings has already progressed past it
        if (innings < scorecard.innings) {
          res.status(409).json({ error: 'Over is locked: innings already completed' });
          return;
        }

        const overStarted = cycleBalls.some(
          (b) => Number(b.innings) === innings && Number(b.over_number) === over,
        );
        if (overStarted) {
          res.status(409).json({ error: 'Over is locked: first delivery has already been bowled' });
          return;
        }

        const maxLegal = Number(match.overs_per_innings) * 6;
        if (
          innings === scorecard.innings &&
          (scorecard.wickets >= 10 || scorecard.legalBalls >= maxLegal)
        ) {
          res.status(409).json({ error: 'Over is locked: innings has already ended' });
          return;
        }

        const prediction = await repos.createPrediction({
          matchId,
          cycleId,
          userId: req.user!.sub,
          innings,
          over,
          bucket,
        });
        res.status(201).json({ prediction });
      } catch (err) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: 'You have already submitted a prediction for this over' });
          return;
        }
        next(err);
      }
    },
  );

  app.get(
    '/api/matches/:id/predictions/me',
    auth.requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await repos.findMatchById(matchId);
        if (!match) {
          res.status(404).json({ error: `Match '${matchId}' not found` });
          return;
        }
        const predictions = await repos.getUserPredictions(
          matchId,
          req.user!.sub,
          Number(match.current_cycle),
        );
        res.json({ predictions });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/matches/:id/leaderboard', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await repos.findMatchById(matchId);
      if (!match) {
        res.status(404).json({ error: `Match '${matchId}' not found` });
        return;
      }
      const leaderboard = await repos.getLeaderboard(matchId);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  // ---- Fan Chat (M5) ----
  app.get('/api/matches/:id/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await repos.findMatchById(matchId);
      if (!match) {
        res.status(404).json({ error: `Match '${matchId}' not found` });
        return;
      }
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)));
      const messages = await repos.getRecentChat(matchId, limit);
      res.json({ messages });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/matches/:id/chat',
    auth.requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await repos.findMatchById(matchId);
        if (!match) {
          res.status(404).json({ error: `Match '${matchId}' not found` });
          return;
        }
        const parsed = chatSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid chat message',
          });
          return;
        }

        // Rate limit: 5 messages per 10 seconds per user
        const rl = await bus.checkRateLimit(`chat:${matchId}:${req.user!.sub}`, 5, 10000);
        if (!rl.allowed) {
          res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
          res.status(429).json({
            error: 'Rate limit exceeded: max 5 messages per 10 seconds',
            retryAfterMs: rl.retryAfterMs,
          });
          return;
        }

        // AI moderation before persisting to public feed or broadcasting
        const mod = await llm.moderateChat(parsed.data.text);
        if (!mod.allowed) {
          await repos.saveChatMessage({
            matchId,
            userId: req.user!.sub,
            userName: req.user!.name,
            text: parsed.data.text,
            status: 'blocked',
            moderationReason: `${mod.category}: ${mod.reason}`,
          });
          res.status(422).json({
            error: 'Message blocked by moderation',
            category: mod.category,
            reason: mod.reason,
          });
          return;
        }

        const message = await repos.saveChatMessage({
          matchId,
          userId: req.user!.sub,
          userName: req.user!.name,
          text: parsed.data.text,
          status: 'approved',
        });

        await bus.publish(matchId, {
          type: 'chat',
          matchId,
          message,
        });

        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    },
  );

  // ---- Ask the Match (M6b) ----
  app.post(
    '/api/matches/:id/ask',
    auth.optionalAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await repos.findMatchById(matchId);
        if (!match) {
          res.status(404).json({ error: `Match '${matchId}' not found` });
          return;
        }
        const parsed = askSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question' });
          return;
        }

        const rlKey = req.user ? `ask:${req.user.sub}` : `ask:ip:${req.ip ?? 'anon'}`;
        const rl = await bus.checkRateLimit(rlKey, 20, 60000);
        if (!rl.allowed) {
          res.status(429).json({
            error: 'Too many questions. Please wait a moment.',
            retryAfterMs: rl.retryAfterMs,
          });
          return;
        }

        const cycleBalls = await repos.getBallsForCycle(matchId, Number(match.current_cycle));
        const facts = buildMatchFactsSnapshot(match, cycleBalls);
        const result = await llm.askTheMatch(parsed.data.question, facts);

        res.status(200).json({
          answer: result.answer,
          refused: result.refused,
          grounded: result.grounded,
          asOfSeq: result.asOfSeq,
          provider: result.provider,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // ---- Admin-Only Simulate Endpoint ----
  app.post(
    '/api/matches/:id/simulate',
    auth.requireAuth,
    auth.requireRole('admin'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await repos.findMatchById(matchId);
        if (!match) {
          res.status(404).json({ error: `Match '${matchId}' not found` });
          return;
        }
        const parsed = simulateSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid simulate parameters' });
          return;
        }
        const opts = parsed.data;
        const count = opts?.count ?? 1;

        const override =
          opts &&
          (opts.runsOffBat !== undefined ||
            opts.extraRuns !== undefined ||
            opts.extraType !== undefined ||
            opts.isWicket !== undefined)
            ? {
                ...(opts.runsOffBat !== undefined ? { runsOffBat: opts.runsOffBat } : {}),
                ...(opts.extraRuns !== undefined ? { extraRuns: opts.extraRuns } : {}),
                ...(opts.extraType !== undefined ? { extraType: opts.extraType } : {}),
                ...(opts.isWicket !== undefined ? { isWicket: opts.isWicket } : {}),
                ...(opts.wicketType !== undefined ? { wicketType: opts.wicketType } : {}),
                ...(opts.batter !== undefined ? { batter: opts.batter } : {}),
                ...(opts.bowler !== undefined ? { bowler: opts.bowler } : {}),
              }
            : undefined;

        let lastResult;
        for (let i = 0; i < count; i++) {
          lastResult = await simulator.stepOnce(matchId, override);
        }

        res.status(200).json({
          ball: lastResult!.ball,
          scorecard: lastResult!.ball.scorecard,
          inningsEnded: lastResult!.inningsEnded,
          matchEnded: lastResult!.matchEnded,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // ---- Bonus B1: Web Push ----
  app.get('/api/push/vapid-public-key', (_req: Request, res: Response) => {
    res.json({ enabled: push.enabled, publicKey: push.getPublicKey() });
  });

  app.post('/api/push/subscribe', auth.requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = pushSubscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid push subscription' });
        return;
      }
      await repos.upsertPushSubscription({
        userId: req.user!.sub,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
      });
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/push/subscribe', auth.requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
      if (!endpoint) {
        res.status(400).json({ error: 'endpoint required' });
        return;
      }
      await repos.deletePushSubscription(endpoint, req.user!.sub);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ---- 404 & Error Handler ----
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number })?.status ?? 500;
    const message = status >= 500 ? 'Internal server error' : err instanceof Error ? err.message : 'Request failed';
    if (status >= 500) {
      logger.error('Unhandled API error', {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    res.status(status).json({ error: message });
  });

  return {
    app,
    server,
    repos,
    auth,
    engine,
    simulator,
    wsHub,
    push,
    async close() {
      simulator.stop();
      wsHub.close();
      await new Promise<void>((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
      });
      await bus.close();
      await db.close();
    },
  };
}
