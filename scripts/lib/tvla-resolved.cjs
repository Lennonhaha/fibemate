// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * #951 resolved effect-floor verdict.
 *
 * Pure so both the fixture controls and the live gate call the same rule. The
 * shape check runs before any arithmetic: a missing or non-finite input must
 * throw, not produce a number. Callers print "NO CONCLUSION PRODUCED" and exit
 * non-zero when this throws.
 *
 * `effect` is the untrimmed mean difference in nanoseconds. `noiseFloor` is
 * z * se_control (z = 4.5) for the control-group mean difference. `deltaMin` is
 * the smallest effect this arm claims it can detect. When the gate runs the
 * harness three times it uses the maximum noise floor across the runs. `t` is
 * the trimmed statistic and `tWelch` the untrimmed reference.
 *
 * Decision (2026-12-17 review, the "both-breach requires a floor" rule; #1050
 * adds the control term to `resolved`):
 *
 *   both statistics breach AND effect >= max(noiseFloor, deltaMin)  -> FAIL
 *   both statistics breach AND effect <  noiseFloor                 -> INCONCLUSIVE
 *                                                                     (insufficient-resolution)
 *   both statistics breach, noiseFloor <= effect < deltaMin, control crossed 4.5
 *                                                                   -> INCONCLUSIVE
 *                                                                     (control-crossing)
 *   both statistics breach, noiseFloor <= effect < deltaMin, clean control
 *                                                                   -> PASS (C1:
 *                                                                     significance
 *                                                                     without the
 *                                                                     policy magnitude)
 *   exactly one statistic breaches                                  -> INCONCLUSIVE
 *                                                                     (estimator-conflict)
 *   neither breaches, effect >= threshold                           -> INCONCLUSIVE
 *                                                                     (ambiguous-effect)
 *   neither breaches, control crossed 4.5                           -> INCONCLUSIVE
 *                                                                     (control-crossing)
 *   neither breaches, clean control, host cannot resolve delta_min  -> INCONCLUSIVE
 *                                                                     (insufficient-resolution)
 *   otherwise                                                       -> PASS
 *
 * The earlier draft made "both statistics breach" sufficient for FAIL. That
 * bypassed the floor: two statistics can breach on a sub-noise effect when the
 * sample count is large. A noisy control is a *flag*, not a veto, once the
 * effect clears the threshold: noise must not turn a real FAIL into
 * INCONCLUSIVE either.
 *
 * #1050: `resolved` is `noise_floor < delta_min AND control |t| < 4.5`. The
 * control condition belongs to resolution, not to a side flag: on the hosted
 * runner ctAdd+ctSub reported noise_floor 5.57 ns < delta_min 25 ns while its
 * control crossed 4.5 (11.7444), so a run that only compared the floor called
 * the instrument resolved when its own control said it was not. A both-breach
 * run below delta_min with a crossed control is therefore INCONCLUSIVE
 * (control-crossing), not PASS.
 *
 * The mutation options (dropDeltaMin, forceResolved, ignoreControl) exist only
 * so the fixture controls can prove they would catch a deleted term. Production
 * callers must not pass them.
 */

'use strict';

const REQUIRED = ['effect', 'noiseFloor', 'deltaMin', 't', 'tWelch'];
const STAT_THRESHOLD = 4.5;

const REASON = {
  RUNNER_ENVIRONMENT: 'runner-environment',
  INSUFFICIENT_RESOLUTION: 'insufficient-resolution',
  ESTIMATOR_CONFLICT: 'estimator-conflict',
  CONTROL_CROSSING: 'control-crossing',
  AMBIGUOUS_EFFECT: 'ambiguous-effect',
  UNSPECIFIED: 'unspecified',
};

