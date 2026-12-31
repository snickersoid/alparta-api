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

export function createApplicability(deps) {
  return { handle: async () => { throw new Error('not implemented'); } };
}

export function buildResponse({ brand, number, items, total }) {
  return { brand, number, total, fitment: items };
}
