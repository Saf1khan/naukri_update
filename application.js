const { StorageError } = require('./protected-json');
const { readDetails } = require('./job-details');
const { assertSession, RunError } = require('./run-control');

function matchesJob(url, job, gulf) {
  const { origin, pathname } = new URL(url);
  const host = gulf ? 'https://www.naukrigulf.com' : 'https://www.naukri.com';
  const pattern = gulf ? /-(?:jid-)?(\d{8,})\/?$/i : /^\/job-listings-.*?(\d{10,})\/?$/;
  return origin === host && Boolean(job.jobId) && pattern.exec(pathname)?.[1] === job.jobId;
}

async function navigate(page, job, gulf) {
  if (!matchesJob(job.href, job, gulf)) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await page.goto(job.href, { waitUntil: 'domcontentloaded', timeout: 30000 })
      .catch(() => null);
    assertSession(page);
    if (response?.ok()) return matchesJob(page.url(), job, gulf);
    if ([401,403].includes(response?.status())) assertSession(page, response);
    if (response && response.status() < 500) break;
  }
  return false;
}

const { prepareForm } = require('./questionnaire');
const { countryOf } = require('./candidate');

async function applyToJob(page, job, { gulf, candidate, reserve, evaluateJob, timeout = 8000 }) {
  const skip = reason => ({ status: 'skipped', reason });
  const pending = reason => ({ status: 'pending_verification', reason });
  const already = { status: 'already_applied' };
  let clicked = false;
  let stage = 'navigation_failed';
  let popup;
  const onPopup = p => { popup = p; };
  page.on('popup', onPopup);
  try {
    if (!await navigate(page, job, gulf)) return skip(stage);
    stage = 'detail_read_failed';
    const decision = await evaluateJob();
    if (decision.status !== 'eligible') return decision;
    const visible = locator => locator.filter({ visible: true }).first();
    const previous = visible(page.getByText(/^already applied[.!]?$/i)
      .or(page.locator(gulf ? 'p.applied-text' : '.already-applied, .status-applied')));
    const applySelector = gulf ? 'button.jd-button' : 'button#apply-button, button.apply-button';
    const applied = visible(page.locator(applySelector).filter({ hasText: /^\s*applied\s*$/i }));
    const success = visible(page.getByText(/^(?:you have successfully applied|applied successfully|application submitted(?: successfully)?|thank you for applying)[.!]?$/i));
    const external = visible(page.locator('#company-site-button, button:has-text("company site"), a:has-text("company site")'));
    const button = visible(page.locator(applySelector).filter({ hasText: gulf ? /^\s*easy apply\s*$/i : /^\s*apply(?: now)?\s*$/i }));
    const form = visible(page.locator(gulf
      ? '.modal, [role=dialog], [class*="questionnaire" i], form:has(button[type=submit]:text-is("Apply"))'
      : '.apply-modal, [class*="applyModal"], [id*="applyModal"], [class*="chatbot" i], .apply-drawer, [class*="applyDrawer"], [role=dialog]'));
    const failure = visible(page.getByText(/^(?:application failed|not eligible|you are not eligible|failed to apply)[.!]?$/i));
    stage = 'no_apply_button';
    await previous.or(applied).or(button).or(external).first().waitFor({ timeout });
    if (await previous.isVisible() || await applied.isVisible() || await success.isVisible()) return already;
    if (await external.isVisible()) return skip('external_site');
    if (await form.isVisible() || await failure.isVisible()) return skip('unexpected_page');
    stage = 'apply_not_actionable';
    await button.click({ trial: true, timeout });
    if (await previous.isVisible() || await applied.isVisible() || await success.isVisible()) return already;
    if (!matchesJob(page.url(), job, gulf)) return skip('wrong_job');
    reserve();
    clicked = true;
    stage = 'apply_click_failed';
    await button.click({ timeout });

    for (let step = 0; step < 2; step++) {
      stage = step ? 'submit_unconfirmed' : 'apply_unconfirmed';
      let signal = previous.or(applied).or(success).or(failure);
      if (!step) signal = signal.or(form);
      await signal.first().waitFor({ timeout });
      if (popup || !matchesJob(page.url(), job, gulf)) return pending('unexpected_navigation');
      if (await previous.isVisible()) return already;
      if (await failure.isVisible()) return skip('application_rejected');
      if (await success.isVisible()) return { status: 'applied' };
      if (!await form.isVisible() && await applied.isVisible()) return { status: 'applied' };
      if (step || !await form.isVisible()) return pending(stage);
      stage = 'questionnaire_failed';
      const submit = await prepareForm(form, candidate, decision.country);
      if (!submit) return { status: 'review', reason: 'questionnaire_review' };
      if (popup || !matchesJob(page.url(), job, gulf)) return pending('unexpected_navigation');
      stage = 'submit_click_failed';
      await submit.click({ timeout });
    }
  } catch (error) {
    if (error instanceof StorageError || error instanceof RunError) throw error;
    if (stage === 'questionnaire_failed') return { status: 'review', reason: stage };
    return clicked ? pending(stage) : skip(stage);
  } finally {
    page.off('popup', onPopup);
    if (popup) await popup.close().catch(() => {});
  }
}

async function recordApplication(page, job, store, date, time, options) {
  const row = { id: job.jobId, date, time, title: job.title, company: job.company,
    location: job.location, url: job.href, status: 'pending_verification', reason: 'interrupted' };
  let reserved = false;
  const { matcher } = options;
  if (!matcher) throw new Error('Job matcher is required before applying');
  if (options.dry) {
    if (!await navigate(page, job, options.gulf)) return { id: row.id, status: 'skipped', reason: 'navigation_failed' };
    const details = await readDetails(page, options.gulf, options.detailTimeout);
    assertSession(page);
    return { id: row.id, ...matcher.assess(job, details) };
  }
  const result = await applyToJob(page, job, { ...options,
    async evaluateJob() {
      const detail = await readDetails(page, options.gulf, options.detailTimeout);
      const decision = matcher.assess(job, detail);
      row.match = decision.match;
      if (detail.location) row.location = detail.location;
      const cardCountry = countryOf(job.location);
      const country = countryOf(detail.location || job.location);
      const valid = (!cardCountry || cardCountry === country) && (options.gulf ? country !== 'IN' : country === 'IN');
      return { ...decision, country: valid ? country : undefined };
    },
    reserve() {
      assertSession(page);
      options.beforeClick?.();
      store.data.push(row);
      store.save(store.data);
      reserved = true;
    },
  });
  if (!reserved) store.data.push(row);
  delete row.reason;
  Object.assign(row, result);
  if (['pending_verification', 'applied', 'already_applied'].includes(row.status)) matcher.remember(row.match);
  if (result.status === 'applied') row.recruiterStatus = options.gulf ? 'Application Submitted' : 'Application Sent';
  store.save(store.data);
  assertSession(page);
  return row;
}

module.exports = { recordApplication, matchesJob };
