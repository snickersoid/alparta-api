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
  };
}

// Only these data classes may be returned (A: own/open data, B: normalized facts).
export const ALLOWED_CLASSES = ['A', 'B'];
const TABLE_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;

export const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Parameterized read of the curated fitment view; the table name is validated, never interpolated from user input.
export function fitmentQuery(table, brand, number) {
  if (!TABLE_RE.test(table)) throw new Error('invalid fitment table name');
  return {
    text: `select make, model, year_from, year_to, engine, source_class from ${table} where brand_norm = $1 and number_norm = $2 and source_class = any($3) order by make, model, year_from nulls last limit 2000`,
    values: [norm(brand), norm(number), ALLOWED_CLASSES],
  };
}

export async function readFitment(query, table, brand, number) {
  const q = fitmentQuery(table, brand, number);
  return (await query(q.text, q.values)).rows;
}

// Keep only entries that fit the vehicle resolved from a VIN (make required, model and year when known).
export function filterByVehicle(rows, v) {
  if (!v) return rows;
  const same = (a, b) => !a || !b || norm(a) === norm(b);
  return rows.filter(r => same(r.make, v.make) && (!v.model || !r.model || norm(r.model).includes(norm(v.model)) || norm(v.model).includes(norm(r.model)))
    && (!v.year || ((r.year_from == null || r.year_from <= v.year) && (r.year_to == null || r.year_to >= v.year))));
}

export function createApplicability(deps) {
  const table = deps.table || 'cat.fitment_public';
  return {
    async handle(params, query = {}) {
      let rows = await readFitment(deps.query, table, params.brand, params.number);
      if (query.vin && deps.resolveVin) rows = filterByVehicle(rows, await deps.resolveVin(String(query.vin).toUpperCase()));
      return buildResponse({ brand: params.brand, number: params.number, items: rows.map(toFitment), total: rows.length });
    },
  };
}

export function buildResponse({ brand, number, items, total }) {
  return { brand, number, total, fitment: items };
}
