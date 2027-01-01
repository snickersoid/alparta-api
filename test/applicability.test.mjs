// Run: node --test test/applicability.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicability, fitmentQuery, filterByVehicle, confidence, applyFilters, normBrand, createCache } from '../applicability.mjs';

// Fixtures for popular brands: shaped like rows of the curated fitment view.
const FIXTURE = [
  { make: 'Volkswagen', model: 'Golf V', year_from: 2003, year_to: 2008, engine: '1.9 TDI', source_class: 'A' },
  { make: 'Volkswagen', model: 'Golf VI', year_from: 2008, year_to: 2012, engine: '1.6 TDI', source_class: 'B' },
  { make: 'Skoda', model: 'Octavia II', year_from: 2004, year_to: 2013, engine: null, source_class: 'B' },
  { make: 'Toyota', model: 'Corolla', year_from: 2007, year_to: null, engine: null, source_class: 'A' },
];
const fakeQuery = calls => async (text, values) => { calls.push({ text, values }); return { rows: FIXTURE }; };

test('query is parameterized and limited to data classes A and B', () => {
  const q = fitmentQuery('cat.fitment_public', 'Mann-Filter', 'W 712/75');
  assert.deepEqual(q.values, ['MANN', 'W71275', ['A', 'B']]);
  assert.match(q.text, /source_class = any\(\$3\)/);
  assert.throws(() => fitmentQuery('x; drop table y', 'a', 'b'));
});

test('brand aliases collapse to one key', () => {
  assert.equal(normBrand('VW'), 'VOLKSWAGEN'); assert.equal(normBrand('Mann-Filter'), 'MANN'); assert.equal(normBrand('Mercedes-Benz'), 'MERCEDESBENZ');
});

test('vehicle filter by make, model and year', () => {
  assert.equal(filterByVehicle(FIXTURE, { make: 'VW', model: 'Golf', year: 2005 }).length, 1);
  assert.equal(filterByVehicle(FIXTURE, { make: 'Toyota', year: 2020 }).length, 1);
  assert.equal(filterByVehicle(FIXTURE, null).length, 4);
});

test('confidence depends on class and verification', () => {
  assert.ok(confidence({ source_class: 'A', year_from: 1, year_to: 2 }, true) > confidence({ source_class: 'B' }, false));
  assert.ok(confidence({ source_class: 'A', year_from: 1, year_to: 2 }, true) <= 1);
});

test('filters and pagination', () => {
  assert.equal(applyFilters(FIXTURE, { make: 'volkswagen' }).total, 2);
  assert.equal(applyFilters(FIXTURE, { limit: 1, offset: 1 }).items.length, 1);
  assert.equal(applyFilters(FIXTURE, { year: 2005 }).total, 2);
});

test('handler returns scored, class-free entries and caches the read', async () => {
  const calls = []; const a = createApplicability({ query: fakeQuery(calls) });
  const r = await a.handle({ brand: 'MANN-FILTER', number: 'W 712/75' }, { make: 'Volkswagen' });
  assert.equal(r.total, 2); assert.ok(r.fitment[0].confidence >= r.fitment[1].confidence);
  assert.ok(!('source_class' in r.fitment[0]));
  await a.handle({ brand: 'mann filter', number: 'w71275' }, {});
  assert.equal(calls.length, 1);
});

test('VIN narrows the result', async () => {
  const a = createApplicability({ query: fakeQuery([]), resolveVin: async () => ({ make: 'Volkswagen', model: 'Golf V', year: 2005 }) });
  const r = await a.handle({ brand: 'X', number: 'Y' }, { vin: 'WVWZZZ1KZ6W612345' });
  assert.equal(r.total, 1); assert.equal(r.fitment[0].model, 'Golf V');
});

test('cache expires entries', () => {
  let t = 0; const c = createCache(10, 2, () => t); c.set('a', 1); assert.equal(c.get('a'), 1); t = 11; assert.equal(c.get('a'), undefined);
});
