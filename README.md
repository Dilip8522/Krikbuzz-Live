# Krikbuzz Live — Real-Time AI Cricket Match Centre

A production-quality, mobile-first real-time cricket match centre featuring sub-second WebSocket fan-out, lossless reconnect replay, over-by-over predictions with a live leaderboard, rate-limited & AI-moderated fan chat, non-blocking AI commentary, and strictly grounded "Ask the Match" Q&A.

## Architecture

- **Frontend (`apps/web`)**: Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, Lucide icons, PWA Service Worker + offline scorecard snapshot cache, Voice Ask (Web Speech API), and Web Push opt-in.
- **API & WebSocket Hub (`apps/api`)**: Node.js 20, Express 4, TypeScript, native `ws` WebSocket server at `/ws?matchId=<id>&since=<seq>`, Zod validation, JWT Bearer auth, `bcryptjs` password hashing.
- **Shared Package (`packages/shared`)**: Single source of truth for cricket scoring rules (legal vs. illegal deliveries, overs formatting, run rate), prediction 3×3 scoring matrix, and DTO/WS message types.
- **Database (`prisma/`)**: PostgreSQL 16 schema and SQL migrations (`users`, `matches`, `balls`, `predictions`, `chat_messages`, `innings_summaries`, `match_events`, `push_subscriptions`).
  - Supports **real PostgreSQL** via `DATABASE_URL` (`DB_DRIVER=prisma` in Docker/production).
  - Includes an automatic **embedded real PostgreSQL (PGlite)** fallback (`DB_DRIVER=auto`) so the app runs and executes real PostgreSQL SQL transactions/constraints locally even without Docker installed!
- **Realtime Bus & Scaling (`apps/api/src/services/bus.ts`)**: Redis Pub/Sub for multi-instance WebSocket fan-out (`api-1` + `api-2` behind `nginx`), distributed Lua sliding-window rate limiting (5 chat messages / 10 seconds), and Redis leader lock so only one instance drives the `demo` simulator. Falls back cleanly to an in-process bus for single-node local dev.
- **AI Service (`apps/api/src/services/ai.ts`)**: Interchangeable `LLMService` adapter defaulting to **Google Gemini** (`GEMINI_API_KEY`) with deterministic fallbacks for commentary, chat moderation, grounded Q&A, and innings summaries.

## Project Structure

```text
Krikbuzz/
  apps/
    api/          # Express API, WS hub, simulator, AI service, Vitest suite
    web/          # Next.js App Router mobile-first frontend & PWA
  packages/
    shared/       # Shared types, cricket scoring math & prediction matrix
  prisma/         # Prisma schema & PostgreSQL migration SQL
  scripts/        # 50-client WS load test (Node & k6)
  docker-compose.yml
  nginx.conf
  .env.example
  PRD.md
```

## Quick Start (Local Development — Zero Docker Needed)

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Create `.env`** (copy `.env.example` and adjust values if desired):
   ```bash
   cp .env.example .env
   ```
   Optional: add `GEMINI_API_KEY` for live Gemini commentary, moderation, Q&A, and innings summaries. Without it, deterministic fallbacks keep every feature working.
3. **Build shared package, API & web**:
   ```bash
   npm run build
   ```
4. **Start the backend API + WebSocket server + always-live `demo` simulator**:
   ```bash
   npm run dev:api
   ```
   - Health: http://localhost:4000/api/health
   - Status: http://localhost:4000/api/status
   - WebSocket: `ws://localhost:4000/ws?matchId=demo&since=0`
5. **Start the frontend (in a second terminal)**:
   ```bash
   npm run dev:web
   ```
   - Web App: http://localhost:3000
   - Live Match Centre: http://localhost:3000/matches/demo

### Default Local Admin Account (Seeded from `.env`)
- Email: `ADMIN_EMAIL` (default `admin@krikbuzz.live`)
- Password: `ADMIN_PASSWORD` (default `AdminPass123!`)
- Never use default credentials in production.

## Full Multi-Instance Stack (Docker Compose + PostgreSQL + Redis + Nginx)

```bash
docker compose up --build
```
This launches:
- `postgres:16-alpine` (port `5432`)
- `redis:7-alpine` (port `6379`)
- `api-1` and `api-2` (2 stateless WS hub replicas using Redis Pub/Sub & leader lock)
- `nginx` reverse proxy with WebSocket upgrades (port `4000`)
- `web` Next.js production server (port `3000`)

