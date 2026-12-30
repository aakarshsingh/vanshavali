// Centralized Postgres error-code mapping to clean, non-leaky HTTP responses.
const DB_ERROR_MAP = Object.freeze({
  '23505': Object.freeze({ status: 409, error: 'Resource already exists' }),
  '23503': Object.freeze({ status: 400, error: 'Referenced record not found' }),
  '22P02': Object.freeze({ status: 400, error: 'Invalid input syntax' }),
  '23514': Object.freeze({ status: 400, error: 'Constraint violation' }),
});

function mapDbError(err) {
  if (!err || typeof err.code !== 'string') return null;
  const mapped = DB_ERROR_MAP[err.code];
  return mapped ? { status: mapped.status, error: mapped.error } : null;
}

module.exports = { mapDbError, DB_ERROR_MAP };
