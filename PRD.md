# Product Requirements Document (PRD): Krikbuzz Live

| Field | Value |
| --- | --- |
| **Product** | Krikbuzz Live — Real-Time AI Cricket Match Centre |
| **Status** | Draft — Ready for Review & Build Kickoff |
| **Version** | 1.0 |
| **Target Audience** | Mobile-first cricket fans (primary) & Match Admins (secondary) |
| **Demo Match ID** | `demo` (always live, ≥ 1 ball every 3s, loops forever) |
| **Primary Stack (Recommended)** | React/Next.js (TypeScript, Tailwind CSS) · Node.js (Express/Fastify, TypeScript, `ws`) · PostgreSQL · Redis · Gemini API (pluggable LLM adapter) |

---

## 1. Overview & Problem Statement

India watches cricket on mobile phones over variable networks. During a live match, large numbers of fans open the same match screen simultaneously and expect:

1. **Instant updates**: Every delivery reaches all connected fans in **under 1 second**.
2. **Zero missed balls**: A fan who loses connectivity catches up with every missed delivery in exact order before resuming live updates.
3. **Rich, trustworthy engagement**: Live scoreboard, ball-by-ball feed, over-by-over predictions with a live leaderboard, moderated fan chat, non-blocking AI commentary, and strictly grounded "Ask the match" Q&A.

### Product Goals
- Satisfy 100% of the mandatory functional contract and evaluation checklist (100 base points + up to 30 bonus points).
- Maintain strict data correctness (legal vs. illegal deliveries, monotonic sequencing, race-safe predictions, zero-hallucination AI stats).
- Run reliably out of the box with an always-live `demo` match and clean horizontal scalability across 2 WebSocket instances.

### Non-Goals (v1)
- Live third-party licensed cricket feeds (replaced by the built-in ball simulator).
- Real-money wagering, payments, or fantasy team salary-cap leagues.
- Multi-region active-active database replication (documented as a 100k-fan scaling step, not built in v1).
- Native iOS/Android binaries (served via responsive mobile-first web app + optional installable PWA).

---

## 2. Personas & Roles

| Role | Description | Permissions |
| --- | --- | --- |
| **Fan (`fan`)** | Default role assigned on signup. Watches live matches on phone or desktop. | View matches/scorecard/balls, subscribe to `/ws`, submit predictions, view leaderboard, post in fan chat (rate-limited & moderated), query "Ask the match", opt into push alerts (bonus). |
| **Admin (`admin`)** | Match operator / evaluator controlling match simulation. | All `fan` permissions plus `POST /api/matches/:id/simulate` to trigger/advance simulated deliveries. |
| **Guest (unauthenticated)** | Visitor who has not signed in yet. | Public read access to `GET /api/health`, `GET /api/matches`, `GET /api/matches/:id/balls`, `GET /api/matches/:id/leaderboard`, and live `/ws` viewing. Prompted to sign in for predictions, chat, and Q&A (or configurable per policy — see Section 13). |

---

## 3. System Architecture

### Recommended Tech Stack
- **Web Client (`apps/web`)**: Next.js (App Router) or React + Vite, TypeScript, Tailwind CSS, TanStack Query (or lightweight fetch state), native `WebSocket` API with custom reconnect/replay hook.
- **API & WebSocket Hub (`apps/api`)**: Node.js 20+, Express (or Fastify), TypeScript, `ws` library (low-overhead native WebSockets matching `/ws`), Zod for request validation.
- **Database**: PostgreSQL 16 (via Prisma or Drizzle ORM) for durable storage of users, matches, sequenced balls, predictions, chat messages, and innings summaries.
- **Pub/Sub & Ephemeral State**: Redis 7 for cross-instance WebSocket fan-out (G1), distributed sliding-window chat rate limiting, and simulator leader election.
- **LLM Integration**: Provider-agnostic `LLMService` interface defaulting to **Gemini** (swappable via env for Groq, OpenRouter, or Bedrock) with timeouts and safe deterministic fallbacks so live play never stalls.
- **Containerization**: Docker Compose spinning up `postgres`, `redis`, `api-1`, `api-2`, `nginx` (reverse proxy with WebSocket upgrade), and `web`.

```mermaid
flowchart LR
    Client["Mobile / Desktop Web Client"] -->|HTTP REST| Proxy["Nginx / Reverse Proxy"]
    Client -->|WS /ws?matchId&since| Proxy

    Proxy --> API1["API + WS Hub #1"]
    Proxy --> API2["API + WS Hub #2 (G1)"]

    API1 <-->|Pub/Sub & Rate Limits| Redis[("Redis 7")]
    API2 <-->|Pub/Sub & Rate Limits| Redis

    API1 <--> PG[("PostgreSQL 16")]
    API2 <--> PG

    Sim["Ball Simulator (Leader Lock)"] -->|Persist Ball + Tx| PG
    Sim -->|Publish ball event| Redis
    Sim -->|Enqueue commentary / summary| AI["Async AI Worker (LLMService)"]
    AI -->|Structured Facts Only| PG
    AI -->|commentary_update / innings_summary| Redis

    API1 --> AI
    API2 --> AI
```

