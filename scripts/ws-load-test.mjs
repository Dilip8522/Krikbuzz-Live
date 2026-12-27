/**
 * 50-Client Concurrent WebSocket Fan-Out & Latency Load Test
 * Usage: node scripts/ws-load-test.mjs [apiBaseUrl] [clients] [ballsToMeasure]
 */
import WebSocket from 'ws';

const API_BASE = process.argv[2] ?? 'http://127.0.0.1:4000';
const WS_URL = API_BASE.replace(/^http/, 'ws') + '/ws';
const NUM_CLIENTS = Number(process.argv[3] ?? 50);
const TARGET_BALLS = Number(process.argv[4] ?? 3);

async function getAdminToken() {
  const email = process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live';
  const password = process.env.ADMIN_PASSWORD ?? 'AdminPass123!';
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.token;
}

async function getLatestSeq() {
  const res = await fetch(`${API_BASE}/api/matches`);
  const data = await res.json();
  const demo = data.matches.find((m) => m.id === 'demo');
  return demo ? Number(demo.lastSeq) : 0;
}

async function main() {
  const startSeq = await getLatestSeq();
  const adminToken = await getAdminToken();
  console.log(`[loadtest] Starting ${NUM_CLIENTS} concurrent WS clients on ${WS_URL}?matchId=demo&since=${startSeq}`);

  const sendTimes = new Map();
  const latenciesMs = [];
  const receivedPerClient = new Array(NUM_CLIENTS).fill(0);
  const seqSets = Array.from({ length: NUM_CLIENTS }, () => new Set());
  const sockets = [];

  await new Promise((resolve, reject) => {
    let openCount = 0;
    const timeout = setTimeout(() => reject(new Error(`Only ${openCount}/${NUM_CLIENTS} clients opened`)), 15000);

    for (let i = 0; i < NUM_CLIENTS; i++) {
      const ws = new WebSocket(`${WS_URL}?matchId=demo&since=${startSeq}`);
      sockets.push(ws);

      ws.on('open', () => {
        openCount += 1;
        if (openCount === NUM_CLIENTS) {
          clearTimeout(timeout);
          resolve();
        }
      });

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball' && msg.seq > startSeq) {
          const arrival = Date.now();
          if (!seqSets[i].has(msg.seq)) {
            seqSets[i].add(msg.seq);
            receivedPerClient[i] += 1;
            const emittedAt = sendTimes.get(msg.seq) ?? Date.parse(msg.timestamp);
            if (!Number.isNaN(emittedAt)) {
              latenciesMs.push(Math.max(0, arrival - emittedAt));
            }
          }
        }
      });

      ws.on('error', (err) => {
        console.error(`[client ${i}] error:`, err.message);
      });
    }
  });

  console.log(`[loadtest] All ${NUM_CLIENTS} clients connected. Waiting for ${TARGET_BALLS} balls...`);

  // Trigger deterministic balls if we have admin credentials so test finishes fast
  const expectedSeqs = [];
  if (adminToken) {
    for (let b = 0; b < TARGET_BALLS; b++) {
      const t0 = Date.now();
      const res = await fetch(`${API_BASE}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (json.ball?.seq) {
        sendTimes.set(json.ball.seq, t0);
        expectedSeqs.push(json.ball.seq);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  // Wait until all clients receive at least TARGET_BALLS
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const done = receivedPerClient.every((c) => c >= TARGET_BALLS);
    if (done) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  for (const ws of sockets) ws.close();

  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const totalExpected = NUM_CLIENTS * TARGET_BALLS;
  const totalDelivered = receivedPerClient.reduce((a, b) => a + Math.min(b, TARGET_BALLS), 0);
  const allComplete = receivedPerClient.every((c) => c >= TARGET_BALLS);

  const report = {
    clients: NUM_CLIENTS,
    ballsMeasured: TARGET_BALLS,
    expectedDeliveries: totalExpected,
    actualDeliveries: totalDelivered,
    missingDeliveries: totalExpected - totalDelivered,
    latencyMs: { p50, p95, p99, max },
    underOneSecondPass: max < 1000 && allComplete,
    expectedSeqs,
  };

  console.log('[loadtest] RESULT:', JSON.stringify(report, null, 2));
  if (!report.underOneSecondPass) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[loadtest] FAILED:', err);
  process.exit(1);
});
