// Test harness: starts the real server on a free port with a temporary database and a stub catalog upstream.
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ADMIN_TOKEN = 'test-admin-token';

const freePort = () => new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// Minimal catalog upstream with deterministic fixtures (no real data).
function startCatalog(port) {
  const part = { brand: 'ACME', number: 'AB-100', number_fix: 'AB100', name: 'Oil filter', name_en: 'Oil filter', category: 'Filters', oe: [{ brand: 'OEM', number: '111-222' }], counts: { oe: 1, crosses: 2 } };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/search/number') return send({ number_fix: 'AB100', analogs_count: 2, matches: [{ part_id: 'p1', brand: 'ACME', family: 'ACME', number: 'AB-100', name: 'Oil filter', match: 'exact' }] });
    if (u.pathname === '/parts/p1') return send({ part });
    if (u.pathname === '/parts/p1/crosses') return send({ total: 2, crosses: [{ kind: 'oe', brand: 'OEM', number: '111-222' }, { kind: 'iam', brand: 'OTHER', number: 'XY-9', name: 'Filter' }] });
    if (u.pathname.startsWith('/vin/')) return send({ vin: u.pathname.slice(5), valid: true, decoded: { wmi: 'WAU', country: 'DE', make: 'AUDI', manufacturer: 'AUDI AG', year: 2015, year_candidates: [2015] }, candidates: [], vehicles: [] });
    send({ error: { message: 'not found' } }, 404);
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r(srv)));
}

export async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alparta-api-test-'));
  const [port, catPort] = [await freePort(), await freePort()];
  const catalog = await startCatalog(catPort);
  const envFile = path.join(dir, '.env'), dbFile = path.join(dir, 'api.db');
  fs.writeFileSync(envFile, `PORT=${port}\nADMIN_TOKEN=${ADMIN_TOKEN}\nCATALOG_URL=http://127.0.0.1:${catPort}\nDB_PATH=${dbFile}\nPUBLIC_BASE=http://127.0.0.1:${port}\n`);
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, ALPARTA_API_ENV_FILE: envFile }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); if (i === 99) throw new Error('server did not start: ' + log); }
  const api = {
    base, dbFile,
    db: () => new Database(dbFile),
    get: (p, key, headers = {}) => call('GET', p, key, undefined, headers),
    admin: async body => (await fetch(base + '/admin/issue', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN }, body: JSON.stringify(body) })).json(),
    close: async () => { child.kill(); catalog.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  async function call(method, p, key, body, headers) {
    const r = await fetch(base + p, { method, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers } });
    return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
  }
  return api;
}
