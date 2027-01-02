// ALPARTA Data API: gateway with API keys, plans, metering and a user cabinet. Data comes from an internal catalog service
// (CATALOG_URL) and from read-only PostgreSQL pools. Only the public data classes are exposed (see CONTRACT.md).
import express from 'express';
import Database from 'better-sqlite3';
import YAML from 'yaml';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import pg from 'pg';
import nodemailer from 'nodemailer';
import maxmind from 'maxmind';
import { createWebhook, settlePayment } from './webhook.mjs';
import { createApplicability } from './applicability.mjs';

const require = createRequire(import.meta.url);
const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENV = {};
for (const f of [process.env.ALPARTA_API_ENV_FILE || '.env']) if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) ENV[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, "$2"); }
for (const k of Object.keys(ENV)) if (k.startsWith('YK_')) process.env[k] = ENV[k];
const PORT = Number(ENV.PORT || 3443), BASE = ENV.PUBLIC_BASE || 'https://api.alparta.com';
const CATALOG = ENV.CATALOG_URL || 'http://127.0.0.1:3190';

// ---------- plans config ----------
let T = YAML.parse(fs.readFileSync(path.join(__dir, 'tariffs.yaml'), 'utf8'));
const PLAN_ORDER = ['free', 'start', 'pro', 'business'];
const plan = id => T.plans[id] || T.plans.free;

// ---------- database ----------
const DB_FILE = ENV.DB_PATH || path.join(__dir, 'data', 'api.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL'); db.pragma('busy_timeout = 5000');
db.exec(`
create table if not exists users(id integer primary key, email text unique, country text, geo_country text, currency text default 'RUB', plan text default 'free', plan_until integer, period_start integer, used integer default 0, balance_kop integer default 0, vin_credits integer default 0, service integer default 0, created integer, blocked integer default 0);
create table if not exists codes(email text, hash text, exp integer, tries integer default 0, created integer);
create table if not exists sessions(hash text primary key, user_id integer, exp integer);
create table if not exists keys(id integer primary key, user_id integer, prefix text, hash text unique, name text, status text default 'active', created integer, last_used integer);
create table if not exists usage(id integer primary key, ts integer, key_id integer, user_id integer, endpoint text, status integer, units integer, cost_kop integer, ms integer, ip text);
create index if not exists usage_u on usage(user_id, ts);
create table if not exists ledger(id integer primary key, ts integer, user_id integer, kind text, amount_kop integer, vin_credits integer default 0, ref text unique, note text);
create table if not exists payments(id integer primary key, user_id integer, provider text, kind text, plan text, period text, amount_kop integer, currency text, status text, yk_id text unique, vin_pack integer, created integer, paid_at integer);
`);
for (const c of ["consent_at integer", "consent_ver text", "consent_ip text"]) { try { db.exec("alter table users add column " + c); } catch (e) {} }
const LEGAL_VER = "2026-12-18";
const now = () => Date.now();
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rnd = n => crypto.randomBytes(n).toString('hex');

// ---------- read-only pools ----------
const opt = { host: '127.0.0.1', max: 3, statement_timeout: 5000, options: '-c default_transaction_read_only=on', application_name: 'alparta-api' };
const PC = new pg.Pool({ ...opt, host: ENV.CATALOG_PG_HOST || '127.0.0.1', port: Number(ENV.CATALOG_PG_PORT || 5434), user: ENV.CATALOG_PG_USER || 'catalog', database: ENV.CATALOG_PG_DB || 'catalog', password: ENV.CATALOG_PG_PASSWORD });
const PB = new pg.Pool({ ...opt, host: ENV.BASES_PG_HOST || '127.0.0.1', port: Number(ENV.BASES_PG_PORT || 5432), user: ENV.BASES_PG_USER || 'parsers', database: ENV.BASES_PG_DB || 'bases', password: ENV.BASES_PG_PASSWORD });
PC.on('error', () => {}); PB.on('error', () => {});

// ---------- response cache ----------
const cache = new Map();
const cget = k => { const v = cache.get(k); if (v && v.t > now()) return v.d; cache.delete(k); return null; };
const cset = (k, d, sec) => { if (cache.size > 5000) cache.clear(); cache.set(k, { d, t: now() + sec * 1000 }); };

// ---------- GeoIP ----------
let geo = null;
maxmind.open(path.join(__dir, 'geo', 'dbip-country-lite.mmdb')).then(r => { geo = r; }).catch(() => {});
const realIp = req => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const geoCountry = ip => { try { const r = geo && geo.get(ip); return (r && r.country && r.country.iso_code) || null; } catch { return null; } };
const currencyOf = c => (c === 'RU' ? 'RUB' : 'USD');

// ---------- errors ----------
class E extends Error { constructor(status, code, msg, extra) { super(msg); this.status = status; this.code = code; this.extra = extra; } }
const fail = (s, c, m, x) => { throw new E(s, c, m, x); };

