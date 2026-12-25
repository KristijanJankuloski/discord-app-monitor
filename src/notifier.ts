export type Notification =
  | {
      kind: 'sentry-issue';
      channelId: string;
      monitorName: string;
      projectSlug: string;
      level: string;
      title: string;
      firstSeen: Date;
      eventCount: number;
      url: string;
    }
  | {
      kind: 'sentry-summary';
      channelId: string;
      monitorName: string;
      total: number;
      items: Array<{ projectSlug: string; level: string; title: string; url: string }>;
    }
  | { kind: 'uptime-down'; channelId: string; name: string; url: string; reason: string; at: Date }
  | { kind: 'uptime-up'; channelId: string; name: string; url: string; downForMs: number; at: Date }
  | { kind: 'certificate-expiring'; channelId: string; name: string; url: string; expiresAt: Date };

// send() rejects when the message could not be delivered, so callers can leave the item unannounced and retry.
export interface Notifier {
  send(notification: Notification): Promise<void>;
}
