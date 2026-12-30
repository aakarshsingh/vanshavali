const pool = require('../db/client');
const { slugSchema } = require('../validation/schemas');

function parseVillageSlug(raw) {
  const parsed = slugSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function isValidVillageSlug(raw) {
  return parseVillageSlug(raw) !== null;
}

function createResolveVillage(db = pool) {
  return async function resolveVillage(req, res, next) {
    const slug = parseVillageSlug(req.params && req.params.slug);
    if (!slug) {
      return res.status(400).json({ error: 'Invalid village slug' });
    }
    try {
      const { rows } = await db.query('SELECT * FROM tree WHERE slug = $1', [slug]);
      const tree = rows[0];
      if (!tree) {
        return res.status(404).json({ error: 'Village not found' });
      }
      req.tree = tree;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const resolveVillage = createResolveVillage(pool);

module.exports = {
  parseVillageSlug,
  isValidVillageSlug,
  createResolveVillage,
  resolveVillage,
};
