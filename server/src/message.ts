import { badRequest } from './errors.ts';
import { validate, type Shape } from './validate.ts';

export interface Message {
  title?: string;
  subtitle?: string;
  body?: string;
  image?: string;
  sound?: string;
  badge?: number;
  threadId?: string;
  category?: string;
  interruptionLevel?: 'passive' | 'active' | 'time-sensitive' | 'critical';
  relevanceScore?: number;
  data?: Record<string, unknown>;
  silent?: boolean;
  /** A complete custom APNs payload. Replaces every content field above. */
  payload?: Record<string, unknown>;
  collapseId?: string;
  priority?: 10 | 5 | 1;
  /** Seconds Apple keeps trying if the device is offline. 0 means try once. */
  expiresIn?: number;
}

const SHAPE: Shape = {
  title: { type: 'string', max: 1000 },
  subtitle: { type: 'string', max: 1000 },
  body: { type: 'string', max: 4000 },
  image: { type: 'string', max: 2000 },
  sound: { type: 'string', max: 100 },
  badge: { type: 'integer', min: 0, max: 1_000_000 },
  threadId: { type: 'string', max: 200 },
  category: { type: 'string', max: 200 },
  interruptionLevel: { type: 'string', oneOf: ['passive', 'active', 'time-sensitive', 'critical'] },
  relevanceScore: { type: 'number', min: 0, max: 1 },
  data: { type: 'object' },
  silent: { type: 'boolean' },
  payload: { type: 'object' },
  collapseId: { type: 'string', max: 64 },
  priority: { type: 'integer', oneOf: [1, 5, 10] },
  expiresIn: { type: 'integer', min: 0, max: 30 * 86_400 },
};

const CONTENT_FIELDS = ['title', 'subtitle', 'body', 'image', 'sound', 'badge', 'threadId', 'category', 'interruptionLevel', 'relevanceScore', 'data', 'silent'] as const;
const VISIBLE_FIELDS = ['title', 'subtitle', 'body', 'image', 'sound', 'badge', 'threadId', 'category', 'interruptionLevel', 'relevanceScore'] as const;
export const MAX_PAYLOAD_BYTES = 4096;
const SAMPLE_ID = '00000000-0000-0000-0000-000000000000';

/** `receiptUrl` counts towards the size limit, because it is part of what gets sent. */
export function parseMessage(input: unknown, receiptUrl: string): Message {
  const message = validate<Message>(input, SHAPE, 'message');
  // Empty text fields mean "not set", which is what a form sends.
  for (const [key, value] of Object.entries(message)) if (value === '') delete (message as any)[key];

  if (message.payload) {
    const extra = CONTENT_FIELDS.filter((f) => message[f] !== undefined);
    if (extra.length) throw badRequest(`"payload" replaces the whole notification, so it can't be combined with: ${extra.join(', ')}.`);
    const aps = message.payload.aps;
    if (!aps || typeof aps !== 'object' || Array.isArray(aps)) throw badRequest('A custom payload needs an "aps" object.');
    if ('nosignal' in message.payload) throw badRequest('The "nosignal" key is reserved.');
  } else if (message.silent) {
    const extra = VISIBLE_FIELDS.filter((f) => message[f] !== undefined);
    if (extra.length) throw badRequest(`A silent notification shows nothing, so it can't include: ${extra.join(', ')}.`);
  } else if (!message.title && !message.body && message.badge === undefined) {
    throw badRequest('Add a title or a message.');
  }
  for (const key of ['aps', 'nosignal']) {
    if (message.data && key in message.data) throw badRequest(`"${key}" can't be used as a custom data key.`);
  }
  if (message.image) {
    let url;
    try { url = new URL(message.image); } catch { /* handled below */ }
    if (url?.protocol !== 'https:') throw badRequest('The image must be an https:// address.');
  }
  if (message.collapseId && Buffer.byteLength(message.collapseId) > 64) throw badRequest('The collapse ID can be at most 64 bytes.');
  if (isBackground(message) && message.priority === 10) throw badRequest('Apple does not allow priority 10 for silent notifications.');

  const bytes = Buffer.byteLength(buildPayload(message, SAMPLE_ID, receiptUrl));
  if (bytes > MAX_PAYLOAD_BYTES) throw badRequest(`This notification is ${bytes} bytes. Apple's limit is ${MAX_PAYLOAD_BYTES}.`, 'payload_too_large');
  return message;
}

function isBackground(message: Message): boolean {
  if (message.silent) return true;
  const aps = message.payload?.aps as Record<string, unknown> | undefined;
  return !!aps?.['content-available'] && !('alert' in aps || 'sound' in aps || 'badge' in aps);
}

/** `receiptUrl` is where the SDK's notification extension reports that the phone received this. */
export function buildPayload(message: Message, deliveryId: string, receiptUrl: string): string {
  if (message.silent) return JSON.stringify({ ...message.data, aps: { 'content-available': 1 }, nosignal: { id: deliveryId } });
  const nosignal = { id: deliveryId, receipt: receiptUrl, ...(message.image ? { image: message.image } : {}) };
  if (message.payload) return JSON.stringify({ ...message.payload, nosignal });
  const alert = { title: message.title, subtitle: message.subtitle, body: message.body };
  const hasAlert = Object.values(alert).some(Boolean);
  return JSON.stringify({
    ...message.data,
    aps: {
      alert: hasAlert ? alert : undefined,
      sound: message.sound,
      badge: message.badge,
      'thread-id': message.threadId,
      category: message.category,
      'interruption-level': message.interruptionLevel,
      'relevance-score': message.relevanceScore,
      // Lets the extension run, to add the image and report the delivery.
      'mutable-content': hasAlert ? 1 : undefined,
    },
    nosignal,
  });
}

/** `startedAt` is when sending began, so retries keep the original expiry. */
export function buildHeaders(message: Message, bundleId: string, deliveryId: string, startedAt: number): Record<string, string> {
  const background = isBackground(message);
  const headers: Record<string, string> = {
    'apns-id': deliveryId,
    'apns-topic': bundleId,
    'apns-push-type': background ? 'background' : 'alert',
    'apns-priority': String(message.priority ?? (background ? 5 : 10)),
  };
  if (message.collapseId) headers['apns-collapse-id'] = message.collapseId;
  if (message.expiresIn !== undefined) {
    headers['apns-expiration'] = message.expiresIn === 0 ? '0' : String(Math.floor(startedAt / 1000) + message.expiresIn);
  }
  return headers;
}
