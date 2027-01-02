// Part applicability (fitment): which vehicles a part number fits.
// Only facts from data classes A and B are exposed; internal identifiers and sources never leave this module.

// Public shape of one fitment entry.
export function toFitment(row) {
  return {
    make: row.make,
    model: row.model,
    year_from: row.year_from ?? null,
    year_to: row.year_to ?? null,
    engine: row.engine ?? null,
    confidence: row.confidence,
  };
}

// Only these data classes may be returned (A: own/open data, B: normalized facts).
export const ALLOWED_CLASSES = ['A', 'B'];
const TABLE_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;

export const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Common spellings of vehicle make and part brand names mapped to one canonical key.
const BRAND_ALIASES = { VW: 'VOLKSWAGEN', MB: 'MERCEDESBENZ', MERCEDES: 'MERCEDESBENZ', CHEVY: 'CHEVROLET', LANDROVER: 'LANDROVER', MANNFILTER: 'MANN', MANNHUMMEL: 'MANN', HERTHBUSS: 'HERTHBUSSJAKOPARTS' };
export const normBrand = s => { const n = norm(s); return BRAND_ALIASES[n] || n; };

// Parameterized read of the curated fitment view; the table name is validated, never interpolated from user input.
export function fitmentQuery(table, brand, number) {
  if (!TABLE_RE.test(table)) throw new Error('invalid fitment table name');
  return {
    text: `select make, model, year_from, year_to, engine, source_class from ${table} where brand_norm = $1 and number_norm = $2 and source_class = any($3) order by make, model, year_from nulls last limit 2000`,
    values: [normBrand(brand), norm(number), ALLOWED_CLASSES],
  };
}

export async function readFitment(query, table, brand, number) {
  const q = fitmentQuery(table, brand, number);
  return (await query(q.text, q.values)).rows;
}

// Keep only entries that fit the vehicle resolved from a VIN (make required, model and year when known).
export function filterByVehicle(rows, v) {
  if (!v) return rows;
  const same = (a, b) => !a || !b || normBrand(a) === normBrand(b);
  return rows.filter(r => same(r.make, v.make) && (!v.model || !r.model || norm(r.model).includes(norm(v.model)) || norm(v.model).includes(norm(r.model)))
    && (!v.year || ((r.year_from == null || r.year_from <= v.year) && (r.year_to == null || r.year_to >= v.year))));
}

// Confidence of one entry: base value by data class, raised when the entry is checked against a resolved vehicle.
const CLASS_BASE = { A: 0.9, B: 0.7 };
export function confidence(row, vehicleChecked) {
  const base = CLASS_BASE[row.source_class] ?? 0.5;
  const bonus = (vehicleChecked ? 0.08 : 0) + (row.year_from != null && row.year_to != null ? 0.02 : 0);
  return Math.round(Math.min(1, base + bonus) * 100) / 100;
}

// Small TTL cache for hot article lookups.
export function createCache(ttlMs, max = 2000, now = Date.now) {
  const m = new Map();
  return {
    get(k) { const v = m.get(k); if (v && v.t > now()) return v.d; m.delete(k); return undefined; },
    set(k, d) { if (m.size >= max) m.delete(m.keys().next().value); m.set(k, { d, t: now() + ttlMs }); },
    size: () => m.size,
  };
}

// Filters (make, model, year) and pagination applied after scoring.
export function applyFilters(items, q = {}) {
  let r = items;
  if (q.make) r = r.filter(x => normBrand(x.make) === normBrand(q.make));
  if (q.model) r = r.filter(x => norm(x.model).includes(norm(q.model)));
  if (q.year) { const y = Number(q.year); r = r.filter(x => (x.year_from == null || x.year_from <= y) && (x.year_to == null || x.year_to >= y)); }
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500), offset = Math.max(Number(q.offset) || 0, 0);
  return { items: r.slice(offset, offset + limit), total: r.length };
}

export function createApplicability(deps) {
  const stats = { requests: 0, cache_hits: 0, slow: 0, errors: 0 };
  const slowMs = deps.slowMs ?? 500;
  const cache = deps.cache || createCache(deps.cacheTtlMs ?? 600000);
  const table = deps.table || 'cat.fitment_public';
  return {
    stats: () => ({ ...stats, cache_size: cache.size() }),
    async handle(params, query = {}) {
      const ck = normBrand(params.brand) + '|' + norm(params.number);
      stats.requests++;
      let rows = cache.get(ck);
      if (rows) stats.cache_hits++;
      else {
        const t0 = Date.now();
        try { rows = await readFitment(deps.query, table, params.brand, params.number); } catch (e) { stats.errors++; throw e; }
        const ms = Date.now() - t0;
        if (ms >= slowMs) { stats.slow++; (deps.log || console.warn)(`applicability slow query: ${ms} ms for ${ck}`); }
        cache.set(ck, rows);
      }
      let checked = false;
      if (query.vin && deps.resolveVin) { rows = filterByVehicle(rows, await deps.resolveVin(String(query.vin).toUpperCase())); checked = true; }
      rows = rows.map(r => ({ ...r, confidence: confidence(r, checked) })).sort((a, b) => b.confidence - a.confidence);
      const page = applyFilters(rows.map(toFitment), query);
      return buildResponse({ brand: params.brand, number: params.number, items: page.items, total: page.total });
    },
  };
}

export function buildResponse({ brand, number, items, total }) {
  return { brand, number, total, fitment: items };
}
