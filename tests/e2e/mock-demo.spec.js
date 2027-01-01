// The /mock demo must run entirely in the browser: no /api/ traffic at all.
const { test, expect } = require('playwright/test');

const DEMO_HINT = 'Hindi suggestions unavailable in demo mode';
const card = (page, name) => page.locator(`#tree-viewport .node[data-name-en="${name}"]`);

let serverCalls;

test.beforeEach(async ({ page }) => {
  serverCalls = [];
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (pathname.startsWith('/api/') || req.method() !== 'GET') serverCalls.push(`${req.method()} ${pathname}`);
  });
  page.on('dialog', (dialog) => dialog.accept());
});

test.afterEach(() => {
  expect(serverCalls).toEqual([]);
});

async function openTree(page) {
  await page.goto('/mock');
  await expect(card(page, 'Mahendra Verma')).toBeVisible();
}

async function openPerson(page, isMobile, name, action) {
  await page.locator('#btn-lock').click();
  await card(page, name).click();
  if (isMobile) await page.locator(action === 'add-child' ? '#sheet-btn-add-child' : '#sheet-btn-edit').click();
  else if (action === 'add-child') await page.locator('#btn-add-child').click();
  await expect(page.locator('#sidebar')).toHaveClass(/open/);
}

async function suggestChild(page, isMobile, parent, child) {
  await openPerson(page, isMobile, parent, 'add-child');
  await page.locator('#f-name-en').fill(child);
  await page.locator('#btn-save').click();
  await expect(card(page, child)).toHaveClass(/node--pending/);
}

test('the home page opens the demo with its banner', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/mock$/);
  await expect(page.locator('#demo-banner')).toContainText('Demo mode · changes stay in your browser');
});

test('a suggested child is edited, approved and then reset', async ({ page, isMobile }) => {
  await openTree(page);
  await openPerson(page, isMobile, 'Mahendra Verma', 'add-child');
  await expect(page.locator('#chips-name')).toHaveText(DEMO_HINT);
  await page.locator('#f-name-en').fill('Tara Verma');
  await expect(page.locator('#chips-name')).toHaveText(DEMO_HINT);
  await page.locator('#btn-save').click();
  await expect(card(page, 'Tara Verma')).toHaveClass(/node--pending/);

  await page.goto('/mock/admin');
  const pending = page.locator('#queue-box .q-card');
  await expect(pending).toHaveCount(1);
  await expect(pending).toContainText('Add person: Tara Verma');
  await pending.getByRole('button', { name: 'Edit & approve' }).click();
  await pending.locator('[name="name_en"]').fill('Tara Devi Verma');
  await expect(pending.getByText(DEMO_HINT).first()).toBeVisible();
  await pending.getByRole('button', { name: 'Approve with edits' }).click();
  await expect(page.locator('#queue-box')).toContainText('No pending edits.');
  await expect(page.locator('#history-list')).toContainText('Added person: Tara Devi Verma');

  await openTree(page);
  await expect(card(page, 'Tara Devi Verma')).toBeVisible();
  await expect(card(page, 'Tara Devi Verma')).not.toHaveClass(/node--pending/);

  await page.locator('#btn-reset-demo').click();
  await expect(card(page, 'Tara Devi Verma')).toHaveCount(0);
  await expect(card(page, 'Mahendra Verma')).toBeVisible();
});

test('a suggested name change shows on the tree once approved', async ({ page, isMobile }) => {
  await openTree(page);
  await openPerson(page, isMobile, 'Rajendra Verma', 'edit');
  await page.locator('#f-name-en').fill('Rajendra Kumar Verma');
  await page.locator('#btn-save').click();
  await expect(card(page, 'Rajendra Kumar Verma')).toHaveClass(/node--pending/);

  await page.goto('/mock/admin');
  const pending = page.locator('#queue-box .q-card');
  await expect(pending).toContainText('Edit person: Rajendra Verma');
  await pending.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#queue-box')).toContainText('No pending edits.');

  await openTree(page);
  await expect(card(page, 'Rajendra Kumar Verma')).toBeVisible();
  await expect(card(page, 'Rajendra Kumar Verma')).not.toHaveClass(/node--pending/);
  await expect(card(page, 'Rajendra Verma')).toHaveCount(0);
});