// ---------- keys, sessions ----------
function newKey(userId, name, service) {
  const secret = (service ? 'ak_test_' : 'ak_live_') + rnd(16);
  const r = db.prepare('insert into keys(user_id,prefix,hash,name,created) values(?,?,?,?,?)').run(userId, secret.slice(0, 16), sha(secret), name || '', now());
  return { id: r.lastInsertRowid, key: secret };
}
function bearer(req) { const h = req.headers.authorization || ''; const m = /^Bearer\s+(\S+)/i.exec(h); return m ? m[1] : (req.headers['x-api-key'] || null); }
function authKey(req) {
  const k = bearer(req); if (!k) fail(401, 'key_missing', 'Нужен заголовок Authorization: Bearer $API_KEY');
  const row = db.prepare('select k.id kid,k.status,u.* from keys k join users u on u.id=k.user_id where k.hash=?').get(sha(k));
  if (!row || row.status !== 'active') fail(401, 'key_invalid', 'Ключ не найден или отозван');
  if (row.blocked) fail(403, 'account_blocked', 'Аккаунт заблокирован');
  return row;
}
function authSession(req) {
  const c = /(?:^|;\s*)aps=([a-f0-9]+)/.exec(req.headers.cookie || '');
  const tok = c ? c[1] : (/^Session\s+(\S+)/i.exec(req.headers.authorization || '') || [])[1];
  if (!tok) fail(401, 'not_logged_in', 'Требуется вход');
  const s = db.prepare('select * from sessions where hash=? and exp>?').get(sha(tok), now());
  if (!s) fail(401, 'not_logged_in', 'Сессия истекла');
  return db.prepare('select * from users where id=?').get(s.user_id);
}

// ---------- quotas, balance ----------
function dayKey(t) { return new Date(t).toISOString().slice(0, 10); }
function normalizeUser(u) {  // expired paid plan -> free; period rollover
  const t = now();
  if (u.plan !== 'free' && u.plan_until && u.plan_until < t) { db.prepare("update users set plan='free',plan_until=null,period_start=?,used=0 where id=?").run(t, u.id); u.plan = 'free'; u.plan_until = null; u.period_start = t; u.used = 0; }
  const p = plan(u.plan); const len = (p.quota_period === 'day' ? 1 : T.period_days) * 86400e3;
  let ps = u.period_start || t;
  if (p.quota_period === 'day') { const d0 = Date.parse(dayKey(t)); if (ps < d0) { ps = d0; db.prepare('update users set period_start=?,used=0 where id=?').run(ps, u.id); u.used = 0; } }
  else if (ps + len <= t) { ps += Math.floor((t - ps) / len) * len; db.prepare('update users set period_start=?,used=0 where id=?').run(ps, u.id); u.used = 0; }
  u.period_start = ps; return u;
}
const rl = new Map();  // rps per user
function rpsCheck(u, p) {
  const t = now(), a = (rl.get(u.id) || []).filter(x => x > t - 1000);
  if (a.length >= p.rps) { rl.set(u.id, a); fail(429, 'rate_limited', `Лимит ${p.rps} запр./сек для тарифа ${p.title}`, { retry_after: 1 }); }
  a.push(t); rl.set(u.id, a);
}
function ledger(u, kind, amount_kop, credits, ref, note) {
  try { db.prepare('insert into ledger(ts,user_id,kind,amount_kop,vin_credits,ref,note) values(?,?,?,?,?,?,?)').run(now(), u.id, kind, amount_kop, credits || 0, ref || null, note || null); }
  catch (e) { if (/UNIQUE/.test(e.message)) return false; throw e; }
  db.prepare('update users set balance_kop=balance_kop+?,vin_credits=vin_credits+? where id=?').run(amount_kop, credits || 0, u.id);
  return true;
}
const rubFmt = k => (k / 100).toFixed(2);

// ---------- catalog proxy ----------
async function cat(pathq, opts = {}) {
  const ck = 'c:' + pathq + (opts.body ? JSON.stringify(opts.body) : ''); const hit = !opts.nocache && cget(ck); if (hit) return hit;
  const r = await fetch(CATALOG + pathq, { method: opts.body ? 'POST' : 'GET', headers: { 'x-license-key': ENV.CATALOG_LICENSE_KEY, 'x-device-id': 'gateway', 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: AbortSignal.timeout(25000) }).catch(() => fail(502, 'upstream_unavailable', 'Источник данных временно недоступен'));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) fail(r.status === 404 ? 404 : 502, r.status === 404 ? 'not_found' : 'upstream_error', (d.error && d.error.message) || 'Ошибка источника');
  cset(ck, d, opts.ttl || 600); return d;
}
const refOf = (brand, number) => encodeURIComponent(brand) + '/' + encodeURIComponent(number);
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9А-Я]/g, '');
async function findPartId(brand, number) {  // brand+number -> internal part_id (never exposed)
  const d = await cat('/search/number?limit=30&q=' + encodeURIComponent(number) + '&brand=' + encodeURIComponent(brand));
  const nb = norm(brand), nn = norm(number);
  const m = (d.matches || []).find(x => norm(x.number) === nn && (norm(x.brand) === nb || norm(x.family) === nb));
  if (!m) fail(404, 'not_found', 'Деталь не найдена');
  return m.part_id;
}

