const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const { requireVillageAdmin } = require('../middleware/auth');
const { isVillageAdminUser, requireViewAccess, requireEditAccess } = require('../middleware/passcode');
const { mutationLimiter, pendingQueueGuard } = require('../middleware/rate-limit');
const {
  withTransaction,
  changedKeys,
  approveChangeRequest,
  revertChangeRequest,
} = require('../services/mutations');
const { recordPending, redactPublicHistoryEntry } = require('../services/changelog');
const { pickPublicFields, assertPublicPersonWriteAllowed } = require('../lib/public-fields');
const {
  uuidSchema,
  clientTokenSchema,
  changeCreateSchema,
  paginationQuerySchema,
  validateApprovePayload,
  formatZodError,
  validateBody,
  validateQuery,
} = require('../validation/schemas');

const MINE_MAX_ROWS = 100;

function resolveClientToken(req, bodyToken) {
  const headerVal = req.get('x-client-token');
  if (headerVal !== undefined && headerVal !== '') {
    const parsed = clientTokenSchema.safeParse(headerVal);
    if (!parsed.success) return { error: 'Invalid X-Client-Token header' };
    return { token: parsed.data };
  }
  return { token: bodyToken || null };
}

function encodeCursor(ts, id) {
  return ts && id ? `${new Date(ts).toISOString()}|${id}` : null;
}

function decodeCursor(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const idx = raw.lastIndexOf('|');
  if (idx <= 0) return null;
  const parsedTime = Date.parse(raw.slice(0, idx));
  const parsedId = uuidSchema.safeParse(raw.slice(idx + 1));
  if (Number.isNaN(parsedTime) || !parsedId.success) return null;
  return { ts: new Date(parsedTime).toISOString(), id: parsedId.data };
}

function makeHttpError(code, status, message) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function parseUuidParam(req, res) {
  const parsed = uuidSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid change id' });
    return null;
  }
  return parsed.data;
}

async function sanitizeChangeSubmission(tree, isAdmin, { op_type, entity, target_id, payload }) {
  let safePayload = payload || {};
  if (!isAdmin && entity === 'tree') {
    const filtered = {};
    if (safePayload.title_en !== undefined) filtered.title_en = safePayload.title_en;
    if (safePayload.title_hi !== undefined) filtered.title_hi = safePayload.title_hi;
    return { payload: filtered };
  }

  if (entity === 'person' && op_type === 'update' && target_id) {
    const curRes = await pool.query('SELECT * FROM person WHERE id = $1 AND tree_id = $2', [target_id, tree.id]);
    const current = curRes.rows[0];
    if (!current) throw makeHttpError('NOT_FOUND', 404, 'Person not found');

    if (!isAdmin) {
      assertPublicPersonWriteAllowed(safePayload, current);
      const picked = pickPublicFields(safePayload, {
        allowDeceasedYears: tree.show_years_deceased === true,
        allowLivingBirthYear: tree.show_birth_year_living === true,
        existingPerson: current,
        isCreate: false,
      });
      if (safePayload.parent_id !== undefined) picked.parent_id = safePayload.parent_id;
      safePayload = picked;
    }

    const { parent_id: proposedParent, ...fieldPayload } = safePayload;
    const diff = changedKeys(current, fieldPayload);
    if (proposedParent !== undefined) diff.parent_id = proposedParent;
    if (Object.keys(diff).length === 0) return { noop: true };
    return { payload: diff };
  }

  if (!isAdmin && entity === 'person' && op_type === 'create') {
    const picked = pickPublicFields(safePayload, {
      allowDeceasedYears: tree.show_years_deceased === true,
      allowLivingBirthYear: tree.show_birth_year_living === true,
      isCreate: true,
    });
    if (safePayload.parent_id !== undefined) picked.parent_id = safePayload.parent_id;
    return { payload: picked };
  }

  if (op_type === 'delete' && target_id && (entity === 'person' || entity === 'relationship')) {
    const table = entity === 'person' ? 'person' : 'relationship';
    const exists = await pool.query(`SELECT id FROM ${table} WHERE id = $1 AND tree_id = $2`, [target_id, tree.id]);
    if (!exists.rows[0]) throw makeHttpError('NOT_FOUND', 404, `${entity} not found`);
  }
  return { payload: safePayload };
}

