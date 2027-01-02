const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { yaml } = require('playwright-core/lib/utilsBundle');
const { persist } = require('../persist-state');
const { runApplications } = require('../run-applications');
const { dateIST, quota, settings, lock, assertSession, validSnapshot, checkHistory } = require('../run-control');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naukri-reliability-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const snapshot = { platform: 'india', metrics: { a: 0, b: 0, c: 1, d: 2 }, recentApplicationStatuses: [{}] };
test('workflow pairs serialize by account and previews cannot persist', () => {
  for (const platform of ['india','gulf']) {
    for (const action of ['auto_apply', 'refresh']) {
      const name = platform === 'india' ? 'naukri' : 'naukrigulf';
      const file = path.join(__dirname,'..','.github','workflows',name + '_' + action + '.yml');
      const workflow = yaml.parse(fs.readFileSync(file,'utf8'));
      assert.equal(workflow.concurrency.group,'naukri-' + platform + '-account');
      assert.equal(workflow.concurrency['cancel-in-progress'],false);
      assert.ok(workflow.on.schedule.length);
      assert.ok(!workflow.on.push);
      if (action === 'refresh') continue;
      assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.default,true);
      const job = Object.values(workflow.jobs)[0];
      const persistStep = job.steps.find(s => s.id === 'persist');
      assert.match(persistStep.if,/env.DRY_RUN == 'false'/);
      assert.equal(persistStep.run,'node persist-state.js ' + platform);
      assert.ok(job.steps.find(s => s.id === 'evaluate')['timeout-minutes'] < job['timeout-minutes']);
    }
  }
});
function init(dir) {
  const historyFile = path.join(dir,'applied-jobs.json');
  const activityFile = path.join(dir,'recruiter-activity-india.json');
  fs.writeFileSync(historyFile, '[]');
  fs.writeFileSync(activityFile, JSON.stringify(snapshot));
  return { historyFile, activityFile };
}

test('limits, pending quota, previews and IST midnight', () => {
  assert.equal(dateIST(new Date('2027-01-01T18:30:00Z')), '2027-01-02');
  const config = settings(false, { MAX_APPLIES_PER_DAY:'3', MAX_APPLIES_PER_RUN:'25' }, ['--dry-run']);
  assert.equal(config.dry, true);
  assert.equal(settings(true, {}, []).daily, 15);
  assert.equal(settings(false, {DRY_RUN:'true'}, []).dry, true);
  for (const invalid of ['0','-1','2.5','3bad']) assert.throws(() => settings(true, { BATCH_SIZE_PER_RUN:invalid }, []));
  assert.throws(() => settings(false, {}, ['--dryrun']));
  const rows = ['pending_verification','applied','review','already_applied'].map(status => ({status,date:'today'}));
  rows.push({status:'applied',date:'yesterday'});
  assert.deepEqual(quota(rows,'today',config), {applied:1,pending:1,target:1});
  assert.equal(quota(rows,'today',{daily:1,batch:3}).target, 0);
});

test('overlap blocked per platform and locks released', t => {
  const dir = temp(t);
  const release = lock('india', dir);
  assert.throws(() => lock('india', dir), /lock exists/);
  lock('gulf', dir)();
  release();
  lock('india', dir)();
});

test('session redirects, access failures and empty metrics fail closed', () => {
  for (const suffix of ['nlogin/login','jobseeker/login','captcha']) {
    assert.throws(() => assertSession({url:()=> 'https://example.invalid/' + suffix}), /Session/);
  }
  assert.throws(() => assertSession({url:()=> 'https://example.invalid/'}, {status:()=>401}), /Session/);
  assert.ok(validSnapshot(snapshot, snapshot));
  assert.ok(!validSnapshot({...snapshot, metrics:{...snapshot.metrics,a:null}}, snapshot));
  assert.ok(!validSnapshot({...snapshot, recentApplicationStatuses:[]}, snapshot));
});

