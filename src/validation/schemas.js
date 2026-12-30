const { z } = require('zod');

const INT32_MAX = 2147483647;
const MIN_YEAR = 1000;
const MAX_YEAR = 2100;

const RESERVED_SLUGS = new Set([
  'admin', 'mock', 'api', 'health', 'css', 'js', 'fonts',
  'vendor', 'demo', 'assets', 'static', 'login', 'logout',
]);

const uuidSchema = z.uuid();
const clientTokenSchema = uuidSchema;

const slugSchema = z.string().trim().toLowerCase().min(2).max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must contain lowercase letters, numbers, and single hyphens')
  .refine((s) => !RESERVED_SLUGS.has(s), 'slug is reserved');

const requiredTrimmedString = (maxLen) => z.string().trim().min(1).max(maxLen);

const nullableTrimmedString = (maxLen) => z.preprocess((v) => {
  if (v === undefined || v === null) return v;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? null : t;
  }
  return v;
}, z.string().max(maxLen).nullable().optional());

const nullableInt = (min, max, signed) => z.preprocess((v) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const re = signed ? /^-?\d+$/ : /^\d+$/;
  if (typeof v === 'string' && re.test(v.trim())) return Number(v.trim());
  return v;
}, z.number().int().min(min).max(max).nullable().optional());

const nullableYearSchema = () => nullableInt(MIN_YEAR, MAX_YEAR, true);
const nullableSequenceSchema = () => nullableInt(1, INT32_MAX, false);
const genderSchema = z.enum(['M', 'F', 'other']);
const nullableGenderSchema = z.preprocess((v) => (v === '' ? null : v), genderSchema.nullable().optional());
const nullableUuidSchema = z.preprocess((v) => (v === '' ? null : v), uuidSchema.nullable().optional());

function checkYearOrdering(data, ctx) {
  if (typeof data.birth_year === 'number' && typeof data.death_year === 'number' && data.death_year < data.birth_year) {
    ctx.addIssue({ code: 'custom', path: ['death_year'], message: 'death_year cannot be earlier than birth_year' });
  }
  if (
    typeof data.spouse_birth_year === 'number'
    && typeof data.spouse_death_year === 'number'
    && data.spouse_death_year < data.spouse_birth_year
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['spouse_death_year'],
      message: 'spouse_death_year cannot be earlier than spouse_birth_year',
    });
  }
}

const personFieldShape = {
  name_hi: nullableTrimmedString(120),
  birth_year: nullableYearSchema(),
  death_year: nullableYearSchema(),
  spouse_en: nullableTrimmedString(120),
  spouse_hi: nullableTrimmedString(120),
  spouse_birth_year: nullableYearSchema(),
  spouse_death_year: nullableYearSchema(),
  spouse_gender: nullableGenderSchema,
  gender: genderSchema.optional(),
  deceased: z.boolean().optional(),
  spouse_deceased: z.boolean().optional(),
  sequence: nullableSequenceSchema(),
  notes: nullableTrimmedString(2000),
};

const submissionMetaShape = {
  client_token: clientTokenSchema.optional(),
  submitter_note: nullableTrimmedString(500),
};

const personCreatePayloadSchema = z
  .object({ name_en: requiredTrimmedString(120), ...personFieldShape, parent_id: nullableUuidSchema })
  .strict().superRefine(checkYearOrdering);

const personCreateSchema = z
  .object({ name_en: requiredTrimmedString(120), ...personFieldShape, parent_id: nullableUuidSchema, ...submissionMetaShape })
  .strict().superRefine(checkYearOrdering);

const personUpdatePayloadSchema = z
  .object({ name_en: requiredTrimmedString(120).optional(), ...personFieldShape, parent_id: nullableUuidSchema })
  .strict().superRefine(checkYearOrdering);

const personUpdateSchema = z
  .object({ name_en: requiredTrimmedString(120).optional(), ...personFieldShape, parent_id: nullableUuidSchema, ...submissionMetaShape })
  .strict().superRefine(checkYearOrdering);

const distinctParentChild = [
  (d) => d.parent_id !== d.child_id,
  { message: 'parent_id and child_id must differ', path: ['child_id'] },
];

const relationshipPayloadSchema = z
  .object({ parent_id: uuidSchema, child_id: uuidSchema })
  .strict().refine(...distinctParentChild);

const relationshipCreateSchema = z
  .object({ parent_id: uuidSchema, child_id: uuidSchema, ...submissionMetaShape })
  .strict().refine(...distinctParentChild);

const treeFieldsShape = {
  title_en: requiredTrimmedString(120).optional(),
  title_hi: nullableTrimmedString(120),
  focal_person_id: nullableUuidSchema,
  ancestor_strip_enabled: z.boolean().optional(),
  ancestor_era_caption: nullableTrimmedString(80),
};

const treeUpdatePayloadSchema = z.object(treeFieldsShape).strict();
const treeUpdateSchema = z.object({ ...treeFieldsShape, ...submissionMetaShape }).strict();

const settingsUpdateSchema = z.object({
  moderation_enabled: z.boolean().optional(),
  show_years_deceased: z.boolean().optional(),
  show_birth_year_living: z.boolean().optional(),
  ...treeFieldsShape,
}).strict().refine((d) => Object.keys(d).length > 0, { message: 'At least one setting field is required' });

