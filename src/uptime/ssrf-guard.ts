import { BlockList, isIP } from 'node:net';

const blocked: BlockList = new BlockList();

const V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const V6_RANGES: Array<[string, number]> = [
  ['::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
];
for (const [addr, prefix] of V4_RANGES) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of V6_RANGES) blocked.addSubnet(addr, prefix, 'ipv6');

function v4FromHexPair(hi: string, lo: string): string {
  const h: number = parseInt(hi, 16);
  const l: number = parseInt(lo, 16);
  return `${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`;
}

// True when the address must not be contacted: loopback, private, link-local, metadata, unspecified,
// multicast, reserved, and IPv6 forms that embed such an IPv4 address. Anything unparseable is blocked.
export function isBlockedAddress(ip: string): boolean {
  const clean: string = ip.trim().toLowerCase().replace(/%.*$/, '');
  const family: number = isIP(clean);
  if (family === 4) return blocked.check(clean, 'ipv4');
  if (family !== 6) return true;

  let normalized: string;
  try {
    normalized = new URL(`http://[${clean}]/`).hostname.slice(1, -1);
  } catch {
    return true;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mapped) return blocked.check(v4FromHexPair(mapped[1]!, mapped[2]!), 'ipv4');
  const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (nat64) return blocked.check(v4FromHexPair(nat64[1]!, nat64[2]!), 'ipv4');
  return blocked.check(normalized, 'ipv6');
}

export function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

export function validateEndpointUrl(raw: string, allowedHosts: string[]): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'That is not a valid URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'Only http and https URLs are allowed.' };
  if (url.username !== '' || url.password !== '') return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  const host: string = hostnameOf(url);
  if (host === '') return { ok: false, error: 'The URL has no host.' };
  if (allowedHosts.includes(host)) return { ok: true, url };
  if (host === 'localhost' || host.endsWith('.localhost')) return { ok: false, error: 'That host is not allowed (local address).' };
  if (isIP(host) !== 0 && isBlockedAddress(host)) return { ok: false, error: 'That address is not allowed (private or reserved range).' };
  return { ok: true, url };
}