test('the browser tab shows the title and follows edits on both pages', async ({ page }) => {
  await openTree(page);
  await expect(page).toHaveTitle('Suryapur Vanshavali / सूर्यपुर वंशावली');
  await page.locator('#btn-lock').click();
  await page.evaluate(() => window.editTitle());
  await page.locator('#title-edit-input').fill('Suryapur Lineage');
  await page.locator('#title-edit-dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveTitle('Suryapur Lineage / सूर्यपुर वंशावली');

  await page.goto('/mock/admin');
  await expect(page).toHaveTitle('Suryapur Vanshavali · Admin');
  await page.locator('#queue-box .q-card').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page).toHaveTitle('Suryapur Lineage · Admin');
  await page.locator('#tp-title-en').fill('Suryapur Family');
  await page.locator('#tp-save').click();
  await expect(page).toHaveTitle('Suryapur Family · Admin');
});

const selectedText = (page) => page.evaluate(() => String(window.getSelection()));
const scrollLeft = (page) => page.locator('#tree-viewport').evaluate((el) => el.scrollLeft);

// Drags 120px right to left and returns the text selected just before release.
async function dragLeftFrom(page, target) {
  const box = await target.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 120, y + 20, { steps: 10 });
  const selected = await selectedText(page);
  await page.mouse.up();
  return selected;
}

for (const mode of ['locked', 'unlocked']) {
  test(`dragging the ${mode} tree with a mouse pans from a card and selects no text`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'mouse only');
    await openTree(page);
    if (mode === 'unlocked') await page.locator('#btn-lock').click();
    const focal = card(page, 'Mahendra Verma');
    const panel = page.locator(mode === 'locked' ? '#person-sheet' : '#sidebar');

    // The page centres the tree shortly after it loads.
    await expect.poll(() => scrollLeft(page)).toBeGreaterThan(0);
    const before = await scrollLeft(page);
    expect(await dragLeftFrom(page, focal.locator('text').filter({ hasText: 'Mahendra' }).first())).toBe('');
    expect(await scrollLeft(page)).toBeCloseTo(before + 120, 0);
    await expect(panel).not.toHaveClass(/open/);

    expect(await dragLeftFrom(page, page.locator('#tree-viewport .collapse-toggle').first())).toBe('');

    // A plain click still opens the person, where the name can be copied.
    await focal.click();
    await expect(panel).toHaveClass(/open/);
    if (mode === 'locked') {
      await page.locator('#sheet-title').selectText();
      expect(await selectedText(page)).toContain('Mahendra Verma');
    } else {
      await expect(page.locator('#f-name-en')).toHaveValue('Mahendra Verma');
    }
  });
}

test('the demo admin adds a person and resets the demo', async ({ page }) => {
  await page.goto('/mock/admin');
  await expect(page.locator('#people-filtered-count')).toHaveText('18 people');
  await page.locator('#btn-add-person').click();
  await page.locator('#pe-parent').selectOption({ label: 'Mahendra Verma (महेन्द्र वर्मा)' });
  await page.locator('#pe-name_en').fill('Lata Verma');
  await page.locator('#people-add-form').getByRole('button', { name: 'Add person' }).click();
  await expect(page.locator('#people-filtered-count')).toHaveText('19 people');

  await page.locator('#btn-reset-demo').click();
  await expect(page.locator('#people-filtered-count')).toHaveText('18 people');
});

test('one visitor never sees another visitor\'s demo changes', async ({ page, isMobile, browser }) => {
  await openTree(page);
  await suggestChild(page, isMobile, 'Mahendra Verma', 'Tara Verma');

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await openTree(otherPage);
  await expect(card(otherPage, 'Tara Verma')).toHaveCount(0);
  await otherPage.goto('/mock/admin');
  await expect(otherPage.locator('#queue-box')).toContainText('No pending edits.');
  await other.close();
});
