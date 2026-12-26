import { isIPv6 } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { badRequest, HttpError } from './errors.ts';

export interface Request {
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  headers: IncomingMessage['headers'];
  ip: string;
  /** Reads and parses the JSON body. */
  json: () => Promise<unknown>;
  setCookie: (value: string) => void;
}
export type Handler = (req: Request) => unknown;

interface Route { method: string; parts: string[]; handler: Handler }

export class Router {
  #routes: Route[] = [];

  on(method: string, path: string, handler: Handler) {
    this.#routes.push({ method, parts: path.split('/'), handler });
  }

  match(method: string, path: string): { handler: Handler; params: Record<string, string> } | null {
    const parts = path.split('/');
    let pathExists = false;
    for (const route of this.#routes) {
      if (route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const matches = route.parts.every((p, i) => {
        if (!p.startsWith(':')) return p === parts[i];
        try {
          params[p.slice(1)] = decodeURIComponent(parts[i]);
        } catch {
          return false;
        }
        return parts[i] !== '';
      });
      if (!matches) continue;
      if (route.method === method) return { handler: route.handler, params };
      pathExists = true;
    }
    if (pathExists) throw new HttpError(405, 'method_not_allowed', 'That method is not allowed here.');
    return null;
  }
}

/**
 * The address requests are limited by. Behind our proxy that is the last X-Forwarded-For entry,
 * the one the proxy added; earlier entries come from the client and can be made up.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? req.headers['x-forwarded-for'] : undefined;
  const last = String(forwarded ?? '').split(',').at(-1)!.trim();
  return last || req.socket.remoteAddress || 'unknown';
}

/** One home or server usually controls a whole IPv6 /64, so limits count it as one address. */
export function rateLimitKey(ip: string): string {
  if (!isIPv6(ip) || ip.startsWith('::ffff:')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail.split(':').filter(Boolean);
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).join(':')}::/64`;
}

export async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  // Browsers can't send this type to another site without asking first, which helps block forged requests.
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'unsupported_type', 'Send JSON with the header Content-Type: application/json.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'too_large', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('The request is not valid JSON.', 'invalid_json');
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
