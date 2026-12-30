const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const {
  applyChange,
  withTransaction,
  changedKeys,
  wouldCreateCycle,
  PERSON_FIELDS,
} = require('../services/mutations');
const { recordPending, recordApplied } = require('../services/changelog');
const { serializePerson } = require('../serializers/person');
const {
  pickPublicFields,
  assertPublicPersonWriteAllowed,
} = require('../lib/public-fields');
const {
  isVillageAdminUser,
  requireEditAccess,
} = require('../middleware/passcode');
const { mutationLimiter, pendingQueueGuard } = require('../middleware/rate-limit');
const {
  uuidSchema,
  clientTokenSchema,
  personCreateSchema,
  personUpdateSchema,
  validateBody,
} = require('../validation/schemas');

function resolveClientToken(req, bodyToken) {
  const headerVal = req.get('x-client-token');
  if (headerVal !== undefined && headerVal !== '') {
    const parsed = clientTokenSchema.safeParse(headerVal);
    if (!parsed.success) return { error: 'Invalid X-Client-Token header' };
    return { token: parsed.data };
  }
  return { token: bodyToken || null };
}

function treeYearOpts(tree) {
  return {
    showYearsDeceased: tree.show_years_deceased === true,
    showBirthYearLiving: tree.show_birth_year_living === true,
  };
}

function buildPersonPayload(body, { isAdmin, withParent, yearOpts, existingPerson, isCreate }) {
  const incoming = isAdmin
    ? body
    : pickPublicFields(body, {
        allowDeceasedYears: yearOpts.showYearsDeceased,
        allowLivingBirthYear: yearOpts.showBirthYearLiving,
        existingPerson,
        isCreate,
      });
  if (!isAdmin && withParent && body.parent_id !== undefined) {
    incoming.parent_id = body.parent_id;
  }
  const fields = withParent ? [...PERSON_FIELDS, 'parent_id'] : PERSON_FIELDS;
  const payload = {};
  for (const field of fields) {
    if (incoming[field] !== undefined) payload[field] = incoming[field];
  }
  return payload;
}

async function applyAdminReparent(client, treeId, personId, newParentId) {
  const currentRelRes = await client.query(
    'SELECT id, parent_id FROM relationship WHERE tree_id = $1 AND child_id = $2',
    [treeId, personId]
  );
  const currentParentId = currentRelRes.rows[0] ? currentRelRes.rows[0].parent_id : null;
  if (currentParentId === (newParentId || null)) return false;

  if (newParentId) {
    const parentRes = await client.query(
      'SELECT id FROM person WHERE id = $1 AND tree_id = $2',
      [newParentId, treeId]
    );
    if (!parentRes.rows[0]) {
      const err = new Error('Parent person not found');
      err.code = 'NOT_FOUND';
      err.status = 404;
      throw err;
    }
    if (await wouldCreateCycle(client, treeId, newParentId, personId)) {
      const err = new Error('Relationship would create a cycle');
      err.code = 'CYCLE_DETECTED';
      err.status = 400;
      throw err;
    }
  }

  for (const rel of currentRelRes.rows) {
    await client.query('DELETE FROM relationship WHERE id = $1 AND tree_id = $2', [rel.id, treeId]);
  }
  if (newParentId) {
    await client.query(
      'INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)',
      [treeId, newParentId, personId]
    );
  }
  return true;
}

// POST /api/v/:slug/persons
router.post(
  '/',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  validateBody(personCreateSchema),
  async (req, res, next) => {
    const tree = req.tree;
    const body = req.validatedBody;
    const yearOpts = treeYearOpts(tree);
    const tokenRes = resolveClientToken(req, body.client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);
      const payload = buildPersonPayload(body, {
        isAdmin,
        withParent: true,
        yearOpts,
        isCreate: true,
      });

      if (tree.moderation_enabled === true && !isAdmin) {
        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'create',
          entity: 'person',
          payload,
          client_token: tokenRes.token,
          submitter_note: body.submitter_note,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      const result = await withTransaction(async (client) => {
        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'create',
          entity: 'person',
          payload,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'create',
          entity: 'person',
          target_id: r.after.person.id,
          payload,
          after_snapshot: r.after,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return r;
      });
      return res.status(201).json(serializePerson(result.after.person, { isAdmin, ...yearOpts }));
    } catch (err) {
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
      if (err.code === 'CYCLE_DETECTED' || err.code === 'BAD_REQUEST') {
        return res.status(400).json({ error: err.message });
      }
      return next(err);
    }
  }
);

