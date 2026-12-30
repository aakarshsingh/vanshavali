// Auth-aware person serializer — single control point for what the PUBLIC API
// exposes. Uses an explicit public field allowlist so private notes, retired
// hide flags, or unexpected joined columns can never leak.
//   showYearsDeceased    -> deceased people show birth + death years.
//   showBirthYearLiving  -> living people show birth year only (never death year).
// Spouse fields mirror the person rule, keyed off `spouse_deceased`.
// Pure and immutable: input rows are never mutated.

const ALWAYS_PRIVATE = Object.freeze([
  'notes',
  'death_year_hidden',
  'spouse_death_year_hidden',
]);

const PUBLIC_PERSON_FIELDS = Object.freeze([
  'id',
  'tree_id',
  'name_en',
  'name_hi',
  'birth_year',
  'death_year',
  'deceased',
  'spouse_en',
  'spouse_hi',
  'spouse_birth_year',
  'spouse_death_year',
  'spouse_deceased',
  'spouse_gender',
  'gender',
  'sequence',
  'x_pos',
  'y_pos',
]);

function serializePerson(row, { isAdmin = false, showYearsDeceased = false, showBirthYearLiving = false } = {}) {
  if (!row) return row;
  if (isAdmin) return row;

  const out = {};
  for (const field of PUBLIC_PERSON_FIELDS) {
    if (row[field] !== undefined) out[field] = row[field];
  }

  // Person years, keyed off life-status.
  if (row.deceased) {
    if (!showYearsDeceased) {
      delete out.birth_year;
      delete out.death_year;
    }
  } else {
    if (!showBirthYearLiving) delete out.birth_year;
    delete out.death_year;
  }

  // Spouse years mirror the rule on the spouse's life-status.
  if (row.spouse_deceased) {
    if (!showYearsDeceased) {
      delete out.spouse_birth_year;
      delete out.spouse_death_year;
    }
  } else {
    if (!showBirthYearLiving) delete out.spouse_birth_year;
    delete out.spouse_death_year;
  }

  return out;
}

function serializePersons(rows, opts) {
  return (rows || []).map((r) => serializePerson(r, opts));
}

module.exports = {
  serializePerson,
  serializePersons,
  ALWAYS_PRIVATE,
  PUBLIC_PERSON_FIELDS,
};
