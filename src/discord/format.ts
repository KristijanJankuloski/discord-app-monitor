import type { APIEmbed } from 'discord.js';
import type { Notification } from '../notifier.ts';
import { safeText, truncate, codeSpan } from '../shared/sanitize.ts';

const RED = 0xe74c3c;
const GREEN = 0x2ecc71;
const ORANGE = 0xe67e22;
const BLUE = 0x3498db;
const MAX_SUMMARY_ITEMS = 10;

export function formatDuration(ms: number): string {
  const total: number = Math.max(0, Math.round(ms / 1000));
  const h: number = Math.floor(total / 3600);
  const m: number = Math.floor((total % 3600) / 60);
  const s: number = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function stamp(d: Date, style: 'F' | 'R'): string {
  return `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;
}

function httpUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

function levelColor(level: string): number {
  if (level === 'fatal' || level === 'error') return RED;
  if (level === 'warning') return ORANGE;
  return BLUE;
}

function nonEmpty(text: string): string {
  return text.trim() === '' ? '—' : text;
}

function titleOrPlaceholder(title: string): string {
  return title.trim() === '' ? '(no title)' : title;
}

export function renderNotification(n: Notification): { embeds: APIEmbed[]; allowedMentions: { parse: [] } } {
  return { embeds: [buildEmbed(n)], allowedMentions: { parse: [] } };
}

function buildEmbed(n: Notification): APIEmbed {
  switch (n.kind) {
    case 'sentry-issue': {
      const url: string | undefined = httpUrl(n.url);
      return {
        title: safeText(titleOrPlaceholder(n.title), 250),
        ...(url === undefined ? {} : { url }),
        color: levelColor(n.level),
        fields: [
          { name: 'Project', value: nonEmpty(safeText(n.projectSlug, 200)), inline: true },
          { name: 'Level', value: nonEmpty(safeText(n.level, 50)), inline: true },
          { name: 'Events', value: String(n.eventCount), inline: true },
          { name: 'First seen', value: stamp(n.firstSeen, 'R'), inline: true },
        ],
        footer: { text: nonEmpty(safeText(n.monitorName, 100)) },
      };
    }
    case 'sentry-summary': {
      const shown = n.items.slice(0, MAX_SUMMARY_ITEMS);
      const lines: string[] = shown.map((i) => {
        const url: string | undefined = httpUrl(i.url);
        const label = `${nonEmpty(safeText(i.level, 20))} ${nonEmpty(safeText(i.projectSlug, 40))}:`;
        return `• ${label} ${codeSpan(i.title, 120)}${url === undefined ? '' : ` [link](${url})`}`;
      });
      const more: number = n.total - shown.length;
      if (more > 0) lines.push(`…and ${more} more`);
      return {
        title: `${n.total} new Sentry issues`,
        description: truncate(lines.join('\n'), 4000),
        color: ORANGE,
        footer: { text: nonEmpty(safeText(n.monitorName, 100)) },
      };
    }
    case 'uptime-down':
      return {
        title: `${safeText(n.name, 200)} is down`,
        color: RED,
        fields: [
          { name: 'URL', value: codeSpan(n.url, 500) },
          { name: 'Reason', value: safeText(n.reason, 300), inline: true },
          { name: 'Detected', value: stamp(n.at, 'F'), inline: true },
        ],
      };
    case 'uptime-up':
      return {
        title: `${safeText(n.name, 200)} is back up`,
        color: GREEN,
        fields: [
          { name: 'URL', value: codeSpan(n.url, 500) },
          { name: 'Was down for', value: formatDuration(n.downForMs), inline: true },
          { name: 'Recovered', value: stamp(n.at, 'F'), inline: true },
        ],
      };
    case 'certificate-expiring':
      return {
        title: `${safeText(n.name, 200)}: certificate expires soon`,
        color: ORANGE,
        fields: [
          { name: 'URL', value: codeSpan(n.url, 500) },
          { name: 'Expires', value: stamp(n.expiresAt, 'F'), inline: true },
          { name: 'Time left', value: stamp(n.expiresAt, 'R'), inline: true },
        ],
      };
  }
}