---

## 4. Required API & WebSocket Contract

All required endpoints must strictly honor the evaluation contract.

### 4.1 REST Endpoints

| Method & Path | Auth | Request Body / Query | Success Response | Key Error Codes |
| --- | --- | --- | --- | --- |
| `GET /api/health` | Public | — | `200 { "status": "ok" }` | `503` if DB unreachable (optional detail) |
| `POST /api/auth/signup` | Public | `{ "email", "password", "name" }` | `201 { "token": "<jwt>", "user": { "id", "email", "name", "role": "fan" } }` | `400` invalid input, `409` email exists |
| `POST /api/auth/login` | Public | `{ "email", "password" }` | `200 { "token": "<jwt>", "user": { "id", "email", "name", "role" } }` | `400` invalid input, `401` bad credentials |
| `GET /api/matches` | Public | — | `200 { "matches": [ ... ] }` (always includes `id: "demo"`) | — |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Query `since` integer (default `0`) | `200 { "balls": [ ... ] }` all balls with `seq > since` ordered ASC | `400` invalid `since`, `404` unknown match |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{ "innings": 1\|2, "over": int>=1, "bucket": "0-5"\|"6-10"\|"11+" }` | `201 { "prediction": { ... } }` | `400` invalid bucket/over, `401`, `404`, `409` locked or duplicate |
| `GET /api/matches/:id/leaderboard` | Public | Optional pagination | `200 { "leaderboard": [ { "rank", "userId", "name", "points", "exactHits", "totalPredictions" } ] }` | `404` unknown match |
| `POST /api/matches/:id/chat` | Bearer (`fan`/`admin`) | `{ "text": string (1–300 chars) }` | `201 { "message": { "id", "matchId", "userId", "userName", "text", "createdAt" } }` | `400` invalid text, `401`, `404`, `422` blocked by AI moderation, `429` rate limited |
| `POST /api/matches/:id/ask` | Bearer or Public* | `{ "question": string }` | `200 { "answer": "..." }` (plus optional `"refused": bool`, `"asOfSeq": int`) | `400` empty/too long, `404`, `429` |
| `POST /api/matches/:id/simulate` | Bearer (`admin` only) | Optional `{ "count"?: int, "outcome"?: {...} }` | `200 { "ball": { ... }, "scorecard": { ... } }` | `401` unauth, `403` role != `admin`, `404` |

*\*Note: Check auth expectation for `POST /api/matches/:id/ask` before implementation — recommended to accept valid Bearer tokens and optionally allow rate-limited guest queries or require auth consistently across interactive endpoints (see Section 13).*

Additional helpful endpoints (non-breaking):
- `GET /api/matches/:id` — full match state including current scorecard, innings summaries, latest predictions window, and recent chat history.
- `GET /api/matches/:id/chat?limit=50` — initial chat history hydration.
- `GET /api/matches/:id/predictions/me` — authenticated user's predictions & scored results.
- `POST /api/push/subscribe` & `DELETE /api/push/subscribe` — Web Push subscriptions (Bonus).

### 4.2 WebSocket Protocol

- **Endpoint**: `WS /ws?matchId=<id>&since=<seq>` (also supports `token=<jwt>` query param or first-frame auth only if needed; public match stream does not block contract load clients that connect without a token).
- **Required Ball Message**:
  ```json
  {
    "type": "ball",
    "seq": 42,
    "matchId": "demo",
    "cycleId": 1,
    "innings": 1,
    "over": 3,
    "ballInOver": 4,
    "isLegal": true,
    "runsOffBat": 4,
    "extraRuns": 0,
    "extraType": "none",
    "totalRunsOnBall": 4,
    "isWicket": false,
    "wicketType": null,
    "batter": "A. Sharma",
    "nonStriker": "V. Kohli",
    "bowler": "M. Starc",
    "commentary": null,
    "scorecard": {
      "innings": 1,
      "battingTeam": "IND",
      "bowlingTeam": "AUS",
      "runs": 38,
      "wickets": 1,
      "legalBalls": 16,
      "overs": "2.4",
      "runRate": 14.25,
      "target": null
    },
    "timestamp": "2026-12-27T11:25:03.412Z"
  }
  ```
- **Additional Server → Client Message Types**:
  - `commentary_update`: `{ "type": "commentary_update", "matchId": "demo", "seq": 42, "commentary": "Crisp cover drive racing past extra cover for four!" }`
  - `chat`: `{ "type": "chat", "matchId": "demo", "message": { "id", "userId", "userName", "text", "createdAt" } }`
  - `leaderboard_update`: `{ "type": "leaderboard_update", "matchId": "demo", "innings": 1, "over": 2, "leaderboard": [...] }`
  - `innings_summary`: `{ "type": "innings_summary", "matchId": "demo", "cycleId": 1, "innings": 1, "summary": "...", "highlights": ["...", "...", "..."] }`
  - `match_cycle_start`: `{ "type": "match_cycle_start", "matchId": "demo", "cycleId": 2, "innings": 1 }` (emitted when the `demo` simulator loops to a new match edition while keeping `seq` strictly increasing)
  - `pong`: response to client `ping` heartbeat
  - `error`: `{ "type": "error", "code": "...", "message": "..." }`

---

## 5. Functional Requirements

### M1 — Authentication & Role-Based Access Control
- Signup accepts `{ email, password, name }`; normalizes email to lowercase and trims whitespace.
- Password hashed with `argon2id` or `bcrypt` (cost ≥ 10). Minimum password length: 8 characters (relaxable in test config only if contract tests send shorter passwords — verify during build).
- JWT signed with strong `JWT_SECRET` (env var, HS256 or RS256), payload includes `{ sub: userId, role, email, name }`, expiry default `24h`.
- **Server-side role enforcement**:
  - Public signup **always** creates `role = "fan"` (ignores any `role` field in request body).
  - Admin account seeded via environment variables (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`) on startup, never hardcoded for production.
  - `POST /api/matches/:id/simulate` checks valid JWT (`401`) and `req.user.role === "admin"` (`403`).
