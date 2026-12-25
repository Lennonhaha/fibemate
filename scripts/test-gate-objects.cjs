#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, 'assert-gate-var.cjs');
let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ' :: ' + detail : ''));
  }
}

function run(args, envValue) {
  const env = Object.assign({}, process.env);
  delete env.GATE_VALUE;
  if (envValue !== undefined) env.GATE_VALUE = envValue;
  const r = spawnSync(process.execPath, [script].concat(args), { encoding: 'utf8', env });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), err: r.stderr || '', stdout: r.stdout || '' };
}

let r = run(['--name', 'TLA_OPK_GATE'], undefined);
check('unset variable is UNKNOWN exit 2', r.code === 2 && /UNKNOWN/.test(r.out), r.out);

r = run(['--name', 'TLA_OPK_GATE'], '');
check('empty variable is UNKNOWN exit 2', r.code === 2 && /UNKNOWN/.test(r.out), r.out);

r = run(['--name', 'TLA_OPK_GATE', '--allowed', 'true,false'], 'yes');
check('invalid boolean is UNKNOWN exit 2', r.code === 2 && /UNKNOWN/.test(r.out), r.out);

r = run(['--name', 'TLA_OPK_GATE', '--allowed', 'true,false'], 'false');
check('explicit false passes and is visible', r.code === 0 && /TLA_OPK_GATE=false/.test(r.out), r.out);

r = run(['--name', 'TLA_OPK_GATE', '--allowed', 'true,false'], 'true');
check('explicit true passes', r.code === 0 && /TLA_OPK_GATE=true/.test(r.out), r.out);

r = run(['--name', 'NGINX_SSH_KEY', '--secret'], 'super-secret-key');
check('secret value is accepted and redacted', r.code === 0 && /<redacted>/.test(r.out) && !/super-secret-key/.test(r.out), r.out);

// Static wiring checks: each named gate must fail on a missing variable before any
// conditional skip can read as a pass.
const root = path.resolve(__dirname, '..');
const tla = fs.readFileSync(path.join(root, '.github/workflows/docs-tla-verify.yml'), 'utf8');
check('docs-tla-verify asserts TLA_OPK_GATE with assert-gate-var', /assert-gate-var\.cjs --name TLA_OPK_GATE --allowed true,false/.test(tla));
check('docs-tla-verify no longer uses vars.TLA_OPK_GATE != true as a passing notice', !/if: vars\.TLA_OPK_GATE != 'true'/.test(tla));

const nativeWf = fs.readFileSync(path.join(root, '.github/workflows/native-build.yml'), 'utf8');
check('native-build asserts ENABLE_NIST_KAT with assert-gate-var', /assert-gate-var\.cjs --name ENABLE_NIST_KAT --allowed true,false/.test(nativeWf));
check('native-build KAT refuses a zero-vector object', /count === 0/.test(nativeWf) && /process\.exit\(2\)/.test(nativeWf));

const nginx = fs.readFileSync(path.join(root, '.github/workflows/nginx-drift.yml'), 'utf8');
check('nginx-drift asserts NGINX_HOST with assert-gate-var', /assert-gate-var\.cjs --name NGINX_HOST/.test(nginx));
check('nginx-drift asserts NGINX_SSH_KEY with assert-gate-var', /assert-gate-var\.cjs --name NGINX_SSH_KEY --secret/.test(nginx));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