// PATCH /api/v/:slug/persons/:id
router.patch(
  '/:id',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  validateBody(personUpdateSchema),
  async (req, res, next) => {
    const idParsed = uuidSchema.safeParse(req.params.id);
    if (!idParsed.success) return res.status(400).json({ error: 'Invalid person id' });
    const id = idParsed.data;
    const tree = req.tree;
    const body = req.validatedBody;
    const yearOpts = treeYearOpts(tree);
    const tokenRes = resolveClientToken(req, body.client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);

      if (tree.moderation_enabled === true && !isAdmin) {
        const curRes = await pool.query(
          'SELECT * FROM person WHERE id = $1 AND tree_id = $2',
          [id, tree.id]
        );
        const current = curRes.rows[0];
        if (!current) return res.status(404).json({ error: 'Person not found' });

        assertPublicPersonWriteAllowed(body, current);
        const payload = buildPersonPayload(body, {
          isAdmin: false,
          withParent: true,
          yearOpts,
          existingPerson: current,
          isCreate: false,
        });
        if (Object.keys(payload).length === 0) {
          return res.status(400).json({ error: 'No fields to update' });
        }
        const { parent_id: proposedParent, ...fieldPayload } = payload;
        const changed = changedKeys(current, fieldPayload);
        if (proposedParent !== undefined) changed.parent_id = proposedParent;
        if (Object.keys(changed).length === 0) {
          return res.json(serializePerson(current, { isAdmin: false, ...yearOpts }));
        }

        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'update',
          entity: 'person',
          target_id: id,
          payload: changed,
          client_token: tokenRes.token,
          submitter_note: body.submitter_note,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      // Direct write path (admin or unmoderated): compute no-op diff inside transaction.
      const outcome = await withTransaction(async (client) => {
        const curRes = await client.query(
          'SELECT * FROM person WHERE id = $1 AND tree_id = $2 FOR UPDATE',
          [id, tree.id]
        );
        const current = curRes.rows[0];
        if (!current) {
          const err = new Error('Person not found');
          err.code = 'NOT_FOUND';
          err.status = 404;
          throw err;
        }
        if (!isAdmin) assertPublicPersonWriteAllowed(body, current);

        const payload = buildPersonPayload(body, {
          isAdmin,
          withParent: false,
          yearOpts,
          existingPerson: current,
          isCreate: false,
        });
        const hasParentChangeReq = isAdmin && body.parent_id !== undefined;
        if (Object.keys(payload).length === 0 && !hasParentChangeReq) {
          const err = new Error('No fields to update');
          err.code = 'BAD_REQUEST';
          err.status = 400;
          throw err;
        }

        const changed = changedKeys(current, payload);
        let reparented = false;
        if (hasParentChangeReq) {
          reparented = await applyAdminReparent(client, tree.id, id, body.parent_id);
        }

        if (Object.keys(changed).length === 0) {
          return { person: current, reparented };
        }

        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'update',
          entity: 'person',
          target_id: id,
          payload: changed,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'update',
          entity: 'person',
          target_id: id,
          payload: changed,
          before_snapshot: r.before,
          after_snapshot: r.after,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return { person: r.after, reparented };
      });

      return res.json(serializePerson(outcome.person, { isAdmin, ...yearOpts }));
    } catch (err) {
      if (err.code === 'FORBIDDEN_FIELD') return res.status(403).json({ error: err.message });
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
      if (err.code === 'CYCLE_DETECTED' || err.code === 'BAD_REQUEST') {
        return res.status(400).json({ error: err.message });
      }
      return next(err);
    }
  }
);

// DELETE /api/v/:slug/persons/:id
router.delete(
  '/:id',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  async (req, res, next) => {
    const idParsed = uuidSchema.safeParse(req.params.id);
    if (!idParsed.success) return res.status(400).json({ error: 'Invalid person id' });
    const id = idParsed.data;
    const tree = req.tree;
    const tokenRes = resolveClientToken(req, req.body && req.body.client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);
      if (tree.moderation_enabled === true && !isAdmin) {
        const exists = await pool.query(
          'SELECT id FROM person WHERE id = $1 AND tree_id = $2',
          [id, tree.id]
        );
        if (!exists.rows[0]) return res.status(404).json({ error: 'Person not found' });
        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'delete',
          entity: 'person',
          target_id: id,
          client_token: tokenRes.token,
          submitter_note: req.body && typeof req.body.submitter_note === 'string'
            ? req.body.submitter_note.trim().slice(0, 500)
            : null,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      await withTransaction(async (client) => {
        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'delete',
          entity: 'person',
          target_id: id,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'delete',
          entity: 'person',
          target_id: id,
          before_snapshot: r.before,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return r;
      });
      return res.json({ deleted: id });
    } catch (err) {
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Person not found' });
      return next(err);
    }
  }
);

module.exports = router;
