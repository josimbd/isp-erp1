const assert = require('node:assert/strict');

module.exports = async function checkMasterBillingCards(page, origin) {
  const billing = origin + '/?page=billing&scenario=operational-columns';
  const preview = '&surface=%2Fbilling%2Flist&studio=configure';
  await page.goto(billing + '&menu=published' + preview);
  const editor = page.locator('[data-master-section="/billing/list"] .staff-card-editor');
  await editor.locator('summary').click();
  const cardKey = await editor.getByRole('combobox', { name: 'Available cards' }).inputValue();
  assert.ok(cardKey, 'The fixture has an optional billing card');
  const card = page.locator(`[data-summary-card="${cardKey}"]`);
  assert.equal(await card.count(), 0);
  await editor.getByRole('button', { name: 'Add card', exact: true }).click();
  await card.waitFor();

  await page.goto(billing);
  await card.waitFor();
  assert.equal(await page.locator('.staff-card-editor').count(), 0, 'Master card choices apply to operational Billing');

  await page.goto(billing + '&staff=operator&permissions=billing-only' + preview);
  await page.locator('[data-summary-card]').first().waitFor();
  assert.equal(await page.locator('[data-master-settings-workspace],.staff-card-editor').count(), 0,
    'A configuration URL alone does not give a billing-only staff member the Master card editor');
  assert.equal(await card.count(), 0, 'Staff keep their own billing card choices');

  for (const query of ['', preview]) {
    await page.goto(billing + '&menu=published&permissions=no-studio-tools' + query);
    await page.locator('[data-summary-card]').first().waitFor();
    assert.equal(await page.locator('.staff-card-editor').count(), 0,
      'An installed Studio with no accessible tools keeps its editor hidden');
  }
};
