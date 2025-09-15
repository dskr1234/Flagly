import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());

/** TYPES (JSDoc)
 * @typedef {{ key:string, type:'boolean'|'json'|'multivariate', default:any, rolloutPercent?:number, rules?:any[], variants?:Record<string,any> }} Flag
 */

// ---------- persistence ----------
const DATA_FILE = path.join(__dirname, 'flags.json');
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });

function loadStore() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      const seed = {
        'DEMO_ENV_KEY_123': [
          { key:'betaNavbar', type:'boolean', default:false, rolloutPercent:20 },
          { key:'newCheckout', type:'boolean', default:false, rolloutPercent:30 },
          { key:'heroTheme', type:'multivariate', default:'classic',
            variants:{ classic:'classic', neon:'neon', minimal:'minimal' }, rolloutPercent:100 }
          ]
      };
      fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2), 'utf-8');
      return seed;
    }
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
  } catch (e) {
    console.error('[flagly] load error', e);
    return {};
  }
}

function saveStore(s) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(s, null, 2), 'utf-8');
    console.log('[flagly] saved ->', DATA_FILE);
  } catch (e) {
    console.error('[flagly] save error', e);
  }
}

let store = loadStore();

// ---------- helpers ----------
function etagFor(obj) {
  return crypto.createHash('md5').update(JSON.stringify(obj)).digest('hex');
}

// ---------- SSE fanout ----------
/** @type {Array<{env:string, res: import('express').Response}>} */
let clients = [];
function notify(env) {
  const msg = `data: update\n\n`;
  clients.filter(c => c.env === env).forEach(c => c.res.write(msg));
}

app.get('/v1/stream', (req, res) => {
  const env = String(req.query.env || '');
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`data: hello\n\n`);
  clients.push({ env, res });
  req.on('close', () => { clients = clients.filter(c => c.res !== res); });
});

// ---------- API ----------
app.get('/v1/flags', (req, res) => {
  const env = String(req.query.env || '');
  const flags = store[env] || [];
  const tag = etagFor(flags);
  res.setHeader('Cache-Control', 'no-store');
  if (req.header('if-none-match') === tag) return res.status(304).end();
  res.setHeader('etag', tag);
  res.json({ flags });
});

app.post('/v1/flags/upsert', (req, res) => {
  const { envKey, flag } = req.body || {};
  if (!envKey || !flag?.key) return res.status(400).json({ error: 'envKey and flag.key required' });
  const list = store[envKey] || (store[envKey] = []);
  const idx = list.findIndex(f => f.key === flag.key);
  if (idx >= 0) list[idx] = { ...list[idx], ...flag };
  else list.push(flag);
  saveStore(store);
  notify(envKey);
  res.json({ ok: true, flags: list });
});

app.post('/v1/flags/toggle', (req, res) => {
  const { envKey, key, default: def, rolloutPercent } = req.body || {};
  if (!envKey || !key) return res.status(400).json({ error: 'envKey and key required' });
  const list = store[envKey] || (store[envKey] = []);
  const idx = list.findIndex(f => f.key === key);
  if (idx >= 0) {
    if (def !== undefined) list[idx].default = def;
    if (typeof rolloutPercent === 'number') list[idx].rolloutPercent = rolloutPercent;
  } else {
    list.push({ key, type:'boolean', default:!!def, rolloutPercent: rolloutPercent ?? 0 });
  }
  saveStore(store);
  notify(envKey);
  res.json({ ok: true, flags: list });
});

// optional: per-user override example
app.post('/v1/overrides/upsert', (req, res) => {
  const { envKey, flagKey, userId, value } = req.body || {};
  if (!envKey || !flagKey || !userId) return res.status(400).json({ error: 'envKey, flagKey, userId required' });
  const list = store[envKey] || (store[envKey] = []);
  const idx = list.findIndex(f => f.key === flagKey);
  if (idx < 0) return res.status(404).json({ error: 'flag not found' });
  const f = list[idx];
  f.rules = f.rules || [];
  f.rules.push({ priority: 1000, attr:'id', equals: userId, value });
  saveStore(store);
  notify(envKey);
  res.json({ ok: true, flags: list });
});

// debug
app.get('/v1/debug/info', (_req, res) => {
  res.json({
    file: DATA_FILE,
    exists: fs.existsSync(DATA_FILE),
    envs: Object.keys(store)
  });
});

const PORT = process.env.PORT || 4600;
app.listen(PORT, () => {
  console.log(`Flagly API running on http://localhost:${PORT}`);
  console.log('[flagly] DATA_FILE =', DATA_FILE);
});