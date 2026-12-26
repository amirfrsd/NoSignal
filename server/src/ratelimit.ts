/** Token bucket per key, kept in memory. */
export class RateLimiter {
  #buckets = new Map<string, { tokens: number; at: number }>();
  #capacity: number;
  #perMs: number;

  constructor(capacity: number, windowMs: number) {
    this.#capacity = capacity;
    this.#perMs = capacity / windowMs;
  }

  /** Takes one token. Returns 0 if allowed, otherwise the seconds to wait. */
  take(key: string, now = Date.now()): number {
    if (this.#buckets.size > 50_000) this.#prune(now);
    const bucket = this.#buckets.get(key) ?? { tokens: this.#capacity, at: now };
    bucket.tokens = Math.min(this.#capacity, bucket.tokens + (now - bucket.at) * this.#perMs);
    bucket.at = now;
    this.#buckets.set(key, bucket);
    if (bucket.tokens < 1) return Math.ceil((1 - bucket.tokens) / this.#perMs / 1000);
    bucket.tokens -= 1;
    return 0;
  }

  reset(key: string) {
    this.#buckets.delete(key);
  }

  #prune(now: number) {
    for (const [key, b] of this.#buckets) {
      if (b.tokens + (now - b.at) * this.#perMs >= this.#capacity) this.#buckets.delete(key);
    }
    // Still full means a flood from many addresses: drop the oldest entries to bound memory.
    for (const key of this.#buckets.keys()) {
      if (this.#buckets.size <= 40_000) break;
      this.#buckets.delete(key);
    }
  }
}
