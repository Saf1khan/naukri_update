const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

class RunError extends Error {}
const dateIST = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function settings(gulf, env = process.env, args = process.argv.slice(2)) {
  if (args.some(arg => arg !== '--dry-run') || !['true','false','1','0',''].includes(env.DRY_RUN ?? '')) {
    throw new RunError('Invalid mode. Use --dry-run or DRY_RUN=true');
  }
  const positive = (value, name) => {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new RunError('Invalid ' + name);
    return Number(value);
  };
  const daily = positive(env.MAX_APPLIES_PER_DAY ?? env.MAX_APPLIES_PER_RUN ?? (gulf ? 15 : 25), 'daily limit');
  const batch = positive(env.BATCH_SIZE_PER_RUN ?? (gulf ? 3 : 5), 'batch limit');
  const minutes = positive(env.RUN_MINUTES ?? 15, 'run duration');
  return { daily, batch, dry: args.includes('--dry-run') || ['1','true'].includes(env.DRY_RUN),
    deadline: Date.now() + minutes * 60000 };
}

function quota(records, day, config) {
  const count = status => records.filter(r => r.date === day && r.status === status).length;
  const applied = count('applied');
  const pending = count('pending_verification');
  return { applied, pending, target: Math.min(config.batch, Math.max(0, config.daily - applied - pending)) };
}

// An older local checkout can miss applications already made by Actions.
function checkHistory(file) {
  const cwd = path.dirname(file);
  if (!fs.existsSync(path.join(cwd, '.git'))) return;
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20000,
    stdio: ['ignore','pipe','pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  try {
    if (!git('remote').split(/\s+/).includes('origin')) return;
    git('fetch','--no-tags','origin','main');
    if (git('diff','--name-only','HEAD','FETCH_HEAD','--',path.basename(file))) {
      throw new RunError('Local history differs from origin/main. Reconcile application records or use --dry-run.');
    }
  } catch (error) {
    if (error instanceof RunError) throw error;
    throw new RunError('Could not check origin/main history. Check Git access or use --dry-run.');
  }
}

function lock(platform, dir = __dirname) {
  const file = path.join(dir, '.' + platform + '.run.lock');
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, started: new Date() }), { flag: 'wx' });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new RunError('Run lock exists. Check the owner before removing ' + path.basename(file));
  }
  const release = () => {
    process.off('exit', release);
    fs.rmSync(file, { force: true });
  };
  process.once('exit', release);
  return release;
}

function assertSession(page, response) {
  const url = new URL(page.url());
  if ([401,403].includes(response?.status()) || /\/(?:n?login|signin|captcha|challenge)(?:[./]|$)/i.test(url.pathname)) {
    throw new RunError('Session expired or access blocked. Check account sign-in before retrying.');
  }
  if (response && !response.ok()) throw new Error('HTTP ' + response.status());
}

function validSnapshot(summary, previous) {
  const values = Object.values(summary.metrics);
  return values.length === 4 && values.every(n => Number.isSafeInteger(n) && n >= 0) &&
    Array.isArray(summary.recentApplicationStatuses) &&
    (summary.recentApplicationStatuses.length > 0 || !previous.recentApplicationStatuses.length);
}

function reporter(platform, file, dry) {
  const counts = {};
  const started = Date.now();
  function event(type, data = {}) {
    const item = { timestamp: new Date().toISOString(), platform, dry, type, ...data };
    fs.appendFileSync(file, JSON.stringify(item) + '\n');
    console.log(JSON.stringify(item));
  }
  return {
    event,
    log: message => event('info', { message }),
    result(row) {
      counts[row.status] = (counts[row.status] || 0) + 1;
      event('job', { id: row.id, status: row.status, reason: row.reason, score: row.match?.score });
    },
    finish(outcome) {
      const seconds = Math.round((Date.now() - started) / 1000);
      event('summary', { outcome, seconds, counts });
      if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          '### ' + platform + (dry ? ' preview' : ' applications') + '\n' + outcome + ' in ' + seconds +
          's\n\n' + Object.entries(counts).map(([k,v]) => '- ' + k + ' ' + v).join('\n') + '\n');
      }
    },
  };
}

module.exports = { RunError, dateIST, settings, quota, lock, assertSession, validSnapshot, reporter, checkHistory };