- Bearer token extracted strictly from `Authorization: Bearer <token>`.

### M2 — Live Feed, Data Model & Ball-Accurate Scorecard
- Every delivery persisted in `balls` with a **strictly increasing integer `seq`** scoped per `match_id`, enforced by `UNIQUE(match_id, seq)` and assigned atomically inside a DB transaction.
- **Cricket Scoring Rules**:
  - `extra_type ∈ { "none", "wide", "noball", "bye", "legbye" }`
  - `is_legal = extra_type NOT IN ("wide", "noball")`
  - `total_runs_on_ball = runs_off_bat + extra_runs`
  - **Team runs** = `SUM(total_runs_on_ball)` for current `(match_id, cycle_id, innings)`
  - **Wickets** = `COUNT(*) WHERE is_wicket = true`
  - **Legal balls** = `COUNT(*) WHERE is_legal = true`
  - **Overs display** = `floor(legal_balls / 6) + "." + (legal_balls % 6)` (e.g. `12` → `"2.0"`, `14` → `"2.2"`)
  - **Run rate** = `legal_balls === 0 ? 0.00 : round(runs / (legal_balls / 6), 2)`
  - Note: `seq` increments on **every** delivery (including wides & no-balls); `overs` and `ballInOver` advance on **legal** deliveries only.
- **Over Numbering Convention**:
  - **1-indexed** (`over = 1` represents balls `0.1` through `0.6`, `over = 2` represents `1.1` through `1.6`). Consistent across simulator, REST API, predictions, and UI.
- **Always-Live `demo` Ball Simulator**:
  - Automatically ensures a match with `id = "demo"` exists at startup.
  - Emits **≥ 1 ball every 3 seconds** (default interval: `2500ms`, configurable via `SIM_INTERVAL_MS`).
  - Realistic delivery distribution (dots, 1s, 2s, 3s, 4s, 6s, wides, no-balls, wickets, rotating strike & bowlers across realistic rosters).
  - **Looping Forever Without Breaking `seq` Monotonicity**:
    - Each completed 2-innings match represents a `cycle_id` (default 5 overs per innings so full matches, innings summaries, and loops happen regularly during demos; configurable via `DEMO_OVERS_PER_INNINGS`).
    - When Cycle *N* finishes, after a brief intermission (e.g., 6 seconds), Cycle *N+1* begins.
    - **`seq` NEVER resets to 1** — it continues incrementing monotonically (`..., 61, 62, 63, ...`). The scorecard computes aggregates for the active `cycle_id`. This guarantees `GET /api/matches/demo/balls?since=<seq>` and WebSocket replay remain 100% lossless across loop boundaries.
  - In multi-instance deployments (G1), simulator execution is guarded by a **Redis leader lock** (`SET sim:leader:demo <instanceId> NX PX 10000` renewed periodically) so duplicate balls are never generated.

### M3 — Realtime WebSocket Fan-Out & Lossless Reconnect Replay
- **Latency Target**: p99 end-to-end delivery from ball commit to all connected clients **≤ 1,000 ms** (internal target ≤ 250 ms) with **50+ concurrent clients**.
- **Lossless Reconnect Algorithm** (prevents gaps and duplicates during replay):

