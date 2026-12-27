import type {
  BallPayload,
  ChatMessageDTO,
  InningsSummaryDTO,
  LeaderboardEntry,
  MatchFactsSnapshot,
  MatchSummary,
  PredictionBucket,
  PredictionDTO,
  PublicUser,
} from '@krikbuzz/shared';

export const API_BASE =
  typeof window !== 'undefined'
    ? (process.env.NEXT_PUBLIC_API_URL ?? `${window.location.protocol}//${window.location.hostname}:4000`)
    : (process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000');

export const WS_BASE =
  typeof window !== 'undefined'
    ? (process.env.NEXT_PUBLIC_WS_URL ??
        `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.hostname}:4000/ws`)
    : (process.env.NEXT_PUBLIC_WS_URL ?? 'ws://127.0.0.1:4000/ws');

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const { token, headers, ...rest } = options;
  const res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(json.error ?? `Request failed (${res.status})`), json);
  }
  return json as T;
}

export const api = {
  signup: (body: { email: string; password: string; name: string }) =>
    apiFetch<{ token: string; user: PublicUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    apiFetch<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  me: (token: string) => apiFetch<{ user: PublicUser }>('/api/auth/me', { token }),
  listMatches: () => apiFetch<{ matches: MatchSummary[] }>('/api/matches'),
  getMatch: (id: string) =>
    apiFetch<{
      match: MatchSummary;
      facts: MatchFactsSnapshot;
      summaries: InningsSummaryDTO[];
      chat: ChatMessageDTO[];
      leaderboard: LeaderboardEntry[];
    }>(`/api/matches/${encodeURIComponent(id)}`),
  getBallsSince: (id: string, since: number) =>
    apiFetch<{ balls: BallPayload[] }>(`/api/matches/${encodeURIComponent(id)}/balls?since=${since}`),
  getLeaderboard: (id: string) =>
    apiFetch<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(id)}/leaderboard`),
  getMyPredictions: (id: string, token: string) =>
    apiFetch<{ predictions: PredictionDTO[] }>(
      `/api/matches/${encodeURIComponent(id)}/predictions/me`,
      { token },
    ),
  submitPrediction: (
    id: string,
    token: string,
    body: { innings: number; over: number; bucket: PredictionBucket },
  ) =>
    apiFetch<{ prediction: PredictionDTO }>(`/api/matches/${encodeURIComponent(id)}/predictions`, {
      method: 'POST',
      token,
      body: JSON.stringify(body),
    }),
  sendChat: (id: string, token: string, text: string) =>
    apiFetch<{ message: ChatMessageDTO }>(`/api/matches/${encodeURIComponent(id)}/chat`, {
      method: 'POST',
      token,
      body: JSON.stringify({ text }),
    }),
  askMatch: (id: string, question: string, token?: string | null) =>
    apiFetch<{ answer: string; refused?: boolean; grounded?: boolean; asOfSeq?: number; provider?: string }>(
      `/api/matches/${encodeURIComponent(id)}/ask`,
      {
        method: 'POST',
        token,
        body: JSON.stringify({ question }),
      },
    ),
  simulate: (
    id: string,
    token: string,
    body: Record<string, unknown> = {},
  ) =>
    apiFetch<{ ball: BallPayload; inningsEnded: boolean; matchEnded: boolean }>(
      `/api/matches/${encodeURIComponent(id)}/simulate`,
      {
        method: 'POST',
        token,
        body: JSON.stringify(body),
      },
    ),
  getVapidKey: () => apiFetch<{ enabled: boolean; publicKey: string | null }>('/api/push/vapid-public-key'),
  subscribePush: (token: string, subscription: PushSubscriptionJSON) =>
    apiFetch<{ ok: boolean }>('/api/push/subscribe', {
      method: 'POST',
      token,
      body: JSON.stringify(subscription),
    }),
};
