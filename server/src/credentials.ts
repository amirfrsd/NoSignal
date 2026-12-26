import { createPrivateKey } from 'node:crypto';
import forge from 'node-forge';
import type { Environment } from './config.ts';
import { badRequest } from './errors.ts';

export type CredentialScope = Environment | 'both';

export interface ParsedCredential {
  kind: 'p8' | 'p12';
  environment: CredentialScope;
  /** Safe to show in the panel. */
  meta: Record<string, string | number | null>;
  /** Encrypted before it is stored. */
  secret: { key: string; cert?: string };
}

export function parseP8(input: { file: Buffer; keyId: string; teamId: string; environment: CredentialScope }): ParsedCredential {
  const keyId = input.keyId.trim().toUpperCase();
  const teamId = input.teamId.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(keyId)) throw badRequest('The Key ID is 10 letters and digits. It is also in the file name: AuthKey_XXXXXXXXXX.p8.');
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw badRequest('The Team ID is 10 letters and digits. Find it in your Apple Developer account under Membership details.');
  let key;
  try {
    key = createPrivateKey(input.file.toString('utf8'));
  } catch {
    throw badRequest('That file is not a valid .p8 key. Upload the AuthKey_XXXXXXXXXX.p8 file exactly as Apple provided it.');
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw badRequest('That key is not an Apple push key. Create one with "Apple Push Notifications service (APNs)" switched on.');
  }
  return {
    kind: 'p8',
    environment: input.environment,
    meta: { keyId, teamId },
    secret: { key: key.export({ type: 'pkcs8', format: 'pem' }) as string },
  };
}

const { oids } = forge.pki as any;
const APNS_SANDBOX_EXTENSION = '1.2.840.113635.100.6.3.1';
const APNS_PRODUCTION_EXTENSION = '1.2.840.113635.100.6.3.2';
const USER_ID_ATTRIBUTE = '0.9.2342.19200300.100.1.1';

/**
 * Uses node-forge rather than Node's own `pfx` option because Keychain Access exports
 * .p12 files with old RC2 encryption, which current OpenSSL versions refuse to open.
 */
export function parseP12(input: { file: Buffer; password: string }, now = Date.now()): ParsedCredential {
  let asn1;
  try {
    asn1 = forge.asn1.fromDer(input.file.toString('binary'));
  } catch {
    throw badRequest('That file is not a valid .p12 certificate.');
  }
  let p12;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, input.password);
  } catch (error) {
    if (/password|mac/i.test(String((error as Error).message))) throw badRequest('Wrong password for this .p12 file.');
    throw badRequest('That .p12 file could not be read. Export it again from Keychain Access.');
  }
  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const keys = [...bags(oids.pkcs8ShroudedKeyBag), ...bags(oids.keyBag)].flatMap((b) => (b.key ? [b.key as forge.pki.rsa.PrivateKey] : []));
  const certs = bags(oids.certBag).flatMap((b) => (b.cert ? [b.cert] : []));
  if (!keys.length) {
    throw badRequest('This .p12 has no private key. In Keychain Access, open the certificate\'s arrow and export the certificate together with its key.');
  }
  for (const key of keys) {
    const cert = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n));
    if (!cert) continue;
    const has = (id: string) => cert.extensions.some((e: any) => e.id === id);
    const sandbox = has(APNS_SANDBOX_EXTENSION);
    const production = has(APNS_PRODUCTION_EXTENSION);
    if (!sandbox && !production) {
      throw badRequest('This certificate is not for push notifications. You need an "Apple Push Notification service SSL" certificate, not a signing certificate.');
    }
    const expiresAt = cert.validity.notAfter.getTime();
    if (expiresAt <= now) throw badRequest(`This certificate expired on ${cert.validity.notAfter.toISOString().slice(0, 10)}. Create a new one.`);
    const attribute = (type: string) => cert.subject.attributes.find((a: any) => a.type === type)?.value as string | undefined;
    return {
      kind: 'p12',
      environment: sandbox && production ? 'both' : sandbox ? 'sandbox' : 'production',
      meta: { name: attribute(oids.commonName) ?? 'Push certificate', bundleId: attribute(USER_ID_ATTRIBUTE) ?? null, expiresAt },
      secret: { key: forge.pki.privateKeyToPem(key), cert: forge.pki.certificateToPem(cert) },
    };
  }
  throw badRequest('The private key in this .p12 does not belong to its certificate. Export the pair again from Keychain Access.');
}