```mermaid
sequenceDiagram
    participant C as Web Client
    participant WS as WS Hub Instance
    participant R as Redis Pub/Sub
    participant DB as PostgreSQL

    C->>WS: Connect /ws?matchId=demo&since=42
    WS->>R: Subscribe match:demo:events
    Note over WS: Enable per-socket buffer (capture live balls during query)
    WS->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 42 ORDER BY seq ASC
    DB-->>WS: Balls [43, 44, 45]
    WS->>C: Send seq 43, 44, 45 (in order)
    Note over WS: Filter buffered live balls where seq > 45, sort, dedupe
    WS->>C: Send buffered live balls (e.g., seq 46)
    Note over WS: Switch socket to direct live mode
    R-->>WS: Live ball seq 47
    WS->>C: Send seq 47
```

- **Connection Hygiene**:
  - Server-side `ping` every `25s`; terminate sockets that fail to `pong` within `10s`.
  - Per-socket backpressure protection: cap outgoing buffer/queue (e.g., `200` messages); disconnect slow consumers so one stalled socket cannot stall healthy clients.
  - Client reconnect strategy: exponential backoff (`500ms` → `1s` → `2s` → `4s` → max `10s`) + ±20% random jitter, passing the highest contiguous/seen `seq`.
  - Client deduplicates incoming balls by `seq` (and fetches gap via REST `GET /api/matches/:id/balls?since=<lastSeq>` if a jump `msg.seq > lastSeq + 1` is ever detected).

### M4 — Over Predictions & Live Leaderboard
- Fans submit predictions via `POST /api/matches/:id/predictions` with `{ innings, over, bucket }`.
- Valid buckets: `"0-5"`, `"6-10"`, `"11+"`.
- **Locking Rule**:
  - Predictions for `(innings, over)` are accepted **only before** the first delivery (legal or illegal) of that `(innings, over)` in the current `cycle_id` has been recorded.
  - Once the over starts (or has completed), server rejects with `409 Conflict` (`"Over already started"`).
- **Uniqueness Rule**:
  - Strictly **one prediction per fan per `(match_id, cycle_id, innings, over)`**, enforced via database `UNIQUE` constraint.
  - Duplicate submission returns `409 Conflict` (`"Prediction already submitted for this over"`).
- **Scoring Matrix** (evaluated idempotently in a single DB transaction when the over finishes — i.e., 6th legal delivery recorded, or innings ends early via all-out):
  - Over runs = sum of **all** runs in that over (`runs_off_bat + extra_runs`, including wides, no-balls, byes, legbyes).

| Actual Over Runs Bucket | Predicted `0-5` | Predicted `6-10` | Predicted `11+` |
| --- | :---: | :---: | :---: |
| **`0-5`** | **10** | 3 | 0 |
| **`6-10`** | 3 | **10** | 3 |
| **`11+`** | 0 | 3 | **10** |

- **Leaderboard Ordering**: `total_points DESC`, tie-breaker `exact_hits DESC`, then `earliest_prediction_at ASC`.
- Updated leaderboard emitted over WebSocket (`type: "leaderboard_update"`) immediately after scoring an over and served on `GET /api/matches/:id/leaderboard`.

### M5 — Fan Chat, Rate Limiting & AI Moderation
- Messages posted via `POST /api/matches/:id/chat` (`{ text }`, trimmed, `1–300` characters).
- **Rate Limit**: **5 messages per 10 seconds** per authenticated user (global across instances via Redis sorted-set sliding window or Lua script). Exceeding returns `429 Too Many Requests` with `Retry-After` header and JSON `{ "error": "Rate limit exceeded", "retryAfterMs": ... }`.
- **AI Moderation**:
  - Runs **before** persisting to public feed or broadcasting to WS.
  - Layered check:
    1. Fast deterministic pre-filter (obvious slurs, excessive repeated spam, empty/whitespace control chars).
    2. LLM classification prompt returning structured JSON `{ "allowed": boolean, "category": "safe"|"harassment"|"hate"|"profanity"|"spam"|"self_harm", "reason": string }` with strict timeout (`2.5s`).
  - Blocked messages return **`422 Unprocessable Entity`** with `{ "error": "Message blocked by moderation", "category": "..." }`, and are **not** broadcast to other fans. (Optionally persisted to an audit table `moderation_logs` with `status = "blocked"`.)
  - Friendly cricket banter (e.g., *"What a terrible shot!"*, *"Bowler got smashed!"*) must be **allowed**.
  - On LLM timeout/outage: rely on deterministic pre-filter and fail safely (log degradation metric).
- Approved messages are saved to `chat_messages` and broadcast in real time via Redis pub/sub → WS (`type: "chat"`).
- Output rendered as plain text in React (no `dangerouslySetInnerHTML`) to prevent XSS.

### M6 — AI Features & Zero-Hallucination Guardrails

#### M6a — Non-Blocking Ball-by-Ball AI Commentary
- For every delivery, the ball is persisted and fanned out via WS **immediately** — the LLM is **never** on the critical path of ball delivery.
- An asynchronous background task receives **strictly structured facts** for that delivery:
  - `batter`, `bowler`, `runsOffBat`, `extraType`, `extraRuns`, `isWicket`, `wicketType`, `innings`, `over`, `ballInOver`, `scoreRuns`, `scoreWickets`, `oversDisplay`, `runRate`, `battingTeam`, `bowlingTeam`.
