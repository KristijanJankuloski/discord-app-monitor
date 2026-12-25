import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { TLSSocket } from 'node:tls';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { checkEndpoint, classifyError, describeFailure, parseCertExpiry } from '../../src/uptime/checker.ts';
import type { CheckResult } from '../../src/uptime/checker.ts';
import { selfSignedCert } from '../support/self-signed-cert.ts';

interface Local { server: Server; url: string; hits: number[]; close(): Promise<void> }

async function startServer(handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void): Promise<Local> {
  const hits: number[] = [];
  const server: Server = createServer((req, res) => { hits.push(Date.now()); handler(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port: number = (server.address() as AddressInfo).port;
  return {
    server, url: `http://127.0.0.1:${port}/`, hits,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const OPTS = { timeoutMs: 2000, maxBodyBytes: 1024, allowedHosts: ['127.0.0.1'] };

test('200 is up', async () => {
  const s: Local = await startServer((_q, r) => { r.statusCode = 200; r.end('ok'); });
  const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS });
  await s.close();
  assert.deepEqual(r, { ok: true, status: 200 });
});

test('302 is up and is not followed', async () => {
  const s: Local = await startServer((_q, r) => { r.statusCode = 302; r.setHeader('location', '/elsewhere'); r.end(); });
  const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await s.close();
  assert.deepEqual(r, { ok: true, status: 302 });
  assert.equal(s.hits.length, 1);
});

test('404 and 503 are down with kind status and a readable reason', async () => {
  for (const code of [404, 503]) {
    const s: Local = await startServer((_q, r) => { r.statusCode = code; r.end(); });
    const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS });
    await s.close();
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.kind, 'status');
      assert.equal(describeFailure(r), `HTTP ${code}`);
    }
  }
});

test('a server that never answers is down with kind timeout', async () => {
  const s: Local = await startServer(() => {});
  const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS, timeoutMs: 200 });
  await s.close();
  assert.equal(r.ok === false && r.kind, 'timeout');
});

test('a closed port is down with kind refused', async () => {
  const s: Local = await startServer((_q, r) => r.end());
  const closedUrl: string = s.url;
  await s.close();
  const r: CheckResult = await checkEndpoint({ url: closedUrl, ...OPTS });
  assert.equal(r.ok === false && r.kind, 'refused');
});

test('a large body stops being read at maxBodyBytes', async () => {
  let closedEarly = false;
  const s: Local = await startServer((_q, r) => {
    r.statusCode = 200;
    const chunk: Buffer = Buffer.alloc(64 * 1024, 97);
    r.on('close', () => { closedEarly = true; });
    const write = (): void => { if (!r.writableEnded && !r.destroyed) { r.write(chunk); setImmediate(write); } };
    write();
  });
  const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await s.close();
  assert.deepEqual(r, { ok: true, status: 200 });
  assert.equal(closedEarly, true);
});

test('loopback without allowedHosts is blocked and never connects', async () => {
  const s: Local = await startServer((_q, r) => r.end());
  const r: CheckResult = await checkEndpoint({ url: s.url, ...OPTS, allowedHosts: [] });
  await s.close();
  assert.equal(r.ok === false && r.kind, 'blocked');
  assert.equal(s.hits.length, 0);
});

test('a hostname resolving to a private address via injected lookup is blocked', async () => {
  const lookup = ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) => cb(null, [{ address: '10.0.0.5', family: 4 }])) as never;
  const r: CheckResult = await checkEndpoint({ url: 'http://internal.example.test/', ...OPTS, allowedHosts: [], lookup });
  assert.equal(r.ok === false && r.kind, 'blocked');
});

test('one private record among public ones blocks the check', async () => {
  const lookup = ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) =>
    cb(null, [{ address: '203.0.113.9', family: 4 }, { address: '169.254.169.254', family: 4 }])) as never;
  const r: CheckResult = await checkEndpoint({ url: 'http://mixed.example.test/', ...OPTS, allowedHosts: [], lookup });
  assert.equal(r.ok === false && r.kind, 'blocked');
});

test('the address is re-checked on every check, so a later rebind to a private address is blocked', async () => {
  let calls = 0;
  const lookup = ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) => {
    calls++;
    cb(null, [{ address: calls === 1 ? '203.0.113.1' : '10.0.0.5', family: 4 }]);
  }) as never;
  const first: CheckResult = await checkEndpoint({ url: 'http://rebind.example.test/', ...OPTS, allowedHosts: [], timeoutMs: 300, lookup });
  const second: CheckResult = await checkEndpoint({ url: 'http://rebind.example.test/', ...OPTS, allowedHosts: [], timeoutMs: 300, lookup });
  assert.notEqual(first.ok === false && first.kind, 'blocked');
  assert.equal(second.ok === false && second.kind, 'blocked');
  assert.equal(calls, 2);
});

