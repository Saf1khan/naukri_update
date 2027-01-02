const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createMatcher, ageHours, experience } = require('../job-matcher');
const { recordApplication } = require('../application');

const profile = { years: '2', skills: 'React, Node.js, Python, Docker, PostgreSQL',
  maxRequired: 3, locations: ['Bangalore', 'Remote', 'UAE'] };
const matcher = createMatcher(profile);
const job = { jobId: '123456789012', href: 'https://www.naukri.com/job-listings-developer-123456789012',
  title: 'React Developer', company: 'Example', location: 'Bengaluru', expText: '1–3 yrs', posted: '3 hours ago' };
const detail = { description: 'Build web applications with React.js, NodeJS and Postgres.' };
const check = (fields, extra) => matcher.assess({ ...job, ...fields }, { ...detail, ...extra });

test('rejects placeholders and missing profile settings', () => {
  for (const bad of [{ years: 'X years' }, { years: '' }, { skills: '' }, { maxRequired: NaN }]) {
    assert.throws(() => createMatcher({ ...profile, ...bad }));
  }
});
test('experience formats and both inclusive limits', () => {
  for (const expText of ['1-6 years', '0 to 2 Yrs', '2+ years', '24 months', '1.5 – 2.5 years']) {
    assert.equal(check({ expText }).status, 'eligible', expText);
  }
  for (const expText of ['4+ years', 'up to 1 yr', '0-18 months', '2.5 to 4 yrs']) {
    assert.equal(check({ expText }).reason, 'experience_mismatch', expText);
  }
  assert.deepEqual(experience('unknown'), []);
  assert.equal(check({ expText: '' }).reason, 'experience_unknown');
  assert.equal(check({ expText: '' }, { detail: '1-3 years' }).status, 'eligible');
});
test('job URL and description can veto the card', () => {
  assert.equal(check({ href: 'https://www.naukrigulf.com/dev-4-to-8-years-n-jid-123456789012' }).status, 'review');
  assert.equal(check({}, { description: 'Minimum 3 years working with React.' }).reason, 'experience_mismatch');
  assert.equal(check({}, { description: 'React. Company founded 10 years ago.' }).status, 'eligible');
  assert.equal(check({}, { title: 'Senior React Developer' }).reason, 'unrelated_title');
});
test('title, location and required skills cannot be bypassed with a high score', () => {
  for (const title of ['Electrical Engineer', 'Salesforce Developer', 'Lead Developer', 'HR Manager', 'IT Support Engineer']) {
    assert.notEqual(check({ title }).status, 'eligible', title);
  }
  assert.equal(check({ location: 'London' }).reason, 'location_unverified');
  assert.equal(check({ location: 'Abu Dhabi' }).status, 'eligible');
  assert.equal(check({}, { description: '' }).reason, 'description_missing');
  assert.equal(check({}, { description: 'React, Node.js, Python, Docker, PostgreSQL. Java required.' }).reason, 'required_skill_gap');
});
test('skill aliases, matching bands and age priority', () => {
  assert.equal(check({}).match.score, 100);
  assert.equal(check({}, { description: 'React, Python and Java' }).match.score, 85);
  assert.equal(check({}, { description: 'React and Java' }).status, 'review');
  assert.equal(check({}, { description: 'Java Kotlin Flutter Swift' }).status, 'skipped');
  assert.equal(ageHours('Posted 2 days ago'), 48);
  assert.equal(ageHours('unknown'), null);
  const rows = matcher.rank([{ ...job, posted: '2 days ago' }, { ...job, posted: '' }, job, { ...job, title: 'Manager' }]);
  assert.deepEqual(rows.map(j => j.posted), ['3 hours ago', '2 days ago', '']);
});
test('duplicates require equivalent company, title, location and description', () => {
  const first = check({});
  const saved = createMatcher({ ...profile, records: [{ status: 'applied', match: first.match }] });
  assert.equal(saved.assess({ ...job, jobId: '123456789013', company: ' EXAMPLE ' }, detail).reason, 'duplicate_listing');
  assert.equal(saved.assess({ ...job, location: 'Dubai' }, detail).status, 'eligible');
});
test('both platforms gate the real application flow before any click', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const gulf of [true, false]) {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const listing = gulf ? { ...job, location: 'Dubai', href: 'https://www.naukrigulf.com/dev-jid-' + job.jobId } : job;
    let body;
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body }));
    const active = createMatcher(profile);
    const store = { data: [], save() {} };
    for (const [description, expected] of [
      ['Minimum 3 years of experience in React', 'skipped'],
      ['React and Java', 'review'],
      ['React and Python', 'applied'],
      ['React and Python', 'skipped'],
    ]) {
      body = '<div class="job-description">' + description + '</div><button ' +
        (gulf ? 'class="jd-button"' : 'id="apply-button"') +
        ' onclick="window.clicked=true; this.textContent=\'Applied\'">' + (gulf ? 'Easy Apply' : 'Apply') + '</button>';
      const row = await recordApplication(page, listing, store, '2027-01-02', '1 pm', { gulf, matcher: active, timeout: 2000 });
      assert.equal(row.status, expected, row.reason);
      assert.equal(await page.evaluate(() => Boolean(window.clicked)), expected === 'applied');
    }
  }
});
