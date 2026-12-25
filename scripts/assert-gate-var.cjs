#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// A gate whose configuration is missing must say UNKNOWN (exit 2), not fall back
// to false/0 and print a green skip. Callers put the raw value in GATE_VALUE so
// secrets never appear in argv.
function parse(argv) {
  const opts = { name: null, value: undefined, valueSet: false, allowed: null, secret: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--name') opts.name = argv[(i += 1)];
    else if (a === '--value') {
      opts.value = argv[(i += 1)];
      opts.valueSet = true;
    } else if (a === '--allowed') opts.allowed = String(argv[(i += 1)] || '').split(',').filter(Boolean);
    else if (a === '--secret') opts.secret = true;
    else if (a === '--help' || a === '-h') return { help: true };
    else throw new Error('unknown argument: ' + a);
  }
  if (!opts.name) throw new Error('--name is required');
  if (!opts.valueSet) opts.value = process.env.GATE_VALUE;
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    process.stderr.write('assert-gate-var: ' + err.message + '\n');
    return 2;
  }
  if (opts.help) {
    process.stdout.write('usage: GATE_VALUE=... node scripts/assert-gate-var.cjs --name <NAME> [--allowed a,b] [--secret]\n');
    return 0;
  }
  const value = opts.value === undefined || opts.value === null ? '' : String(opts.value);
  if (value.trim() === '') {
    process.stderr.write('::error title=UNKNOWN::' + opts.name + ' is unset or empty; the gate has no configuration and produces no verdict (exit 2)\n');
    return 2;
  }
  if (opts.allowed && !opts.allowed.includes(value)) {
    process.stderr.write(
      '::error title=UNKNOWN::' + opts.name + '=' + (opts.secret ? '<redacted>' : JSON.stringify(value)) +
        ' is not one of ' + opts.allowed.join('/') + ' (exit 2)\n',
    );
    return 2;
  }
  process.stdout.write(opts.name + '=' + (opts.secret ? '<redacted>' : value) + '\n');
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { parse, main };
