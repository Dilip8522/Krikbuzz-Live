import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import type { WsServerMessage } from '@krikbuzz/shared';
import { logger } from '../logger.js';

export type MatchEventHandler = (event: WsServerMessage) => void;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export interface RealtimeBus {
  readonly mode: 'redis' | 'memory';
  publish(matchId: string, event: WsServerMessage): Promise<void>;
  subscribe(matchId: string, handler: MatchEventHandler): () => void;
  acquireLeaderLock(key: string, instanceId: string, ttlMs: number): Promise<boolean>;
  checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult>;
  close(): Promise<void>;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfter = 0
  if oldest[2] then
    retryAfter = math.max(0, window - (now - tonumber(oldest[2])))
  end
  return {0, 0, retryAfter}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, limit - count - 1, 0}
`;

export class LocalMemoryBus implements RealtimeBus {
  readonly mode = 'memory' as const;
  private emitter = new EventEmitter();
  private windows = new Map<string, number[]>();

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  async publish(matchId: string, event: WsServerMessage): Promise<void> {
    this.emitter.emit(`match:${matchId}`, event);
  }

  subscribe(matchId: string, handler: MatchEventHandler): () => void {
    const channel = `match:${matchId}`;
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  async acquireLeaderLock(_key: string, _instanceId: string, _ttlMs: number): Promise<boolean> {
    return true;
  }

  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const entries = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);
    if (entries.length >= maxRequests) {
      const retryAfterMs = Math.max(50, windowMs - (now - entries[0]));
      this.windows.set(key, entries);
      return { allowed: false, remaining: 0, retryAfterMs };
    }
    entries.push(now);
    this.windows.set(key, entries);
    return { allowed: true, remaining: maxRequests - entries.length, retryAfterMs: 0 };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
    this.windows.clear();
  }
}

export class RedisRealtimeBus implements RealtimeBus {
  readonly mode = 'redis' as const;
  private pub: Redis;
  private sub: Redis;
  private localEmitter = new EventEmitter();
  private subscribedChannels = new Set<string>();

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 2500 });
    this.sub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 2500 });
    this.localEmitter.setMaxListeners(1000);
  }

  async connect(): Promise<void> {
    await Promise.all([this.pub.connect(), this.sub.connect()]);
    await this.pub.ping();
    this.sub.on('message', (channel, message) => {
      try {
        const parsed = JSON.parse(message) as WsServerMessage;
        this.localEmitter.emit(channel, parsed);
      } catch (err) {
        logger.warn('Failed to parse Redis pub/sub message', {
          channel,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  async publish(matchId: string, event: WsServerMessage): Promise<void> {
    const channel = `match:${matchId}:events`;
    await this.pub.publish(channel, JSON.stringify(event));
  }

  subscribe(matchId: string, handler: MatchEventHandler): () => void {
    const channel = `match:${matchId}:events`;
    this.localEmitter.on(channel, handler);
    if (!this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      void this.sub.subscribe(channel).catch((err) => {
        logger.error('Redis subscribe error', { channel, error: String(err) });
      });
    }
    return () => {
      this.localEmitter.off(channel, handler);
    };
  }

  async acquireLeaderLock(key: string, instanceId: string, ttlMs: number): Promise<boolean> {
    const current = await this.pub.get(key);
    if (current === instanceId) {
      await this.pub.pexpire(key, ttlMs);
      return true;
    }
    const res = await this.pub.set(key, instanceId, 'PX', ttlMs, 'NX');
    return res === 'OK';
  }

  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
    const result = (await this.pub.eval(
      SLIDING_WINDOW_LUA,
      1,
      `rl:${key}`,
      String(now),
      String(windowMs),
      String(maxRequests),
      member,
    )) as [number, number, number];
    return {
      allowed: result[0] === 1,
      remaining: Number(result[1]),
      retryAfterMs: Math.ceil(Number(result[2])),
    };
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
    this.localEmitter.removeAllListeners();
  }
}

export async function createRealtimeBus(redisUrl: string): Promise<RealtimeBus> {
  if (!redisUrl) {
    logger.info('REDIS_URL not set; using in-process realtime bus and rate limiter');
    return new LocalMemoryBus();
  }
  const bus = new RedisRealtimeBus(redisUrl);
  try {
    await bus.connect();
    logger.info('Connected to Redis for pub/sub, rate limiting and leader election');
    return bus;
  } catch (err) {
    logger.warn('Redis unreachable; falling back to in-process bus', {
      reason: err instanceof Error ? err.message : String(err),
    });
    await bus.close().catch(() => {});
    return new LocalMemoryBus();
  }
}
