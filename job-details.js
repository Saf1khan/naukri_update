// Read only the current posting, never recommendation cards or the whole page.
async function readDetails(page, gulf, timeout = 4000) {
  const description = page.locator(gulf
    ? '.job-description, .jd-description, .jd-desc, .job-desc, .job-description-content, [itemprop="description"]'
    : '.styles_JDC__dang-inner-html__h0K4t, [class*="JDC__dang-inner-html"], .job-desc, .job-description, [itemprop="description"]')
    .filter({ visible: true }).first();
  await description.waitFor({ timeout }).catch(() => {});
  return page.evaluate(gulf => {
    function text(selector) {
      return [...document.querySelectorAll(selector)].find(el => el.getClientRects().length)?.innerText?.trim() || '';
    }
    let posting;
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.textContent);
        const rows = Array.isArray(data) ? data : data['@graph'] || [data];
        const jobs = rows.filter(row => row?.['@type'] === 'JobPosting');
        if (jobs.length === 1 && (!jobs[0].url || new URL(jobs[0].url, location.href).pathname === location.pathname)) {
          posting = jobs[0];
          break;
        }
      } catch { /* Ignore unrelated or malformed structured data. */ }
    }
    const template = document.createElement('template');
    template.innerHTML = posting?.description || '';
    return {
      structured: template.content.textContent.trim(),
      title: text('h1') || posting?.title || '',
      detail: text(gulf ? '.jd-experience, .info-exp, [itemprop="experienceRequirements"]'
        : '[class*="jd-header-exp"], [class*="exp-wrap"], .exp, [itemprop="experienceRequirements"]'),
      location: text(gulf ? '.jd-location, .info-loc' : '[class*="jd-header-comp-loc"], [class*="loc-wrap"], .job-location'),
      posted: text('.posted-date, .post-date, [class*="job-post-day"]'),
    };
  }, gulf).then(async ({ structured, ...fields }) => ({
    ...fields,
    description: await description.isVisible() ? (await description.innerText()).trim() || structured : structured,
  }));
}

module.exports = { readDetails };