const ancestorItemSchema = z.object({
  id: nullableUuidSchema,
  name_en: requiredTrimmedString(120),
  name_hi: nullableTrimmedString(120),
  birth_year: nullableYearSchema(),
  death_year: nullableYearSchema(),
  deceased: z.boolean().optional(),
}).strict().superRefine(checkYearOrdering);

const lineagePutSchema = z.object({ ancestors: z.array(ancestorItemSchema).max(25) }).strict();

function getChangePayloadSchema(entity, opType) {
  if (opType === 'delete') return z.object({}).strict().nullable().optional();
  if (entity === 'person' && opType === 'create') return personCreatePayloadSchema;
  if (entity === 'person' && opType === 'update') return personUpdatePayloadSchema;
  if (entity === 'relationship' && opType === 'create') return relationshipPayloadSchema;
  if (entity === 'tree' && opType === 'update') return treeUpdatePayloadSchema;
  return null;
}

function validateApprovePayload(entity, opType, payload) {
  const schema = getChangePayloadSchema(entity, opType);
  if (!schema) return { success: false, error: new Error(`Unsupported change combination: ${entity}/${opType}`) };
  return schema.safeParse(payload);
}

const changeCreateSchema = z.object({
  op_type: z.enum(['create', 'update', 'delete']),
  entity: z.enum(['person', 'relationship', 'tree']),
  target_id: nullableUuidSchema,
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  ...submissionMetaShape,
}).strict().superRefine((data, ctx) => {
  if ((data.op_type === 'update' || data.op_type === 'delete') && !data.target_id) {
    ctx.addIssue({ code: 'custom', path: ['target_id'], message: 'target_id must be a valid UUID for update/delete' });
  }
  const payloadSchema = getChangePayloadSchema(data.entity, data.op_type);
  if (!payloadSchema) {
    ctx.addIssue({ code: 'custom', path: ['op_type'], message: `Unsupported change: ${data.entity}/${data.op_type}` });
    return;
  }
  const parsed = payloadSchema.safeParse(data.payload ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: 'custom', path: ['payload', ...issue.path], message: issue.message });
    }
  }
});

const usernameSchema = z.string().trim().min(3).max(64)
  .regex(/^[a-zA-Z0-9_.-]+$/, 'username may only contain letters, numbers, _, ., and -');
const passwordSchema = z.string().min(8).max(128);

const authLoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
}).strict();

const authCreateAdminSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  role: z.enum(['super_admin', 'village_admin']).optional(),
  tree_ids: z.array(uuidSchema).max(50).optional(),
}).strict();

const authBootstrapSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  bootstrap_token: z.string().min(1).max(256),
}).strict();

const villageCreateSchema = z.object({
  slug: slugSchema,
  title_en: requiredTrimmedString(120),
  title_hi: nullableTrimmedString(120),
  ancestor_strip_enabled: z.boolean().optional(),
  ancestor_era_caption: nullableTrimmedString(80),
  moderation_enabled: z.boolean().optional(),
}).strict();

const passcodeUpdateSchema = z.object({
  passcode: z.string().min(4).max(64).nullable().optional(),
  clear_passcode: z.boolean().optional(),
  require_for_view: z.boolean().optional(),
  require_for_edit: z.boolean().optional(),
}).strict();

const passcodeUnlockSchema = z.object({ passcode: z.string().min(1).max(64) }).strict();
const transliterateSchema = z.object({ text: requiredTrimmedString(120) }).strict();

const paginationQuerySchema = z.object({
  limit: z.preprocess((v) => (v === undefined || v === '' ? 50 : Number(v)), z.number().int().min(1).max(200)),
  cursor: z.string().max(128).optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'applied', 'reverted']).optional(),
}).strict();

function formatZodError(zodError) {
  const first = zodError.issues && zodError.issues[0];
  if (!first) return 'Validation failed';
  const loc = first.path && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${loc}${first.message}`;
}

function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: formatZodError(parsed.error) });
    req.validatedBody = parsed.data;
    return next();
  };
}

function validateQuery(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: formatZodError(parsed.error) });
    req.validatedQuery = parsed.data;
    return next();
  };
}

module.exports = {
  INT32_MAX,
  RESERVED_SLUGS,
  uuidSchema,
  clientTokenSchema,
  slugSchema,
  usernameSchema,
  passwordSchema,
  personCreateSchema,
  personCreatePayloadSchema,
  personUpdateSchema,
  personUpdatePayloadSchema,
  relationshipCreateSchema,
  relationshipPayloadSchema,
  treeUpdateSchema,
  treeUpdatePayloadSchema,
  settingsUpdateSchema,
  lineagePutSchema,
  changeCreateSchema,
  validateApprovePayload,
  authLoginSchema,
  authCreateAdminSchema,
  authBootstrapSchema,
  villageCreateSchema,
  passcodeUpdateSchema,
  passcodeUnlockSchema,
  transliterateSchema,
  paginationQuerySchema,
  formatZodError,
  validateBody,
  validateQuery,
};