test('DNS failure is kind dns', async () => {
  const lookup = ((_h: string, _o: unknown, cb: (e: Error) => void) => cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }))) as never;
  const r: CheckResult = await checkEndpoint({ url: 'http://nx.example.test/', ...OPTS, allowedHosts: [], lookup });
  assert.equal(r.ok === false && r.kind, 'dns');
});

test('classifyError maps Node error codes', () => {
  assert.equal(classifyError('ENOTFOUND'), 'dns');
  assert.equal(classifyError('EAI_AGAIN'), 'dns');
  assert.equal(classifyError('ECONNREFUSED'), 'refused');
  assert.equal(classifyError('ECONNRESET'), 'reset');
  assert.equal(classifyError('ETIMEDOUT'), 'timeout');
  assert.equal(classifyError('CERT_HAS_EXPIRED'), 'tls');
  assert.equal(classifyError('DEPTH_ZERO_SELF_SIGNED_CERT'), 'tls');
  assert.equal(classifyError('ERR_TLS_CERT_ALTNAME_INVALID'), 'tls');
  assert.equal(classifyError('SOMETHING_ELSE'), 'other');
  assert.equal(classifyError(undefined), 'other');
});

const DAY_MS = 86_400_000;
const NOW_SECONDS: number = Math.floor(Date.now() / 1000) * 1000;

// Runs checks against a local https server whose certificate ends at notAfter.
async function checkTls(
  notAfter: number,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  checks: number,
  timeoutMs = 2000,
): Promise<CheckResult[]> {
  const { key, cert } = selfSignedCert(new Date(notAfter));
  const server = createTlsServer({ key, cert }, handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `https://localhost:${(server.address() as AddressInfo).port}/`;
  const lookup = ((_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as never;
  const results: CheckResult[] = [];
  for (let i = 0; i < checks; i++) {
    results.push(await checkEndpoint({ url, ...OPTS, allowedHosts: ['localhost'], timeoutMs, lookup, ca: cert }));
  }
  await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return results;
}

test('an https check returns the certificate expiry on every check', async () => {
  const end: number = NOW_SECONDS + 10 * DAY_MS;
  const results: CheckResult[] = await checkTls(end, (_q, r) => { r.end('ok'); }, 2);
  const expected: CheckResult = { ok: true, status: 200, certExpiresAt: end };
  assert.deepEqual(results, [expected, expected]);
});

test('a 503 over https still returns the expiry', async () => {
  const end: number = NOW_SECONDS + 10 * DAY_MS;
  const [r] = await checkTls(end, (_q, res) => { res.statusCode = 503; res.end(); }, 1);
  assert.equal(r!.ok === false && r!.kind, 'status');
  assert.equal(r!.certExpiresAt, end);
});

test('an https server that never answers still returns the expiry', async () => {
  const end: number = NOW_SECONDS + 10 * DAY_MS;
  const [r] = await checkTls(end, () => {}, 1, 300);
  assert.equal(r!.ok === false && r!.kind, 'timeout');
  assert.equal(r!.certExpiresAt, end);
});

test('an expired certificate is a TLS failure with no expiry', async () => {
  const [r] = await checkTls(NOW_SECONDS - DAY_MS, (_q, res) => { res.end(); }, 1);
  assert.equal(r!.ok === false && r!.kind, 'tls');
  assert.equal('certExpiresAt' in r!, false);
});

test('parseCertExpiry accepts only a valid date', () => {
  assert.equal(parseCertExpiry('Mar  8 16:04:51 2027 GMT'), Date.UTC(2027, 2, 8, 16, 4, 51));
  for (const bad of [undefined, '', 'nonsense', 42]) assert.equal(parseCertExpiry(bad), undefined);
});

test('a connection that closes before its certificate is read does not break the check', async (t) => {
  // Node returns null here once the socket is gone, although its types do not say so.
  // Node's own hostname check asks for the detailed form, so that call keeps working.
  const original = TLSSocket.prototype.getPeerCertificate as (this: TLSSocket, detailed?: boolean) => unknown;
  t.mock.method(TLSSocket.prototype, 'getPeerCertificate', function (this: TLSSocket, detailed?: boolean): unknown {
    return detailed ? original.call(this, detailed) : null;
  } as never);
  const results: CheckResult[] = await checkTls(NOW_SECONDS + 10 * DAY_MS, (_q, r) => { r.end('ok'); }, 1);
  assert.deepEqual(results, [{ ok: true, status: 200 }]);
});