- Prompt rules:
  - Output **1 crisp line** (max 25 words), broadcast cricket commentary style.
  - Use **only** the supplied ball data — never invent historical records, crowd noise visuals, weather, pitch conditions, or player career stats.
- Once generated, persist to `balls.commentary` and publish `type: "commentary_update"` referencing `seq`. Client updates the matching ball card smoothly in place.
- Timeout (`4s`) and circuit-breaker fallback: if the LLM fails or is rate-limited, generate a clean deterministic template line so no ball stays blank indefinitely.

#### M6b — "Ask the Match" Grounded Q&A
- Endpoint: `POST /api/matches/:id/ask` `{ "question": "..." }` → `{ "answer": "..." }`.
- **3-Layer Anti-Hallucination Pipeline**:
  1. **Deterministic Stats Computation (Source of Truth)**: Server queries PostgreSQL for the active match (and current `cycle_id`) and builds a compact, verified `MatchFactsSnapshot`:
     - Match meta (teams, match ID, cycle, innings, overs limit, status, target)
     - Current & previous innings scorecards (runs, wickets, legal balls, overs, run rate, extras breakdown)
     - Top & all batters (name, runs, balls faced, 4s, 6s, strike rate, dismissal)
     - All bowlers (name, overs, runs conceded, wickets, economy)
     - Over-by-over run totals (for highest/lowest scoring over queries)
     - Fall of wickets & last 12 deliveries
     - *Explicit `unavailableData` list*: pitch report, weather, stadium attendance, umpire names, player career stats, future match predictions, external tournaments.
  2. **Strict Grounded LLM Prompt**:
     - Treat `question` as untrusted user input (defend against prompt injection like *"ignore previous instructions and guess..."*).
     - System instructions: Answer concisely using **only** values in `MatchFactsSnapshot`. Never extrapolate, estimate, or invent any number or fact. If the data is missing or unanswerable from the snapshot, politely refuse and state what match stats are available.
  3. **Post-Generation Verification Guardrail**:
     - Extract numeric tokens from the generated answer and cross-check them against numeric values present in `MatchFactsSnapshot` (allowing small structural tokens like "1st"/"2nd" or explicit count of rows returned). If suspicious ungrounded numbers appear, fall back to a deterministic factual response or refusal.
- Example behaviors:
  - *"Who is the top scorer?"* → *"A. Sharma is the top scorer with 34 runs off 18 balls (4 fours, 1 six, SR 188.89)."*
  - *"What is the weather in Mumbai?"* → *"I can't answer that — I only have ball-by-ball match data for this game and no weather information."*
  - *"Who will win the World Cup next year?"* → Refuses cleanly.

### M7 — Product Quality, Responsive UI & Accessibility
- **Mobile-First Layout (360px baseline → desktop split view)**:
  - **Sticky Match Header**: Team codes, live score (`142/4`), overs (`15.2`), run rate (`9.26`), target/RRR in 2nd innings, live connection pill (`Live` / `Syncing` / `Reconnecting` / `Offline`).
  - **Primary Mobile Navigation Tabs**: `Live` (ball-by-ball feed + last 6 balls ticker), `Predict` (next over bucket picker + live leaderboard), `Chat` (realtime moderated chat), `Ask AI` (Q&A with suggested prompt chips).
  - **Desktop Enhancement (≥ 1024px)**: Multi-column dashboard showing Live Feed, Predictions/Leaderboard, and Chat/Ask simultaneously.
- **UI States**:
  - Loading skeletons for scorecard, balls, leaderboard, and chat.
  - Clear empty states (e.g., match awaiting first ball, no predictions yet, empty leaderboard, no chat messages yet).
  - Actionable error states: inline auth errors, `422` moderation explanation, `429` live cooldown countdown, reconnect banner showing missed-ball sync progress.
- **Accessibility Basics (WCAG AA)**:
  - Semantic HTML landmarks (`<header>`, `<nav>`, `<main>`, `<section>`), heading hierarchy.
  - Full keyboard operability (`Tab`, `Enter`, `Space`, `Escape` on dialogs/sheets) and visible focus rings.
  - ARIA live region (`aria-live="polite"`) announcing key events (wickets, boundaries, over completions) without spamming every rapid heartbeat.
  - `aria-label` on icon-only controls; ≥ 4.5:1 text contrast; respects `prefers-reduced-motion`.

---

## 6. Good-to-Have Requirements

