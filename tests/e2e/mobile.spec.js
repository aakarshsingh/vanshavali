// Layout invariants for the tree page. Runs at 1280x800 and at 390x844 (touch).
const { test, expect } = require('playwright/test');

const MIN_TOUCH = 44;
const FOCAL = '#tree-viewport .node[data-focal="true"]';

async function openTree(page) {
  await page.goto('/mock');
  await expect(page.locator(FOCAL)).toBeVisible();
  // The first view is framed on a short timer after the tree renders.
  await page.waitForFunction(() => document.getElementById('tree-viewport').scrollLeft > 0);
}

async function unlock(page) {
  await page.locator('#btn-lock').click();
  await expect(page.locator('#btn-lock')).toHaveAttribute('aria-pressed', 'false');
}

async function openMore(page, itemId) {
  await page.locator('#btn-more').click();
  if (itemId) await page.locator(itemId).click();
}

// Visible controls inside `scope` whose box leaves the screen horizontally.
function overflowing(page, scope) {
  return page.locator(scope).evaluate((root) => [root, ...root.querySelectorAll('button, input, a')]
    .filter((el) => el.checkVisibility())
    .map((el) => ({ el: el.id || el.className, box: el.getBoundingClientRect() }))
    .filter(({ box }) => box.left < 0 || box.right > window.innerWidth)
    .map(({ el, box }) => `${el}: ${Math.round(box.left)}..${Math.round(box.right)}`));
}

