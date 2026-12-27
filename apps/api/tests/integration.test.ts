import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import type { BallPayload } from '@krikbuzz/shared';
import { loadConfig } from '../src/config.js';
import { createDatabase } from '../src/db/database.js';
import { LocalMemoryBus } from '../src/services/bus.js';
import { HybridGeminiLLMService } from '../src/services/ai.js';
import { createAppRuntime, type AppRuntime } from '../src/app.js';

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function collectBalls(ws: WebSocket, targetCount: number, timeoutMs = 5000): Promise<BallPayload[]> {
  return new Promise((resolve, reject) => {
    const balls: BallPayload[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${targetCount} balls (got ${balls.length})`));
    }, timeoutMs);
    const handler = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString()) as { type: string };
      if (msg.type === 'ball') {
        balls.push(msg as BallPayload);
        if (balls.length >= targetCount) {
          clearTimeout(timer);
          ws.off('message', handler);
          resolve(balls);
        }
      }
    };
    ws.on('message', handler);
  });
}

describe('Krikbuzz Live full API & WebSocket contract', () => {
  let runtime: AppRuntime;
  let baseUrl: string;
  let wsUrl: string;
  let adminToken: string;
  let fanToken: string;
  let fan2Token: string;

  beforeAll(async () => {
    const config = loadConfig({
      port: 0,
      dbDriver: 'pglite',
      pgliteDataDir: null, // isolated in-memory real PostgreSQL (PGlite)
      autoStartSimulator: false,
      demoOversPerInnings: 2,
      adminEmail: 'admin@test.live',
      adminPassword: 'AdminTestPassword1!',
      adminName: 'Test Admin',
      geminiApiKey: '',
    });
    const db = await createDatabase({ driver: 'pglite', databaseUrl: '', pgliteDataDir: null });
    const bus = new LocalMemoryBus();
    const llm = new HybridGeminiLLMService('', 'gemini-2.0-flash');
    runtime = createAppRuntime({ config, db, bus, llm });
    await runtime.auth.seedAdmin();
    await runtime.simulator.ensureDemoMatch();

    await new Promise<void>((resolve) => runtime.server.listen(0, resolve));
    const addr = runtime.server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterAll(async () => {
    await runtime.close();
  });

  it('1. GET /api/health returns { status: "ok" }', async () => {
    const res = await request(runtime.app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('2-5. Signup, duplicate 409, login, and role escalation blocked', async () => {
    const signup = await request(runtime.app).post('/api/auth/signup').send({
      email: 'fan1@test.live',
      password: 'Password123!',
      name: 'Fan One',
      role: 'admin', // Must be ignored!
    });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTruthy();
    expect(signup.body.user.role).toBe('fan');
    fanToken = signup.body.token;

    const dup = await request(runtime.app).post('/api/auth/signup').send({
      email: 'fan1@test.live',
      password: 'Password123!',
      name: 'Fan One Again',
    });
    expect(dup.status).toBe(409);

    const signup2 = await request(runtime.app).post('/api/auth/signup').send({
      email: 'fan2@test.live',
      password: 'Password123!',
      name: 'Fan Two',
    });
    expect(signup2.status).toBe(201);
    fan2Token = signup2.body.token;

    const badLogin = await request(runtime.app).post('/api/auth/login').send({
      email: 'fan1@test.live',
      password: 'WrongPassword!',
    });
    expect(badLogin.status).toBe(401);

    const adminLogin = await request(runtime.app).post('/api/auth/login').send({
      email: 'admin@test.live',
      password: 'AdminTestPassword1!',
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');
    adminToken = adminLogin.body.token;

    const badJwt = await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badJwt.status).toBe(401);
  });

  it('6-7. RBAC: fan blocked from /simulate (403), admin allowed (200)', async () => {
    const fanSim = await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanSim.status).toBe(403);

    const matchesRes = await request(runtime.app).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches.some((m: { id: string }) => m.id === 'demo')).toBe(true);
  });

  it('8-13. Predictions locking, uniqueness, illegal ball handling, scoring & leaderboard', async () => {
    // Submit predictions for innings 1, over 1 BEFORE any ball is bowled
    const p1 = await request(runtime.app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(p1.status).toBe(201);

    // Duplicate prediction rejected with 409
    const p1Dup = await request(runtime.app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(p1Dup.status).toBe(409);

    // Second fan predicts adjacent bucket 0-5
    const p2 = await request(runtime.app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(p2.status).toBe(201);

    // First delivery is a WIDE (illegal) -> seq=1, runs=1, overs still 0.0, over 1 MUST lock!
    const wideRes = await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 0, extraRuns: 1, extraType: 'wide', isWicket: false });
    expect(wideRes.status).toBe(200);
    expect(wideRes.body.ball.seq).toBe(1);
    expect(wideRes.body.ball.isLegal).toBe(false);
    expect(wideRes.body.scorecard.overs).toBe('0.0');
    expect(wideRes.body.scorecard.runs).toBe(1);

    // Trying to predict over 1 AFTER the wide must be locked (409)
    const latePred = await request(runtime.app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(latePred.status).toBe(409);

    // Bowl 6 legal deliveries totalling 7 more runs -> over 1 total = 1 (wide) + 7 = 8 (bucket "6-10")
    // fan1 predicted "6-10" -> 10 pts; fan2 predicted "0-5" -> 3 pts
    const runsPlan = [4, 1, 0, 2, 0, 0];
    for (const r of runsPlan) {
      const res = await request(runtime.app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: r, extraRuns: 0, extraType: 'none', isWicket: false });
      expect(res.status).toBe(200);
    }

    const lb = await request(runtime.app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard).toHaveLength(2);
    expect(lb.body.leaderboard[0].name).toBe('Fan One');
    expect(lb.body.leaderboard[0].points).toBe(10);
    expect(lb.body.leaderboard[0].exactHits).toBe(1);
    expect(lb.body.leaderboard[1].name).toBe('Fan Two');
    expect(lb.body.leaderboard[1].points).toBe(3);

    // Balls REST replay since seq=3 -> should return seq 4, 5, 6, 7
    const ballsSince = await request(runtime.app).get('/api/matches/demo/balls?since=3');
    expect(ballsSince.status).toBe(200);
    expect(ballsSince.body.balls.map((b: BallPayload) => b.seq)).toEqual([4, 5, 6, 7]);
  });

  it('14-16. WebSocket live broadcast + lossless reconnect replay without gaps/dupes', async () => {
    const ws1 = new WebSocket(`${wsUrl}?matchId=demo&since=4`);
    const replayedPromise = collectBalls(ws1, 3); // seq 5, 6, 7
    await waitForOpen(ws1);
    const replayed = await replayedPromise;
    expect(replayed.map((b) => b.seq)).toEqual([5, 6, 7]);

    // Disconnect ws1, simulate 2 balls (seq 8, 9), reconnect with since=7 and keep live for seq 10
    ws1.close();
    await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 6, extraRuns: 0, extraType: 'none', isWicket: false });
    await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 0, extraRuns: 0, extraType: 'none', isWicket: true, wicketType: 'bowled' });

    const ws2 = new WebSocket(`${wsUrl}?matchId=demo&since=7`);
    const catchupAndLive = collectBalls(ws2, 3); // 8, 9 (replay) + 10 (live)
    await waitForOpen(ws2);

    // Emit live ball seq 10 while/after ws2 connects
    await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 1, extraRuns: 0, extraType: 'none', isWicket: false });

    const received = await catchupAndLive;
    expect(received.map((b) => b.seq)).toEqual([8, 9, 10]);
    ws2.close();
  });

  it('21-22. Chat moderation (422), benign banter (201) and rate limit (429)', async () => {
    // Abusive message -> 422
    const abusive = await request(runtime.app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'You are a fucking idiot' });
    expect(abusive.status).toBe(422);

    // Note: rate limiter counts the attempt above; test fresh fan2 for clean 5 allowed + 6th 429
    for (let i = 1; i <= 5; i++) {
      const ok = await request(runtime.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ text: `Great shot #${i}! What a thriller!` });
      expect(ok.status).toBe(201);
    }

    const sixth = await request(runtime.app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ text: 'One more message too fast!' });
    expect(sixth.status).toBe(429);
  });

  it('24-25. Ask the Match answers grounded stats and refuses out-of-scope', async () => {
    const scoreAsk = await request(runtime.app)
      .post('/api/matches/demo/ask')
      .send({ question: 'How many runs have been scored and what is the run rate?' });
    expect(scoreAsk.status).toBe(200);
    expect(scoreAsk.body.answer).toContain('15');
    expect(scoreAsk.body.refused).toBe(false);

    const weatherAsk = await request(runtime.app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the weather in Mumbai right now?' });
    expect(weatherAsk.status).toBe(200);
    expect(weatherAsk.body.refused).toBe(true);
  });

  it('Demo cycle rollover keeps seq strictly monotonic', async () => {
    // Bowl out innings 1 (2 overs = 12 legal; already 9 legal bowled in inn 1) + 2 overs of inn 2
    for (let i = 0; i < 3; i++) {
      await request(runtime.app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: 1, extraRuns: 0, extraType: 'none', isWicket: false });
    }
    // Now innings 2 starts
    const inn2First = await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 2, extraRuns: 0, extraType: 'none', isWicket: false });
    expect(inn2First.body.ball.innings).toBe(2);
    const seqBeforeRoll = inn2First.body.ball.seq;

    // Chase target quickly with sixes
    for (let i = 0; i < 4; i++) {
      const r = await request(runtime.app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: 6, extraRuns: 0, extraType: 'none', isWicket: false });
      if (r.body.matchEnded) break;
    }

    // Next simulate starts Cycle 2 while keeping seq > seqBeforeRoll!
    const nextCycleBall = await request(runtime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 4, extraRuns: 0, extraType: 'none', isWicket: false });
    expect(nextCycleBall.status).toBe(200);
    expect(nextCycleBall.body.ball.cycleId).toBe(2);
    expect(nextCycleBall.body.ball.seq).toBeGreaterThan(seqBeforeRoll);
    expect(nextCycleBall.body.ball.innings).toBe(1);
    expect(nextCycleBall.body.ball.scorecard.battingTeam).toBe('IND');
    expect(nextCycleBall.body.ball.scorecard.bowlingTeam).toBe('AUS');
    // Verify Cycle 2 ball 1 has IND batter and AUS bowler (not stale Cycle 1 inn 2 teams)
    expect(['R. Sharma', 'S. Gill', 'V. Kohli', 'S. Yadav']).toContain(nextCycleBall.body.ball.batter);
    expect(['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell']).toContain(nextCycleBall.body.ball.bowler);

    // Wait briefly for async commentary & innings summaries to persist
    await new Promise((r) => setTimeout(r, 200));
    const ballCheck = await request(runtime.app).get('/api/matches/demo/balls?since=0');
    expect(ballCheck.body.balls[0].commentary).toBeTruthy();

    // Verify innings summaries generated for cycle 1 (both innings, 3 highlights each)
    const cycle1Summaries = await runtime.repos.getInningsSummaries('demo', 1);
    expect(cycle1Summaries.length).toBeGreaterThanOrEqual(2);
    expect(cycle1Summaries[0].highlights).toHaveLength(3);
    expect(cycle1Summaries[1].highlights).toHaveLength(3);
    expect(cycle1Summaries[0].summary).toContain('IND');
    expect(cycle1Summaries[1].summary).toContain('AUS');
  });

  it('Non-blocking AI commentary never delays WS ball delivery', async () => {
    const slowConfig = loadConfig({
      port: 0,
      dbDriver: 'pglite',
      pgliteDataDir: null,
      autoStartSimulator: false,
      adminEmail: 'slowadmin@test.live',
      adminPassword: 'SlowPassword1!',
    });
    const slowDb = await createDatabase({ driver: 'pglite', databaseUrl: '', pgliteDataDir: null });
    const slowBus = new LocalMemoryBus();
    const slowLlm = {
      generateBallCommentary: async () => {
        await new Promise((r) => setTimeout(r, 1500));
        return 'Delayed commentary line.';
      },
      moderateChat: async () => ({ allowed: true, category: 'safe' as const, reason: 'ok', provider: 'fallback' as const }),
      askTheMatch: async (_q: string, facts: { asOfSeq: number }) => ({
        answer: 'ok', refused: false, grounded: true, asOfSeq: facts.asOfSeq, provider: 'deterministic' as const,
      }),
      generateInningsSummary: async () => ({
        summary: 'done', highlights: ['a', 'b', 'c'] as [string, string, string], provider: 'fallback' as const,
      }),
    };
    const slowRuntime = createAppRuntime({ config: slowConfig, db: slowDb, bus: slowBus, llm: slowLlm });
    await slowRuntime.auth.seedAdmin();
    await slowRuntime.simulator.ensureDemoMatch();
    await new Promise<void>((resolve) => slowRuntime.server.listen(0, resolve));
    const port = (slowRuntime.server.address() as { port: number }).port;

    const loginRes = await request(slowRuntime.app)
      .post('/api/auth/login')
      .send({ email: 'slowadmin@test.live', password: 'SlowPassword1!' });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    await waitForOpen(ws);

    const t0 = Date.now();
    const ballPromise = collectBalls(ws, 1, 2000);
    await request(slowRuntime.app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${loginRes.body.token}`)
      .send({ runsOffBat: 4, extraRuns: 0, extraType: 'none', isWicket: false });
    const [ball] = await ballPromise;
    const elapsedMs = Date.now() - t0;

    expect(ball.seq).toBe(1);
    expect(elapsedMs).toBeLessThan(800); // Well below 1.5s LLM delay!
    ws.close();
    await slowRuntime.close();
  });

  it('Uses baseUrl for quick direct HTTP health check', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const json = (await res.json()) as { status: string };
    expect(json.status).toBe('ok');
  });
});
