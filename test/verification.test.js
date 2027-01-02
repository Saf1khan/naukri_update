const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { recordApplication, matchesJob } = require('../application');
const { refreshHeadline, nextHeadline, apiHeadline } = require('../headline');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function fixture(t, html) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({
    contentType: 'text/html', body: typeof html === 'function' ? html() : html,
  }));
  return page;
}

const jobId = '123456789012';
function job(gulf) {
  const href = gulf ? 'https://www.naukrigulf.com/dev-jid-' : 'https://www.naukri.com/job-listings-dev-';
  return { jobId, href: href + jobId };
}

async function run(page, gulf = false) {
  const snapshots = [];
  const store = { data: [], save(data) { snapshots.push(data[0].status); } };
  const row = await recordApplication(page, job(gulf), store, '2027-01-01', '1 pm',
    { gulf, candidate: { noticeDays: '15', preferences: {} }, timeout: 1500, detailTimeout: 10,
      matcher: { assess: () => ({ status: 'eligible' }), remember() {} } });
  assert.equal(store.data.length, 1);
  assert.equal(snapshots.at(-1), row.status);
  if (row.status === 'applied') assert.equal(snapshots[0], 'pending_verification');
  return row;
}

for (const gulf of [false, true]) {
  const site = gulf ? 'Gulf' : 'India';
  const button = gulf ? '<button class="jd-button">Easy Apply</button>' : '<button id="apply-button">Apply</button>';
  test(site + ' waits for positive confirmation', async t => {
    const page = await fixture(t, button + '<script>document.querySelector("button").onclick = () => setTimeout(() => document.body.innerHTML = "<p>Application Submitted</p>", 150)</script>');
    assert.equal((await run(page, gulf)).status, 'applied');
  });
  test(site + ' does not count a previous submission', async t => {
    const page = await fixture(t, '<p>Already Applied</p>' + button);
    assert.equal((await run(page, gulf)).status, 'already_applied');
  });
  test(site + ' unconfirmed click is pending', async t => {
    const page = await fixture(t, button);
    assert.equal((await run(page, gulf)).status, 'pending_verification');
  });
  test(site + ' confirms questionnaire submission', async t => {
    const page = await fixture(t, button + '<div role="dialog" hidden><input name="noticePeriod"><button onclick="if(document.querySelector(\'input\').value) document.body.innerHTML=\'Applied successfully\'">Submit</button></div><script>document.querySelector("button").onclick=()=>document.querySelector("div").hidden=false</script>');
    assert.equal((await run(page, gulf)).status, 'applied');
  });
  test(site + ' reloads and compares server headline', async t => {
    let loads = 0;
    const editor = gulf ? '<div id="cvHeadlineForm"><textarea name="cvHeadline">' : '<div><textarea id="resumeHeadlineTxt">';
    const page = await fixture(t, () => editor + (++loads === 1 ? 'Dev' : 'Dev.') + '</textarea><button type="submit" onclick="this.parentElement.hidden=true">Save</button></div>');
    await page.goto('https://fixture.invalid/profile');
    assert.equal(await refreshHeadline(page, gulf, 1500), 'Dev');
    assert.equal(loads, 2);
  });
}

test('no acknowledgement after click never causes a second click', async t => {
  const page = await fixture(t, '<button id="apply-button" onclick="this.dataset.count=Number(this.dataset.count || 0)+1">Apply</button>');
  const row = await run(page);
  assert.equal(await page.locator('button').getAttribute('data-count'), '1');
  assert.equal(row.status, 'pending_verification');
});

test('disabled Apply never submits', async t => {
  const page = await fixture(t, '<button id="apply-button" disabled>Apply</button>');
  assert.equal((await run(page)).reason, 'apply_not_actionable');
});

test('redirect alone cannot prove a Gulf submission', async t => {
  const page = await fixture(t, '<button class="jd-button" onclick="history.pushState({}, 0, \'/jobseeker/simJobs\'); this.textContent=\'Applied\'">Easy Apply</button>');
  assert.equal((await run(page, true)).status, 'pending_verification');
});

test('unsupported questions are left unanswered', async t => {
  const page = await fixture(t, '<button id="apply-button" onclick="document.querySelector(\'div\').hidden=false">Apply</button><div role="dialog" hidden><input type="radio" value="yes"><button>Submit</button></div>');
  const row = await run(page);
  assert.equal(row.status, 'review');
  assert.equal(row.reason, 'questionnaire_review');
  assert.equal(await page.locator('input').isChecked(), false);
});

test('rejects stale profile after reload', async t => {
  const page = await fixture(t, '<textarea id="resumeHeadlineTxt">Dev</textarea><button onclick="document.querySelector(\'textarea\').hidden=true">Save</button>');
  await page.goto('https://fixture.invalid/profile');
  await assert.rejects(refreshHeadline(page, false, 1500), /could not be verified/);
});

test('untrusted or wrong job is never eligible', () => {
  assert.equal(matchesJob(job(false).href + '9', job(false), false), false);
  assert.equal(matchesJob(job(true).href.replace('.com', '.com.invalid'), job(true), true), false);
});

test('failed navigation retries once without clicking stale page', async t => {
  const page = await fixture(t, '');
  let calls = 0;
  page.goto = async () => { calls++; throw new Error('timeout'); };
  assert.equal((await run(page)).reason, 'navigation_failed');
  assert.equal(calls, 2);
});

test('never truncate a full headline and parse nested API responses', () => {
  assert.throws(() => nextHeadline('x'.repeat(80), 80), /truncate/);
  assert.equal(apiHeadline({ profile: [{ resumeHeadline: 'Dev.' }] }), 'Dev.');
});
