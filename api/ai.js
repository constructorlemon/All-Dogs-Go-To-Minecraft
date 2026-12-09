'use strict';

// Server-only AI endpoint for the deployed game.
//
// The browser POSTs a prompt here; this function calls AI.getKey() (typically
// the single OPEN_CODE_KEY, or the keygen fallback) to obtain an OpenAI key,
// asks OpenAI for an answer, and returns only the answer text.
// OPEN_CODE_KEY / KEYGEN_TOKEN / KEYGEN_URL never leave the server and the
// OpenAI key is never included in a response.
//
// Request (POST, same origin):
//   { "prompt": "..." }
//   or { "messages": [{ "role": "user", "content": "..." }] }
//
// Response:
//   200 { ok: true, reply: "...", model: "gpt-4o-mini" }
//   4xx/5xx { ok: false, error: "message to show on screen" }
//
// Security controls:
//   - POST only; other methods (except OPTIONS preflight) are rejected.
//   - Origin must match the deployment host or AI_ALLOWED_ORIGINS.
//   - Body size, message count, and total text are capped.
//   - Model and token budget are chosen by the server; client values are ignored.
//   - Per-IP and global in-memory rate limits reduce credit-burning abuse.
//   - Responses are no-store and never contain the OpenAI key or keygen token.
//   - Upstream auth errors are retried once with a fresh key, then reported
//     generically so the failure cannot be used to probe key state.

var crypto = require('crypto');
var AI = require('../tools/AI.js');

var OPENAI_BASE = 'https://api.openai.com/v1';
var MAX_BODY_BYTES = 32 * 1024;
var MAX_TOTAL_CHARS = 8000;
var MAX_MESSAGE_CHARS = 4000;
var MAX_MESSAGES = 12;
var ALLOWED_ROLES = { system: true, user: true, assistant: true };

