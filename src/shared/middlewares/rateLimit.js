// Small in-memory rate limiter (no extra package). One process only: with several server
// instances each keeps its own counts, so the real limit is max x instances.

function createRateLimiter({ name = 'api', windowMs, max, keyFn = null, skipSuccessful = false, message = null }) {
  if (!(windowMs > 0) || !(max > 0)) throw new Error('rate limiter needs windowMs and max above zero');
  const hits = new Map(); // key -> { count, resetAt }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, Math.min(windowMs, 60 * 1000));
  if (sweep.unref) sweep.unref();

  const middleware = (req, res, next) => {
    const now = Date.now();
    const key = `${name}:${keyFn ? keyFn(req) : req.ip}`;
    let e = hits.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + windowMs };
      hits.set(key, e);
    }
    if (e.count >= max) {
      const retry = Math.max(1, Math.ceil((e.resetAt - now) / 1000));
      res.set('Retry-After', String(retry));
      return res.status(429).json({
        success: false,
        message: message || 'Too many requests. Please try again later.',
        retryAfterSeconds: retry,
      });
    }
    e.count += 1;
    if (skipSuccessful) {
      res.on('finish', () => {
        if (res.statusCode < 400 && e.count > 0) e.count -= 1;
      });
    }
    return next();
  };
  middleware.reset = () => hits.clear();
  return middleware;
}

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

// Limits for the real app. Off under NODE_ENV=test so the other test files can log in freely;
// tests/node/security.spec.js builds the limiters directly.
function buildLimiters(env = process.env) {
  const pass = (req, res, next) => next();
  if (env.NODE_ENV === 'test' || env.RATE_LIMIT_DISABLED === 'true') {
    return { api: pass, login: pass, signup: pass, passwordReset: pass };
  }
  const byUser = (req) => `${req.ip}:${String((req.body && req.body.username) || '').trim().toLowerCase()}`;
  return {
    // Everything under /api, generous.
    api: createRateLimiter({ name: 'api', windowMs: 15 * 60 * 1000, max: num(env.RATE_LIMIT_API_MAX, 1000) }),
    // Wrong passwords only: 10 failures per 15 minutes for the same IP and username.
    login: createRateLimiter({ name: 'login', windowMs: 15 * 60 * 1000, max: num(env.RATE_LIMIT_LOGIN_MAX, 10), keyFn: byUser, skipSuccessful: true, message: 'Too many failed sign-in attempts. Please try again in a few minutes.' }),
    signup: createRateLimiter({ name: 'signup', windowMs: 60 * 60 * 1000, max: num(env.RATE_LIMIT_SIGNUP_MAX, 10) }),
    passwordReset: createRateLimiter({ name: 'pwreset', windowMs: 60 * 60 * 1000, max: num(env.RATE_LIMIT_RESET_MAX, 5) }),
  };
}

module.exports = { createRateLimiter, buildLimiters };
