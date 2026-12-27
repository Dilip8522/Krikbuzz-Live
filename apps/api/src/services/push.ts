import webpush from 'web-push';
import type { BallPayload } from '@krikbuzz/shared';
import type { AppConfig } from '../config.js';
import type { Repositories } from '../db/repositories.js';
import { logger } from '../logger.js';

export class PushService {
  readonly enabled: boolean;

  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
  ) {
    if (config.vapidPublicKey && config.vapidPrivateKey) {
      webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
      this.enabled = true;
    } else {
      this.enabled = false;
    }
  }

  getPublicKey(): string | null {
    return this.enabled ? this.config.vapidPublicKey : null;
  }

  async sendWicketNotification(ball: BallPayload): Promise<void> {
    if (!this.enabled) return;
    try {
      const subs = await this.repos.getAllPushSubscriptions();
      if (subs.length === 0) return;
      const payload = JSON.stringify({
        title: `WICKET! ${ball.batter} is ${ball.wicketType ?? 'out'}`,
        body: `${ball.scorecard.battingTeam} ${ball.scorecard.runs}/${ball.scorecard.wickets} (${ball.scorecard.overs}) — Bowler: ${ball.bowler}`,
        url: `/matches/${ball.matchId}`,
        tag: `wicket-${ball.matchId}-${ball.seq}`,
      });
      await Promise.allSettled(
        subs.map(async (sub) => {
          try {
            await webpush.sendNotification(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              payload,
            );
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) {
              await this.repos.deletePushSubscription(sub.endpoint);
            }
          }
        }),
      );
    } catch (err) {
      logger.warn('Failed to send wicket push notifications', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
