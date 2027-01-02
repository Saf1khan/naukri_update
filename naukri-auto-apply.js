const { chromium } = require('playwright');
const path = require('path');
const { runApplications } = require('./run-applications');
const { RunError, assertSession, validSnapshot, dateIST } = require('./run-control');
require('dotenv').config({ path: path.join(__dirname, '.env') });

// ── Config ────────────────────────────────────────────────────────────────────
const NAUK_RT  = (process.env.NAUK_RT  || '').trim();
const NAUK_SID = (process.env.NAUK_SID || '').trim();

if (!NAUK_RT || !NAUK_SID) {
  console.error('ERROR: NAUK_RT and NAUK_SID are required. Set them in .env or GitHub Secrets.');
  process.exit(1);
}

// ── Job Search Config ─────────────────────────────────────────────────────────
// Priority order matters: preferred roles & locations are tried FIRST each run.
// Naukri searches are de-duplicated by job ID so no double-applying ever.

// Tier 1 = preferred roles | Tier 2 = broader tech roles (also applied if quota not met)
const KEYWORDS = (process.env.JOB_KEYWORDS || [
  // ── Tier 1: Preferred roles (primary target) ──────────────────────────────
  'React Developer',
  'Full Stack Developer',
  'MERN Stack Developer',
  'Frontend Developer',
  'Software Engineer',
  'AI Engineer',
  // ── Tier 2: Broader tech roles (good pay, good match) ────────────────────
  'Next.js Developer',
  'Node.js Developer',
  'JavaScript Developer',
  'TypeScript Developer',
  'Python Developer',
  'Backend Developer',
  'Web Developer',
  'Software Developer',
  'ML Engineer',
].join(','))
  .split(',').map(k => k.trim()).filter(Boolean);

// Location search order:
//   1. Bangalore (most preferred)
//   2. Hyderabad (second preferred)
//   3. Pan India (catches ALL other cities — Mumbai, Pune, Chennai, Delhi, etc.)
//   4. Remote (any-location remote roles)
// Note: "Pan India" and "Remote" use special URL formats (no "-in-city" suffix)
const LOCATIONS = (process.env.JOB_LOCATIONS || 'Bangalore,Hyderabad,Pan India,Remote')
  .split(',').map(l => l.trim()).filter(Boolean);

const EXP_MIN = parseInt(process.env.JOB_EXPERIENCE_MIN || '1', 10);
const EXP_MAX = parseInt(process.env.JOB_EXPERIENCE_MAX || '3', 10);
// EXP_FILTER_MAX: card-level senior-role gate.
// Blocks jobs where the MINIMUM years required > 3 (e.g. skips 4+ years minimum).
const EXP_FILTER_MAX = parseInt(process.env.EXP_FILTER_MAX || '3', 10);
const { candidateFrom } = require('./candidate');
const candidate = candidateFrom(process.env);