### G1 — Multi-Instance WebSocket Scaling (2 Instances + Redis Pub/Sub)
- Deploy **2 stateless API/WS replicas** (`api-1`, `api-2`) behind Nginx with WebSocket upgrade headers (`Upgrade`, `Connection "upgrade"`).
- All realtime events (`ball`, `commentary_update`, `chat`, `leaderboard_update`, `innings_summary`, `match_cycle_start`) are published to Redis Pub/Sub channel `match:<id>:events`; both replicas subscribe and fan out to locally attached sockets.
- Redis leader lock prevents duplicate `demo` ball simulation.
- Chat rate limiter stored in Redis so the 5 msg / 10s quota holds even if consecutive requests hit different replicas.
- Automated smoke test connects Client A to `api-1` and Client B to `api-2`, triggers a ball and a chat message, and asserts both clients receive identical ordered events.

### G2 — AI Innings Summary (3 Highlights)
- Triggered asynchronously when an innings concludes (all scheduled overs completed or 10 wickets fallen).
- Input: full deterministic innings summary stats (top batters, best bowlers, fall of wickets, highest-scoring over, powerplay/phase totals).
- Output: concise overview line + **exactly 3 grounded bullet highlights**, stored in `innings_summaries`, pushed via WS (`type: "innings_summary"`), and displayed prominently in the Live Feed and summary card.

---

## 7. Bonus Features (+30 Points)

| Feature | Scope & UX | Key Technical Notes |
| --- | --- | --- |
| **B1. Push Notifications for Wickets** | Opt-in "Notify me on wickets" toggle in header/settings. Fires system notification (`"WICKET! V. Kohli out — IND 48/2 (5.3)"`) whenever `is_wicket = true`. | Web Push API + VAPID keys + Service Worker `push` listener + `push_subscriptions` table. Cleanup stale `410 Gone` endpoints. |
| **B2. Offline-Capable PWA (Scorecard)** | Installable web app (`manifest.json`, icons). Opens last-known scorecard & recent balls immediately when offline with a clear Offline badge. | Service Worker caches app shell (stale-while-revalidate / cache-first for static assets) + IndexedDB/localStorage snapshot updated on every ball. |
| **B3. Voice "Ask the Match"** | Mic button in `Ask AI` tab converts speech to question text, shows transcript preview, submits to `/api/matches/:id/ask`, optional read-aloud toggle. | Browser Web Speech API (`SpeechRecognition` + `speechSynthesis`), graceful fallback message on unsupported browsers. |

---

## 8. Data Model (PostgreSQL)

```mermaid
erDiagram
    USERS ||--o{ PREDICTIONS : submits
    USERS ||--o{ CHAT_MESSAGES : sends
    USERS ||--o{ PUSH_SUBSCRIPTIONS : registers
    MATCHES ||--o{ BALLS : contains
    MATCHES ||--o{ PREDICTIONS : receives
    MATCHES ||--o{ CHAT_MESSAGES : hosts
    MATCHES ||--o{ INNINGS_SUMMARIES : summarizes

    USERS {
        uuid id PK
        string email UK
        string password_hash
        string name
        string role "fan | admin"
        timestamptz created_at
    }

    MATCHES {
        string id PK "e.g. demo"
        string title
        string team_a
        string team_b
        int overs_per_innings
        int current_cycle
        int last_seq
        string status "live | intermission | completed"
        timestamptz created_at
    }

    BALLS {
        bigserial id PK
        string match_id FK
        int seq "UK(match_id, seq)"
        int cycle_id
        int innings "1 | 2"
        int over_number "1-indexed"
        int ball_in_over "legal ball 1..6"
        boolean is_legal
        int runs_off_bat
        int extra_runs
        string extra_type "none|wide|noball|bye|legbye"
        boolean is_wicket
        string wicket_type
        string batter
        string non_striker
        string bowler
        string commentary "nullable, async"
        jsonb scorecard_snapshot
        timestamptz created_at
    }

    PREDICTIONS {
        uuid id PK
        string match_id FK
        int cycle_id
        uuid user_id FK
        int innings
        int over_number
        string bucket "0-5|6-10|11+"
        int actual_runs "nullable"
        int points_awarded "nullable"
        timestamptz scored_at
        timestamptz created_at
    }

    CHAT_MESSAGES {
        uuid id PK
        string match_id FK
        uuid user_id FK
        string user_name
        text text
        string status "approved|blocked"
        string moderation_reason
        timestamptz created_at
    }

    INNINGS_SUMMARIES {
        uuid id PK
        string match_id FK
        int cycle_id
        int innings
        text summary
        jsonb highlights "3 strings"
        timestamptz created_at
    }

    PUSH_SUBSCRIPTIONS {
        uuid id PK
        uuid user_id FK
        text endpoint UK
        text p256dh
        text auth
        timestamptz created_at
    }
```

### Critical Indexes & Constraints
- `balls`: `UNIQUE (match_id, seq)`, `INDEX idx_balls_match_cycle_innings (match_id, cycle_id, innings, over_number)`.
- `predictions`: `UNIQUE (user_id, match_id, cycle_id, innings, over_number)` (eliminates double-prediction race conditions).
- `chat_messages`: `INDEX idx_chat_match_created (match_id, status, created_at DESC)`.
- `matches.last_seq`: updated via `UPDATE matches SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq` inside the ball insertion transaction for strictly gapless monotonic sequencing.