// ---------- data endpoints (sanitizers: no internal IDs, photos, prices or source names) ----------
const feat = f => { if (!T.features[f]) fail(501, 'feature_disabled', 'Эндпоинт пока недоступен'); };
const H = {};
H.search = async (req) => {
  feat('search'); const q = String(req.query.q || '').trim(); if (q.length < 2) fail(400, 'bad_request', 'Параметр q: минимум 2 символа');
  if (/^[A-HJ-NPR-Z0-9]{17}$/i.test(q)) fail(400, 'vin_use_vin_endpoint', 'Для VIN используйте /v1/vin/{vin} (платно)');
  const d = await cat('/search/number?limit=' + Math.min(Number(req.query.limit) || 20, 50) + '&q=' + encodeURIComponent(q) + (req.query.brand ? '&brand=' + encodeURIComponent(req.query.brand) : ''));
  return { q, normalized: d.number_fix, total: (d.matches || []).length, results: (d.matches || []).map(m => ({ brand: m.brand, number: m.number, name: m.name, match: m.match, href: `/v1/parts/${refOf(m.brand, m.number)}` })), analogs_count: d.analogs_count ?? null };
};
H.part = async (req) => {
  feat('parts'); const { brand, number } = req.params; const id = await findPartId(brand, number);
  const d = (await cat('/parts/' + encodeURIComponent(id))).part;
  return { brand: d.brand, number: d.number, number_normalized: d.number_fix, name: d.name, name_en: d.name_en || null, category: d.category || null, oe_numbers: (d.oe || []).map(o => ({ brand: o.brand, number: o.number })), counts: { oe: d.counts && d.counts.oe, crosses: d.counts && d.counts.crosses }, links: { crosses: `/v1/parts/${refOf(d.brand, d.number)}/crosses` } };
};
H.crosses = async (req) => {
  feat('crosses'); const { brand, number } = req.params; const id = await findPartId(brand, number);
  const kind = ['oe', 'iam', 'all'].includes(req.query.kind) ? req.query.kind : 'all';
  const d = await cat('/parts/' + encodeURIComponent(id) + '/crosses?limit=' + Math.min(Number(req.query.limit) || 100, 500) + '&kind=' + kind, { ttl: 1800 });
  return { brand, number, total: d.total, crosses: (d.crosses || []).map(c => ({ kind: c.kind, brand: c.brand, number: c.number, name: c.name || null })) };
};
H.disabled = f => async () => { feat(f); };
const appl = createApplicability({ slowMs: Number(ENV.APPLICABILITY_SLOW_MS || 500), query: (t, v) => PC.query(t, v), table: ENV.FITMENT_TABLE || 'cat.fitment_public',
  resolveVin: async vin => { if (!/^[A-HJ-NPR-Z0-9]{11,17}$/.test(vin)) fail(400, 'bad_vin', 'Invalid VIN'); const d = await cat('/vin/' + vin, { ttl: 3600 }); return d.resolved ? { make: d.resolved.make, model: d.resolved.model, year: d.resolved.year } : null; } });
H.applicability = async req => {
  feat('applicability');
  try { return await appl.handle(req.params, req.query); }
  catch (e) { if (e.code === '42P01') fail(501, 'feature_disabled', 'Fitment data is not provisioned'); throw e; }  // fitment view missing
};
H.brands = async (req) => {
  feat('brands'); const q = String(req.query.q || '').trim(); const lim = Math.min(Number(req.query.limit) || 100, 500), off = Number(req.query.offset) || 0;
  const k = `brands:${q}:${lim}:${off}`; let d = cget(k);
  if (!d) { const w = q ? 'where brand ilike $1 or fam ilike $1' : ''; const a = q ? ['%' + q + '%'] : [];
    const r = await PC.query(`select brand, fam as family from cat.brand_fam ${w} order by brand limit ${lim} offset ${off}`, a);
    const c = await PC.query(`select count(*)::int n from cat.brand_fam ${w}`, a); d = { total: c.rows[0].n, brands: r.rows }; cset(k, d, 3600); }
  return d;
};
H.makes = async (req) => {
  feat('vehicles'); const type = ['PC', 'CV', 'MC', 'ENG', 'AXLE'].includes(req.query.type) ? req.query.type : 'PC';
  const d = await cat('/makes?type=' + type + '&q=' + encodeURIComponent(req.query.q || ''), { ttl: 3600 });
  return { type, total: d.total, makes: (d.makes || []).map(m => ({ make: m.make, title: m.title, models: m.models, popular: !!m.popular })) };
};
H.models = async (req) => {
  feat('vehicles'); const type = ['PC', 'CV', 'MC', 'ENG', 'AXLE'].includes(req.query.type) ? req.query.type : 'PC';
  const d = await cat(`/makes/${encodeURIComponent(req.params.make)}/models?type=${type}&q=${encodeURIComponent(req.query.q || '')}${req.query.year ? '&year=' + Number(req.query.year) : ''}`, { ttl: 3600 });
  return { make: req.params.make, total: d.total, models: (d.models || []).map(m => ({ model: m.title, full: m.full, years_from: m.y1, years_to: m.y2, modifications: m.modifications, bodies: m.bodies || null })) };
};
H.catalogs = async () => {
  feat('catalogs'); let d = cget('catalogs'); if (d) return d;
  const r = await PB.query(`select brand, market, count(*)::int catalogs from ${ENV.COVERAGE_TABLE || 'coverage.source'} where brand is not null group by brand, market order by brand, market`);
  d = { total: r.rows.length, coverage: r.rows.map(x => ({ brand: x.brand, market: x.market, sources: x.catalogs })), note: 'Покрытие данных ALPARTA по маркам и рынкам; сырые каталоги не отдаются.' }; cset('catalogs', d, 3600); return d;
};
H.vin = async (req, u) => {
  feat('vin'); const vin = String(req.params.vin || '').toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{11,17}$/.test(vin)) fail(400, 'bad_vin', 'Некорректный VIN/номер кузова');
  const d = await cat('/vin/' + vin, { ttl: 3600 });
  const out = { vin: d.vin || vin, valid: d.valid !== false, decoded: d.decoded ? { wmi: d.decoded.wmi, country: d.decoded.country, make: d.decoded.make, manufacturer: d.decoded.manufacturer, year: d.decoded.year, year_candidates: d.decoded.year_candidates } : null,
    resolved: d.resolved ? { make: d.resolved.make, model: d.resolved.model, year: d.resolved.year, confidence: d.resolved.confidence, confidence_score: d.resolved.confidence_score, exact_engine: !!d.resolved.exact_engine } : null,
    candidates: (d.candidates || []).map(c => ({ model: c.title, main: !!c.main })), ambiguous: !!d.ambiguous, note: d.note || null };
  if (T.features.vin_vehicles) out.vehicles = (d.vehicles || []).map(v => ({ title: v.title, engine: v.engine, engine_codes: v.engine_codes, fuel: v.fuel, kw: v.kw, hp: v.hp, ccm: v.ccm, body: v.body, year_from: v.y1, year_to: v.y2 }));
  return out;
};

