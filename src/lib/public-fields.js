// Allowlist and privacy guardrails for NON-ADMIN person writes.
// Non-admins can never write private fields (notes, sequence) and can NEVER
// flip `deceased` or `spouse_deceased` on an existing person to reveal hidden
// living years. Public year edits are gated on the existing person's live
// deceased status and the village's visibility toggles.

const PUBLIC_FIELDS = Object.freeze([
  'name_en',
  'name_hi',
  'spouse_en',
  'spouse_hi',
  'spouse_gender',
  'gender',
]);

const PERSON_YEAR_FIELDS = Object.freeze(['birth_year', 'death_year']);
const SPOUSE_YEAR_FIELDS = Object.freeze(['spouse_birth_year', 'spouse_death_year']);
const DECEASED_YEAR_FIELDS = Object.freeze([...PERSON_YEAR_FIELDS, ...SPOUSE_YEAR_FIELDS]);

function forbiddenFieldError(message) {
  const err = new Error(message);
  err.code = 'FORBIDDEN_FIELD';
  err.status = 403;
  return err;
}

// Rejects non-admin attempts to flip `deceased` or `spouse_deceased` on an
// existing person (which would otherwise expose hidden living birth years when
// `show_years_deceased` is enabled).
function assertPublicPersonWriteAllowed(body, existingPerson, { isCreate = false } = {}) {
  if (!body || typeof body !== 'object') return;
  if (isCreate) return;

  if (body.deceased !== undefined) {
    const current = Boolean(existingPerson && existingPerson.deceased);
    if (Boolean(body.deceased) !== current) {
      throw forbiddenFieldError('Only admins can change deceased status');
    }
  }
  if (body.spouse_deceased !== undefined) {
    const currentSpouse = Boolean(existingPerson && existingPerson.spouse_deceased);
    if (Boolean(body.spouse_deceased) !== currentSpouse) {
      throw forbiddenFieldError('Only admins can change spouse deceased status');
    }
  }
}

// Returns a NEW object containing only fields permitted for a non-admin write.
// Fails closed when `existingPerson` is omitted on an update.
function pickPublicFields(
  body,
  {
    allowDeceasedYears = false,
    allowLivingBirthYear = false,
    existingPerson = null,
    isCreate = false,
  } = {}
) {
  const out = {};
  if (!body || typeof body !== 'object') return out;

  for (const field of PUBLIC_FIELDS) {
    if (body[field] !== undefined) out[field] = body[field];
  }

  if (isCreate) {
    const personDeceased = body.deceased === true;
    if (personDeceased && allowDeceasedYears) {
      out.deceased = true;
      if (body.birth_year !== undefined) out.birth_year = body.birth_year;
      if (body.death_year !== undefined) out.death_year = body.death_year;
    } else if (!personDeceased && allowLivingBirthYear) {
      if (body.birth_year !== undefined) out.birth_year = body.birth_year;
    }

    const spouseDeceased = body.spouse_deceased === true;
    if (spouseDeceased && allowDeceasedYears) {
      out.spouse_deceased = true;
      if (body.spouse_birth_year !== undefined) out.spouse_birth_year = body.spouse_birth_year;
      if (body.spouse_death_year !== undefined) out.spouse_death_year = body.spouse_death_year;
    } else if (!spouseDeceased && allowLivingBirthYear) {
      if (body.spouse_birth_year !== undefined) out.spouse_birth_year = body.spouse_birth_year;
    }
    return out;
  }

  if (!existingPerson) return out;

  if (existingPerson.deceased === true) {
    if (allowDeceasedYears) {
      if (body.birth_year !== undefined) out.birth_year = body.birth_year;
      if (body.death_year !== undefined) out.death_year = body.death_year;
    }
  } else if (allowLivingBirthYear) {
    if (body.birth_year !== undefined) out.birth_year = body.birth_year;
  }

  if (existingPerson.spouse_deceased === true) {
    if (allowDeceasedYears) {
      if (body.spouse_birth_year !== undefined) out.spouse_birth_year = body.spouse_birth_year;
      if (body.spouse_death_year !== undefined) out.spouse_death_year = body.spouse_death_year;
    }
  } else if (allowLivingBirthYear) {
    if (body.spouse_birth_year !== undefined) out.spouse_birth_year = body.spouse_birth_year;
  }

  return out;
}

module.exports = {
  PUBLIC_FIELDS,
  DECEASED_YEAR_FIELDS,
  assertPublicPersonWriteAllowed,
  pickPublicFields,
};