function envInt(name, fallback, min, max) {
  var value = parseInt(process.env[name], 10);
  if (!isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function httpError(status, message) {
  var err = new Error(message);
  err.status = status;
  return err;
}

function send(res, status, payload) {
  var body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function setBaseHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex');
}

function normalizedOrigin(value) {
  try { return new URL(value).origin; }
  catch (err) { return 'null'; }
}

function allowedOrigin(req) {
  var raw = req.headers.origin;
  if (!raw) return { allowed: true, origin: null };

  var origin = normalizedOrigin(raw);
  var allowed = String(process.env.AI_ALLOWED_ORIGINS || '')
    .split(',')
    .map(function (s) { return s.trim().replace(/\/+$/, ''); })
    .filter(Boolean);

  if (allowed.indexOf(origin) !== -1) return { allowed: true, origin: origin };

  // Same-origin requests always work, even if the deployment alias changes.
  var host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (host) {
    try {
      if (new URL(origin).host === host) return { allowed: true, origin: origin };
    } catch (err) { /* fall through */ }
  }

  return { allowed: false, origin: origin };
}

var buckets = new Map();
var globalBucket = { start: 0, count: 0 };

function clientKey(req) {
  var forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  var ip = forwarded || (req.socket && req.socket.remoteAddress) || 'unknown';
  var salt = process.env.AI_RATE_SALT || 'alldogs-ai';
  return crypto.createHash('sha256').update(salt + '|' + ip).digest('hex').slice(0, 24);
}

function bumpBucket(bucket, now, windowMs, max) {
  if (!bucket.start || now - bucket.start >= windowMs) {
    bucket.start = now;
    bucket.count = 0;
  }
  bucket.count += 1;
  return bucket.count <= max;
}

function checkRate(req) {
  var now = Date.now();
  var windowMs = envInt('AI_RATE_WINDOW_MS', 60000, 1000, 3600000);
  var perIp = envInt('AI_RATE_MAX', 20, 1, 1000);
  var globalMax = envInt('AI_GLOBAL_RATE_MAX', 120, 1, 10000);

  if (!bumpBucket(globalBucket, now, windowMs, globalMax)) {
    return { limited: true, retryAfter: Math.ceil((globalBucket.start + windowMs - now) / 1000) };
  }

  var id = clientKey(req);
  var bucket = buckets.get(id);
  if (!bucket) {
    bucket = { start: 0, count: 0 };
    buckets.set(id, bucket);
  }
  if (!bumpBucket(bucket, now, windowMs, perIp)) {
    return { limited: true, retryAfter: Math.ceil((bucket.start + windowMs - now) / 1000) };
  }

  // Opportunistic cleanup so a long-lived instance does not grow forever.
  if (buckets.size > 5000) {
    buckets.forEach(function (value, key) {
      if (now - value.start >= windowMs) buckets.delete(key);
    });
  }

  return { limited: false, retryAfter: 0 };
}

function parseJson(text) {
  if (!text) return {};
  try { return JSON.parse(text); }
  catch (err) { throw httpError(400, 'Request body must be valid JSON.'); }
}

function readJsonBody(req) {
  var pre = req.body;
  if (pre && typeof pre === 'object' && !Buffer.isBuffer(pre)) {
    return Promise.resolve(pre);
  }
  if (typeof pre === 'string' || Buffer.isBuffer(pre)) {
    var text = Buffer.isBuffer(pre) ? pre.toString('utf8') : pre;
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
      return Promise.reject(httpError(413, 'Request body is too large.'));
    }
    try { return Promise.resolve(parseJson(text)); }
    catch (err) { return Promise.reject(err); }
  }

  if (req.readableEnded) return Promise.resolve({});

  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    var tooLarge = false;

    req.on('data', function (chunk) {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks = [];
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', function () {
      if (tooLarge) {
        reject(httpError(413, 'Request body is too large.'));
        return;
      }
      try {
        resolve(parseJson(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });

    req.on('error', function () {
      reject(httpError(400, 'Could not read the request body.'));
    });
  });
}

function normalizeMessages(payload) {
  var source = payload && typeof payload === 'object' ? payload : {};
  var messages;

  if (Array.isArray(source.messages)) {
    messages = source.messages.map(function (entry) {
      if (!entry || typeof entry !== 'object') {
        throw httpError(400, 'Each message must be an object.');
      }
      var role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
      if (!ALLOWED_ROLES[role]) {
        throw httpError(400, 'Unsupported message role.');
      }
      if (typeof entry.content !== 'string') {
        throw httpError(400, 'Message content must be text.');
      }
      var content = entry.content.trim();
      if (!content) throw httpError(400, 'Message content cannot be empty.');
      if (content.length > MAX_MESSAGE_CHARS) {
        throw httpError(413, 'A message is too long.');
      }
      return { role: role, content: content };
    });
  } else if (typeof source.prompt === 'string') {
    var prompt = source.prompt.trim();
    if (!prompt) throw httpError(400, 'Prompt cannot be empty.');
    if (prompt.length > MAX_TOTAL_CHARS) {
      throw httpError(413, 'Prompt is too long.');
    }
    messages = [{ role: 'user', content: prompt }];
  } else {
    throw httpError(400, 'Send a "prompt" string or a "messages" array.');
  }

  if (!messages.length) throw httpError(400, 'At least one message is required.');
  if (messages.length > MAX_MESSAGES) {
    throw httpError(413, 'Too many messages.');
  }

  var total = 0;
  for (var i = 0; i < messages.length; i++) total += messages[i].content.length;
  if (total > MAX_TOTAL_CHARS) {
    throw httpError(413, 'Conversation is too long.');
  }

  return messages;
}

function modelName() {
  var model = String(process.env.AI_MODEL || 'gpt-4o-mini').trim();
  var allowed = String(process.env.AI_ALLOWED_MODELS || '')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean);

  // Keep the model server-controlled so a caller cannot select a costly one.
  if (allowed.length && allowed.indexOf(model) === -1) return allowed[0];
  return model || 'gpt-4o-mini';
}

async function askOpenAI(apiKey, messages) {
  var root = String(
    process.env.OPEN_CODE_BASE_URL ||
    process.env.OPENAI_BASE_URL ||
    OPENAI_BASE
  ).replace(/\/+$/, '');
  // Keep the default below the 10s Hobby function limit. Raise AI_TIMEOUT_MS
  // only after raising the function's maxDuration in the Vercel dashboard.
  var timeoutMs = envInt('AI_TIMEOUT_MS', 8000, 1000, 55000);
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs);

  var body = {
    model: modelName(),
    messages: messages,
    max_tokens: envInt('AI_MAX_TOKENS', 300, 1, 2000),
    temperature: 0.7
  };

  try {
    var res = await fetch(root + '/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + apiKey,
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; }
    catch (err) { data = null; }

    if (!res.ok) {
      var errObj = data && data.error && typeof data.error === 'object' ? data.error : null;
      var message = errObj && errObj.message
        ? String(errObj.message)
        : ('OpenAI request failed (' + res.status + ')');
      var err = new Error(message);
      err.status = res.status;
      err.stage = 'openai';
      throw err;
    }

    var choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    var content = choice && choice.message ? choice.message.content : '';
    if (typeof content !== 'string' || !content.trim()) {
      throw httpError(502, 'The AI service returned an empty answer.');
    }
    return content.trim();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw httpError(504, 'The AI service took too long to answer.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function answer(messages) {
  var key = await AI.getKey();
  try {
    return await askOpenAI(key, messages);
  } catch (err) {
    // A 401/403 means OpenAI no longer accepts the key. With the keygen
    // fallback, drop the cached key, request a fresh one, and retry exactly
    // once. A single OPEN_CODE_KEY has nothing to refresh, so report it.
    if (!err || (err.status !== 401 && err.status !== 403)) throw err;
    if (AI.usingDirectKey()) throw err;
    AI.clearCachedKey();
    var fresh = await AI.getKey({ forceRefresh: true });
    return await askOpenAI(fresh, messages);
  }
}

module.exports = async function handler(req, res) {
  setBaseHeaders(res);

  var origin = allowedOrigin(req);
  if (!origin.allowed) {
    return send(res, 403, { ok: false, error: 'This origin is not allowed to use the AI endpoint.' });
  }
  if (origin.origin) {
    res.setHeader('Access-Control-Allow-Origin', origin.origin);
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return send(res, 405, { ok: false, error: 'Use POST for this endpoint.' });
  }

  var contentType = String(req.headers['content-type'] || '');
  if (contentType && contentType.indexOf('application/json') !== 0) {
    return send(res, 415, { ok: false, error: 'Send the request as application/json.' });
  }

  var rate = checkRate(req);
  if (rate.limited) {
    res.setHeader('Retry-After', String(Math.max(1, rate.retryAfter)));
    return send(res, 429, { ok: false, error: 'Too many AI requests. Please wait a moment and try again.' });
  }

  var payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return send(res, err.status || 400, { ok: false, error: err.message });
  }

  var messages;
  try {
    messages = normalizeMessages(payload);
  } catch (err) {
    return send(res, err.status || 400, { ok: false, error: err.message });
  }

  try {
    var reply = await answer(messages);
    return send(res, 200, { ok: true, reply: reply, model: modelName() });
  } catch (err) {
    var status = err && err.status;
    if (!status || status < 400 || status >= 600) {
      // A missing KEYGEN_* variable is our misconfiguration; anything else
      // that reached this point is an upstream service failure.
      status = err && err.stage === 'config' ? 500 : 502;
    }

    // Do not let upstream auth failures reveal key state; the client only
    // needs a message it can show, while AI.js already logged error.fix.
    var message = err && err.message ? String(err.message) : 'The AI request failed.';
    if (status === 401 || status === 403) {
      status = 502;
      message = 'The AI service rejected the request. Please try again later.';
    }

    console.error('[api/ai]', (err && err.stage) || 'request', message);
    return send(res, status, { ok: false, error: message });
  }
};
