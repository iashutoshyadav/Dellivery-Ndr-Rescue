// Sliding-window rate limiter, one window per API key.
// acquire() resolves when a request may be sent. pause() honours a 429 Retry-After.
export class RateLimiter {
  constructor({ perMinute = 28, windowMs = 60_000, now = () => Date.now(), sleep } = {}) {
    this.perMinute = perMinute;
    this.windowMs = windowMs;
    this.now = now;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.keys = new Map(); // key -> { stamps: number[], pausedUntil: number, chain: Promise }
  }

  #state(key) {
    let s = this.keys.get(key);
    if (!s) {
      s = { stamps: [], pausedUntil: 0, chain: Promise.resolve() };
      this.keys.set(key, s);
    }
    return s;
  }

  // Requests for the same key are serialised through a promise chain so that
  // concurrent callers cannot both see a free slot.
  acquire(key) {
    const s = this.#state(key);
    const next = s.chain.then(() => this.#waitForSlot(s));
    s.chain = next.catch(() => {});
    return next;
  }

  async #waitForSlot(s) {
    for (;;) {
      const t = this.now();
      if (s.pausedUntil > t) {
        await this.sleep(s.pausedUntil - t);
        continue;
      }
      s.stamps = s.stamps.filter((x) => t - x < this.windowMs);
      if (s.stamps.length < this.perMinute) {
        s.stamps.push(t);
        return;
      }
      await this.sleep(this.windowMs - (t - s.stamps[0]) + 5);
    }
  }

  pause(key, ms) {
    const s = this.#state(key);
    s.pausedUntil = Math.max(s.pausedUntil, this.now() + ms);
  }

  usage(key) {
    const s = this.#state(key);
    const t = this.now();
    return s.stamps.filter((x) => t - x < this.windowMs).length;
  }
}
