// API reference (read 2026-12-21): https://docs.sentry.io/api/events/list-an-organizations-issues/
// The project-scoped endpoint is documented as deprecated, so this uses the organization endpoint,
// which accepts project slugs in `project`. Token scope needed: event:read. Pagination uses the
// Link header (rel="next"; results="true"|"false"; cursor="...") and the `cursor` query parameter.

export interface SentryIssue {
  id: string;
  title: string;
  level: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  permalink: string;
  projectSlug: string;
  regressed: boolean;
}

export interface SentryClient {
  listUnresolvedIssues(projectSlug: string): Promise<SentryIssue[]>;
}

export interface SentryClientOptions {
  baseUrl: string;
  token: string;
  organization: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const MAX_PAGES = 5;
const PAGE_SIZE = 100;

function nextCursor(linkHeader: string | null): string | undefined {
  if (linkHeader === null) return undefined;
  for (const part of linkHeader.split(/,\s*(?=<)/)) {
    if (!/rel="next"/.test(part)) continue;
    if (!/results="true"/.test(part)) return undefined;
    return /cursor="([^"]+)"/.exec(part)?.[1];
  }
  return undefined;
}

function toIssue(raw: unknown, requestedProject: string): SentryIssue {
  if (typeof raw !== 'object' || raw === null) throw new Error('Sentry returned an unexpected issue shape');
  const r = raw as Record<string, unknown>;
  if (typeof r['id'] !== 'string' || typeof r['title'] !== 'string') throw new Error('Sentry returned an unexpected issue shape');
  const project = r['project'] as { slug?: unknown } | undefined;
  return {
    id: r['id'],
    title: r['title'],
    level: typeof r['level'] === 'string' ? r['level'] : 'error',
    firstSeen: typeof r['firstSeen'] === 'string' ? r['firstSeen'] : new Date(0).toISOString(),
    lastSeen: typeof r['lastSeen'] === 'string' ? r['lastSeen'] : new Date(0).toISOString(),
    count: Number(r['count']) || 0,
    permalink: typeof r['permalink'] === 'string' ? r['permalink'] : '',
    projectSlug: typeof project?.slug === 'string' ? project.slug : requestedProject,
    regressed: r['substatus'] === 'regressed',
  };
}

export function createSentryClient(opts: SentryClientOptions): SentryClient {
  const fetchFn: typeof fetch = opts.fetchFn ?? fetch;
  const base: string = opts.baseUrl.replace(/\/+$/, '');

  function scrub(message: string): string {
    return opts.token === '' ? message : message.split(opts.token).join('[redacted]');
  }

  async function getPage(projectSlug: string, cursor: string | undefined): Promise<{ items: unknown[]; next: string | undefined }> {
    const url = new URL(`${base}/api/0/organizations/${encodeURIComponent(opts.organization)}/issues/`);
    url.searchParams.set('project', projectSlug);
    url.searchParams.set('query', 'is:unresolved');
    url.searchParams.set('sort', 'new');
    url.searchParams.set('limit', String(PAGE_SIZE));
    if (cursor !== undefined) url.searchParams.set('cursor', cursor);

    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: { authorization: `Bearer ${opts.token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
    } catch (e) {
      throw new Error(scrub(`Sentry request failed: ${e instanceof Error ? e.message : String(e)}`));
    }
    if (!res.ok) throw new Error(`Sentry request failed: HTTP ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error('Sentry returned a response that is not valid JSON');
    }
    if (!Array.isArray(body)) throw new Error('Sentry returned an unexpected response (expected a list of issues)');
    return { items: body as unknown[], next: nextCursor(res.headers.get('link')) };
  }

  return {
    async listUnresolvedIssues(projectSlug: string): Promise<SentryIssue[]> {
      const issues: SentryIssue[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const { items, next } = await getPage(projectSlug, cursor);
        for (const item of items) issues.push(toIssue(item, projectSlug));
        if (next === undefined) break;
        cursor = next;
      }
      return issues;
    },
  };
}
