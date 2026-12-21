import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { hostnameOf, isBlockedAddress, validateEndpointUrl } from './ssrf-guard.ts';

export type FailureKind = 'status' | 'timeout' | 'dns' | 'refused' | 'reset' | 'tls' | 'blocked' | 'other';
export type CheckResult = { ok: true; status: number } | { ok: false; kind: FailureKind; detail: string };

export interface CheckOptions {
  url: string;
  timeoutMs: number;
  maxBodyBytes: number;
  allowedHosts: string[];
  lookup?: typeof dns.lookup;
}

const USER_AGENT = 'UptimeMonitor/1.0';
const BLOCKED_CODE = 'EBLOCKED';

export function classifyError(code: string | undefined): FailureKind {
  if (code === undefined) return 'other';
  if (code === BLOCKED_CODE) return 'blocked';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NODATA' || code === 'EAI_NONAME') return 'dns';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'reset';
  if (code === 'ETIMEDOUT') return 'timeout';
  if (/^(ERR_TLS|ERR_SSL|ERR_OSSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTO)/.test(code)) return 'tls';
  return 'other';
}

const LABELS: Record<Exclude<FailureKind, 'status'>, string> = {
  timeout: 'timeout',
  dns: 'DNS lookup failed',
  refused: 'connection refused',
  reset: 'connection reset',
  tls: 'TLS error',
  blocked: 'address not allowed',
  other: 'request failed',
};

export function describeFailure(r: Extract<CheckResult, { ok: false }>): string {
  return r.kind === 'status' ? r.detail : LABELS[r.kind];
}

function statusResult(status: number): CheckResult {
  return status >= 200 && status < 400 ? { ok: true, status } : { ok: false, kind: 'status', detail: `HTTP ${status}` };
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

export function checkEndpoint(opts: CheckOptions): Promise<CheckResult> {
  const validated = validateEndpointUrl(opts.url, opts.allowedHosts);
  if (!validated.ok) return Promise.resolve({ ok: false, kind: 'blocked', detail: validated.error });
  const url: URL = validated.url;
  const hostAllowed: boolean = opts.allowedHosts.includes(hostnameOf(url));
  const resolve: typeof dns.lookup = opts.lookup ?? dns.lookup;

  // Runs on every connection, so a DNS answer that changes later is checked again. If any record is
  // in a blocked range the whole check is refused. IP-literal hosts never reach this function; they
  // were checked by validateEndpointUrl above.
  const guardedLookup = (hostname: string, options: dns.LookupOptions, cb: LookupCallback): void => {
    resolve(hostname, { all: true }, (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[] | string) => {
      if (err) return cb(err, '');
      const list: dns.LookupAddress[] = Array.isArray(addresses) ? addresses : [{ address: String(addresses), family: 4 }];
      if (list.length === 0) return cb(Object.assign(new Error('no addresses'), { code: 'ENOTFOUND' }), '');
      if (!hostAllowed && list.some((a: dns.LookupAddress) => isBlockedAddress(a.address))) {
        return cb(Object.assign(new Error('address not allowed'), { code: BLOCKED_CODE }), '');
      }
      if (options.all) return cb(null, list);
      return cb(null, list[0]!.address, list[0]!.family);
    });
  };

  return new Promise<CheckResult>((done) => {
    let settled = false;
    let status: number | undefined;
    let timer: NodeJS.Timeout | undefined;
    const lib = url.protocol === 'https:' ? https : http;

    const req: http.ClientRequest = lib.request(
      url,
      { method: 'GET', headers: { 'user-agent': USER_AGENT, accept: '*/*' }, lookup: guardedLookup as never },
      (res: http.IncomingMessage) => {
        status = res.statusCode ?? 0;
        let read = 0;
        const finishWithStatus = (): void => finish(statusResult(status ?? 0));
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read >= opts.maxBodyBytes) finishWithStatus();
        });
        res.on('end', finishWithStatus);
        res.on('close', finishWithStatus);
        res.on('error', finishWithStatus);
      },
    );

    function finish(result: CheckResult): void {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      req.destroy();
      done(result);
    }

    timer = setTimeout(() => {
      finish(status !== undefined ? statusResult(status) : { ok: false, kind: 'timeout', detail: `no response within ${opts.timeoutMs} ms` });
    }, opts.timeoutMs);

    req.on('error', (err: NodeJS.ErrnoException) => {
      finish({ ok: false, kind: classifyError(err.code), detail: err.code ?? 'error' });
    });
    req.end();
  });
}
