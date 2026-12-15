// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * #964 read-only cancellation classifier.
 *
 * No network, no token, no workflow mutation. Inputs are the GitHub Actions
 * run and job objects; the only output is a classification plus whether a
 * single controlled retry would be eligible under the agreed policy.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyCancellation } = require('../scripts/lib/ci-cancel-classifier.cjs');

const TARGET = 'gm-crossval (macos-latest, 22)';

function job(name, conclusion, extra = {}) {
  return {
    name,
    status: 'completed',
    conclusion,
    created_at: '2026-12-15T00:00:00Z',
    started_at: '2026-12-15T00:01:00Z',
    completed_at: '2026-12-15T00:02:00Z',
    steps: [],
    ...extra,
  };
}

function run(conclusion, attempt = 1) {
  return { conclusion, run_attempt: attempt };
}

test('queued cancellation with only all-checks failing is runner-cancel', () => {
  const result = classifyCancellation(
    run('failure'),
    [
      job(TARGET, 'cancelled', { started_at: null }),
      job('all-checks', 'failure'),
      job('node-test (ubuntu-latest, 22)', 'success'),
    ],
  );
  assert.equal(result.kind, 'runner-cancel');
  assert.equal(result.retryEligible, true);
});

test('started_at is not treated as proof the tests ran', () => {
  const result = classifyCancellation(
    run('failure'),
    [job(TARGET, 'cancelled', { started_at: '2026-12-15T00:00:30Z' })],
  );
  assert.equal(result.kind, 'runner-cancel');
  assert.equal(result.retryEligible, true);
});

test('cancelled after start is not runner-cancel', () => {
  const result = classifyCancellation(
    run('failure'),
    [job(TARGET, 'cancelled', { steps: [{ name: 'Run tests', status: 'in_progress', conclusion: null }] })],
  );
  assert.equal(result.kind, 'cancelled-after-start');
  assert.equal(result.retryEligible, false);
});

test('a real test failure is not retried', () => {
  const result = classifyCancellation(
    run('failure'),
    [job(TARGET, 'failure', { steps: [{ conclusion: 'failure' }] })],
  );
  assert.equal(result.kind, 'target-test-failure');
  assert.equal(result.retryEligible, false);
});

test('a run-level cancellation is not treated as a runner cancel', () => {
  const result = classifyCancellation(run('cancelled'), [job(TARGET, 'cancelled', { started_at: null })]);
  assert.equal(result.kind, 'concurrency-or-run-cancel');
  assert.equal(result.retryEligible, false);
});

test('another cancelled leg blocks retry', () => {
  const result = classifyCancellation(
    run('failure'),
    [
      job(TARGET, 'cancelled', { started_at: null }),
      job('mlkem-kat (macos-latest, 22)', 'cancelled', { started_at: null }),
    ],
  );
  assert.equal(result.kind, 'multiple-cancellations');
  assert.equal(result.retryEligible, false);
});

test('another real failure blocks retry', () => {
  const result = classifyCancellation(
    run('failure'),
    [job(TARGET, 'cancelled', { started_at: null }), job('node-test (windows-latest, 22)', 'failure')],
  );
  assert.equal(result.kind, 'other-failure-present');
  assert.equal(result.retryEligible, false);
});

test('successful target needs no retry', () => {
  const result = classifyCancellation(run('success'), [job(TARGET, 'success')]);
  assert.equal(result.kind, 'target-success');
  assert.equal(result.retryEligible, false);
});

test('second attempt is not retried again', () => {
  const result = classifyCancellation(
    run('failure', 2),
    [job(TARGET, 'cancelled', { started_at: null })],
  );
  assert.equal(result.kind, 'retry-budget-used');
  assert.equal(result.retryEligible, false);
});

test('missing attempt is not retried', () => {
  const result = classifyCancellation(
    { conclusion: 'failure' },
    [job(TARGET, 'cancelled', { started_at: null })],
  );
  assert.equal(result.kind, 'attempt-unknown');
  assert.equal(result.retryEligible, false);
});

test('missing target is reported, not guessed', () => {
  const result = classifyCancellation(run('failure'), [job('node-test (ubuntu-latest, 22)', 'success')]);
  assert.equal(result.kind, 'target-missing');
  assert.equal(result.retryEligible, false);
});
