const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const { openStore, openActivity } = require('./protected-json');

async function persist(platform, cwd = __dirname) {
  if (!['india','gulf'].includes(platform)) throw Error('Expected india or gulf');
  const files = [platform === 'india' ? 'applied-jobs.json' : 'applied-jobs-gulf.json',
    'recruiter-activity-' + platform + '.json'];
  openStore(path.join(cwd, files[0]));
  openActivity(path.join(cwd, files[1]));
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', timeout: 20000, stdio: ['ignore','pipe','pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
  if (git('diff','--cached','--name-only')) throw Error('Unexpected staged files');
  const base = git('rev-parse','HEAD');
  git('add','--', ...files);
  if (!git('diff','--cached','--name-only')) return 'unchanged';
  git('-c','user.name=github-actions[bot]','-c','user.email=github-actions[bot]@users.noreply.github.com',
    'commit','-m','chore: persist ' + platform + ' application state [skip ci]');
  // Only replay our snapshot over unrelated changes. Never merge competing state.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      git('fetch','--no-tags','origin','main');
    } catch {
      if (attempt === 3) throw Error('Cannot fetch main after three attempts');
      await delay(1000 * attempt);
      continue;
    }
    const remote = git('rev-parse','FETCH_HEAD');
    const head = git('rev-parse','HEAD');
    if (remote === head || !git('diff','--name-only',head,remote,'--',...files)) return 'saved';
    git('merge-base','--is-ancestor',base,remote);
    if (git('diff','--name-only',base,remote,'--',...files)) {
      throw Error('Remote application state changed. Reconcile the recovery artifact before retrying.');
    }
    if (git('rev-parse','HEAD^') !== remote) {
      try { git('rebase',remote); }
      catch {
        try { git('rebase','--abort'); } catch { /* No rebase started. */ }
        throw Error('Rebase failed. Check recovery artifact.');
      }
    }
    try {
      git('push','origin','HEAD:refs/heads/main');
      return 'saved';
    } catch {
      if (attempt === 3) throw Error('Cannot push state after three attempts');
      await delay(1000 * attempt);
    }
  }
}

if (require.main === module) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' ||
      process.env.DRY_RUN !== 'false') throw Error('Persistence requires a live main workflow');
  persist(process.argv[2]).then(console.log).catch(error => {
    console.error(error.status == null ? error.message : 'Git operation failed. Check recovery artifact.');
    process.exitCode = 1;
  });
}
module.exports = { persist };