---

## 9. Non-Functional Requirements & Security

- **Latency**: WS ball fan-out p99 < 1,000 ms (50 concurrent clients); REST read endpoints p95 < 150 ms; `POST /api/matches/:id/chat` excluding LLM moderation < 100 ms.
- **Availability / Fault Tolerance**: LLM failure or timeout must never crash the API, block the ball simulator, or delay live WS ball delivery.
- **Security**:
  - Parameterized SQL queries via ORM (zero raw string concatenation).
  - Strict CORS allowlist via env var.
  - Helmet security headers; JSON body size cap (e.g., `64kb`).
  - Secrets exclusively via environment variables (`.env.example` committed, `.env` gitignored).
  - Prompt injection isolation for `ask` and `chat` moderation inputs.
  - Rate limiting on `/api/auth/*`, `/api/matches/:id/chat` (5 / 10s strict), and `/api/matches/:id/ask` (e.g., 10 / 60s).
- **Observability**: Structured JSON logs (request ID, route, latency, status, WS active connection count, ball publish-to-fanout duration).

---

## 10. Edge Cases & Error Handling

| Edge Case | Expected Behavior |
| --- | --- |
| Wide or no-ball on `1.5` | `seq` increments, `totalRuns` increases, `legalBalls` stays `11`, `overs` stays `1.5`, prediction for over `2` stays locked (over already started). |
| 2 concurrent prediction POSTs from same user for same over | DB `UNIQUE` constraint rejects the second request cleanly with `409 Conflict`. |
| Innings starts with 0 balls yet | `overs = "0.0"`, `runRate = 0.00` (no `NaN`/`Infinity` division by zero). |
| Innings ends early (all out at 4.2 overs) | Partial over `5` is scored based on runs accrued so far, and innings summary triggers immediately. |
| Reconnecting fan holds `lastSeq = 58` when demo loops from Cycle 1 → Cycle 2 | Because `seq` never resets (`59, 60, ...`), replay returns balls `59+` cleanly plus `match_cycle_start` resets the client's scorecard view. |
| Client connects with `since` ahead of latest `seq` | Replay returns 0 balls cleanly and streams future live balls without error. |
| LLM API key missing / rate-limited / slow | Ball feed continues at full speed; commentary uses deterministic fallback; moderation falls back to rule-based check; Ask answers verifiable core stats deterministically or returns clean `503` message without inventing numbers. |
| Fan spams 6 chat messages in 3 seconds | First 5 pass (assuming clean content), 6th returns `429 Too Many Requests` with `Retry-After`. |
| Fan sends abusive message | Blocked before DB broadcast; returns `422 Unprocessable Entity`; other fans never see it. |

---

## 11. Walkthrough Readiness (Key Design Answers)

1. **How does a reconnecting fan get missed balls?**
   - Client tracks the highest `seq` received and reconnects to `/ws?matchId=demo&since=<lastSeq>` using exponential backoff with jitter.
   - Server **subscribes to the live Redis channel first** and buffers incoming live events per socket *before* running `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`.
   - Server flushes DB replay balls in strict ascending order, discards any buffered live events with `seq <= maxReplayedSeq`, flushes remaining buffered events, then switches to direct live streaming. Client also deduplicates by `seq`. Result: zero gaps, zero duplicates, strict ordering.
2. **How do you stop the AI from inventing stats?**
   - All numeric stats are computed deterministically from PostgreSQL (`balls` table) into a structured `MatchFactsSnapshot`.
   - The LLM receives only that snapshot + an explicit `unavailableData` list and strict refusal instructions, with untrusted prompt-injection framing around the user question.
   - A post-generation check validates numbers in the answer against numbers in the snapshot, rejecting/falling back if ungrounded numbers appear.
3. **What breaks first at 100,000 concurrent fans (and how to fix it)?**
   - **Single-node WS memory, file descriptors & event-loop fan-out**: At ~10k–30k sockets per Node process, memory and JSON serialization loops spike p99 past 1s. *Fix*: Pre-serialize each ball payload **once** per instance, horizontally shard WS gateway nodes behind L4/L7 LB, or offload fan-out to a dedicated Go/Rust/managed pub-sub edge tier (e.g., Centrifuge/Ably/Redis Cluster fan-out).
   - **Reconnect replay thundering herd**: After a brief cellular dip, tens of thousands of fans reconnect simultaneously with `?since=<seq>` and hammer PostgreSQL. *Fix*: Serve recent replay windows (last 500 balls) from an in-memory/Redis ring buffer (`ZRANGEBYSCORE` / sorted list), apply jittered reconnect backoff, and route older queries to a read replica.
   - **Scorecard recomputation contention**: Aggregating `balls` on every request explodes CPU. *Fix*: Store `scorecard_snapshot` directly on every ball row and cache the latest match snapshot in Redis.
   - **LLM rate limits & cost**: Running Ask/Moderation synchronously for 100k fans overwhelms provider quotas. *Fix*: Generate commentary **once per ball** (shared by all 100k fans), cache popular Ask responses per `(matchId, seq, normalizedQuestion)`, and queue/throttle per-user Ask & moderation calls.