// ---------- wrapper: metering, limits, VIN billing ----------
function wrap(name, handler, opts = {}) {
  return async (req, res) => {
    const t0 = now(); let u, kid = null, status = 200, units = 0, cost = 0;
    try {
      const row = authKey(req); kid = row.kid; u = normalizeUser(row); const p = plan(u.plan);
      if (String(req.headers["x-alparta-client"] || "").toLowerCase() === "mcp" && !p.mcp && !u.service) fail(403, "mcp_requires_pro", "MCP доступен на тарифе Pro и выше / MCP is available on the Pro plan and above", { upgrade_url: BASE + "/cabinet" });
      rpsCheck(u, p);
      let chargeVin = null;
      if (opts.vin) {   // VIN is always paid and outside the quota
        const price = Math.round((u.service ? 0 : (p.vin_price_rub ?? T.vin.price_rub)) * 100);
        if (u.vin_credits > 0) chargeVin = { credits: 1, kop: 0 };
        else if (u.balance_kop >= price) chargeVin = { credits: 0, kop: price };
        else fail(402, 'payment_required', 'Недостаточно средств для VIN-запроса: пополните баланс или купите пакет', { price_rub: price / 100, balance_rub: u.balance_kop / 100, vin_credits: u.vin_credits, topup_url: BASE + '/cabinet' });
        cost = chargeVin.kop;
      } else {
        units = T.units[opts.unit || 'default'] || 1;
        if (u.used + units > p.quota) {
          const ov = p.overage_rub != null ? Math.round(p.overage_rub * units * 100) : null;
          if (ov != null && ov > 0 && u.balance_kop >= ov) { cost = ov; }
          else fail(429, 'quota_exceeded', `Квота тарифа ${p.title} исчерпана (${p.quota}/${p.quota_period === 'day' ? 'сутки' : 'период'})`, { quota: p.quota, used: u.used, reset: p.quota_period === 'day' ? 'UTC 00:00' : new Date(u.period_start + T.period_days * 86400e3).toISOString(), upgrade_url: BASE + '/cabinet' });
        }
      }
      const out = await handler(req, u);
      if (chargeVin) { ledger(u, 'vin', -chargeVin.kop, -chargeVin.credits, null, 'VIN ' + req.params.vin); u.balance_kop -= chargeVin.kop; u.vin_credits -= chargeVin.credits; }
      else { db.prepare('update users set used=used+? where id=?').run(units, u.id); u.used += units; if (cost) { ledger(u, 'overage', -cost, 0, null, name); u.balance_kop -= cost; } }
      const rem = Math.max(0, p.quota - u.used);
      res.set({ 'X-RateLimit-Limit': p.quota, 'X-RateLimit-Remaining': rem, 'X-RateLimit-Plan': p.title, 'X-RateLimit-Rps': p.rps, 'X-Balance-Rub': rubFmt(u.balance_kop), 'X-VIN-Credits': u.vin_credits });
      if (opts.vin) res.set('X-Request-Cost-Rub', rubFmt(cost));
      res.json({ ok: true, data: out, meta: { source: 'ALPARTA', units, cost_rub: cost / 100, ms: now() - t0 } });
    } catch (e) {
      status = e.status || 500; if (!(e instanceof E)) { console.error(name, e); }
      if (u) { const p = plan(u.plan); res.set({ 'X-RateLimit-Limit': p.quota, 'X-RateLimit-Remaining': Math.max(0, p.quota - (u.used || 0)), 'X-RateLimit-Plan': p.title }); }
      if (e.extra && e.extra.retry_after) res.set('Retry-After', e.extra.retry_after);
      res.status(status).json({ ok: false, error: { code: e.code || 'internal', message: e instanceof E ? e.message : 'Внутренняя ошибка', ...(e.extra || {}) } });
      if (!u) { units = 0; }
    } finally {
      if (u && kid && status !== 401) { try { db.prepare('insert into usage(ts,key_id,user_id,endpoint,status,units,cost_kop,ms,ip) values(?,?,?,?,?,?,?,?,?)').run(t0, kid, u.id, name, status, status < 400 ? units : 0, status < 400 ? cost : 0, now() - t0, realIp(req)); db.prepare('update keys set last_used=? where id=?').run(t0, kid); } catch {} }
    }
  };
}

