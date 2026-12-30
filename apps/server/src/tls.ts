import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generate } from 'selfsigned';

export interface TlsMaterial {
  cert: string;
  key: string;
}

function isUsableCertificate(certPem: string, keyPem: string): boolean {
  try {
    const x509 = new X509Certificate(certPem);
    const validTo = new Date(x509.validTo).getTime();
    return validTo > Date.now() && keyPem.includes('PRIVATE KEY');
  } catch {
    throw new Error('TLS 证书无法解析');
  }
}

export async function ensureTlsMaterial(dataDir: string): Promise<TlsMaterial> {
  const certsDir = path.join(dataDir, 'certs');
  fs.mkdirSync(certsDir, { recursive: true, mode: 0o700 });
  const certPath = path.join(certsDir, 'fullchain.pem');
  const keyPath = path.join(certsDir, 'privkey.pem');

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const cert = fs.readFileSync(certPath, 'utf8');
    const key = fs.readFileSync(keyPath, 'utf8');
    if (isUsableCertificate(cert, key)) return { cert, key };
    const x509 = new X509Certificate(cert);
    if (!x509.verify(x509.publicKey) || x509.subject !== 'CN=localhost')
      throw new Error('外部 TLS 证书已过期或密钥无效');
  } else if (fs.existsSync(certPath) || fs.existsSync(keyPath)) {
    throw new Error('TLS 证书与私钥必须成对提供');
  }

  const hostname = os.hostname();
  const dnsNames = ['localhost', hostname, `${hostname}.local`].filter(Boolean);
  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    ...dnsNames.map((dns) => ({ type: 2 as const, value: dns })),
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '::1' },
  ];
  const pems = await generate([{ name: 'commonName', value: 'localhost' }], {
    algorithm: 'sha256',
    keySize: 2048,
    notBeforeDate: new Date(Date.now() - 60_000),
    notAfterDate: new Date(Date.now() + 825 * 24 * 3600_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });

  fs.writeFileSync(certPath, pems.cert, { mode: 0o644 });
  fs.writeFileSync(keyPath, pems.private, { mode: 0o600 });
  return { cert: pems.cert, key: pems.private };
}
