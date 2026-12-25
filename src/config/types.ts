export type Level = 'debug' | 'info' | 'warning' | 'error' | 'fatal';

export interface SentryMonitorConfig {
  name: string;
  baseUrl: string;
  organization: string;
  projects: string[];
  credential: string;
  channelId: string;
  minLevel: Level;
  includeRegressions: boolean;
}

export interface UptimeSettings {
  maxEndpoints: number;
  failureThreshold: number;
  defaultIntervalSeconds: number;
  minIntervalSeconds: number;
  defaultTimeoutSeconds: number;
  maxBodyBytes: number;
  recoveryMessages: boolean;
  allowedHosts: string[];
  certWarningDays: number;
}

export interface Config {
  discordToken: string;
  guildId: string;
  allowedRoleIds: string[];
  dataDir: string;
  sentryPollSeconds: number;
  sentryMonitors: SentryMonitorConfig[];
  sentryTokens: Record<string, string>;
  uptime: UptimeSettings;
}