// ---------- application ----------
const app = express();
app.set('trust proxy', 'loopback'); app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type,x-api-key', 'access-control-expose-headers': 'x-ratelimit-limit,x-ratelimit-remaining,x-ratelimit-plan,retry-after,x-balance-rub,x-vin-credits,x-request-cost-rub' }); if (req.method === 'OPTIONS') return res.sendStatus(204); next(); });
app.use(express.json({ limit: '32kb' }));
const V = express.Router();
V.get('/search', wrap('search', H.search));
V.get('/parts/:brand/:number', wrap('part', H.part));
V.get('/parts/:brand/:number/crosses', wrap('crosses', H.crosses));
V.get('/parts/:brand/:number/applicability', wrap('applicability', H.applicability));
V.get('/parts/:brand/:number/offers', wrap('offers', H.disabled('offers'), { unit: 'offers' }));
V.get('/brands', wrap('brands', H.brands));
V.get('/vehicles', wrap('vehicles', H.makes));
V.get('/vehicles/:make/models', wrap('models', H.models));
V.get('/catalogs', wrap('catalogs', H.catalogs));
V.get('/vin/:vin', wrap('vin', H.vin, { vin: true }));
V.get('/usage', (req, res) => { try {
  const row = authKey(req); const u = normalizeUser(row); const p = plan(u.plan);
  const days = db.prepare("select date(ts/1000,'unixepoch') d, count(*) n, sum(units) units from usage where user_id=? and ts>? group by d order by d desc").all(u.id, now() - 30 * 86400e3);
  res.json({ ok: true, data: { plan: u.plan, plan_until: u.plan_until ? new Date(u.plan_until).toISOString() : null, quota: p.quota, quota_period: p.quota_period, used: u.used, remaining: Math.max(0, p.quota - u.used), rps: p.rps, balance_rub: u.balance_kop / 100, vin_credits: u.vin_credits, vin_price_rub: p.vin_price_rub ?? T.vin.price_rub, last_30_days: days } });
} catch (e) { res.status(e.status || 500).json({ ok: false, error: { code: e.code || 'internal', message: e.message } }); } });
V.get('/tariffs', (req, res) => res.json({ ok: true, data: publicTariffs() }));
app.use('/v1', V);

function publicTariffs() {
  const plans = Object.entries(T.plans).map(([id, p]) => ({ id, title: p.title, price_rub: p.price_rub ?? null, price_usd: p.price_usd ?? null, quota: p.quota ?? null, quota_period: p.quota_period ?? null, rps: p.rps ?? null, overage_rub: p.overage_rub ?? null, vin_price_rub: p.vin_price_rub ?? null, mcp: !!p.mcp, live_prices: !!p.live_prices, contact: !!p.contact, from_rub: p.from_rub ?? null, sla: p.sla || null }));
  return { plans, annual_discount: T.annual_discount, vin: T.vin, topup: T.topup, payments: T.payments, intl: { domain: T.intl.domain } };
}

