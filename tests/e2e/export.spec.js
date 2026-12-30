// Smoke check: exporting the tree downloads a real, non-blank PNG and a real PDF.
const fs = require('fs');
const { test, expect } = require('playwright/test');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function exportAs(page, isMobile, format) {
  if (isMobile) {
    await page.locator('#btn-more').click();
    await page.locator('#more-export').click();
  } else {
    await page.locator('#btn-export').click();
  }
  await page.locator(`#export-form [name="format"][value="${format}"]`).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#btn-export-confirm').click(),
  ]);
  return { name: download.suggestedFilename(), bytes: fs.readFileSync(await download.path()) };
}

// Share of pixels that are clearly darker than the parchment background.
function inkShare(page, bytes) {
  return page.evaluate(async (base64) => {
    const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(400, Math.max(1, Math.round((400 * image.height) / image.width)));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 600) dark += 1;
    return dark / (data.length / 4);
  }, bytes.toString('base64'));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/mock');
  await expect(page.locator('#tree-viewport .node[data-focal="true"]')).toBeVisible();
});

test('PNG export downloads a drawn image', async ({ page, isMobile }) => {
  const { name, bytes } = await exportAs(page, isMobile, 'png');
  expect(name).toBe('vanshavali.png');
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
  expect(await inkShare(page, bytes)).toBeGreaterThan(0.01);
});

test('PDF export downloads a complete document', async ({ page, isMobile }) => {
  const { name, bytes } = await exportAs(page, isMobile, 'pdf');
  expect(name).toBe('vanshavali.pdf');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(bytes.subarray(-16).toString()).toContain('%%EOF');
  expect(bytes.includes('/Subtype /Image')).toBe(true);
});
