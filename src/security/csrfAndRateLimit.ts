import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
  lastSeen: number;
}

const MAX_RATE_BUCKETS = 5000;

export function createRateLimiter(opts: {
  windowMs: number;
  maxRequests: number;
  prefix: string;
}) {
  const buckets = new Map<string, Bucket>();
  let opsSinceSweep = 0;

  function sweepExpired(cutoff: number) {
    for (const [k, bucket] of buckets.entries()) {
      while (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
        bucket.timestamps.shift();
      }
      if (bucket.timestamps.length === 0 && bucket.lastSeen <= cutoff) {
        buckets.delete(k);
      }
    }
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - opts.windowMs;
    const key = `${opts.prefix}:${req.kmSessionId || req.ip || 'anon'}`;

    opsSinceSweep += 1;
    if (opsSinceSweep >= 100 || buckets.size >= MAX_RATE_BUCKETS) {
      opsSinceSweep = 0;
      sweepExpired(cutoff);
      if (buckets.size >= MAX_RATE_BUCKETS) {
        const firstKey = buckets.keys().next().value;
        if (firstKey) buckets.delete(firstKey);
      }
    }

    let b = buckets.get(key);
    if (!b) {
      b = { timestamps: [], lastSeen: now };
      buckets.set(key, b);
    }
    b.lastSeen = now;

    while (b.timestamps.length > 0 && b.timestamps[0] <= cutoff) {
      b.timestamps.shift();
    }

    if (b.timestamps.length >= opts.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((b.timestamps[0] + opts.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before retrying.',
        retry_after_seconds: retryAfterSec,
      });
      return;
    }

    b.timestamps.push(now);
    next();
  };
}

export function validateBrowserCsrf(req: Request, res: Response, next: NextFunction) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    next();
    return;
  }

  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const host = req.headers.host;
  const providedToken = String(req.headers['x-csrftoken'] || req.body?.csrf_token || '').trim();
  const expectedToken = req.kmCsrfToken;

  if (providedToken) {
    const a = Buffer.from(providedToken);
    const b = Buffer.from(expectedToken || '');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid CSRF token' });
      return;
    }
    next();
    return;
  }

  if (secFetchSite === 'cross-site') {
    res.status(403).json({ error: 'Cross-site mutation blocked without valid CSRF token' });
    return;
  }

  if (origin && host) {
    try {
      const originHost = new URL(String(origin)).host;
      if (originHost !== host) {
        res.status(403).json({ error: 'Cross-origin mutation blocked without valid CSRF token' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid Origin header' });
      return;
    }
  } else if (referer && host) {
    try {
      const refererHost = new URL(String(referer)).host;
      if (refererHost !== host) {
        res.status(403).json({ error: 'Cross-origin referer blocked without valid CSRF token' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid Referer header' });
      return;
    }
  }

  next();
}
