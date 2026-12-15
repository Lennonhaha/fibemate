// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
'use strict';

/**
 * Read-only classifier for a single cancelled CI leg.
 *
 * The caller supplies the workflow run object and the jobs list from the
 * GitHub Actions API. No network calls and no mutations happen here.
 *
 * Conservative rule: only a job that was cancelled before it started, with no
 * other non-aggregator failure and no run-level cancellation, is a
 * `runner-cancel`. Everything else is reported as a different class.
 */

const DEFAULT_TARGET = 'gm-crossval (macos-latest, 22)';
const AGGREGATOR_JOBS = new Set(['all-checks']);

function hasFailedStep(job) {
  return (job.steps || []).some((step) => step.conclusion === 'failure');
}

function isCancelled(job) {
  return job.conclusion === 'cancelled';
}

function isAggregator(job) {
  return AGGREGATOR_JOBS.has(job.name);
}

function base(kind, target, extra = {}) {
  return {
    kind,
    target: target ? target.name : null,
    retryEligible: false,
    reason: kind,
    ...extra,
  };
}

function classifyCancellation(run, jobs, targetName = DEFAULT_TARGET) {
  const allJobs = Array.isArray(jobs) ? jobs : [];
  const target = allJobs.find((job) => job.name === targetName);

  if (!target) return base('target-missing', null);
  if (target.conclusion === 'success') return base('target-success', target);
  if (target.conclusion !== 'cancelled') {
    return base(hasFailedStep(target) ? 'target-test-failure' : 'target-other-failure', target);
  }

  const rawAttempt = run && run.run_attempt;
  const attempt =
    rawAttempt === undefined || rawAttempt === null || rawAttempt === '' ? NaN : Number(rawAttempt);
  if (!Number.isFinite(attempt) || attempt < 1) {
    return base('attempt-unknown', target);
  }
  if (attempt >= 2) return base('retry-budget-used', target, { attempt });

  if (run && run.conclusion === 'cancelled') {
    return base('concurrency-or-run-cancel', target);
  }

  const nonAggregatorJobs = allJobs.filter((job) => !isAggregator(job) && job.name !== target.name);
  const cancellations = nonAggregatorJobs.filter(isCancelled);
  if (cancellations.length > 0) {
    return base('multiple-cancellations', target, {
      otherCancelled: cancellations.map((job) => job.name),
    });
  }

  const otherFailures = nonAggregatorJobs.filter(
    (job) => job.conclusion === 'failure' || hasFailedStep(job),
  );
  if (otherFailures.length > 0) {
    return base('other-failure-present', target, {
      otherFailures: otherFailures.map((job) => job.name),
    });
  }

  // `started_at` is set on assignment/queue, not test start; use empty `steps`
  // as queue-stage evidence. A job with steps may have been interrupted
  // mid-test, so it is not eligible for an automatic retry.
  if ((target.steps || []).length > 0) {
    return base('cancelled-after-start', target, { startedAt: target.started_at || null });
  }

  return base('runner-cancel', target, {
    retryEligible: true,
    queuedAt: target.created_at || null,
    cancelledAt: target.completed_at || null,
    attempt: Number.isFinite(attempt) ? attempt : null,
  });
}

module.exports = { DEFAULT_TARGET, classifyCancellation, hasFailedStep, isCancelled };