// POST /api/v/:slug/changes — submit a pending change
router.post(
  '/',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  validateBody(changeCreateSchema),
  async (req, res, next) => {
    const tree = req.tree;
    const { op_type, entity, target_id, payload, client_token, submitter_note } = req.validatedBody;
    const tokenRes = resolveClientToken(req, client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);
      const checked = await sanitizeChangeSubmission(tree, isAdmin, { op_type, entity, target_id, payload });
      if (checked.noop) return res.status(200).json({ status: 'noop' });

      const row = await recordPending(null, {
        tree_id: tree.id,
        op_type,
        entity,
        target_id: target_id || null,
        payload: checked.payload,
        client_token: tokenRes.token,
        submitter_note,
      });
      return res.status(201).json({ id: row.id, status: row.status });
    } catch (err) {
      if (err.code === 'FORBIDDEN_FIELD') return res.status(403).json({ error: err.message });
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
      return next(err);
    }
  }
);

// GET /api/v/:slug/changes — admin paginated review queue / history
router.get('/', requireVillageAdmin, validateQuery(paginationQuerySchema), async (req, res, next) => {
  const { limit, cursor, status = 'pending' } = req.validatedQuery;
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (cursor && !decoded) return res.status(400).json({ error: 'Invalid cursor' });

  try {
    const params = [req.tree.id, status];
    let cursorSql = '';
    if (decoded) {
      params.push(decoded.ts, decoded.id);
      cursorSql = 'AND (cr.submitted_at < $3 OR (cr.submitted_at = $3 AND cr.id < $4))';
    }
    params.push(limit + 1);

    const { rows } = await pool.query(
      `SELECT cr.*, u.username AS resolved_by_username
         FROM change_request cr
         LEFT JOIN admin_user u ON u.id = cr.resolved_by
        WHERE cr.tree_id = $1 AND cr.status = $2 ${cursorSql}
        ORDER BY cr.submitted_at DESC, cr.id DESC
        LIMIT $${params.length}`,
      params
    );

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = hasMore ? items[items.length - 1] : null;
    return res.json({ items, next_cursor: last ? encodeCursor(last.submitted_at, last.id) : null });
  } catch (err) {
    return next(err);
  }
});

// GET /api/v/:slug/changes/applied — public paginated redacted history
router.get('/applied', requireViewAccess, validateQuery(paginationQuerySchema), async (req, res, next) => {
  const { limit, cursor } = req.validatedQuery;
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (cursor && !decoded) return res.status(400).json({ error: 'Invalid cursor' });

  try {
    const params = [req.tree.id];
    let cursorSql = '';
    if (decoded) {
      params.push(decoded.ts, decoded.id);
      cursorSql = 'AND (resolved_at < $2 OR (resolved_at = $2 AND id < $3))';
    }
    params.push(limit + 1);

    const { rows } = await pool.query(
      `SELECT id, op_type, entity, target_id, before_snapshot, after_snapshot,
              status, submitted_at, resolved_at
         FROM change_request
        WHERE tree_id = $1 AND status IN ('applied', 'reverted') ${cursorSql}
        ORDER BY resolved_at DESC, id DESC
        LIMIT $${params.length}`,
      params
    );

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const personIds = Array.from(new Set(
      pageRows.flatMap((r) => {
        if (r.entity === 'person') return r.target_id ? [r.target_id] : [];
        if (r.entity !== 'lineage') return [];
        return [r.before_snapshot, r.after_snapshot].flatMap((s) => ((s && s.ancestors) || []).map((a) => a.id));
      })
    ));
    const livePersonMap = new Map();
    if (personIds.length > 0) {
      const ph = personIds.map((_, i) => `$${i + 2}`).join(', ');
      const liveRes = await pool.query(
        `SELECT id, name_en, name_hi, deceased, spouse_deceased FROM person WHERE tree_id = $1 AND id IN (${ph})`,
        [req.tree.id, ...personIds]
      );
      for (const p of liveRes.rows) livePersonMap.set(p.id, p);
    }

    const yearOpts = {
      showYearsDeceased: req.tree.show_years_deceased === true,
      showBirthYearLiving: req.tree.show_birth_year_living === true,
    };
    const items = pageRows.map((r) => ({
      id: r.id,
      op_type: r.op_type,
      entity: r.entity,
      status: r.status,
      resolved_at: r.resolved_at,
      summary: redactPublicHistoryEntry(r, {
        livePerson: r.target_id ? livePersonMap.get(r.target_id) || null : null,
        livePersons: livePersonMap,
        ...yearOpts,
      }),
    }));

    const last = hasMore ? pageRows[pageRows.length - 1] : null;
    return res.json({ items, next_cursor: last ? encodeCursor(last.resolved_at || last.submitted_at, last.id) : null });
  } catch (err) {
    return next(err);
  }
});

