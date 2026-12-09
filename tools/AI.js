'use strict';

// Server-side AI helper.
//
// Primary path: OPEN_CODE_KEY from the environment is used directly.
// Fallback: when OPEN_CODE_KEY is empty, exchange KEYGEN_URL / KEYGEN_TOKEN
// via POST {KEYGEN_URL}/api/lookup-key for an OpenAI key. The reply is JSON:
// { apiKey, expiresAt }.
//
// Node-only on purpose: this file handles secrets. Do not load it from
// game.html or index.html. A deployed game should call a serverless
// endpoint that runs this code, not receive the token in the browser.

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var OPENAI_BASE = 'https://api.openai.com/v1';

var cached = {
  apiKey: '',
  expiresAt: 0 // epoch ms
};

class AIError extends Error {
  constructor(message, stage, details) {
    super(message);
    this.name = 'AIError';
    this.stage = stage || 'unknown';
    this.details = details || {};
  }
}

function parseEnv(text) {
  var out = {};
  var lines = String(text || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(0) === '#') continue;
    if (line.slice(0, 7) === 'export ') line = line.slice(7).trim();
    var eq = line.indexOf('=');
    if (eq === -1) continue;
    var name = line.slice(0, eq).trim();
    var value = line.slice(eq + 1).trim();
    if (!name) continue;
    if ((value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
        (value.charAt(0) === "'" && value.charAt(value.length - 1) === "'")) {
      value = value.slice(1, -1);
    }
    out[name] = value;
  }
  return out;
}

function loadEnv(file) {
  var envPath = file || path.join(ROOT, '.env');
  var parsed = {};
  if (fs.existsSync(envPath)) {
    parsed = parseEnv(fs.readFileSync(envPath, 'utf8'));
  }
  // Real process environment variables win over the file.
  return Object.assign({}, parsed, process.env);
}

function keygenConfig(env) {
  var e = env || loadEnv();
  return {
    url: String(e.KEYGEN_URL || '').replace(/\/+$/, ''),
    token: String(e.KEYGEN_TOKEN || '')
  };
}

// Preferred credential: a single API key used directly, with no keygen call.
function directKey(env) {
  var e = env || loadEnv();
  return String(e.OPEN_CODE_KEY || '').trim();
}

function usingDirectKey(env) {
  return !!directKey(env);
}

function parseExpiresAt(value) {
  if (typeof value === 'number' && isFinite(value)) {
    // Accept epoch seconds or milliseconds.
    return value < 1e12 ? value * 1000 : value;
  }
  var ms = Date.parse(String(value || ''));
  return isFinite(ms) ? ms : 0;
}

function keyUsable(cache, now) {
  return !!(cache && cache.apiKey && cache.expiresAt && cache.expiresAt > (now || Date.now()));
}

function clearCachedKey() {
  cached.apiKey = '';
  cached.expiresAt = 0;
}

function logFix(fix) {
  if (fix) console.error('[AI keygen fix]', String(fix));
}

function isAuthFailure(err) {
  return !!(err && err.stage === 'openai' && err.details &&
    (err.details.status === 401 || err.details.status === 403));
}

async function fetchOpenAIKey(config) {
  if (!config || !config.url) {
    throw new AIError('KEYGEN_URL is missing from .env', 'config');
  }
  if (!config.token) {
    throw new AIError('KEYGEN_TOKEN is missing from .env', 'config');
  }

  var endpoint = config.url + '/api/lookup-key';
  var res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + config.token,
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: '{}'
    });
  } catch (err) {
    throw new AIError('Could not reach the keygen endpoint: ' + (err && err.message || err),
      'keygen', { endpoint: endpoint });
  }

  var text = await res.text();
  var data = null;
  try { data = text ? JSON.parse(text) : null; }
  catch (err) { data = null; }

  // The service reports errors as { error: { message, fix } }.
  if (!res.ok || (data && data.error)) {
    var errObj = data && data.error && typeof data.error === 'object' ? data.error : null;
    var message = errObj && errObj.message ? String(errObj.message)
      : (typeof (data && data.error) === 'string' ? data.error
      : (text ? text.slice(0, 300) : ('Keygen request failed (' + res.status + ')')));
    if (errObj && errObj.fix) logFix(errObj.fix);
    throw new AIError(message, 'keygen', { status: res.status, endpoint: endpoint, fix: errObj && errObj.fix || '' });
  }

  var apiKey = data && typeof data.apiKey === 'string' ? data.apiKey.trim() : '';
  var expiresAt = parseExpiresAt(data && data.expiresAt);
  if (!apiKey) {
    throw new AIError('Keygen did not return an apiKey', 'keygen', { status: res.status, endpoint: endpoint });
  }
  if (!expiresAt) {
    throw new AIError('Keygen did not return a valid expiresAt', 'keygen', { status: res.status, endpoint: endpoint });
  }

  return { apiKey: apiKey, expiresAt: expiresAt };
}

