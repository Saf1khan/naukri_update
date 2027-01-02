const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { candidateFrom, countryOf, answerFor } = require('../candidate');
const { prepareForm } = require('../questionnaire');

const candidate = candidateFrom({
  YEARS_EXPERIENCE: '2', LOCATION: 'Pune, India', NOTICE_PERIOD: '15 days',
  CURRENT_CTC: '4.5', EXPECTED_CTC: '7',
  COUNTRY_ANSWERS: JSON.stringify({
    IN: { workAuthorized: true, relocate: false },
    AE: { workAuthorized: false, relocate: true, expectedMonthly: 5500, currentMonthly: 4300 },
    QA: { needsSponsorship: true, workVisa: false },
  }),
});
const ask = (question, country = 'IN', type = 'text') => answerFor(question, candidate, country, type);

test('candidate settings require explicit typed answers', () => {
  for (const value of ['null','[]','{"IN":{"relocate":"false"}}','{"AE":{"expectedMonthly":-1}}','{"GB":{}}']) {
    assert.throws(() => candidateFrom({ COUNTRY_ANSWERS: value }), /Invalid COUNTRY/);
  }
  assert.equal(answerFor('Expected monthly salary AED', candidateFrom({ EXPECTED_SALARY_AED: '999' }), 'AE'), undefined);
});

test('country detection respects uncertain and mixed destinations', () => {
  assert.equal(countryOf('Dubai - United Arab Emirates (UAE)'), 'AE');
  assert.equal(countryOf('Dubai, Doha'), undefined);
  assert.equal(countryOf('Remote'), undefined);
  assert.equal(countryOf('Pune, India'), 'IN');
  for (const [code, city] of Object.entries({ SA:'Riyadh', QA:'Doha', OM:'Muscat', KW:'Kuwait City', BH:'Manama' })) {
    assert.equal(countryOf(city), code);
  }
});

test('salary answers distinguish currency, period and current vs expected', () => {
  assert.equal(ask('Current CTC (LPA)'), '4.5');
  assert.equal(ask('Expected CTC in INR per annum'), '700000');
  assert.equal(ask('Expected monthly salary (AED)', 'AE'), '5500');
  assert.equal(ask('Current salary in AED per month', 'AE'), '4300');
  for (const q of ['Salary', 'Expected CTC', 'Expected salary AED', 'Expected monthly salary SAR', 'Current CTC LPA']) {
    assert.equal(ask(q, 'AE'), undefined, q);
  }
});

test('only answer the specific authorization, visa or relocation question asked', () => {
  assert.equal(ask('Are you authorized to work in India?'), 'Yes');
  assert.equal(ask('Are you legally authorized to work in UAE?', 'AE'), 'No');
  assert.equal(ask('Are you willing to relocate to Dubai?', 'AE'), 'Yes');
  assert.equal(ask('Are you open to relocate to Qatar?', 'AE'), undefined);
  assert.equal(ask('Do you require visa sponsorship?', 'AE'), undefined);
  assert.equal(ask('Do you require visa sponsorship?', 'QA'), 'Yes');
  assert.equal(ask('Do you have a valid work visa?', 'QA'), 'No');
  assert.equal(ask('Are you authorized to work without sponsorship?'), undefined);
  assert.equal(ask('How many years of experience do you have?'), '2');
  assert.equal(ask('How many years of Python experience do you have?'), undefined);
  assert.equal(ask('Can you start tomorrow?'), undefined);
});

test('offline forms preflight every field and recheck conditional controls', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const form = page.locator('form');
  async function prepare(markup) {
    await page.setContent('<form>' + markup + '<button>Submit</button></form>');
    return prepareForm(form, candidate, 'AE');
  }
  const radio = '<fieldset><legend>Are you authorized to work in UAE?</legend>' +
    '<label><input type="radio" name="a" value="1">Yes</label><label><input type="radio" name="a" value="0">No</label></fieldset>';
  const notice = '<label>Notice period (days)<input type="number"></label>';
  assert.ok(await prepare(radio + notice + '<label>Current city<select><option>Delhi</option><option>Pune</option></select></label>'));
  assert.equal(await page.locator(':checked[type=radio]').inputValue(), '0');
  assert.equal(await page.locator('input[type=number]').inputValue(), '15');
  assert.equal(await page.locator('select').inputValue(), 'Pune');
  assert.equal(await prepare(notice + '<label>Do you agree?<input type="checkbox"></label>'), null);
  assert.equal(await page.locator('input[type=number]').inputValue(), '');
  assert.equal(await prepare('<label>Python experience<input name="noticePeriod"></label>'), null);
  assert.equal(await prepare('<input name="noticePeriod" oninput="this.after(document.createElement(\'textarea\'))">'), null);
  assert.equal(await prepare('<input type="number" name="noticePeriod" max="10">'), null);
});