// GET /api/v/:slug/changes/mine — contributor's own submissions by X-Client-Token
router.get('/mine', requireViewAccess, async (req, res, next) => {
  const parsed = clientTokenSchema.safeParse(req.get('x-client-token') || req.query.token);
  if (!parsed.success) return res.status(400).json({ error: 'Valid client token is required' });
  try {
    const { rows } = await pool.query(
      `SELECT id, op_type, entity, target_id, status, submitted_at, resolved_at
         FROM change_request
        WHERE tree_id = $1 AND client_token = $2
        ORDER BY submitted_at DESC, id DESC
        LIMIT $3`,
      [req.tree.id, parsed.data, MINE_MAX_ROWS]
    );
    return res.json({ items: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/v/:slug/changes/:id/approve — admin approves pending change (optional Zod-validated edited payload)
router.post('/:id/approve', requireVillageAdmin, async (req, res, next) => {
  const id = parseUuidParam(req, res);
  if (!id) return;
  const hasEditedPayload = req.body && req.body.payload !== undefined;

  try {
    const result = await withTransaction(async (client) => {
      let editedPayload;
      if (hasEditedPayload) {
        const metaRes = await client.query(
          'SELECT entity, op_type FROM change_request WHERE id = $1 AND tree_id = $2',
          [id, req.tree.id]
        );
        const meta = metaRes.rows[0];
        if (!meta) throw makeHttpError('NOT_FOUND', 404, 'Change request not found');
        const validated = validateApprovePayload(meta.entity, meta.op_type, req.body.payload);
        if (!validated.success) throw makeHttpError('VALIDATION_ERROR', 400, formatZodError(validated.error));
        editedPayload = validated.data;
      }

      return approveChangeRequest(client, {
        treeId: req.tree.id,
        changeId: id,
        adminId: req.admin.id,
        editedPayload,
      });
    });

    return res.json({ id: result.id, status: result.status });
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR' || err.code === 'CYCLE_DETECTED' || err.code === 'BAD_REQUEST') {
      return res.status(400).json({ error: err.message });
    }
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    if (err.code === 'CONFLICT') return res.status(409).json({ error: err.message });
    return next(err);
  }
});

// POST /api/v/:slug/changes/:id/reject — admin rejects pending change
router.post('/:id/reject', requireVillageAdmin, async (req, res, next) => {
  const id = parseUuidParam(req, res);
  if (!id) return;
  try {
    const { rows } = await pool.query(
      `UPDATE change_request
          SET status = 'rejected', resolved_by = $1, resolved_at = now()
        WHERE id = $2 AND tree_id = $3 AND status = 'pending'
        RETURNING id`,
      [req.admin.id, id, req.tree.id]
    );
    if (!rows[0]) {
      const exists = await pool.query(
        'SELECT status FROM change_request WHERE id = $1 AND tree_id = $2',
        [id, req.tree.id]
      );
      if (!exists.rows[0]) return res.status(404).json({ error: 'Change request not found' });
      return res.status(409).json({ error: 'Change request is not pending' });
    }
    return res.json({ id, status: 'rejected' });
  } catch (err) {
    return next(err);
  }
});

// POST /api/v/:slug/changes/:id/revert — admin reverts applied change (field-level inverse + FOR UPDATE)
router.post('/:id/revert', requireVillageAdmin, async (req, res, next) => {
  const id = parseUuidParam(req, res);
  if (!id) return;
  try {
    const result = await withTransaction((client) =>
      revertChangeRequest(client, { treeId: req.tree.id, changeId: id, adminId: req.admin.id })
    );
    return res.json({
      id: result.id,
      status: result.status,
      skipped_relationships: result.skippedRelationships,
    });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    if (err.code === 'CONFLICT') return res.status(409).json({ error: err.message });
    if (err.code === 'CYCLE_DETECTED') return res.status(400).json({ error: err.message });
    return next(err);
  }
});

module.exports = router;