// ---------- cabinet: registration, codes, keys ----------
const A = express.Router();
const jerr = (res, e) => res.status(e.status || 500).json({ ok: false, error: { code: e.code || 'internal', message: e instanceof E ? e.message : 'Ошибка' } });
const guard = fn => async (req, res) => { try { if (req.method !== 'GET' && !String(req.headers['content-type'] || '').includes('json')) fail(415, 'json_required', 'Content-Type: application/json'); await fn(req, res); } catch (e) { if (!(e instanceof E)) console.error(e); jerr(res, e); } };
let mailer = null;
function getMailer() {
  if (mailer) return mailer; const l = [ENV.SMTP_HOST, ENV.SMTP_USER, ENV.SMTP_PASS];
  mailer = { t: nodemailer.createTransport({ host: l[0], port: Number(ENV.SMTP_PORT || 465), secure: true, auth: { user: l[1], pass: l[2] } }), from: l[1] }; return mailer;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
A.post('/auth/request', guard(async (req, res) => {
  if (!T.signup_open) fail(403, 'signup_closed', 'Регистрация закрыта');
  const email = String(req.body.email || '').trim().toLowerCase(); if (!EMAIL_RE.test(email) || email.length > 120) fail(400, 'bad_email', 'Некорректный e-mail');
  const recent = db.prepare('select count(*) n from codes where email=? and created>?').get(email, now() - 3600e3).n; if (recent >= 4) fail(429, 'too_many_codes', 'Слишком много кодов, попробуйте через час');
  const ipc = db.prepare('select count(*) n from codes where created>?').get(now() - 3600e3).n; if (ipc > 300) fail(429, 'busy', 'Повторите позже');
  const code = String(crypto.randomInt(100000, 1000000));
  db.prepare('insert into codes(email,hash,exp,created) values(?,?,?,?)').run(email, sha(email + ':' + code), now() + 10 * 60e3, now());
  const test = /@alparta-test\.invalid$/.test(email);
  if (!test) { const m = getMailer(); await m.t.sendMail({ from: `ALPARTA API <${m.from}>`, replyTo: 'ALPARTA API <api@alparta.ru>', to: email, subject: 'Код входа ALPARTA API: ' + code, text: `Ваш код входа: ${code}\nДействует 10 минут. Если вы не запрашивали код, просто проигнорируйте письмо.` }); }
  res.json({ ok: true, sent: true, ...(test ? { test_code: code } : {}) });
}));
A.post('/auth/verify', guard(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), code = String(req.body.code || '').trim();
  const c = db.prepare('select rowid r,* from codes where email=? and exp>? order by created desc limit 1').get(email, now()); if (!c) fail(400, 'code_expired', 'Код истёк, запросите новый');
  if (c.tries >= 5) fail(429, 'too_many_tries', 'Слишком много попыток'); db.prepare('update codes set tries=tries+1 where rowid=?').run(c.r);
  if (c.hash !== sha(email + ':' + code)) fail(400, 'code_invalid', 'Неверный код');
  db.prepare('delete from codes where email=?').run(email);
  let u = db.prepare('select * from users where email=?').get(email); const ip = realIp(req); const g = geoCountry(ip);
  if (!u) {  // country is fixed at registration: GeoIP by default, can be chosen manually
    if (req.body.agree !== true) fail(400, "consent_required", "Необходимо принять Оферту и Политику обработки ПД / You must accept the Terms and Privacy Policy");
    let decl = String(req.body.country || '').toUpperCase().slice(0, 2); if (!/^[A-Z]{2}$/.test(decl)) decl = g || 'RU';
    const r = db.prepare('insert into users(email,country,geo_country,currency,plan,period_start,created) values(?,?,?,?,?,?,?)').run(email, decl, g, currencyOf(decl), 'free', now(), now());
    db.prepare('update users set consent_at=?,consent_ver=?,consent_ip=? where id=?').run(now(), LEGAL_VER, ip, r.lastInsertRowid); u = db.prepare('select * from users where id=?').get(r.lastInsertRowid); u._firstKey = newKey(u.id, 'default').key;   // the first key is shown only once
  }
  const tok = rnd(24); db.prepare('insert into sessions(hash,user_id,exp) values(?,?,?)').run(sha(tok), u.id, now() + 30 * 86400e3);
  res.set('Set-Cookie', `aps=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}`);
  res.json({ ok: true, session: tok, country: u.country, currency: u.currency, new_account: !!u._firstKey, first_key: u._firstKey || null });
}));
A.post('/auth/logout', guard(async (req, res) => { res.set('Set-Cookie', 'aps=; Path=/; Max-Age=0'); res.json({ ok: true }); }));
A.get('/geo', guard(async (req, res) => { const ip = realIp(req); const c = geoCountry(ip); res.json({ ok: true, country: c, currency: currencyOf(c || 'RU'), payments: T.payments, intl_domain: T.intl.domain }); }));
A.get('/me', guard(async (req, res) => {
  const u = normalizeUser(authSession(req)); const p = plan(u.plan);
  const keys = db.prepare('select id,prefix,name,status,created,last_used from keys where user_id=? order by id').all(u.id).map(k => ({ ...k, key_masked: k.prefix + '…' }));
  const pay = db.prepare('select id,kind,plan,period,amount_kop,status,created,paid_at from payments where user_id=? order by id desc limit 20').all(u.id);
  const hist = db.prepare('select ts,kind,amount_kop,vin_credits,note from ledger where user_id=? order by id desc limit 30').all(u.id);
  const days = db.prepare("select date(ts/1000,'unixepoch') d, count(*) n, sum(units) units from usage where user_id=? and ts>? group by d order by d desc").all(u.id, now() - 30 * 86400e3);
  const recent = db.prepare('select ts,endpoint,status,units,cost_kop,ms from usage where user_id=? order by id desc limit 30').all(u.id);
  res.json({ ok: true, account: { email: u.email, country: u.country, currency: u.currency, plan: u.plan, plan_until: u.plan_until, quota: p.quota, quota_period: p.quota_period, used: u.used, rps: p.rps, balance_rub: u.balance_kop / 100, vin_credits: u.vin_credits, vin_price_rub: p.vin_price_rub ?? T.vin.price_rub }, keys, payments: pay, ledger: hist, usage_days: days, recent_requests: recent, tariffs: publicTariffs() });
}));
A.post('/keys', guard(async (req, res) => {
  const u = authSession(req); const n = db.prepare("select count(*) n from keys where user_id=? and status='active'").get(u.id).n; if (n >= 10) fail(400, 'too_many_keys', 'Не больше 10 активных ключей');
  const k = newKey(u.id, String(req.body.name || '').slice(0, 60), false); res.json({ ok: true, id: k.id, key: k.key, note: 'Ключ показывается один раз, сохраните его.' });
}));
A.delete('/keys/:id', guard(async (req, res) => { const u = authSession(req); const r = db.prepare("update keys set status='revoked' where id=? and user_id=?").run(Number(req.params.id), u.id); if (!r.changes) fail(404, 'not_found', 'Ключ не найден'); res.json({ ok: true }); }));
A.post('/keys/first', guard(async (req, res) => { // issue a key to a new account without active keys (first key at registration)
  const u = authSession(req); const n = db.prepare("select count(*) n from keys where user_id=? and status='active'").get(u.id).n; if (n) fail(400, 'has_keys', 'Ключ уже есть');
  res.json({ ok: true, key: newKey(u.id, 'default').key }); }));

