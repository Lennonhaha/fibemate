#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const PROTECTED_ROOTS = [
  '/opt/fibemate',
  '/opt/fibemate-repo',
  '/opt/backups/db',
  '/etc/letsencrypt',
  '/etc/nginx/sites-enabled',
];
const PROTECTED_NAMES = new Set([
  '.env',
  '.jwt-secret',
  'totp-master.key',
  'lcm.db',
]);
const PROTECTED_PREFIXES = ['.env.'];

function usage() {
  return (
    'usage: node scripts/safe-destructive.cjs [--dry-run|--apply] [--trash-dir <dir>] <path>...\n' +
    '  default: --dry-run (prints JSON, changes nothing)\n' +
    '  --apply: moves targets to trash; refuses hard links, symlinks and protected paths\n'
  );
}

function parse(argv) {
  const opts = { apply: false, trashDir: path.join(os.tmpdir(), 'fibemate-trash'), targets: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--dry-run') opts.apply = false;
    else if (a === '--apply') opts.apply = true;
    else if (a === '--json') continue;
    else if (a === '--trash-dir') {
      const next = argv[(i += 1)];
      if (!next) throw new Error('--trash-dir needs a value');
      opts.trashDir = next;
    } else if (a.startsWith('--trash-dir=')) opts.trashDir = a.slice('--trash-dir='.length);
    else if (a.startsWith('--')) throw new Error('unknown argument: ' + a);
    else opts.targets.push(a);
  }
  if (opts.targets.length === 0) throw new Error('at least one target is required');
  return opts;
}

function protectedName(name) {
  if (PROTECTED_NAMES.has(name)) return true;
  return PROTECTED_PREFIXES.some((p) => name.startsWith(p));
}

function underProtectedRoot(abs) {
  const norm = abs.replace(/\\/g, '/');
  return PROTECTED_ROOTS.some((root) => norm === root || norm.startsWith(root + '/'));
}

function inspect(abs, display) {
  if (!abs || abs === path.parse(abs).root) return { ok: false, reason: 'refusing filesystem root' };
  if (underProtectedRoot(abs)) return { ok: false, reason: 'protected path: ' + abs };

  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (err) {
    return { ok: false, reason: 'target missing or unreadable: ' + (err.code || err.message) };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: 'symlink refused: ' + display };
  if (st.nlink > 1) return { ok: false, reason: `hard link refused (nlink=${st.nlink}): ${display}` };
  if (protectedName(path.basename(abs))) return { ok: false, reason: 'protected name: ' + path.basename(abs) };
  if (!st.isFile() && !st.isDirectory()) return { ok: false, reason: 'unsupported file type: ' + display };

  if (st.isDirectory()) {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch (err) {
      return { ok: false, reason: 'directory unreadable: ' + (err.code || err.message) };
    }
    for (const entry of entries) {
      const child = inspect(path.join(abs, entry.name), path.join(display, entry.name));
      if (!child.ok) return { ok: false, reason: child.reason };
    }
  }
  return { ok: true, isDir: st.isDirectory() };
}

function moveToTrash(abs, trashDir, stamp, used) {
  fs.mkdirSync(trashDir, { recursive: true });
  const base = path.basename(abs) || 'target';
  let candidate = path.join(trashDir, `${stamp}-${base}`);
  let n = 1;
  while (used.has(candidate) || fs.existsSync(candidate)) {
    candidate = path.join(trashDir, `${stamp}-${base}.${n}`);
    n += 1;
  }
  used.add(candidate);
  try {
    fs.renameSync(abs, candidate);
    return { ok: true, trashPath: candidate };
  } catch (err) {
    return { ok: false, reason: 'move to trash failed (nothing deleted): ' + (err.code || err.message) };
  }
}

function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    process.stderr.write('safe-destructive: ' + err.message + '\n' + usage());
    return 2;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  const mode = opts.apply ? 'apply' : 'dry-run';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const used = new Set();
  const results = [];
  let rejected = 0;

  for (const target of opts.targets) {
    const abs = path.resolve(process.cwd(), target);
    const shape = inspect(abs, target);
    if (!shape.ok) {
      rejected += 1;
      results.push({ target, path: abs, action: 'reject', status: 'rejected', reason: shape.reason });
      continue;
    }
    if (!opts.apply) {
      results.push({
        target,
        path: abs,
        action: 'move-to-trash',
        status: 'dry-run',
        wouldMoveTo: path.join(opts.trashDir, `${stamp}-${path.basename(abs) || 'target'}`),
      });
      continue;
    }
    const moved = moveToTrash(abs, path.resolve(opts.trashDir), stamp, used);
    if (!moved.ok) {
      rejected += 1;
      results.push({ target, path: abs, action: 'move-to-trash', status: 'rejected', reason: moved.reason });
    } else {
      results.push({ target, path: abs, action: 'move-to-trash', status: 'trashed', trashPath: moved.trashPath });
    }
  }

  process.stdout.write(
    JSON.stringify({ schema: 'fibemate.safe-destructive/v1', mode, dryRun: !opts.apply, trashDir: path.resolve(opts.trashDir), results }, null, 2) + '\n',
  );
  return rejected > 0 ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { inspect, protectedName, underProtectedRoot };

