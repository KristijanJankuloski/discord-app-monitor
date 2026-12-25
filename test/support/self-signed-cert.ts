import { generateKeyPairSync, sign } from 'node:crypto';

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body: Buffer = Buffer.concat(parts);
  const n: number = body.length;
  const length: number[] = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const seq = (...parts: Buffer[]): Buffer => der(0x30, ...parts);
const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, 'hex'));
const time = (d: Date): Buffer => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]|\.\d+/g, '')));

// A throwaway self-signed certificate for "localhost", so no private key is committed.
export function selfSignedCert(notAfter: Date): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm: Buffer = seq(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const name: Buffer = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('localhost'))))); // CN
  const altName: Buffer = seq(oid('551d11'), der(0x04, seq(der(0x82, Buffer.from('localhost'))))); // SAN
  const tbs: Buffer = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, Buffer.from([1])), // serial
    algorithm, name,
    seq(time(new Date(notAfter.getTime() - 90 * 86_400_000)), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(altName)),
  );
  const cert: Buffer = seq(tbs, algorithm, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
  };
}
