const { recordApplication } = require('./application');
const { openStore, openActivity, StorageError } = require('./protected-json');
const { createMatcher } = require('./job-matcher');
const { RunError, dateIST, settings, quota, lock, assertSession, reporter, checkHistory } = require('./run-control');

function guardDay(day, config) {
  if (dateIST() !== day || Date.now() >= config.deadline) throw new RunError('Run window ended before click');
}

async function runApplications(options) {
  const { gulf, historyFile, activityFile, logFile, candidate, maxRequired, keywords, locations,
    openBrowser, signIn, buildSearchUrl, collectJobLinks, sync } = options;
  const platform = gulf ? 'gulf' : 'india';
  const config = settings(gulf);
  const report = reporter(platform, logFile, config.dry);
  const release = lock(platform);
  let browser, outcome = 'failed';
  try {
    if (!config.dry && process.env.GITHUB_ACTIONS !== 'true') checkHistory(historyFile);
    const day = dateIST();
    const history = openStore(historyFile);
    const activity = openActivity(activityFile);
    const { applied, pending, target } = quota(history.data, day, config);
    report.event('start', { day, applied, pending, target, lastSync: activity.data.lastSyncedAt });
    if (!target && !config.dry) {
      outcome = 'daily_limit';
      return;
    }
    if (!keywords.length) throw new RunError('No search keywords configured');
    const matcher = createMatcher({ years: candidate.years, skills: process.env.SKILLS,
      locations, maxRequired, records: history.data });
    const seen = new Set(history.data.filter(r => typeof r === 'string' || r.date === day ||
      ['applied','already_applied','pending_verification'].includes(r.status) || r.reason === 'external_site')
      .map(r => typeof r === 'string' ? r : r.id));
    let used = 0, eligible = 0, failures = 0, successfulSearches = 0;
    browser = await openBrowser();
    const page = await signIn(browser);
    assertSession(page);
    report.event('signed_in');
    const searches = gulf ? locations.flatMap(l => keywords.map(k => [k,l])) :
      keywords.flatMap(k => locations.map(l => [k,l]));
    const stop = () => config.dry ? eligible >= config.batch : used >= target;
    outer: for (const [keyword, location] of searches) {
      for (let n = 1; n <= (gulf ? 2 : 3); n++) {
        if (stop() || Date.now() >= config.deadline || dateIST() !== day) break outer;
        let cards;
        try {
          const response = await page.goto(buildSearchUrl(keyword, location, n),
            { waitUntil: 'domcontentloaded', timeout: 45000 });
          assertSession(page, response);
          cards = await collectJobLinks(page);
          assertSession(page);
          successfulSearches++;
        } catch (err) {
          if (err instanceof RunError) throw err;
          assertSession(page);
          report.event('search_failed', { page: n });
          if (++failures >= 3) throw new RunError('Three searches failed. Check site availability and selectors.');
          break;
        }
        const jobs = matcher.rank(cards.jobs.filter(j => !seen.has(j.jobId)));
        report.event('search', { page: n, cards: cards.totalCards, candidates: jobs.length });
        for (const job of jobs) {
          if (stop() || Date.now() >= config.deadline || dateIST() !== day) break outer;
          if (seen.has(job.jobId)) continue;
          seen.add(job.jobId);
          const time = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });
          const row = await recordApplication(page, job, history, day, time, {
            gulf, matcher, candidate, dry: config.dry,
            beforeClick() {
              guardDay(day, config);
              if (used >= target || !quota(history.data, day, config).target) throw new RunError('No capacity left');
            },
          });
          if (['applied','pending_verification'].includes(row.status)) used++;
          if (row.status === 'eligible') eligible++;
          report.result(row);
          await page.waitForTimeout(600);
        }
        if (cards.totalCards < (gulf ? 25 : 15)) break;
      }
    }
    if (!successfulSearches) throw new RunError('No searches completed');
    if (!config.dry) await sync(page, history, activity, report.log);
    outcome = Date.now() >= config.deadline ? 'time_limit' : failures ? 'partial' : 'completed';
    if (failures) process.exitCode = 1;
  } catch (error) {
    const message = error instanceof RunError || error instanceof StorageError ? error.message :
      'Automation failed during browser operation or sync (' + error.name + ')';
    report.event('error', { message });
    process.exitCode = 1;
  } finally {
    try {
      await browser?.close();
    } finally {
      release();
      report.finish(outcome);
    }
  }
}

module.exports = { runApplications };
