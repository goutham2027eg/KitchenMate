import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export function createRateLimiter(opts: {
  windowMs: number;
  maxRequests: number;
  prefix: string;
}) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = `${opts.prefix}:${req.kmSessionId || req.ip || 'anon'}`;
    let b = buckets.get(key);
    if (!b) {
      b = { timestamps: [] };
      buckets.set(key, b);
    }

    const cutoff = now - opts.windowMs;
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

/**
 * Enforce CSRF validation for cross-origin browser submissions while staying
 * compatible with existing same-origin JS and API test suites.
 */
export function validateBrowserCsrf(req: Request, res: Response, next: NextFunction) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  const providedToken = String(req.headers['x-csrftoken'] || req.body?.csrf_token || '').trim();
  const expectedToken = req.kmCsrfToken;

  // If request explicitly carries a CSRF token, it must match timing-safely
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

  // If cross-origin browser request omits CSRF token, reject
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
  }

  next();
}
