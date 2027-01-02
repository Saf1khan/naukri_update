const { chromium } = require('playwright');
const path = require('path');
const { runApplications } = require('./run-applications');
const { RunError, assertSession, validSnapshot, dateIST } = require('./run-control');
require('dotenv').config({ path: path.join(__dirname, '.env') });

// ── Credentials ───────────────────────────────────────────────────────────────
const EMAIL    = (process.env.NAUKRIGULF_EMAIL || '').trim();
const PASSWORD = (process.env.NAUKRIGULF_PASSWORD || '').trim();

if (!EMAIL || !PASSWORD) {
  console.error('ERROR: NAUKRIGULF_EMAIL and NAUKRIGULF_PASSWORD are required in .env or GitHub Secrets.');
  process.exit(1);
}

// ── Job Search Config ─────────────────────────────────────────────────────────
const KEYWORDS = (process.env.GULF_JOB_KEYWORDS || [
  // Tier 1: AI, GenAI, ML & Core Software Engineering roles
  'AI Engineer',
  'Artificial Intelligence',
  'Generative AI',
  'Machine Learning Engineer',
  'Full Stack Developer',
  'Software Engineer',
  'React Developer',
  'Python Developer',
  'Frontend Developer',
  'Backend Developer',
  // Tier 2: Broader Tech, Data, Cloud & Development roles
  'Node.js Developer',
  'Next.js Developer',
  'MERN Stack Developer',
  'JavaScript Developer',
  'TypeScript Developer',
  'Data Scientist',
  'Data Engineer',
  'DevOps Engineer',
  'Cloud Engineer',
  'Mobile App Developer',
  'Flutter Developer',
  'Web Developer',
  'Software Developer',
  'IT Engineer',
].join(','))
  .split(',').map(k => k.trim()).filter(Boolean);

// Gulf Locations priority order:
// UAE (all emirates including Dubai/Abu Dhabi/Sharjah), Saudi Arabia, Qatar, Oman, Kuwait, Bahrain
const LOCATIONS = (process.env.GULF_JOB_LOCATIONS || 'UAE,Dubai,Abu Dhabi,Saudi Arabia,Qatar,Oman,Kuwait,Bahrain')
  .split(',').map(l => l.trim()).filter(Boolean);

const EXP_FILTER_MAX = parseInt(process.env.EXP_FILTER_MAX      || '3',  10); // strictly block roles requiring > 3 years min experience
const { candidateFrom } = require('./candidate');
const candidate = candidateFrom(process.env);

const APPLIED_FILE   = path.join(__dirname, 'applied-jobs-gulf.json');
const ACTIVITY_FILE  = path.join(__dirname, 'recruiter-activity-gulf.json');
const LOG_FILE       = path.join(__dirname, 'naukrigulf-apply.log');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function buildSearchUrl(keyword, location, pageNo = 1) {
  const kwSlug = keyword.trim().toLowerCase()
    .replace(/\.js\b/g, 'js')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const locSlug = location.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const pageSuffix = pageNo > 1 ? `-${pageNo}` : '';

  return `https://www.naukrigulf.com/${kwSlug}-jobs-in-${locSlug}${pageSuffix}?sort=date&exp=2`;
}



// ── Collect Easy Apply job links from NaukriGulf search page ──────────────────
async function collectJobLinks(page) {
  await page.waitForSelector('div.ng-box.srp-tuple, .no-result, .no-results', { timeout: 5000 });

  return page.evaluate(() => {
    const cards = document.querySelectorAll('div.ng-box.srp-tuple');
    const totalCards = cards.length;
    const jobs = [...cards].map(card => {
      const link    = card.querySelector('a.info-position');
      const title   = card.querySelector('.designation-title')?.textContent?.trim() || link?.textContent?.trim() || '';
      const company = card.querySelector('.info-org')?.textContent?.trim() || '';
      const locText = card.querySelector('li.info-loc')?.textContent?.trim() || '';
      const expText = card.querySelector('li.info-exp')?.textContent?.trim() || '';
      const posted = card.querySelector('.posted-date, .post-date, .time, .info-posted, .posted-on')?.textContent?.trim() || '';
      const href    = link?.href || '';

      // Extract NaukriGulf Job ID from "-jid-251126500153"
      const idMatch = href.match(/-jid-(\d+)/i) || href.match(/-(\d{8,})(?:[?]|$)/);
      const jobId   = idMatch?.[1] || '';


      // Pre-filter on search card:
      // Cards with class "web-job" or missing ".easy" are external company site redirects!
      const isWebJob = Boolean(link?.className?.includes('web-job') || card.querySelector('.webjob'));
      const isEasy   = Boolean(card.querySelector('.easy')) && !isWebJob;

      return { href, title, company, location: locText, jobId, expText, posted, isEasy };
    }).filter(j => j.href && j.jobId && j.isEasy);
    return { totalCards, jobs };
  });
}

