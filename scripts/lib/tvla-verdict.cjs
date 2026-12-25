// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Verdict rule for the TVLA harness (#909).
 *
 * The harness reports two statistics on the same samples:
 *
 *   t        trimmed Welch |t|   - 0.5% dropped from each tail (the decision)
 *   t_welch  untrimmed Welch |t| - every sample (the reference)
 *
 * They differ only in the denominator: trimming removes the millisecond
 * outliers that inflate the untrimmed SD, which shrinks the SE and inflates t.
 * At 20,000 samples a 0.2 ns shift can produce a large trimmed t while the
 * untrimmed statistic sees nothing. Printing both without saying which one
 * decides produced the apparent contradiction recorded in #909.
 *
 * Rule: each statistic is judged independently by the same majority-of-runs
 * rule, and if the two verdicts disagree the answer is INCONCLUSIVE. A gate
 * must not call a leak when its own two estimators point in opposite
 * directions; "could not decide" is the honest verdict.
 */

'use strict';

const { REASON } = require('./tvla-resolved.cjs');

const DECISION_STATISTIC = 't';

const STATISTIC_LABELS = {
  t: 'trimmed Welch |t|, 0.5% two-sided trim',
  t_welch: 'untrimmed Welch |t|, all samples',
};

const TRIM_FRACTION = 0.005;

function majority(values, threshold) {
  const list = Array.isArray(values) ? values : [];
  const breaches = list.filter((v) => Number(v) > threshold).length;
  const needed = Math.floor(list.length / 2) + 1;
  return { breaches, needed, fail: list.length > 0 && breaches >= needed };
}

/**
 * @param {{tValues:number[], welchValues:number[], controlValues:number[],
 *          threshold:number}} input
 * @returns {{status:'pass'|'fail'|'inconclusive', reason:string|null,
 *            verdict_conflict:boolean, disagreements:number,
 *            breaches:number, welch_breaches:number, control_max:number,
 *            verdicts:{t:'pass'|'fail', t_welch:'pass'|'fail'}}}
 */
function classifyRuns({ tValues, welchValues, controlValues, threshold }) {
  const t = majority(tValues, threshold);
  const w = majority(welchValues, threshold);
  const controls = Array.isArray(controlValues) ? controlValues : [];
  const controlMax = controls.length ? Math.max(...controls.map(Number)) : 0;
  const conflict = t.fail !== w.fail;
  const disagreements = (tValues || []).filter(
    (v, i) => Number(v) > threshold !== (Number((welchValues || [])[i]) > threshold),
  ).length;

  let status;
  let reason = null;
  let reasonCode = null;
  if (controlMax > threshold) {
    status = 'inconclusive';
    reason = `control group above threshold (${controlMax} > ${threshold})`;
    reasonCode = REASON.CONTROL_CROSSING;
  } else if (conflict) {
    status = 'inconclusive';
    reason =
      `decision statistics disagree: ${DECISION_STATISTIC}=${t.fail ? 'fail' : 'pass'} ` +
      `(${t.breaches}/${tValues.length}), t_welch=${w.fail ? 'fail' : 'pass'} ` +
      `(${w.breaches}/${(welchValues || []).length})`;
    reasonCode = REASON.ESTIMATOR_CONFLICT;
  } else {
    status = t.fail ? 'fail' : 'pass';
  }

  return {
    status,
    reason,
    reason_code: reasonCode,
    verdict_conflict: conflict,
    disagreements,
    breaches: t.breaches,
    welch_breaches: w.breaches,
    control_max: controlMax,
    verdicts: { t: t.fail ? 'fail' : 'pass', t_welch: w.fail ? 'fail' : 'pass' },
  };
}

module.exports = { DECISION_STATISTIC, STATISTIC_LABELS, TRIM_FRACTION, classifyRuns };
