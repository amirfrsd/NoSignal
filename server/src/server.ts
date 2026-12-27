import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { adminApi } from './admin-api.ts';
import { ApnsClient } from './apns.ts';
import { Auth } from './auth.ts';
import { type Config, isLocalUrl } from './config.ts';
import { Vault } from './crypto.ts';
import { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { clientIp, readJson, Router, sendJson, type Request } from './http.ts';
import { publicApi } from './public-api.ts';
import { Sender } from './sender.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

interface Asset { type: string; body: Buffer; gzip: Buffer }

/** Reads the panel into memory. Only these exact files can ever be served. */
function loadAssets(): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  const add = (url: string, path: string) => {
    const body = readFileSync(path);
    assets.set(url, { type: TYPES[extname(path)], body, gzip: gzipSync(body) });
  };
  const root = join(import.meta.dirname, '..', 'public');
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (TYPES[extname(file)]) add(`/${file.replaceAll('\\', '/')}`, join(root, file));
  }
  const require = createRequire(import.meta.url);
  add('/vendor/preact.js', join(dirname(require.resolve('htm/preact')), 'standalone.module.js'));
  add('/vendor/qrcode.js', join(dirname(require.resolve('qrcode-generator')), 'qrcode.mjs'));
  for (const font of ['geist', 'geist-mono']) {
    add(`/vendor/${font}.woff2`, join(dirname(require.resolve(`@fontsource-variable/${font}/package.json`)), 'files', `${font}-latin-wght-normal.woff2`));
  }
  assets.set('/', assets.get('/index.html')!);
  return assets;
}

export function createApp(config: Config, options: { apnsCa?: string } = {}) {
  const db = new Db(join(config.dataDir, 'nosignal.db'));
  const vault = Vault.open(config.dataDir, config.masterKey);
  const auth = new Auth(db, vault, config);
  const apns = new ApnsClient(config.apns, options.apnsCa);
  const receiptUrl = `${config.publicUrl.origin}/v1/received`;
  const sender = new Sender(db, vault, apns, { retentionDays: config.retentionDays, receiptUrl });
  const router = new Router();
  publicApi(router, { db, vault, sender, receiptUrl });
  adminApi(router, { db, vault, auth, sender, apns, config, receiptUrl });
  const assets = loadAssets();
  const headers = { ...SECURITY_HEADERS };
  if (config.publicUrl.protocol === 'https:') headers['strict-transport-security'] = 'max-age=31536000';

  /** The panel's API only answers its own page, on its own address. */
  function checkOrigin(req: http.IncomingMessage) {
    // Stops DNS rebinding, where a hostile site points its own domain at this server.
    const host = req.headers.host ?? '';
    const local = isLocalUrl(config.publicUrl) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
    if (host !== config.publicUrl.host && !local) throw new HttpError(403, 'wrong_host', `Open the panel at ${config.publicUrl.origin}.`);
    if (req.method === 'GET') return;
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if ((site && site !== 'same-origin') || (origin && origin.replace(/^https?:\/\//, '') !== host)) {
      throw new HttpError(403, 'wrong_origin', 'This request came from another site.');
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    const url = URL.parse(`http://internal${req.url}`);
    if (!url) throw new HttpError(400, 'invalid_request', 'That address is not valid.');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (path === '/healthz') return sendJson(res, 200, { ok: true });

    if (path.startsWith('/api/') || path.startsWith('/v1/')) {
      const isPanel = path.startsWith('/api/');
      if (isPanel) checkOrigin(req);
      const match = router.match(method, path);
      if (!match) throw new HttpError(404, 'not_found', 'There is nothing at this address.');
      const request: Request = {
        method, path, query: url.searchParams, params: match.params, headers: req.headers,
        ip: clientIp(req, config.trustProxy),
        json: () => readJson(req, isPanel ? 1_000_000 : 300_000),
        setCookie: (value) => res.setHeader('set-cookie', value),
      };
      return sendJson(res, 200, await match.handler(request));
    }

    const asset = assets.get(path);
    if (!asset) throw new HttpError(404, 'not_found', 'Page not found.');
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'That method is not allowed here.');
    const gzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    const body = gzip ? asset.gzip : asset.body;
    res.writeHead(200, {
      'content-type': asset.type, 'cache-control': 'no-cache', vary: 'accept-encoding', 'content-length': body.length,
      ...(gzip ? { 'content-encoding': 'gzip' } : {}),
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, (req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof HttpError) {
        if (error.status === 413) res.setHeader('connection', 'close');
        return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
      }
      console.error(`${req.method} ${req.url?.split('?')[0]} failed:`, error);
      sendJson(res, 500, { error: { code: 'server_error', message: 'Something went wrong on the server. Details are in its log.' } });
    });
  });

  return {
    db, vault, auth, sender, server,
    async listen(): Promise<number> {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(config.port, config.host, resolve));
      sender.start();
      return (server.address() as { port: number }).port;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await sender.stop();
      db.close();
    },
  };
}