const APPLIED_FILE  = path.join(__dirname, 'applied-jobs.json');
const ACTIVITY_FILE = path.join(__dirname, 'recruiter-activity-india.json');
const LOG_FILE      = path.join(__dirname, 'naukri-apply.log');
const cleanVal = (v) => (v ? String(v).replace(/[\r\n"']/g, '').trim() : '');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function buildSearchUrl(keyword, location, pageNo = 1) {
  // Normalize dots (e.g. "Next.js" → "nextjs", "Node.js" → "nodejs") so Naukri's URL slug parser doesn't break
  const kwSlug = keyword.trim().toLowerCase()
    .replace(/\.js\b/g, 'js')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const kwParam = encodeURIComponent(keyword.trim());
  const pageSuffix = pageNo > 1 ? `-${pageNo}` : '';

  // Special locations: "Pan India" or "Remote" don't use "-in-city" suffix
  const isPanIndia = /^(pan.?india|all|india)$/i.test(location.trim());
  const isRemote   = /^remote$/i.test(location.trim());

  let baseUrl;
  if (isPanIndia) {
    // https://www.naukri.com/react-developer-jobs?k=React%20Developer&sort=f → all India
    baseUrl = `https://www.naukri.com/${kwSlug}-jobs${pageSuffix}`;
  } else if (isRemote) {
    // https://www.naukri.com/react-developer-jobs?k=React%20Developer&sort=f&wfhType=5 → remote jobs
    baseUrl = `https://www.naukri.com/${kwSlug}-jobs${pageSuffix}`;
    return `${baseUrl}?k=${kwParam}&sort=f&expFrom=${EXP_MIN}&expTo=${EXP_MAX}&wfhType=5`;
  } else {
    const loc = location.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    baseUrl = `https://www.naukri.com/${kwSlug}-jobs-in-${loc}${pageSuffix}`;
  }

  return `${baseUrl}?k=${kwParam}&sort=f&expFrom=${EXP_MIN}&expTo=${EXP_MAX}`;
}



// ── Inject Naukri session cookies ─────────────────────────────────────────────
async function injectCookies(context) {
  await context.addCookies([
    { name: 'nauk_rt',  value: cleanVal(NAUK_RT),  url: 'https://www.naukri.com' },
    { name: 'nauk_sid', value: cleanVal(NAUK_SID), url: 'https://www.naukri.com' },
    { name: 'nauk_otl', value: cleanVal(NAUK_SID), url: 'https://www.naukri.com' },
    { name: 'is_login', value: '1',                url: 'https://www.naukri.com' },
    { name: 'persona',  value: 'default',          url: 'https://www.naukri.com' },
  ]);
}

async function collectJobLinks(page) {
  await page.waitForSelector(
    '.cust-job-tuple, [class*="sjw__tuple"], article.jobTuple, .jobTuple, [class*="jobTuple"], .no-result, .no-results',
    { timeout: 6000 }
  );

  return page.evaluate(() => {
    const cards = document.querySelectorAll('.cust-job-tuple, [class*="sjw__tuple"], article.jobTuple, .jobTuple, [class*="jobTuple"]');
    const totalCards = cards.length;
    const jobs = [...cards].map(card => {
      const link    = card.querySelector('a[href*="/job-listings-"]');
      const title   = card.querySelector('.title, .jobTitle, h2 a')?.textContent?.trim() || '';
      const company = card.querySelector('.comp-name, .companyInfo a, .company, .client-company-name')?.textContent?.trim() || '';
      const href    = link?.href || '';

      // Extract job ID from URL (last 12-digit number segment)
      const idMatch = href.match(/-(\d{10,})\/?(?:[?#]|$)/);
      const jobId = idMatch?.[1] || '';

      // Extract experience required from the card across all Naukri card variants
      const expEl   = card.querySelector('.expwdth, .ni-job-tuple-icon-srp-experience, [class*="exp" i]');
      const expText = expEl?.textContent?.trim() || '';
      const posted = card.querySelector('.job-post-day, .job-posted-date, [class*="job-post-day"]')?.textContent?.trim() || '';
      const location = card.querySelector('.locWdth, .loc-wrap, .location, [class*="locWdth"]')?.textContent?.trim() || '';
      return { href, title, company, jobId, expText, location, posted };
    }).filter(j => j.href && j.jobId);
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
    ],
  });
}

async function signIn(browser) {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 850 },
  });

  await injectCookies(context);

  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  // Verify session is valid
  const response = await page.goto('https://www.naukri.com/mnjuser/profile', { waitUntil: 'domcontentloaded', timeout: 60000 });
  assertSession(page, response);
  await page.locator('#lazyResumeHead, .resumeHeadline, [data-ga-track*="resumeHeadline"], #resumeHeadlineTxt').first()
    .waitFor({ state: 'attached', timeout: 20000 })
    .catch(() => { throw new RunError('Profile unavailable. Verify session and profile selectors.'); });
  return page;
}

async function sync(page, historyStore, activityStore, log) {
  const rawRecords = historyStore.data;
  let dashData = null;
  let historyData = null;

  const onResponse = async (res) => {
    const u = res.url();
    if (u.includes('resman-aggregator-services') && u.includes('/dashboard') && res.status() === 200) {
      try { dashData = await res.json(); } catch {}
    }
    if (u.includes('whtma-services') && u.includes('/applyapi/v5/history') && res.status() === 200) {
      try { historyData = await res.json(); } catch {}
    }
  };

  page.on('response', onResponse);
  assertSession(page, await page.goto('https://www.naukri.com/myapply/historypage', { waitUntil: 'domcontentloaded', timeout: 45000 }));
  await sleep(5000);
  page.off('response', onResponse);

  const db = dashData?.dashBoard || {};
  const metric = value => /^\d+$/.test(String(value)) ? Number(value) : null;
  const applyDetails = historyData?.applyDetails;
  if (!Array.isArray(applyDetails)) throw new RunError('Missing application history. Previous snapshot retained.');

  const recentStatuses = applyDetails.map(item => {
    const statuses = Array.isArray(item.status) ? item.status : [];
    const latestStatus = statuses[statuses.length - 1]?.statusValue || 'Application Sent';
    return {
      jobId: String(item.jobId || ''),
      title: item.jobTitle || '',
      company: item.company || '',
      location: item.location || '',
      recruiterStatus: latestStatus,
      modifiedDate: statuses[statuses.length - 1]?.modifiedDate || item.jobActivityDate || '',
    };
  });

  // Update matching records in rawRecords with live recruiterStatus & location
  for (const st of recentStatuses) {
    const match = rawRecords.find(r => typeof r === 'object' && r.status === 'applied' && String(r.id) === st.jobId);
    if (match) {
      match.recruiterStatus = st.recruiterStatus;
      if (!match.location && st.location) match.location = st.location;
    }
  }

  const summary = {
    platform: 'naukri_india',
    lastSyncedAt: `${dateIST()} ${new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })} IST`,
    metrics: {
      searchAppearances: metric(db.totalSearchAppearancesCount),
      profileViews: metric(db.profileViewCount),
      recruiterActionsOnApplies: metric(historyData?.recruiterActivityOnApplication),
      totalApplies90Days: metric(historyData?.matchingRowsCount),
    },
    recentApplicationStatuses: recentStatuses,
  };

  assertSession(page);
  if (!validSnapshot(summary, activityStore.data)) throw new RunError('Incomplete recruiter sync. Previous snapshot retained.');
  activityStore.save(summary);
  historyStore.save(rawRecords);
  log(`📊 Synced ${recentStatuses.length} India application statuses | Search Appearances: ${summary.metrics.searchAppearances}, Profile Views: ${summary.metrics.profileViews}, Recruiter Actions: ${summary.metrics.recruiterActionsOnApplies}`);
}

runApplications({
  gulf: false, historyFile: APPLIED_FILE, activityFile: ACTIVITY_FILE, logFile: LOG_FILE,
  keywords: KEYWORDS, locations: LOCATIONS, candidate, maxRequired: EXP_FILTER_MAX,
  buildSearchUrl, collectJobLinks, openBrowser, signIn, sync,
}).catch(error => {
  console.error(error instanceof RunError ? error.message : 'Run startup or cleanup failed');
  process.exitCode = 1;
});
