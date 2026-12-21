import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedAddress, validateEndpointUrl } from '../../src/uptime/ssrf-guard.ts';

test('blocks loopback, private, link-local, metadata, unspecified and IPv6 equivalents', () => {
  for (const ip of [
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe',
  ]) assert.equal(isBlockedAddress(ip), true, ip);
});

test('allows public addresses', () => {
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('treats unparseable input as blocked', () => {
  assert.equal(isBlockedAddress('not-an-ip'), true);
});

test('validateEndpointUrl rejects non-http schemes', () => {
  for (const u of ['ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'gopher://example.com']) {
    assert.equal(validateEndpointUrl(u, []).ok, false, u);
  }
});

test('validateEndpointUrl rejects embedded credentials', () => {
  const r = validateEndpointUrl('http://user:pass@example.com/', []);
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes('pass'));
  assert.equal(validateEndpointUrl('http://user@example.com/', []).ok, false);
});

test('validateEndpointUrl rejects IP-literal bypass forms', () => {
  for (const u of [
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/', 'http://0.0.0.0/', 'http://localhost/', 'http://LOCALHOST:8080/',
  ]) assert.equal(validateEndpointUrl(u, []).ok, false, u);
});

test('validateEndpointUrl rejects garbage', () => {
  assert.equal(validateEndpointUrl('not a url', []).ok, false);
  assert.equal(validateEndpointUrl('', []).ok, false);
});

test('validateEndpointUrl accepts public hosts and hosts listed in allowedHosts', () => {
  assert.equal(validateEndpointUrl('https://example.com/health', []).ok, true);
  assert.equal(validateEndpointUrl('http://10.1.2.3:8080/', []).ok, false);
  assert.equal(validateEndpointUrl('http://10.1.2.3:8080/', ['10.1.2.3']).ok, true);
  assert.equal(validateEndpointUrl('http://localhost:3000/', ['localhost']).ok, true);
});
