const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openStore, openActivity, StorageError } = require('../protected-json');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naukri-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'history.json');
}

test('existing India and Gulf files are readable without writing', () => {
  for (const suffix of ['', '-gulf']) {
    openStore(path.join(__dirname, '..', 'applied-jobs' + suffix + '.json'));
    openActivity(path.join(__dirname, '..', 'recruiter-activity' + (suffix || '-india') + '.json'));
  }
});

test('missing or invalid history stops the run and preserves bytes', t => {
  const file = fixture(t);
  assert.throws(() => openStore(file), StorageError);
  for (const raw of ['{', '{}', '[null]', '[{}]', '[""]']) {
    fs.writeFileSync(file, raw);
    assert.throws(() => openStore(file), StorageError);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
});

test('backup follows successful replacements and stale writers stop', t => {
  const file = fixture(t);
  fs.writeFileSync(file, '["1"]');
  const store = openStore(file);
  const stale = openStore(file);
  store.save(['1', '2']);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), '["1"]');
  assert.throws(() => stale.save(['1', '3']), StorageError);
  assert.throws(() => store.save([null]), StorageError);
  store.save(['1', '2', '3']);
  assert.deepEqual(openStore(file + '.bak').data, ['1', '2']);
  assert.deepEqual(openStore(file).data, ['1', '2', '3']);
});

test('backup failure leaves original intact and cleans temporary files', t => {
  const file = fixture(t);
  fs.writeFileSync(file, '[]');
  fs.mkdirSync(file + '.bak');
  assert.throws(() => openStore(file).save(['1']), StorageError);
  assert.equal(fs.readFileSync(file, 'utf8'), '[]');
  assert.equal(fs.readdirSync(path.dirname(file)).length, 2);
});
