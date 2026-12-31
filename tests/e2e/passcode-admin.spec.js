// Real village flows over HTTP against the in-memory database: passcode gates
// and the moderation loop. Every test gets its own village and village admin.
const crypto = require('crypto');
const { test, expect, request } = require('playwright/test');

const SUPER = { username: 'e2e-super', password: process.env.E2E_BOOTSTRAP_TOKEN };
const PASSCODE = 'mango-tree';
const card = (page, name) => page.locator(`#tree-viewport .node[data-name-en="${name}"]`);

// Rate limits count per address, so every simulated person gets a private one of
// their own. Sharing localhost would add up all visitors and trip the limits.
const ownAddress = () => ({ 'X-Forwarded-For': `10.${[...crypto.randomBytes(3)].join('.')}` });

let api;
let village;

test.use({ extraHTTPHeaders: async ({}, use) => use(ownAddress()) });

async function call(method, path, data) {
  const res = await api[method](path, { data });
  expect(res.ok(), `${method} ${path} -> ${res.status()}`).toBe(true);
  return res.json();
}

test.beforeAll(async ({}, testInfo) => {
  api = await request.newContext({ baseURL: testInfo.project.use.baseURL, extraHTTPHeaders: ownAddress() });
  // The first worker creates the super-admin and later workers sign in.
  const created = await api.post('/api/super/auth/bootstrap', {
    data: { bootstrap_token: process.env.E2E_BOOTSTRAP_TOKEN, ...SUPER },
  });
  if (!created.ok()) await call('post', '/api/super/auth/login', SUPER);
});

test.afterAll(() => api?.dispose());

test.beforeEach(async () => {
  const id = crypto.randomUUID().slice(0, 8);
  const slug = `e2e-${id}`;
  const title = `Chandanpur ${id}`;
  const admin = { username: `admin-${id}`, password: crypto.randomUUID() };
  const { village: tree } = await call('post', '/api/super/villages', { slug, title_en: title });
  await call('post', '/api/super/admins', { ...admin, tree_ids: [tree.id] });
  await call('post', `/api/v/${slug}/persons`, { name_en: 'Gopal Verma', gender: 'M' });
  village = { slug, title, admin };
});

async function newVisitor(browser, contextOptions) {
  const context = await browser.newContext({ ...contextOptions, extraHTTPHeaders: ownAddress() });
  return context.newPage();
}

async function signInAsAdmin(page) {
  await page.goto(`/${village.slug}/admin`);
  await expect(page).toHaveTitle('Village Admin · Vanshavali');
  await page.locator('#va-user').fill(village.admin.username);
  await page.locator('#va-pass').fill(village.admin.password);
  await page.locator('#va-submit').click();
  await expect(page.locator('#passcode-card')).toBeVisible();
  await expect(page).toHaveTitle(`${village.title} · Admin`);
}

async function savePasscode(page, passcode, { view, edit }) {
  await page.locator('#pc-input').fill(passcode);
  await page.locator('#pc-req-view').setChecked(view);
  await page.locator('#pc-req-edit').setChecked(edit);
  await page.locator('#pc-save').click();
  await expect(page.locator('#pc-ok')).toContainText('Passcode saved');
}

async function addChild(page, isMobile, parent, child) {
  await card(page, parent).click();
  await page.locator(isMobile ? '#sheet-btn-add-child' : '#btn-add-child').click();
  await page.locator('#f-name-en').fill(child);
  await page.locator('#btn-save').click();
  await expect(card(page, child)).toHaveClass(/node--pending/);
}

test('View passcode hides the village until unlocked, and changing it locks visitors out', async ({ page, browser, contextOptions }) => {
  await signInAsAdmin(page);
  await savePasscode(page, PASSCODE, { view: true, edit: false });
  await expect(page.locator('#pc-badge')).toHaveText('Passcode: View');

  const visitor = await newVisitor(browser, contextOptions);
  await visitor.goto(`/${village.slug}`);
  const gate = visitor.locator('#passcode-gate');
  await expect(gate).toContainText('Protected Vanshavali');
  await expect(visitor.locator('body')).not.toContainText(village.title);
  await expect(visitor).toHaveTitle('Vanshavali / वंशावली');
  await expect(card(visitor, 'Gopal Verma')).toHaveCount(0);
  expect((await visitor.request.get(`/api/v/${village.slug}/tree`)).status()).toBe(401);

  await gate.locator('input').fill('wrong-passcode');
  await gate.getByRole('button', { name: 'Unlock' }).click();
  await expect(gate.locator('.form-error')).toHaveText('Invalid passcode');

  await gate.locator('input').fill(PASSCODE);
  await gate.getByRole('button', { name: 'Unlock' }).click();
  await expect(card(visitor, 'Gopal Verma')).toBeVisible();
  // This village has no Hindi title, so there is no slash either.
  await expect(visitor).toHaveTitle(village.title);
  await visitor.reload();
  await expect(card(visitor, 'Gopal Verma')).toBeVisible();

  await savePasscode(page, 'banyan-tree', { view: true, edit: false });
  await visitor.reload();
  await expect(gate).toContainText('Protected Vanshavali');
  await expect(card(visitor, 'Gopal Verma')).toHaveCount(0);
  await visitor.context().close();
});

