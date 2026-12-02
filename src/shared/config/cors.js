// CORS_ORIGINS = comma separated list of allowed browser origins, e.g.
//   CORS_ORIGINS=https://app.example.com,https://admin.example.com
// Not set: every origin is allowed (the old behaviour) and production logs a warning.
function parseOrigins(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function corsOptions(env = process.env, warn = console.warn) {
  const list = parseOrigins(env.CORS_ORIGINS);
  if (list.length === 0) {
    if (env.NODE_ENV === 'production') warn('CORS_ORIGINS is not set: any website can call this API from a browser. Set it to your frontend address.');
    return {};
  }
  return {
    origin(origin, cb) {
      // No Origin header = not a browser (curl, server to server, mobile app): allowed.
      if (!origin) return cb(null, true);
      return cb(null, list.includes(origin.replace(/\/+$/, '')));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  };
}

module.exports = { corsOptions, parseOrigins };