test('dry run evaluates real browser fixtures without applying, syncing or saving', async t => {
  const dir = temp(t);
  const files = init(dir);
  const logFile = path.join(dir, 'preview.log');
  const old = { ...process.env };
  process.env.DRY_RUN = 'true';
  process.env.SKILLS = 'React';
  delete process.env.GITHUB_STEP_SUMMARY;
  t.after(() => { process.env = old; });
  const browser = await chromium.launch();
  let clicks = 0;
  const href = 'https://www.naukri.com/job-listings-react-123456789012';
  await runApplications({
    ...files, gulf:false, logFile, candidate:{ years:2 }, maxRequired:3, keywords:['React'], locations:['Bangalore'],
    openBrowser: async () => browser,
    async signIn() {
      const page = await browser.newPage();
      await page.exposeFunction('clicked', () => clicks++);
      await page.route('**/*', route => route.fulfill({ contentType:'text/html',
        body:'<div class="job-description">React</div><button id="apply-button" onclick="clicked()">Apply</button>' }));
      await page.goto('https://www.naukri.com/mnjuser/profile');
      return page;
    },
    buildSearchUrl: () => 'https://www.naukri.com/react-jobs',
    collectJobLinks: () => ({totalCards:1,jobs:[{jobId:'123456789012',href,title:'React Developer',location:'Bangalore',expText:'1-3 years'}]}),
    sync: () => assert.fail('unexpected sync'),
  });
  assert.equal(clicks,0);
  assert.equal(fs.readFileSync(files.historyFile,'utf8'),'[]');
  assert.equal(fs.readFileSync(files.activityFile,'utf8'),JSON.stringify(snapshot));
  const summary = JSON.parse(fs.readFileSync(logFile,'utf8').trim().split('\n').at(-1));
  assert.equal(summary.outcome,'completed');
  assert.deepEqual(summary.counts,{eligible:1});
  assert.equal(browser.isConnected(),false);
});

test('temporary Git remotes handle unrelated updates, no-op and state conflicts', async t => {
  const dir = temp(t);
  function git(cwd, ...args) {
    return execFileSync('git',['-c','user.name=test','-c','user.email=test@example.invalid',...args],
      {cwd,encoding:'utf8',stdio:'pipe',env:{...process.env,GIT_ALLOW_PROTOCOL:'file'}}).trim();
  }
  git(dir,'init','--bare','--initial-branch=main','remote.git');
  git(dir,'clone',path.join(dir,'remote.git'),'one');
  const one = path.join(dir,'one'), two = path.join(dir,'two');
  const {historyFile} = init(one);
  const commit = (repo) => {
    git(repo,'add','.');
    git(repo,'commit','-m','fixture');
    git(repo,'push','origin','main');
  };
  commit(one);
  git(dir,'clone',path.join(dir,'remote.git'),'two');
  assert.equal(await persist('india',one),'unchanged');
  fs.writeFileSync(path.join(two,'unrelated.txt'),'other platform');
  commit(two);
  checkHistory(historyFile);
  fs.writeFileSync(historyFile,'["1"]');
  assert.equal(await persist('india',one),'saved');
  assert.equal(git(dir,'--git-dir=remote.git','show','main:applied-jobs.json'),'["1"]');
  assert.equal(git(dir,'--git-dir=remote.git','show','main:unrelated.txt'),'other platform');
  git(two,'pull','--ff-only','origin','main');
  fs.writeFileSync(path.join(two,'applied-jobs.json'),'["1","2"]');
  commit(two);
  assert.throws(() => checkHistory(historyFile), /differs/);
  fs.writeFileSync(historyFile,'["1","3"]');
  await assert.rejects(persist('india',one),/Remote application state changed/);
  assert.equal(fs.readFileSync(historyFile,'utf8'),'["1","3"]');
  assert.equal(git(dir,'--git-dir=remote.git','show','main:applied-jobs.json'),'["1","2"]');
});
