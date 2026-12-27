import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsServerMessage } from '@krikbuzz/shared';
import type { Repositories } from '../db/repositories.js';
import type { RealtimeBus } from './bus.js';
import { logger } from '../logger.js';

interface ManagedClient {
  ws: WebSocket;
  matchId: string;
  isAlive: boolean;
  replaying: boolean;
  buffer: WsServerMessage[];
  lastSentSeq: number;
  unsubscribe: () => void;
}

const MAX_BUFFER_BEFORE_DROP = 250;
const HEARTBEAT_INTERVAL_MS = 25000;
const MAX_BUFFERED_AMOUNT_BYTES = 1024 * 512; // 512 KB slow-client cap

export class MatchWsHub {
  private wss: WebSocketServer;
  private clients = new Set<ManagedClient>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(
    server: http.Server,
    private readonly repos: Repositories,
    private readonly bus: RealtimeBus,
  ) {
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req);
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          this.cleanupClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  getActiveClientCount(): number {
    return this.clients.size;
  }

  private safeSend(client: ManagedClient, rawJson: string): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > MAX_BUFFERED_AMOUNT_BYTES) {
      logger.warn('Disconnecting slow WebSocket client', { matchId: client.matchId });
      this.cleanupClient(client);
      client.ws.close(1008, 'Slow consumer');
      return;
    }
    client.ws.send(rawJson);
  }

  private cleanupClient(client: ManagedClient): void {
    if (this.clients.has(client)) {
      this.clients.delete(client);
      client.unsubscribe();
    }
  }

  /**
   * Lossless Reconnect Replay Protocol:
   * 1. Subscribe to live Redis/bus channel FIRST and buffer incoming events.
   * 2. Query PostgreSQL for all balls with seq > since ORDER BY seq ASC.
   * 3. Send replayed balls in strict ascending order, tracking maxReplayedSeq.
   * 4. Drain buffered live events, discarding any ball with seq <= maxReplayedSeq.
   * 5. Switch socket to direct live delivery mode.
   */
  private async handleConnection(ws: WebSocket, req: http.IncomingMessage): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const matchId = (url.searchParams.get('matchId') ?? '').trim();
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw !== null && sinceRaw !== '' ? Number(sinceRaw) : 0;

    if (!matchId || Number.isNaN(since) || since < 0 || !Number.isInteger(since)) {
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'BAD_REQUEST',
          message: 'Valid matchId and non-negative integer since are required',
        } satisfies WsServerMessage),
      );
      ws.close(1008, 'Invalid query parameters');
      return;
    }

    const client: ManagedClient = {
      ws,
      matchId,
      isAlive: true,
      replaying: true,
      buffer: [],
      lastSentSeq: since,
      unsubscribe: () => {},
    };

    // STEP 1: Subscribe to live stream and buffer BEFORE querying historical balls
    client.unsubscribe = this.bus.subscribe(matchId, (event) => {
      if (client.replaying) {
        if (client.buffer.length >= MAX_BUFFER_BEFORE_DROP) {
          this.cleanupClient(client);
          ws.close(1013, 'Buffer overflow during replay');
          return;
        }
        client.buffer.push(event);
        return;
      }

      // Deduplicate live ball events
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) return;
        client.lastSentSeq = event.seq;
      }
      this.safeSend(client, JSON.stringify(event));
    });

    this.clients.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string };
        if (msg.type === 'ping') {
          this.safeSend(client, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client messages
      }
    });

    ws.on('close', () => this.cleanupClient(client));
    ws.on('error', () => this.cleanupClient(client));

    try {
      const match = await this.repos.findMatchById(matchId);
      if (!match) {
        this.safeSend(
          client,
          JSON.stringify({
            type: 'error',
            code: 'MATCH_NOT_FOUND',
            message: `Match ${matchId} not found`,
          } satisfies WsServerMessage),
        );
        this.cleanupClient(client);
        ws.close(1008, 'Match not found');
        return;
      }

      // STEP 2: Query missed balls from PostgreSQL
      let replayedCount = 0;
      let cursor = since;
      while (true) {
        const chunk = await this.repos.getBallsSince(matchId, cursor, 500);
        if (chunk.length === 0) break;
        // STEP 3: Flush replayed balls in strict ascending order
        for (const ball of chunk) {
          if (ball.seq > client.lastSentSeq) {
            this.safeSend(client, JSON.stringify(ball));
            client.lastSentSeq = ball.seq;
            replayedCount += 1;
          }
          cursor = ball.seq;
        }
        if (chunk.length < 500) break;
      }

      // STEP 4: Drain buffered live events, discarding already-replayed balls
      const bufferedBalls: Array<Extract<WsServerMessage, { type: 'ball' }>> = [];
      const bufferedOthers: WsServerMessage[] = [];
      for (const evt of client.buffer) {
        if (evt.type === 'ball') {
          if (evt.seq > client.lastSentSeq) bufferedBalls.push(evt);
        } else {
          bufferedOthers.push(evt);
        }
      }
      client.buffer = [];

      bufferedBalls.sort((a, b) => a.seq - b.seq);
      for (const ball of bufferedBalls) {
        if (ball.seq > client.lastSentSeq) {
          this.safeSend(client, JSON.stringify(ball));
          client.lastSentSeq = ball.seq;
          replayedCount += 1;
        }
      }
      for (const evt of bufferedOthers) {
        this.safeSend(client, JSON.stringify(evt));
      }

      // Notify client replay finished (informational; clients ignore unknown types safely)
      this.safeSend(
        client,
        JSON.stringify({
          type: 'replay_complete',
          matchId,
          replayedCount,
          lastSeq: client.lastSentSeq,
        } satisfies WsServerMessage),
      );

      // STEP 5: Switch to live streaming mode
      client.replaying = false;
    } catch (err) {
      logger.error('WebSocket replay failed', {
        matchId,
        since,
        error: err instanceof Error ? err.message : String(err),
      });
      this.cleanupClient(client);
      ws.close(1011, 'Replay error');
    }
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      client.unsubscribe();
      client.ws.terminate();
    }
    this.clients.clear();
    this.wss.close();
  }
}