// Returns the single OPEN_CODE_KEY when configured. Otherwise falls back to
// the keygen flow: a cached key is reused until expiresAt, then refreshed.
// forceRefresh only applies to the keygen fallback; a direct key cannot be
// refreshed.
async function getKey(options) {
  var opts = options || {};
  var env = opts.env || loadEnv(opts.envPath);

  var direct = directKey(env);
  if (direct) return direct;

  var now = typeof opts.now === 'number' ? opts.now : Date.now();
  if (!opts.forceRefresh && keyUsable(cached, now)) {
    return cached.apiKey;
  }

  var config = opts.config || keygenConfig(env);
  var next = await fetchOpenAIKey(config);
  cached.apiKey = next.apiKey;
  cached.expiresAt = next.expiresAt;
  return cached.apiKey;
}

async function listModels(apiKey, baseUrl) {
  if (!apiKey) throw new AIError('An OpenAI API key is required', 'config');

  var root = String(baseUrl || process.env.OPENAI_BASE_URL || OPENAI_BASE).replace(/\/+$/, '');
  var res = await fetch(root + '/models', {
    headers: {
      authorization: 'Bearer ' + apiKey,
      accept: 'application/json'
    }
  });
  var text = await res.text();
  var data = null;
  try { data = text ? JSON.parse(text) : null; }
  catch (err) { data = null; }

  if (!res.ok) {
    var errObj = data && data.error && typeof data.error === 'object' ? data.error : null;
    var message = errObj && errObj.message ? String(errObj.message)
      : (text ? text.slice(0, 300) : ('OpenAI models request failed (' + res.status + ')'));
    throw new AIError('OpenAI models request failed (' + res.status + '): ' + message,
      'openai', { status: res.status });
  }

  var rows = data && Array.isArray(data.data) ? data.data : [];
  var models = rows.map(function (m) {
    return { id: m.id, owned_by: m.owned_by, created: m.created };
  });
  models.sort(function (a, b) { return a.id.localeCompare(b.id); });
  return models;
}

// Fetches a key (direct or keygen), then lists models. A direct key is never
// refreshed because there is no keygen exchange to repeat.
async function listModelsWithKey(options) {
  var opts = options || {};
  var key = await getKey(opts);
  try {
    return await listModels(key, opts.baseUrl);
  } catch (err) {
    if (!isAuthFailure(err) || directKey(opts.env)) throw err;
    clearCachedKey();
    var fresh = await getKey(Object.assign({}, opts, { forceRefresh: true }));
    return await listModels(fresh, opts.baseUrl);
  }
}

function maskKey(key) {
  var s = String(key || '');
  if (s.length <= 12) return '***';
  return s.slice(0, 7) + '...' + s.slice(-4);
}

async function main() {
  try {
    var env = loadEnv();
    var direct = !!directKey(env);
    var key = await getKey({ env: env });
    var baseUrl = env.OPEN_CODE_BASE_URL || env.OPENAI_BASE_URL;
    var models;
    try {
      models = await listModels(key, baseUrl);
    } catch (err) {
      if (!isAuthFailure(err) || direct) throw err;
      clearCachedKey();
      key = await getKey({ env: env, forceRefresh: true });
      models = await listModels(key, baseUrl);
    }

    console.log(JSON.stringify({
      ok: true,
      source: direct ? 'OPEN_CODE_KEY' : 'keygen',
      key: maskKey(key),
      expiresAt: direct ? null : new Date(cached.expiresAt).toISOString(),
      count: models.length,
      models: models.map(function (m) { return m.id; })
    }, null, 2));
  } catch (err) {
    var out = {
      ok: false,
      stage: err.stage || 'unknown',
      error: err.message || String(err)
    };
    if (err.details && Object.keys(err.details).length) out.details = err.details;
    console.log(JSON.stringify(out, null, 2));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  AIError: AIError,
  parseEnv: parseEnv,
  loadEnv: loadEnv,
  keygenConfig: keygenConfig,
  directKey: directKey,
  usingDirectKey: usingDirectKey,
  parseExpiresAt: parseExpiresAt,
  fetchOpenAIKey: fetchOpenAIKey,
  getKey: getKey,
  clearCachedKey: clearCachedKey,
  listModels: listModels,
  listModelsWithKey: listModelsWithKey,
  maskKey: maskKey,
  main: main,
  _cache: cached
};
