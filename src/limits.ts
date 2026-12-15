/** Fixed-window counters with a hard key cap, so a flood of distinct keys cannot grow memory without bound. */
export class RateLimiter {
    private buckets = new Map<string, { count: number; until: number }>();
    constructor(private maxKeys = 2000) { }
    /** Returns true when the hit is allowed. */
    hit(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
        let bucket = this.buckets.get(key);
        if (!bucket || bucket.until <= now) {
            if (this.buckets.size >= this.maxKeys)
                this.sweep(now);
            if (this.buckets.size >= this.maxKeys)
                return false;
            bucket = { count: 0, until: now + windowMs };
            this.buckets.set(key, bucket);
        }
        return ++bucket.count <= limit;
    }
    private sweep(now: number): void {
        for (const [key, bucket] of this.buckets)
            if (bucket.until <= now)
                this.buckets.delete(key);
    }
    get size(): number { return this.buckets.size; }
}