// ---------- payments (YooKassa, RUB, RU) ----------
const YK = (() => { try { return require(ENV.YOOKASSA_MODULE || './yookassa.js'); } catch (e) { console.error('yookassa.js', e.message); return null; } })();
function priceFor(kind, planId, period, packN, topupRub) {
  if (kind === 'plan') { const p = T.plans[planId]; if (!p || !p.price_rub || p.contact) fail(400, 'bad_plan', 'Этот тариф недоступен для онлайн-оплаты'); const y = period === 'year'; const rub = y ? Math.round(p.price_rub * 12 * (1 - T.annual_discount)) : p.price_rub; return { rub, desc: `Доступ к API ALPARTA, тариф ${p.title}${y ? ' (год)' : ''}` }; }
  if (kind === 'vin_pack') { const pk = T.vin.packs.find(x => x.n === Number(packN)); if (!pk) fail(400, 'bad_pack', 'Нет такого пакета'); return { rub: pk.rub, desc: `Пакет VIN-запросов ALPARTA API, ${pk.n} шт.` }; }
  if (kind === 'topup') { const r = Math.round(Number(topupRub)); if (!(r >= T.topup.min_rub && r <= T.topup.max_rub)) fail(400, 'bad_amount', `Сумма от ${T.topup.min_rub} до ${T.topup.max_rub} ₽`); return { rub: r, desc: 'Пополнение баланса ALPARTA API' }; }
  fail(400, 'bad_kind', 'kind: plan | vin_pack | topup');
}
A.post('/pay', guard(async (req, res) => {
  const u = authSession(req);
  if (u.currency !== 'RUB' || u.country !== 'RU') { if (!T.payments.intl_crypto && !T.payments.intl_usd_plans) fail(403, 'payments_unavailable_for_region', 'Платные тарифы для вашего региона пока недоступны. Доступен тариф Free.'); fail(501, 'crypto_not_implemented', 'Оплата в крипте не подключена'); }
  if (!T.payments.ru_yookassa || !YK) fail(503, 'payments_off', 'Оплата временно отключена');
  const b = req.body, pr = priceFor(b.kind, b.plan, b.period, b.pack, b.amount_rub);
  const row = db.prepare('insert into payments(user_id,provider,kind,plan,period,amount_kop,currency,status,vin_pack,created) values(?,?,?,?,?,?,?,?,?,?)').run(u.id, 'yookassa', b.kind, b.plan || null, b.period || null, pr.rub * 100, 'RUB', 'pending', b.kind === 'vin_pack' ? Number(b.pack) : null, now());
  const pid = Number(row.lastInsertRowid);
  const yp = await YK.createPayment({ amount: pr.rub, description: pr.desc, return_url: BASE + '/cabinet?paid=' + pid, metadata: { product: 'alparta-api', api_payment: String(pid), user: String(u.id) }, email: u.email, idem: 'apiv1-' + pid });
  db.prepare('update payments set yk_id=? where id=?').run(yp.id, pid);
  res.json({ ok: true, payment_id: pid, amount_rub: pr.rub, confirmation_url: yp.confirmation && yp.confirmation.confirmation_url });
}));
function applyPayment(pay) {
  const u = db.prepare('select * from users where id=?').get(pay.user_id); const ref = 'pay:' + pay.id;
  if (pay.kind === 'plan') {
    const days = pay.period === 'year' ? 365 : T.period_days; const base = (u.plan === pay.plan && u.plan_until && u.plan_until > now()) ? u.plan_until : now();
    if (!ledger(u, 'plan', 0, 0, ref, `Тариф ${pay.plan} ${pay.period || 'month'}, ${rubFmt(pay.amount_kop)} ₽`)) return;
    db.prepare('update users set plan=?,plan_until=?,period_start=case when plan=? then period_start else ? end,used=case when plan=? then used else 0 end where id=?').run(pay.plan, base + days * 86400e3, pay.plan, now(), pay.plan, u.id);
  } else if (pay.kind === 'vin_pack') ledger(u, 'vin_pack', 0, pay.vin_pack, ref, `Пакет VIN ${pay.vin_pack} шт., ${rubFmt(pay.amount_kop)} ₽`);
  else ledger(u, 'topup', pay.amount_kop, 0, ref, 'Пополнение баланса, ЮKassa');
}
async function pollPayments() {
  if (!YK) return; const rows = db.prepare("select * from payments where status='pending' and yk_id is not null and created>?").all(now() - 3 * 86400e3);
  for (const p of rows) { try { const y = await YK.getPayment(p.yk_id);
    settlePayment(db, p, y, applyPayment, now());
  } catch (e) { if (e.status !== 404) console.error('poll', p.id, e.message); } }
}
// Fallback: the webhook is the primary path, polling only catches lost notifications.
setInterval(() => pollPayments().catch(() => {}), Number(ENV.YK_POLL_MS || 20000));
A.get('/pay/:id', guard(async (req, res) => { const u = authSession(req); const p = db.prepare('select id,kind,plan,status,amount_kop from payments where id=? and user_id=?').get(Number(req.params.id), u.id); if (!p) fail(404, 'not_found', 'Платёж не найден'); if (p.status === 'pending') await pollPayments(); res.json({ ok: true, payment: db.prepare('select id,kind,plan,status,amount_kop from payments where id=?').get(p.id) }); }));
// YooKassa notifications (the shop-level webhook URL points here, or a forwarder posts here)
app.post('/v1/webhooks/yookassa', createWebhook({ db, now, applyPayment, getRefund: id => YK.getRefund(id), ipCheck: ENV.YK_IP_CHECK !== '0', findPayment: id => db.prepare('select * from payments where yk_id=?').get(id), getPayment: id => YK.getPayment(id), log: console.error }));
app.use('/v1/account', A);