async function expectNoSidewaysScroll(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

// Usable controls on screen that are smaller than a fingertip. A checkbox or
// radio is measured by its label, because tapping the label works too.
function smallTargets(page, scope) {
  return page.locator(scope).evaluate((root, min) => [...root.querySelectorAll('button, a[href], input, select, textarea, [role="option"]')]
    .filter((el) => el.checkVisibility() && !el.closest('[inert]') && !el.disabled)
    .map((el) => {
      const target = ['checkbox', 'radio'].includes(el.type) ? el.closest('label') : el;
      const box = target.getBoundingClientRect();
      const name = el.id || el.getAttribute('aria-label') || target.textContent.trim();
      return { name, w: box.width, h: box.height };
    })
    .filter(({ w, h }) => w > 0 && (w < min - 0.5 || h < min - 0.5))
    .map(({ name, w, h }) => `${name}: ${Math.round(w)}x${Math.round(h)}`), MIN_TOUCH);
}

test.describe('every screen size', () => {
  for (const lang of ['en', 'hi']) {
    test(`toolbar and search stay on screen (${lang})`, async ({ page, isMobile }) => {
      await openTree(page);
      if (lang === 'hi') {
        await page.locator('#btn-lang').click();
        await expect(page.locator('#lock-label')).toHaveText('लॉक');
      }
      expect(await overflowing(page, '#toolbar')).toEqual([]);
      await expectNoSidewaysScroll(page);

      if (isMobile) await page.locator('#btn-search-toggle').click();
      await page.locator('#search-input').fill('Verma');
      await expect(page.locator('#search-results .search-item').first()).toBeVisible();
      expect(await overflowing(page, '#toolbar')).toEqual([]);
      expect(await overflowing(page, '#search-results')).toEqual([]);
      await expectNoSidewaysScroll(page);
    });
  }

  test('search jumps to the chosen person', async ({ page, isMobile }) => {
    await openTree(page);
    if (isMobile) await page.locator('#btn-search-toggle').click();
    await page.locator('#search-input').fill('Diya');
    await page.locator('#search-results .search-item').first().click();
    await expect(page.locator('#search-results')).toBeHidden();
    await expect(page.locator('#tree-viewport .node[data-name-en="Diya Deshmukh"]')).toBeInViewport({ ratio: 1 });
  });

  test('first view shows the whole root couple', async ({ page }) => {
    await openTree(page);
    await expect(page.locator(FOCAL)).toBeInViewport({ ratio: 1 });
    const { card, view } = await page.locator(FOCAL).evaluate((node) => ({
      card: node.getBoundingClientRect().toJSON(),
      view: document.getElementById('tree-viewport').getBoundingClientRect().toJSON(),
    }));
    expect(card.left).toBeGreaterThanOrEqual(view.left);
    expect(card.right).toBeLessThanOrEqual(view.right);
    expect(card.top).toBeGreaterThanOrEqual(view.top);
    expect(card.bottom).toBeLessThanOrEqual(view.bottom);
  });
});

test.describe('desktop only', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop layout');

  test('minimap starts on and toggles from the toolbar', async ({ page }) => {
    await openTree(page);
    await expect(page.locator('#minimap')).toBeVisible();
    await expect(page.locator('#btn-minimap')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#btn-minimap').click();
    await expect(page.locator('#minimap')).toBeHidden();
  });

  test('clicking a card when unlocked opens the edit sidebar', async ({ page }) => {
    await openTree(page);
    await unlock(page);
    await page.locator(FOCAL).click();
    await expect(page.locator('#sidebar')).toHaveClass(/open/);
    await expect(page.locator('#f-name-en')).toHaveValue('Mahendra Verma');
    await expect(page.locator('#person-sheet')).toBeHidden();
  });
});

test.describe('phone only', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone layout');

  test('minimap starts off and toggles from the More menu', async ({ page }) => {
    await openTree(page);
    await expect(page.locator('#minimap')).toBeHidden();
    await expect(page.locator('#more-minimap')).toHaveAttribute('aria-pressed', 'false');
    await openMore(page, '#more-minimap');
    await expect(page.locator('#minimap')).toBeVisible();
    await expect(page.locator('#more-minimap')).toHaveAttribute('aria-pressed', 'true');
    expect(await overflowing(page, '#minimap')).toEqual([]);
  });

  test('tapping a card opens a bottom sheet with its lineage highlighted', async ({ page }) => {
    await openTree(page);
    await page.locator('#tree-viewport .node[data-name-en="Rajendra Verma"]').tap();
    const sheet = page.locator('#person-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.locator('#sheet-title')).toHaveText('Rajendra Verma');
    await expect(page.locator('#tree-svg')).toHaveClass(/has-lineage-focus/);
    await expect(page.locator('#tree-viewport .node.chain-selected')).toHaveAttribute('data-name-en', 'Rajendra Verma');
    await expect(page.locator(FOCAL)).toHaveClass(/chain/);
    await expect(page.locator('#tree-viewport .node[data-name-en="Devendra Verma"]')).not.toHaveClass(/chain/);
    await expect(sheet.locator('.sheet-actions')).toHaveCount(0);
    expect(await overflowing(page, '#person-sheet')).toEqual([]);

    await page.locator('#sheet-close').tap();
    await expect(sheet).toBeHidden();
    await expect(page.locator('#tree-svg')).not.toHaveClass(/has-lineage-focus/);

    await unlock(page);
    await page.locator('#tree-viewport .node[data-name-en="Rajendra Verma"]').tap();
    for (const id of ['#sheet-btn-edit', '#sheet-btn-add-child', '#sheet-btn-delete']) {
      await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
    }
  });

  const surfaces = {
    body: async () => {},
    '#search-wrap': async (page) => {
      await page.locator('#btn-search-toggle').click();
      await page.locator('#search-input').fill('Verma');
      await expect(page.locator('#search-results')).toBeVisible();
    },
    '#more-menu': async (page) => {
      await unlock(page);
      await openMore(page);
      await expect(page.locator('#more-add')).toBeVisible();
    },
    '#help-popover': async (page) => {
      await openMore(page, '#more-help');
      await expect(page.locator('#help-popover')).toBeVisible();
    },
    '#history-panel': async (page) => {
      await openMore(page, '#more-history');
      await expect(page.locator('#history-panel')).toBeVisible();
    },
    '#export-dialog': async (page) => {
      await openMore(page, '#more-export');
      await page.locator('#export-form [value="pdf"]').check();
    },
    '#person-sheet': async (page) => {
      await unlock(page);
      await page.locator(FOCAL).tap();
      await expect(page.locator('#sheet-btn-edit')).toBeVisible();
    },
    '#sidebar': async (page) => {
      await unlock(page);
      await page.locator(FOCAL).tap();
      await page.locator('#sheet-btn-edit').tap();
      await expect(page.locator('#sidebar')).toHaveClass(/open/);
    },
  };

  for (const [scope, open] of Object.entries(surfaces)) {
    test(`touch targets are at least 44px in ${scope}`, async ({ page }) => {
      await openTree(page);
      await open(page);
      expect(await smallTargets(page, scope)).toEqual([]);
    });
  }

  test('nothing covers the export dialog', async ({ page }) => {
    await openTree(page);
    await openMore(page, '#more-export');
    const covered = await page.locator('#export-dialog').evaluate((dialog) => [...dialog.querySelectorAll('h3, label, button')]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        const y = box.top + box.height / 2;
        return [box.left + 2, box.right - 2].some((x) => !dialog.contains(document.elementFromPoint(x, y)));
      })
      .map((el) => el.textContent.trim()));
    expect(covered).toEqual([]);
  });

  test('text fields are at least 16px so iOS does not zoom', async ({ page }) => {
    await openTree(page);
    const small = await page.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
      .filter((el) => !['checkbox', 'radio'].includes(el.type))
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => `${el.id}: ${getComputedStyle(el).fontSize}`));
    expect(small).toEqual([]);
  });
});
