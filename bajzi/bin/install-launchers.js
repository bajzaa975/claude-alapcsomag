'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic, pluginVersion, semver, cmp } = require('../skills/setup/install-statusline');

const launchers = ['worker', 'glm', 'gpt', 'ccr', 'split'];

function readIfPresent(file) {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}

// Only retire package shims, never an unrelated executable, link or backup.
function retireShim(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    const text = fs.readFileSync(file, 'utf8');
    if (!/CC_ROUTER_ENTRY=kimi\b/.test(text) || !text.includes('cc-router')) return false;
    fs.unlinkSync(file);
    return true;
  } catch { return false; } // absent or locked: cleanup is best effort
}

// SessionStart only maintains an existing install. The initial install and test gate stay in install.sh.
function refresh({ pluginRoot, home }) {
  const bin = path.join(home, '.local', 'bin');
  if (!fs.existsSync(path.join(bin, 'cc-router.js'))) return { refreshed: false, reason: 'not-installed' };
  const version = pluginVersion(pluginRoot);
  if (!version) return { refreshed: false, reason: 'no-plugin-version' };
  const stamp = path.join(bin, 'bajzi-launchers.version');
  const stamped = semver(readIfPresent(stamp));
  if (stamped && cmp(stamped, semver(version)) > 0) return { refreshed: false, reason: 'newer-installed' };

  // Read the complete set before changing anything: a broken plugin cache is not an update.
  const src = path.join(pluginRoot, 'bin');
  const files = [['bajzi-provider-use.js', fs.readFileSync(path.join(pluginRoot, 'hooks/node/lib/provider-use.js'))],
    ['cc-router.js', fs.readFileSync(path.join(src, 'cc-router.js'))]];
  for (const name of launchers) {
    files.push([name, fs.readFileSync(path.join(src, 'launchers', name)), 0o755]);
    files.push([`${name}.cmd`, fs.readFileSync(path.join(src, 'launchers', `${name}.cmd`))]);
  }

  let refreshed = false;
  const skipped = [];
  for (const [name, data, mode] of files) {
    const dest = path.join(bin, name);
    const old = readIfPresent(dest);
    if (old && old.equals(data)) continue;
    if (old) {
      try {
        writeAtomic(`${dest}.bak`, old, fs.statSync(dest).mode & 0o777);
      } catch (_) {
        skipped.push(name);
        continue;
      }
    }
    refreshed = writeAtomic(dest, data, mode) || refreshed;
  }
  for (const name of ['kimi', 'kimi.cmd']) refreshed = retireShim(path.join(bin, name)) || refreshed;
  refreshed = writeAtomic(stamp, version + '\n') || refreshed;
  return skipped.length ? { refreshed, version, skipped } : { refreshed, version };
}

module.exports = { refresh };
