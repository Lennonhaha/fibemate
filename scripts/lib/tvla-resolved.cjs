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
 * z * se_control (z = 4.5) for the control-group mean difference. `deltaMin` is the smallest
 * effect this arm claims it can detect. When the gate runs the harness three
 * times it uses the maximum noise floor across the runs. `t` is the trimmed statistic and
 * `tWelch` the untrimmed reference; both must clear 4.5 before a visible
 * effect is called a leak.
 *
 * The mutation options exist only so the fixture controls can prove they would
 * catch a deleted term. Production callers must not pass them.
 */

'use strict';

const REQUIRED = ['effect', 'noiseFloor', 'deltaMin', 't', 'tWelch'];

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

  const deltaMin = opts.dropDeltaMin ? 0 : input.deltaMin;
  const threshold = Math.max(input.noiseFloor, deltaMin);
  const resolved = opts.forceResolved ? true : input.noiseFloor < input.deltaMin;

  let verdict;
  let reason;
  if (input.effect > threshold) {
    if (input.t > 4.5 && input.tWelch > 4.5) {
      verdict = 'FAIL';
      reason = 'above threshold with both statistics';
    } else {
      verdict = 'INCONCLUSIVE';
      reason = 'above threshold but statistics disagree or are not significant';
    }
  } else if (resolved) {
    verdict = 'PASS';
    reason = 'below threshold and delta_min is resolvable';
  } else {
    verdict = 'INCONCLUSIVE';
    reason = 'below threshold but delta_min is not resolvable here';
  }
  return { verdict, reason, threshold, resolved };
}

/** Output contract: every number that produced the verdict, or no verdict. */
function formatResolvedLine(arm, input, result) {
  const n = (v) => String(Number(v.toFixed(3)));
  return `arm=${arm} effect=${n(input.effect)}ns noise_floor=${n(input.noiseFloor)}ns delta_min=${n(
    input.deltaMin,
  )}ns t=${n(input.t)} t_welch=${n(input.tWelch)} resolved=${result.resolved} verdict=${result.verdict}`;
}

module.exports = { REQUIRED, resolvedVerdict, formatResolvedLine };