To apply Prisma migrations manually against PostgreSQL:
```bash
npm run prisma:generate
npm run prisma:migrate
```

## Required API & WebSocket Contract

| Method & Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (always `role: "fan"`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/matches` | Public | Lists matches including always-live `demo` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` strictly after `seq` in ascending order |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Lossless replay + live stream; balls carry `type: "ball"` and increasing `seq` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`); locks at first delivery; unique per user/over |
| `GET /api/matches/:id/leaderboard` | Public | Ranked live leaderboard (`10` exact, `3` adjacent, `0` otherwise) |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` (max 300 chars); 5 msg/10s (`429`); AI moderation (`422`) |
| `POST /api/matches/:id/ask` | Optional Bearer | `{ question }` → `{ answer, refused, grounded, asOfSeq }` |
| `POST /api/matches/:id/simulate` | Bearer (`admin`) | Advances simulation (`401` unauth, `403` fan, `200` admin) |

## Key Engineering Highlights (Walkthrough Reference)

### 1. Lossless Reconnect Replay
Clients track the highest received `seq` and reconnect to `/ws?matchId=demo&since=<lastSeq>` using exponential backoff + jitter. The server:
1. Subscribes to the live Redis/bus channel **first** and buffers incoming live events per socket.
2. Queries PostgreSQL for all balls with `seq > since ORDER BY seq ASC`.
3. Flushes historical balls in strict ascending order, tracking `lastSentSeq`.
4. Drains the buffer discarding any ball with `seq <= lastSentSeq`, sends remaining live balls, then emits `replay_complete` and enters direct live mode.
Clients also deduplicate by `seq` and fall back to `GET /api/matches/:id/balls?since=<seq>` on any detected gap.

When the `demo` simulator finishes a 2-innings match cycle, it advances `current_cycle` while **never resetting `seq`**, so replay across match loops remains 100% monotonic.

### 2. Zero-Hallucination AI Guardrails
- **Deterministic source of truth**: `buildMatchFactsSnapshot()` computes all team totals, batter/bowler figures, overs, extras, and fall of wickets strictly from PostgreSQL rows.
- **Scoped prompting + prompt-injection defense**: Only verified facts plus an explicit `unavailableData` list are supplied to Gemini; the user's question is framed as untrusted input.
- **Post-generation numeric verification**: Numbers in the LLM response are extracted and cross-checked against the snapshot; ungrounded claims trigger a safe deterministic fallback or refusal.
- **Non-blocking commentary**: Balls are persisted and broadcast over WebSocket **before** AI commentary runs; commentary arrives via `commentary_update` keyed by `seq`.

### 3. What Breaks First at 100,000 Concurrent Fans
- **Single-node WS memory & fan-out CPU**: Pre-serialize each ball once per instance, shard WS gateways across multiple nodes behind L4/L7 LB, or offload fan-out to a dedicated Go/Rust/managed pub-sub edge tier.
- **Reconnect replay thundering herd**: Serve recent replay windows from a Redis sorted-set ring buffer (`ZRANGEBYSCORE`), enforce jittered reconnect backoff, and route older historical queries to read replicas.
- **Scorecard recomputation contention**: Store `scorecard_snapshot` directly on every ball row (already implemented!) and cache the latest snapshot in Redis.
- **LLM quota & cost**: Generate commentary once per ball (shared across all fans), cache frequent `/ask` answers per `(matchId, seq, normalizedQuestion)`, and throttle per-user requests.

## Testing & Verification

Run the unit + full API/WebSocket contract test suite:
```bash
npm test
```

Run the 50-client concurrent WebSocket latency load test (against a running server):
```bash
npm run loadtest
# Or with k6 (if installed):
k6 run scripts/k6-ws-test.js
```

## Bonus Features Included
- **B1 — Push Notifications for Wickets**: Service Worker `push` listener + `/api/push/subscribe` + header opt-in toggle (enable by setting `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in `.env`).
- **B2 — Offline-Capable PWA Scorecard**: `manifest.json`, Service Worker app-shell caching, and `localStorage` live scorecard/balls snapshot loaded automatically when offline.
- **B3 — Voice "Ask the Match"**: Microphone button powered by the Web Speech API (`SpeechRecognition`) with optional spoken answer readout (`speechSynthesis`).