// ---------- admin (localhost only; the reverse proxy does not publish these paths) ----------
app.post('/admin/issue', (req, res) => {
  if (req.headers['x-admin-token'] !== ENV.ADMIN_TOKEN || req.headers['x-forwarded-for']) return res.status(404).end();
  const b = req.body, email = String(b.email || '').toLowerCase(); let u = db.prepare('select * from users where email=?').get(email);
  if (!u) { const r = db.prepare('insert into users(email,country,currency,plan,period_start,created,service) values(?,?,?,?,?,?,?)').run(email, b.country || 'RU', 'RUB', b.plan || 'free', now(), now(), b.service ? 1 : 0); u = db.prepare('select * from users where id=?').get(r.lastInsertRowid); }
  if (b.plan) db.prepare('update users set plan=?,plan_until=? where id=?').run(b.plan, b.plan !== 'free' ? now() + (b.days || 30) * 86400e3 : null, u.id);
  if (b.balance_rub || b.vin_credits) ledger(u, 'manual', Math.round((b.balance_rub || 0) * 100), b.vin_credits || 0, null, b.note || 'ручное начисление (служебное)');
  const k = b.new_key === false ? null : newKey(u.id, b.name || 'issued', !!b.service);
  res.json({ ok: true, user_id: u.id, key: k && k.key });
});
app.post('/admin/reload', (req, res) => { if (req.headers['x-admin-token'] !== ENV.ADMIN_TOKEN || req.headers['x-forwarded-for']) return res.status(404).end(); T = YAML.parse(fs.readFileSync(path.join(__dir, 'tariffs.yaml'), 'utf8')); res.json({ ok: true }); });
app.get('/admin/applicability-stats', (req, res) => {
  if (req.headers['x-admin-token'] !== ENV.ADMIN_TOKEN || req.headers['x-forwarded-for']) return res.status(404).end();
  res.json({ ok: true, stats: appl.stats() });
});
app.get('/admin/stats', (req, res) => {
  if (req.headers['x-admin-token'] !== ENV.ADMIN_TOKEN || req.headers['x-forwarded-for']) return res.status(404).end();
  res.json({ users: db.prepare('select count(*) n, sum(service) service from users').get(), by_plan: db.prepare('select plan, count(*) n from users group by plan').all(), usage_24h: db.prepare('select endpoint, count(*) n from usage where ts>? group by endpoint').all(now() - 86400e3), paid_rub: db.prepare("select sum(amount_kop)/100 s from payments where status='paid'").get() });
});

// ---------- docs and static files ----------
import { openapi, docsHtml } from './docs.mjs';
app.get('/openapi.json', (req, res) => res.json(openapi(T, BASE)));
for (const p of ['oferta', 'terms', 'privacy']) app.get('/' + p, (req, res) => res.redirect(302, 'https://alparta.ru/api/' + p + '/'));
app.get('/docs', (req, res) => res.type('html').send(docsHtml(T, BASE)));
app.get('/', (req, res) => res.redirect('/docs'));
app.get('/health', (req, res) => res.json({ ok: true, service: 'alparta-api', version: '1.0.0' }));
app.use(express.static(path.join(__dir, 'public'), { extensions: ['html'], maxAge: '5m' }));
app.use((req, res) => res.status(404).json({ ok: false, error: { code: 'not_found', message: 'Нет такого эндпоинта. Документация: ' + BASE + '/docs' } }));
app.use((err, req, res, next) => { res.status(err.status || 400).json({ ok: false, error: { code: 'bad_request', message: 'Некорректный запрос' } }); });
app.listen(PORT, '127.0.0.1', () => console.log('alparta-api on', PORT));
