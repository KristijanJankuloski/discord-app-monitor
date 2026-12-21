import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSentryClient } from '../../src/sentry/client.ts';

const TOKEN = 'tok-secret-123';

function issueJson(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, title: `Issue ${id}`, level: 'error', firstSeen: '2026-01-02T03:04:05Z', lastSeen: '2026-01-03T03:04:05Z',
    count: '12', permalink: `https://sentry.example.com/issues/${id}/`, project: { id: '1', slug: 'proj', name: 'Proj' },
    status: 'unresolved', substatus: 'new', ...over,
  };
}

function respond(body: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, ...init });
}

function client(fetchFn: typeof fetch) {
  return createSentryClient({ baseUrl: 'https://sentry.example.com/', token: TOKEN, organization: 'org', fetchFn });
}

test('sends Bearer token and requests unresolved issues for the project slug', async () => {
  let seenUrl = '';
  let seenAuth = '';
  const c = client(async (input, init) => {
    seenUrl = String(input);
    seenAuth = new Headers(init?.headers).get('authorization') ?? '';
    return respond([]);
  });
  await c.listUnresolvedIssues('proj');
  const u = new URL(seenUrl);
  assert.equal(u.origin + u.pathname, 'https://sentry.example.com/api/0/organizations/org/issues/');
  assert.equal(u.searchParams.get('project'), 'proj');
  assert.equal(u.searchParams.get('query'), 'is:unresolved');
  assert.equal(seenAuth, `Bearer ${TOKEN}`);
});

test('maps fields to SentryIssue', async () => {
  const c = client(async () => respond([issueJson('7', { substatus: 'regressed' })]));
  const [i] = await c.listUnresolvedIssues('proj');
  assert.deepEqual(i, {
    id: '7', title: 'Issue 7', level: 'error', firstSeen: '2026-01-02T03:04:05Z', lastSeen: '2026-01-03T03:04:05Z',
    count: 12, permalink: 'https://sentry.example.com/issues/7/', projectSlug: 'proj', regressed: true,
  });
});

test('follows the Link header while results is true', async () => {
  const urls: string[] = [];
  const c = client(async (input) => {
    urls.push(String(input));
    if (urls.length === 1) {
      return respond([issueJson('1')], { headers: { link: '<https://x/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", <https://x/?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0"' } });
    }
    return respond([issueJson('2')], { headers: { link: '<https://x/>; rel="next"; results="false"; cursor="0:200:0"' } });
  });
  const issues = await c.listUnresolvedIssues('proj');
  assert.deepEqual(issues.map((i) => i.id), ['1', '2']);
  assert.equal(new URL(urls[1]!).searchParams.get('cursor'), '0:100:0');
});

test('throws on 401, 429 and 500', async () => {
  for (const status of [401, 429, 500]) {
    const c = client(async () => new Response('nope', { status }));
    await assert.rejects(() => c.listUnresolvedIssues('proj'), new RegExp(String(status)));
  }
});

test('throws on malformed JSON and on a non-array body', async () => {
  await assert.rejects(() => client(async () => respond('{not json')).listUnresolvedIssues('proj'));
  await assert.rejects(() => client(async () => respond({ detail: 'x' })).listUnresolvedIssues('proj'));
  await assert.rejects(() => client(async () => respond([{ id: 5 }])).listUnresolvedIssues('proj'));
});

test('error messages never contain the token', async () => {
  const c = client(async () => { throw new Error(`socket failed for Bearer ${TOKEN}`); });
  try {
    await c.listUnresolvedIssues('proj');
    assert.fail('should throw');
  } catch (e) {
    assert.ok(!(e as Error).message.includes(TOKEN));
  }
});
