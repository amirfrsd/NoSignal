import http2 from 'node:http2';
import { sign } from 'node:crypto';
import type { Config, Environment } from './config.ts';

export interface ApnsCredential {
  id: string;
  kind: 'p8' | 'p12';
  key: string;
  cert?: string;
  keyId?: string;
  teamId?: string;
}

export interface ApnsRequest {
  token: string;
  headers: Record<string, string>;
  body: string;
}

export interface ApnsResponse {
  /** 0 means no answer: the connection failed. */
  status: number;
  reason: string | null;
  /** For 410: when Apple saw the token stop working, in ms. */
  timestamp?: number;
}

const TOKEN_LIFETIME = 45 * 60_000; // Apple requires a refresh every 20 to 60 minutes.
const TOKEN_MIN_AGE = 20 * 60_000;
const REQUEST_TIMEOUT = 30_000;
const PING_INTERVAL = 60 * 60_000;

/** Keeps one HTTP/2 connection to Apple per credential and environment. */
export class ApnsClient {
  #urls: Config['apns'];
  #ca?: string;
  #sessions = new Map<string, http2.ClientHttp2Session>();
  #tokens = new Map<string, { value: string; issuedAt: number }>();

  /** `ca` is only for tests, which use a self-signed fake Apple server. */
  constructor(urls: Config['apns'], ca?: string) {
    this.#urls = urls;
    this.#ca = ca;
  }

  async send(credential: ApnsCredential, environment: Environment, request: ApnsRequest): Promise<ApnsResponse> {
    const headers: Record<string, string> = {
      ':method': 'POST',
      ':path': `/3/device/${request.token}`,
      'content-type': 'application/json',
      ...request.headers,
    };
    if (credential.kind === 'p8') headers.authorization = `bearer ${this.#token(credential)}`;
    const response = await this.#request(this.#session(credential, environment), headers, request.body);
    if (response.reason === 'ExpiredProviderToken') {
      const token = this.#tokens.get(credential.id);
      if (token && Date.now() - token.issuedAt > TOKEN_MIN_AGE) this.#tokens.delete(credential.id);
    }
    return response;
  }

  #token(credential: ApnsCredential): string {
    const now = Date.now();
    const cached = this.#tokens.get(credential.id);
    if (cached && now - cached.issuedAt < TOKEN_LIFETIME) return cached.value;
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'ES256', kid: credential.keyId })}.${encode({ iss: credential.teamId, iat: Math.floor(now / 1000) })}`;
    const signature = sign('sha256', Buffer.from(unsigned), { key: credential.key, dsaEncoding: 'ieee-p1363' });
    const value = `${unsigned}.${signature.toString('base64url')}`;
    this.#tokens.set(credential.id, { value, issuedAt: now });
    return value;
  }

  #session(credential: ApnsCredential, environment: Environment): http2.ClientHttp2Session {
    const id = `${credential.id}:${environment}`;
    const existing = this.#sessions.get(id);
    if (existing && !existing.closed && !existing.destroyed) return existing;

    const session = http2.connect(this.#urls[environment], {
      ca: this.#ca,
      minVersion: 'TLSv1.2',
      ...(credential.kind === 'p12' ? { key: credential.key, cert: credential.cert } : {}),
    });
    const forget = () => {
      if (this.#sessions.get(id) === session) this.#sessions.delete(id);
    };
    const ping = setInterval(() => {
      session.ping((error) => error && session.destroy());
    }, PING_INTERVAL).unref();
    session.on('error', forget); // Requests on this session report the failure themselves.
    session.on('goaway', forget); // Requests already sent may still finish; new ones get a new connection.
    session.on('close', () => {
      clearInterval(ping);
      forget();
    });
    session.setMaxListeners(0);
    this.#sessions.set(id, session);
    return session;
  }

  #request(session: http2.ClientHttp2Session, headers: Record<string, string>, body: string): Promise<ApnsResponse> {
    return new Promise((resolve) => {
      let status = 0;
      let text = '';
      let failure = 'ConnectionFailed';
      const finish = () => {
        if (!status) return resolve({ status: 0, reason: failure });
        let details: { reason?: string; timestamp?: number } = {};
        try {
          if (text) details = JSON.parse(text);
        } catch { /* Not JSON: the status code is all we have. */ }
        resolve({ status, reason: details.reason ?? (status === 200 ? null : `Http${status}`), timestamp: details.timestamp });
      };
      let stream: http2.ClientHttp2Stream;
      try {
        stream = session.request(headers);
      } catch {
        return finish();
      }
      stream.setEncoding('utf8');
      stream.setTimeout(REQUEST_TIMEOUT, () => {
        failure = 'Timeout';
        // A silent connection is usually dead, so start fresh instead of waiting on it again.
        session.destroy();
      });
      stream.on('response', (h) => { status = Number(h[':status']); });
      stream.on('data', (chunk) => { if (text.length < 10_000) text += chunk; });
      stream.on('error', () => {});
      stream.on('close', finish);
      stream.end(body);
    });
  }

  /** Closes connections for a credential that was replaced or removed. */
  forget(credentialId: string) {
    this.#tokens.delete(credentialId);
    for (const [id, session] of this.#sessions) {
      if (id.startsWith(`${credentialId}:`)) {
        this.#sessions.delete(id);
        session.close();
      }
    }
  }

  close() {
    for (const session of this.#sessions.values()) session.destroy();
    this.#sessions.clear();
  }
}