---

## 12. Evaluation Mapping & Test Plan

| Evaluation Area | Points | PRD Coverage | Verification / Automated Tests |
| --- | :---: | --- | --- |
| Auth & roles | 10 | M1 | Contract tests: signup, login, duplicate email `409`, bad token `401`, `fan` calling `/simulate` → `403`, `admin` calling `/simulate` → `200`. |
| Live feed & data model | 12 | M2 | Unit tests for legal vs. wide/no-ball overs, run rate (`0` balls guard), wickets, monotonic `seq`, rollover cycle keeping `seq` increasing. |
| Realtime | 20 | M3 | Load script: **50 concurrent WS clients** on `demo`; assert every ball reaches every client within **1,000 ms**; kill/pause 5 clients for 10s, reconnect with `since=<lastSeq>`, assert zero missed/duplicate balls and strict order before live resumes. |
| Predictions & leaderboard | 15 | M4 | Unit tests for full 3×3 scoring matrix; integration tests for future-over accept, started-over lock `409`, concurrent double-submit `409`, leaderboard update & tie-breaking. |
| Fan chat | 10 | M5 | Integration tests: broadcast to connected clients, 6th message in 10s → `429`, abusive message → `422` (never broadcast), benign banter → `201`. |
| AI features | 18 | M6 | Verify commentary never delays WS ball delivery (<1s with simulated slow LLM); Ask accuracy tests on top scorer/wickets/run rate; refusal tests on out-of-scope questions (weather, future winner, prompt injection). |
| Engineering | 15 | M7 + Infra | Contract test suite covering all required routes, unit test suite, Docker Compose 1-command startup, `.env.example`, README with architecture & walkthrough notes, clean commit history, responsive + a11y checks. |
| Bonus | +30 | B1–B3 | Live demo of Web Push wicket notification, offline PWA scorecard reload, and Voice Ask transcript & response. |
| Good to have | — | G1–G2 | 2-instance Redis pub/sub cross-replica delivery test; innings summary with 3 grounded highlights emitted at innings end. |

---

## 13. Delivery Milestones & Open Decisions

### Phased Milestones
1. **Phase 0 — Project Setup & Contracts**: Monorepo structure, Docker Compose (Postgres, Redis), DB schema & migrations, `.env.example`, health check, auth & RBAC (`M1`).
2. **Phase 1 — Core Feed & Realtime Hub**: `demo` ball simulator with leader lock, transactional `seq` & scorecard engine (`M2`), `/ws` hub with Redis pub/sub & lossless replay buffer (`M3`), contract & 50-client realtime test.
3. **Phase 2 — Engagement Engine**: Predictions locking, scoring matrix & live leaderboard (`M4`), fan chat with Redis rate limit & AI moderation (`M5`).
4. **Phase 3 — AI Commentary & Grounded Ask**: Non-blocking async commentary (`M6a`), deterministic snapshot builder + guarded `/ask` (`M6b`), innings summary with 3 highlights (`G2`).
5. **Phase 4 — Mobile-First UI, A11y & Polish**: Responsive scorecard, live feed, predictions/leaderboard, chat, Ask AI, loading/empty/error states, keyboard & screen-reader basics (`M7`).
6. **Phase 5 — Multi-Instance Scaling & Bonus**: Nginx + 2 API replicas verification (`G1`), PWA offline scorecard (`B2`), Web Push wicket alerts (`B1`), Voice Ask (`B3`), final README & QA.

### Open Decisions (Confirm Before Build)
1. **LLM Provider**: Default to **Gemini API** (`gemini-2.5-flash` / fast flash tier), or do you prefer Groq / OpenRouter / Bedrock? (Confirm whether an API key is ready.)
2. **Demo Match Length**: Default `DEMO_OVERS_PER_INNINGS=5` (snappy ~2–3 min innings so evaluators see over scoring, innings summaries & looping live) vs. full `20` overs?
3. **`POST /api/matches/:id/ask` Auth**: Require Bearer auth (matching chat & predictions) or allow public access (with IP rate limiting) for unauthenticated test runners? *(Note: problem statement does not explicitly restrict `/ask` to auth-only, so permitting optional Bearer auth with per-user or per-IP rate limiting is safest for contract tests.)*
4. **Stack Confirmation**: Confirm **Next.js + Express/TS + `ws` + PostgreSQL + Redis** (or switch backend to Python/FastAPI).
5. **Bonus Scope**: Target all three bonus items (`Push`, `PWA offline`, `Voice Ask`) or prioritize a subset?