function resolvedVerdict(input, opts = {}) {
  for (const key of REQUIRED) {
    if (input == null || input[key] === undefined || input[key] === null) {
      throw new Error(`SHAPE: missing ${key}`);
    }
    if (!Number.isFinite(input[key])) throw new Error(`SHAPE: ${key} is not finite`);
  }
  if (input.effect < 0 || input.noiseFloor < 0) throw new Error('SHAPE: effect and noiseFloor must be >= 0');
  if (input.deltaMin <= 0) throw new Error('SHAPE: deltaMin must be > 0');
  if (input.t < 0 || input.tWelch < 0) throw new Error('SHAPE: t and tWelch must be >= 0');

  const statThreshold = Number.isFinite(input.statThreshold) ? input.statThreshold : STAT_THRESHOLD;
  // The harness reduces each statistic by majority-of-runs. When the caller has
  // those counts it must pass them (a median can hide a non-majority breach on
  // an even run count); otherwise a single value is judged directly.
  const tFail = typeof input.tFail === 'boolean' ? input.tFail : input.t > statThreshold;
  const wFail = typeof input.wFail === 'boolean' ? input.wFail : input.tWelch > statThreshold;
  const bothBreach = tFail && wFail;
  const oneBreach = tFail !== wFail;
  const noisyControl = Number.isFinite(input.controlMax) && input.controlMax > statThreshold;
  // #1050: a crossed control means the host was not in a state to resolve
  // anything, so it fails `resolved` as directly as a thin floor does.
  const controlOk = opts.ignoreControl ? true : !noisyControl;

  const deltaMin = opts.dropDeltaMin ? 0 : input.deltaMin;
  const threshold = Math.max(input.noiseFloor, deltaMin);
  const resolved = opts.forceResolved ? true : input.noiseFloor < input.deltaMin && controlOk;

  let verdict;
  let reason;
  let reasonCode = null;

  if (bothBreach && input.effect >= threshold) {
    verdict = 'FAIL';
    reason = 'both statistics breach and the effect clears the threshold';
  } else if (bothBreach && input.effect < input.noiseFloor) {
    // Significance without a visible effect. Neither PASS (nothing was
    // resolved) nor FAIL (the effect is inside the noise).
    verdict = 'INCONCLUSIVE';
    reason = 'both statistics breach but the effect is below the noise floor';
    reasonCode = REASON.INSUFFICIENT_RESOLUTION;
  } else if (bothBreach && !controlOk) {
    // Below delta_min, but the control crossed 4.5: the instrument did not show
    // it could resolve this run, so the sub-delta_min PASS is not earned.
    verdict = 'INCONCLUSIVE';
    reason = 'both statistics breach below delta_min but the control group crossed the threshold';
    reasonCode = REASON.CONTROL_CROSSING;
  } else if (bothBreach) {
    // noiseFloor <= effect < deltaMin: the measurement is resolved, but the
    // effect is smaller than the policy minimum (control C1).
    verdict = 'PASS';
    reason = 'below delta_min and delta_min is resolvable';
  } else if (oneBreach) {
    verdict = 'INCONCLUSIVE';
    reason = 'the two statistics disagree: one breaches and the other does not';
    reasonCode = REASON.ESTIMATOR_CONFLICT;
  } else if (input.effect >= threshold) {
    verdict = 'INCONCLUSIVE';
    reason = 'the effect clears the threshold but neither statistic is significant';
    reasonCode = REASON.AMBIGUOUS_EFFECT;
  } else if (!controlOk) {
    verdict = 'INCONCLUSIVE';
    reason = 'the control group crossed the statistic threshold and no signal is significant';
    reasonCode = REASON.CONTROL_CROSSING;
  } else if (!resolved) {
    verdict = 'INCONCLUSIVE';
    reason = 'below threshold but delta_min is not resolvable here';
    reasonCode = REASON.INSUFFICIENT_RESOLUTION;
  } else {
    verdict = 'PASS';
    reason = 'below threshold and delta_min is resolvable';
  }

  // #960 candidate 4: `noisyControl` stays a boolean because callers already
  // read it, and `noiseState` states the same fact as a label. It is derived
  // from the control crossing only: it never changes `verdict`, `reasonCode`
  // or the caller's exit code. `unknown` is reserved for callers whose inputs
  // failed the shape check (they never reach this function).
  return {
    verdict,
    reason,
    reasonCode,
    threshold,
    resolved,
    bothBreach,
    tFail,
    wFail,
    noisyControl,
    noiseState: noisyControl ? 'control-noisy' : 'clean',
  };
}

/** Output contract: every number that produced the verdict, or no verdict. */
function formatResolvedLine(arm, input, result) {
  const n = (v) => String(Number(v.toFixed(3)));
  const extras = [];
  if (result.reasonCode) extras.push(`reason=${result.reasonCode}`);
  if (result.noisyControl) extras.push('noisy_control=true');
  return `arm=${arm} effect=${n(input.effect)}ns noise_floor=${n(input.noiseFloor)}ns delta_min=${n(
    input.deltaMin,
  )}ns t=${n(input.t)} t_welch=${n(input.tWelch)} resolved=${result.resolved} verdict=${result.verdict}${
    extras.length ? ` ${extras.join(' ')}` : ''
  }`;
}

module.exports = { REQUIRED, STAT_THRESHOLD, REASON, resolvedVerdict, formatResolvedLine };
