const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { basename } = require('node:path');

class StorageError extends Error {}

function validateHistory(records) {
  if (!Array.isArray(records)) return false;
  return records.every(row => {
    if (typeof row === 'string') return /^\d+$/.test(row);
    return row && typeof row.id === 'string' && /^\d+$/.test(row.id)
      && typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
      && ['applied', 'already_applied', 'skipped', 'review', 'pending_verification'].includes(row.status);
  });
}

function replaceFile(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

// All four files ship with the repository. Missing data must never reset quotas.
function openStore(file, validate = validateHistory) {
  let previous;
  function check(bytes) {
    const data = JSON.parse(bytes.toString('utf8'));
    if (!validate(data)) throw new Error('Invalid data');
    return data;
  }
  function failure(error) {
    return new StorageError('Cannot safely read or save ' + basename(file)
      + ' (' + (error.code || 'invalid or changed data') + '). Check the file and its .bak before retrying.');
  }
  try {
    previous = fs.readFileSync(file);
    const data = check(previous);
    return {
      data,
      save(value) {
        try {
          const next = Buffer.from(JSON.stringify(value, null, 2));
          check(next);
          if (!previous.equals(fs.readFileSync(file))) throw new Error('File changed');
          if (next.equals(previous)) return;
          replaceFile(file + '.bak', previous);
          replaceFile(file, next);
          previous = next;
        } catch (error) {
          throw failure(error);
        }
      },
    };
  } catch (error) {
    throw failure(error);
  }
}

function openActivity(file) {
  return openStore(file, row => row && typeof row.platform === 'string'
    && row.metrics && typeof row.metrics === 'object' && !Array.isArray(row.metrics)
    && Array.isArray(row.recentApplicationStatuses));
}

module.exports = { openStore, openActivity, StorageError };
