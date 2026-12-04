// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Ruler-gated TVLA verdicts (draft 2026-12-04).
 *
 * The problem this solves: one branchless NTT measured |t| = 0.49 on a laptop and
 * 4.98 on a hosted runner with identical code and a control group below 0.6. A
 * single 4.5 threshold cannot tell "leaks here" from "this host is noisy". The
 * ruler arm - same inputs, no secret, no cache asymmetry - measures the host, so
 * a target |t| that does not clear the ruler's own noise is not evidence of a leak.
 *
 * Verdict, in this order:
 *   !rulerValid                -> inconclusive
 *   T <= 4.5                   -> ok
 *   T > max(4.5, k * N)        -> new-leak
 *   otherwise                  -> inconclusive
 *
 * N = max(R, C_r): the ruler's own |t| and its control. C_r <= 4.5 is already a
 * rulerValid precondition; the max() only tightens inside the band, so a host whose
 * ruler is quiet but whose control drifts cannot produce a verdict.
 *
 * k is null on purpose until the runner-side R distribution and the historical
 * 58-86 leak ratios are measured. A null k means "cannot separate leak from noise",
 * which is inconclusive - never ok.
 *
 * 'use strict' sits above every declaration because a polyfill once demoted it to a
 * dead string and the bundle silently ran non-strict.
 */

'use strict';

const THRESHOLD = 4.5;
const RULER_ARM = 'same-inputs';
const SCHEMA = 'tvla-ruler/v1';

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The ruler arm, or null when the report has no usable measurement. */
function pickRulerArm(report) {
  const arms = report && Array.isArray(report.arms) ? report.arms : [];
  const arm = arms.find((a) => a && a.arm === RULER_ARM);
  if (!arm) return null;
  const t = num(arm.t_median);
  const c = num(arm.control_max);
  if (t === null || c === null) return null;
  return { t, control: c, samples: num(arm.samples) };
}

function protocolOf(report) {
  return (report && report.protocol && report.protocol.mode) || null;
}

function hostOf(report) {
  const h = (report && report.host) || {};
  return { runId: h.run_id || null, runner: h.runner_name || null };
}

/**
 * Four preconditions. Each is a named reason so a log line can say which one
 * failed; "inconclusive" alone would hide the difference between a noisy host and
 * a misconfigured workflow.
 */
function checkRuler({ rulerReport, targetReport, minRulerSamples = 500, ratio = 0.5, threshold = THRESHOLD }) {
  const reasons = [];
  const arm = pickRulerArm(rulerReport);
  const rProto = protocolOf(rulerReport);
  const tProto = protocolOf(targetReport);
  const rh = hostOf(rulerReport);
  const th = hostOf(targetReport);
  const targetSamples = num(targetReport && targetReport.samples_per_group);
  const needSamples = Math.max(minRulerSamples, Math.ceil((targetSamples || 0) * ratio));

  if (!arm) reasons.push('ruler-missing');
  if (!rProto || !tProto || rProto !== tProto) reasons.push(`protocol-mismatch(${rProto || '?'} vs ${tProto || '?'})`);
  if (!rh.runId || !th.runId || rh.runId !== th.runId) reasons.push('run-mismatch');
  if (!rh.runner || !th.runner || rh.runner !== th.runner) reasons.push('runner-mismatch');
  if (arm && arm.samples !== null && arm.samples < needSamples) {
    reasons.push(`ruler-samples(${arm.samples} < ${needSamples})`);
  }
  if (arm && arm.control > threshold) reasons.push(`ruler-control(${arm.control} > ${threshold})`);

  return {
    valid: reasons.length === 0,
    reasons,
    arm,
    needSamples,
    R: arm ? arm.t : null,
    C_r: arm ? arm.control : null,
  };
}

/**
 * @param {object} args
 * @param {object} args.target  tvla-live-gate/v2 report
 * @param {object} args.ruler   tvla-probe report
 * @param {number|null} [args.k]
 * @param {boolean} [args.enforce] false = shadow: record, never change an exit code
 */
function evaluate({ target, ruler, k = null, enforce = false, threshold = THRESHOLD, minRulerSamples = 500, ratio = 0.5 }) {
  const chk = checkRuler({ rulerReport: ruler, targetReport: target, minRulerSamples, ratio, threshold });
  const N = chk.valid ? Math.max(chk.R, chk.C_r) : null;
  const tests = (Array.isArray(target && target.tests) ? target.tests : []).map((t) => {
    const tVal = num(t.t_median !== undefined ? t.t_median : t.t);
    if (tVal === null) return { name: t.name || null, t: null, verdict: 'inconclusive', why: 'unreadable-t' };
    if (!chk.valid) return { name: t.name || null, t: tVal, verdict: 'inconclusive', why: chk.reasons.join(',') };
    if (tVal <= threshold) return { name: t.name || null, t: tVal, verdict: 'ok', why: `t<=${threshold}` };
    if (k === null || !Number.isFinite(k)) {
      return { name: t.name || null, t: tVal, verdict: 'inconclusive', why: 'k-unset' };
    }
    const bound = Math.max(threshold, k * N);
    if (tVal > bound) return { name: t.name || null, t: tVal, verdict: 'new-leak', why: `t>${bound.toFixed(3)}` };
    return { name: t.name || null, t: tVal, verdict: 'inconclusive', why: `t<=${bound.toFixed(3)} but >${threshold}: inside the noise band` };
  });

  let verdict;
  if (!chk.valid) verdict = 'inconclusive';
  else if (tests.some((t) => t.verdict === 'new-leak')) verdict = 'new-leak';
  else if (tests.some((t) => t.verdict === 'inconclusive')) verdict = 'inconclusive';
  else verdict = 'ok';

  // verdict_source is mandatory in every report. 'shadow' says the number was
  // recorded without changing an exit code; 'ruler-gated' says it decided one.
  const source = verdict === 'inconclusive' ? 'inconclusive' : enforce ? 'ruler-gated' : 'shadow';

  return {
    schema: SCHEMA,
    generated_at: new Date().toISOString(),
    mode: enforce ? 'enforce' : 'shadow',
    verdict,
    verdict_source: source,
    threshold,
    k,
    N,
    ruler: {
      arm: RULER_ARM,
      t: chk.R,
      control_max: chk.C_r,
      samples: chk.arm ? chk.arm.samples : null,
      need_samples: chk.needSamples,
      valid: chk.valid,
      reasons: chk.reasons,
    },
    target: {
      protocol: protocolOf(target),
      run_id: hostOf(target).runId,
      runner_name: hostOf(target).runner,
      samples_per_group: num(target && target.samples_per_group),
    },
    tests,
  };
}

module.exports = { THRESHOLD, SCHEMA, RULER_ARM, pickRulerArm, checkRuler, evaluate };
