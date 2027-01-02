/**
 * Naukri Profile Refresh via Playwright with Cookies Injection
 * Uses your authenticated session cookies (nauk_at, nauk_rt, nauk_sid)
 * directly in Playwright browser context without needing full Chrome profile or password!
 */

const { chromium } = require('playwright');
const path = require('path');
const { lock, assertSession, reporter } = require('./run-control');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const PROFILE_URL = process.env.NAUKRI_PROFILE_URL || 'https://www.naukri.com/mnjuser/profile';
const LOG_FILE = path.join(__dirname, 'naukri-refresh.log');
const ERROR_SHOT = path.join(__dirname, 'naukri-refresh-error.png');

const { log } = reporter('india-refresh', LOG_FILE, false);

const NAUK_RT = (process.env.NAUK_RT || '').trim();
const NAUK_SID = (process.env.NAUK_SID || '').trim();



if (!NAUK_SID || !NAUK_RT) {
  console.error('ERROR: Both NAUK_RT and NAUK_SID are required.');
  process.exit(1);
}

if (process.argv.length > 2 || ['true', '1'].includes(process.env.DRY_RUN)) {
  throw new Error('Refresh does not support previews. No profile update attempted.');
}
const release = lock('india');
(async () => {
  const isCI = Boolean(process.env.CI);
  const launchOptions = {
    headless: false,
    ...(process.platform === 'win32' ? { channel: 'chrome' } : {}),
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
    ],
  };

  const browser = await chromium.launch(launchOptions);

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 850 },
  });

  // Clean values to prevent CDP Protocol error (Storage.setCookies)
  const cleanVal = (v) => (v ? String(v).replace(/[\r\n"']/g, '').trim() : '');
  
  // NAUK_RT and NAUK_SID are long-lived session cookies (valid for weeks/months).
  // Injecting an expired NAUK_AT access token causes Naukri to reject the session.
  // When NAUK_RT and NAUK_SID are injected without a stale NAUK_AT, Naukri auto-issues a fresh nauk_at access token automatically!
  const cookiesToSet = [
    { name: 'nauk_rt', value: cleanVal(NAUK_RT), url: 'https://www.naukri.com' },
    { name: 'nauk_sid', value: cleanVal(NAUK_SID), url: 'https://www.naukri.com' },
    { name: 'nauk_otl', value: cleanVal(NAUK_SID), url: 'https://www.naukri.com' },
    { name: 'is_login', value: '1', url: 'https://www.naukri.com' },
    { name: 'persona', value: 'default', url: 'https://www.naukri.com' },
  ].filter(c => Boolean(c.value));

  await context.addCookies(cookiesToSet);

  const page = await context.newPage();

  // Mask webdriver property
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  try {
    log('Navigating to Naukri Profile page with authenticated cookies...');
    assertSession(page, await page.goto(PROFILE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }));

    if (page.url().includes('nlogin/login') || page.url().includes('/login')) {
      throw new Error('Injected cookies are invalid or expired — Naukri redirected to the login page. Please re-copy fresh cookie values from your browser into GitHub Secrets.');
    }

    const { refreshHeadline } = require('./headline');
    const current = await refreshHeadline(page, false);
    log(`OK: headline ${current.endsWith('.') ? 'dot removed' : 'dot added'} (verified)`);
  } catch (err) {
    if (!process.env.CI) await page.screenshot({ path: ERROR_SHOT }).catch(() => {});
    log('Refresh failed. Check session, profile selectors and headline limits. ' + err.name);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().finally(release);