test('Edit passcode leaves the tree readable and asks before editing', async ({ page, browser, contextOptions }) => {
  await signInAsAdmin(page);
  await savePasscode(page, PASSCODE, { view: false, edit: true });

  const visitor = await newVisitor(browser, contextOptions);
  await visitor.goto(`/${village.slug}`);
  await expect(card(visitor, 'Gopal Verma')).toBeVisible();
  const blocked = await visitor.request.post(`/api/v/${village.slug}/changes`, {
    data: { op_type: 'create', entity: 'person', payload: { name_en: 'Uninvited' } },
  });
  expect(blocked.status()).toBe(401);

  const dialog = visitor.locator('#edit-unlock-dialog');
  const lock = visitor.locator('#btn-lock');
  await lock.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');

  await lock.click();
  await dialog.locator('input').fill('wrong-passcode');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog.locator('.form-error')).toHaveText('Invalid passcode');
  await dialog.locator('input').fill(PASSCODE);
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog).toBeHidden();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');

  // Signed-in admins are never asked for the passcode.
  await page.goto(`/${village.slug}`);
  await expect(card(page, 'Gopal Verma')).toBeVisible();
  await page.locator('#btn-lock').click();
  await expect(page.locator('#btn-lock')).toHaveAttribute('aria-pressed', 'false');
  await visitor.context().close();
});

test('visitor suggestions are approved with edits, rejected and reverted by the admin', async ({ page, browser, contextOptions, isMobile }) => {
  page.on('dialog', (dialog) => dialog.accept());
  const visitor = await newVisitor(browser, contextOptions);
  await visitor.goto(`/${village.slug}`);
  await visitor.locator('#btn-lock').click();
  await addChild(visitor, isMobile, 'Gopal Verma', 'Suresh Verma');
  await addChild(visitor, isMobile, 'Gopal Verma', 'Wrong Person');

  const bystander = await newVisitor(browser, contextOptions);
  await bystander.goto(`/${village.slug}`);
  await expect(card(bystander, 'Gopal Verma')).toBeVisible();
  await expect(card(bystander, 'Suresh Verma')).toHaveCount(0);

  await signInAsAdmin(page);
  const queue = page.locator('#queue-box .q-card');
  await expect(queue).toHaveCount(2);

  const good = queue.filter({ hasText: 'Add person: Suresh Verma' });
  await good.getByRole('button', { name: 'Edit & approve' }).click();
  await good.locator('[name="name_en"]').fill('Suresh Kumar Verma');
  await good.getByRole('button', { name: 'Approve with edits' }).click();
  await expect(queue).toHaveCount(1);
  await queue.getByRole('button', { name: 'Reject' }).click();
  await expect(page.locator('#queue-box')).toContainText('No pending edits.');

  await visitor.reload();
  await expect(card(visitor, 'Suresh Kumar Verma')).toBeVisible();
  await expect(card(visitor, 'Wrong Person')).toHaveCount(0);
  await bystander.reload();
  await expect(card(bystander, 'Suresh Kumar Verma')).toBeVisible();

  const approved = page.locator('#history-list .h-card').filter({ hasText: 'Added person: Suresh Kumar Verma' });
  await expect(approved).toContainText(`by ${village.admin.username}`);
  await approved.getByRole('button', { name: 'Revert' }).click();
  await expect(approved.locator('.badge')).toHaveText('Reverted');
  await bystander.reload();
  await expect(card(bystander, 'Gopal Verma')).toBeVisible();
  await expect(card(bystander, 'Suresh Kumar Verma')).toHaveCount(0);
  await visitor.context().close();
  await bystander.context().close();
});

test('visitor title suggestions reach the queue and can be approved, rejected and reverted', async ({ page, browser, contextOptions }) => {
  page.on('dialog', (dialog) => dialog.accept());
  const visitor = await newVisitor(browser, contextOptions);
  await visitor.goto(`/${village.slug}`);
  await expect(visitor).toHaveTitle(village.title);
  await visitor.locator('#btn-lock').click();

  const suggestTitle = async (title) => {
    await visitor.evaluate(() => window.editTitle());
    const dialog = visitor.locator('#title-edit-dialog');
    await dialog.locator('input').fill(title);
    await dialog.getByRole('button').last().click();
    await expect(dialog).toBeHidden();
  };
  const newTitle = `${village.title} Lineage`;
  const hindiTitle = 'चंदनपुर वंशावली';
  await suggestTitle('Unwanted Title');
  await expect(visitor.locator('#toast')).toHaveText('Submitted to admin for approval');
  await suggestTitle(newTitle);
  await visitor.locator('#btn-lang').click();
  await suggestTitle(hindiTitle);
  await expect(visitor).toHaveTitle(`${newTitle} / ${hindiTitle}`);

  const bystander = await newVisitor(browser, contextOptions);
  await bystander.goto(`/${village.slug}`);
  await expect(bystander).toHaveTitle(village.title);

  await signInAsAdmin(page);
  const queue = page.locator('#queue-box .q-card');
  await expect(queue).toHaveCount(3);
  await queue.filter({ hasText: 'Unwanted Title' }).getByRole('button', { name: 'Reject' }).click();
  await expect(queue).toHaveCount(2);
  await queue.filter({ hasText: newTitle }).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(queue).toHaveCount(1);
  await queue.filter({ hasText: hindiTitle }).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#queue-box')).toContainText('No pending edits.');
  await expect(page).toHaveTitle(`${newTitle} · Admin`);

  for (const person of [visitor, bystander]) {
    await person.reload();
    await expect(person).toHaveTitle(`${newTitle} / ${hindiTitle}`);
  }

  await page.locator('#history-list .h-card').filter({ hasText: newTitle }).getByRole('button', { name: 'Revert' }).click();
  await expect(page.locator('#history-list .h-card--reverted')).toContainText(newTitle);
  await bystander.reload();
  await expect(bystander).toHaveTitle(`${village.title} / ${hindiTitle}`);
  await visitor.context().close();
  await bystander.context().close();
});
