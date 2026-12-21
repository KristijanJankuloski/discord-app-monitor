const ZERO_WIDTH_SPACE = '\u200b';

export function truncate(text: string, max: number): string {
  const chars: string[] = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…';
}

// Makes untrusted text inert in Discord: no markdown, no links, no mentions.
export function escapeDiscord(text: string): string {
  return text
    .replace(/[\\*_~`|>[\]()#]/g, (c: string) => `\\${c}`)
    .replace(/@/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/</g, `<${ZERO_WIDTH_SPACE}`);
}

// Truncate the raw text, escape it, then hard-cap the escaped result.
export function safeText(text: string, max: number): string {
  return truncate(escapeDiscord(truncate(text, max)), max);
}

// Shows untrusted text as inline code. Discord does not turn code into links or mentions, and the
// text copies cleanly. Backticks and line breaks are removed so the span cannot be closed early.
export function codeSpan(text: string, max: number): string {
  const flat: string = text.replace(/`/g, "'").replace(/\s+/g, ' ').trim();
  return `\`${flat === '' ? '(empty)' : truncate(flat, max)}\``;
}
