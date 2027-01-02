function nextHeadline(current, limit = Infinity) {
  if (!current.trim() || current.trim() === '.') throw new Error('Empty headline');
  const next = current.endsWith('.') ? current.slice(0, -1) : current + '.';
  if (next.length > limit) throw new Error('Headline at maximum length; refusing to truncate');
  return next;
}

function apiHeadline(profile) {
  const data = profile.profile?.[0] || profile.profile || profile;
  return (data.resumeHeadline || profile.resumeHeadline || '').trimEnd();
}

async function refreshHeadline(page, gulf = false, timeout = 15000) {
  const field = page.locator(gulf
    ? '#cvHeadlineForm textarea[name="cvHeadline"], textarea#cvHeadline'
    : '#resumeHeadlineTxt, textarea[name="resumeHeadline"], textarea.resumeHeadlineTxt');
  const edit = page.locator(gulf ? '#cvHeadline .edit-cta'
    : '#lazyResumeHead .edit, [data-ga-track*="resumeHeadline"] .edit, .resumeHeadline .edit, .resume-headline .edit')
    .filter({ visible: true }).first();

  async function read() {
    await edit.or(field.filter({ visible: true })).first().waitFor({ timeout });
    if (!await field.isVisible()) await edit.click({ timeout });
    await field.waitFor({ state: 'visible', timeout });
    return (await field.inputValue()).trimEnd();
  }

  const current = await read();
  const max = await field.evaluate(el => el.maxLength);
  const updated = nextHeadline(current, Math.min(max < 0 ? Infinity : max, gulf ? 80 : Infinity));
  await field.fill(updated);
  if (await field.inputValue() !== updated) throw new Error('Headline input mismatch');
  const save = gulf
    ? page.locator('#cvHeadlineForm button[type="submit"], #cvHeadlineForm button.ng-btn.blue')
    : page.getByRole('button', { name: /^save$/i });
  await save.click({ timeout });
  await field.waitFor({ state: 'hidden', timeout });
  const response = await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  if (!response?.ok() || await read() !== updated) throw new Error('Headline save could not be verified');
  return current;
}

module.exports = { refreshHeadline, apiHeadline, nextHeadline };