function openBrowser() {
  return chromium.launch({
    headless: false,
    ...(process.platform === 'win32' ? { channel: 'chrome' } : {}),
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      ...(process.platform === 'win32' ? ['--window-position=-32000,-32000'] : []),
    ],
  });
}

async function signIn(browser) {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 850 },
  });

  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  // Login to NaukriGulf
  await page.goto('https://www.naukrigulf.com/jobseeker/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const emailInput = page.locator('#loginPageLoginEmail, input[name="username"]').first();
  await emailInput.waitFor({ state: 'visible', timeout: 25000 });
  await emailInput.fill(EMAIL);
  await page.locator('#loginPassword, input[name="loginPassword"]').first().fill(PASSWORD);
  await page.locator('#loginPageLoginSubmit, button.login-btn').first().click();
  await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 25000 })
    .catch(() => { throw new RunError('Gulf sign-in failed. Check credentials or account verification.'); });
  const response = await page.goto('https://www.naukrigulf.com/mnj/userProfile/myCV', { waitUntil: 'domcontentloaded', timeout: 45000 });
  assertSession(page, response);
  await page.locator('#cvHeadline').first()
    .waitFor({ state: 'attached', timeout: 20000 })
    .catch(() => { throw new RunError('Profile unavailable. Verify session and profile selectors.'); });
  return page;
}

async function sync(page, historyStore, activityStore, log) {
  const rawRecords = historyStore.data;
  // 1. Scrape Application Status Updates (whtma)
  assertSession(page, await page.goto('https://www.naukrigulf.com/mnj/userProfile/whtma', { waitUntil: 'domcontentloaded', timeout: 45000 }));
  await sleep(3500);

  const statusCards = await page.evaluate(() => {
    const cards = document.querySelectorAll('article.ng-card.applied-job');
    return [...cards].map(c => ({
      title: c.querySelector('h2.headline')?.textContent?.trim() || '',
      company: c.querySelector('p.company')?.textContent?.trim() || '',
      location: (c.querySelector('p.location')?.textContent || '').replace(/^R/, '').trim(),
      recruiterStatus: c.querySelector('span.application, p.status')?.textContent?.trim() || 'Application Submitted',
    }));
  });

  // Update matching records in rawRecords with live recruiterStatus
  for (const sc of statusCards) {
    const match = [...rawRecords].reverse().find(r =>
      typeof r === 'object' &&
      r.status === 'applied' &&
      r.title &&
      sc.title &&
      r.title.toLowerCase() === sc.title.toLowerCase() &&
      (!sc.company || !r.company || r.company.toLowerCase() === sc.company.toLowerCase())
    );
    if (match) {
      match.recruiterStatus = sc.recruiterStatus;
      if (!match.location && sc.location) match.location = sc.location;
    }
  }

  // 2. Scrape Employer Actions & Profile Views (whtmcv)
  assertSession(page, await page.goto('https://www.naukrigulf.com/mnj/userProfile/whtmcv', { waitUntil: 'domcontentloaded', timeout: 45000 }));
  await sleep(3500);

  const cvActivity = await page.evaluate(() => {
    const text = document.body.innerText || '';
    const searchAppMatch = text.match(/(\d+)\s*Search Appearances/i);
    const viewsMatch     = text.match(/(\d+)\s*Profile Views/i);
    const downloadsMatch = text.match(/(\d+)\s*Profile Downloads/i);
    const contactedMatch = text.match(/(\d+)\s*Contacted by Email/i);

    return {
      searchAppearances: searchAppMatch ? parseInt(searchAppMatch[1], 10) : null,
      profileViews: viewsMatch ? parseInt(viewsMatch[1], 10) : null,
      profileDownloads: downloadsMatch ? parseInt(downloadsMatch[1], 10) : null,
      contactedByEmail: contactedMatch ? parseInt(contactedMatch[1], 10) : null,
    };
  });

  const summary = {
    platform: 'naukrigulf',
    lastSyncedAt: `${dateIST()} ${new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })} IST`,
    metrics: cvActivity,
    recentApplicationStatuses: statusCards,
  };

  assertSession(page);
  if (!validSnapshot(summary, activityStore.data)) throw new RunError('Incomplete recruiter sync. Previous snapshot retained.');
  activityStore.save(summary);
  historyStore.save(rawRecords);
  log(`📊 Synced ${statusCards.length} application statuses | Views: ${cvActivity.profileViews}, Downloads: ${cvActivity.profileDownloads}, Search Appearances: ${cvActivity.searchAppearances}`);
}

runApplications({
  gulf: true, historyFile: APPLIED_FILE, activityFile: ACTIVITY_FILE, logFile: LOG_FILE,
  keywords: KEYWORDS, locations: LOCATIONS, candidate, maxRequired: EXP_FILTER_MAX,
  buildSearchUrl, collectJobLinks, openBrowser, signIn, sync,
}).catch(error => {
  console.error(error instanceof RunError ? error.message : 'Run startup or cleanup failed');
  process.exitCode = 1;
});
