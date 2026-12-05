'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Client-side binding for code-scanning alerts.
//
// GET /repos/{owner}/{repo}/code-scanning/alerts?pr=N accepts the `pr` query
// parameter and returns HTTP 200 with alerts that are not from that PR. It is
// silently ignored (docs/engineering-notes.md §20). A caller that trusts the
// server-side filter is reading a different object than it names, and the
// response looks perfectly healthy.
//
// So the filter is applied here, on the returned rows, and never assumed.

function alertPr(alert) {
  if (!alert || typeof alert !== 'object') return null;
  const direct = alert.pull_request && alert.pull_request.number;
  if (typeof direct === 'number') return direct;
  const inst = alert.most_recent_instance && alert.most_recent_instance.pull_request;
  if (inst && typeof inst.number === 'number') return inst.number;
  return null;
}

function filterAlertsByPr(alerts, pr) {
  if (!Array.isArray(alerts)) throw new TypeError('filterAlertsByPr expects an array');
  if (!Number.isInteger(pr)) throw new TypeError('filterAlertsByPr expects an integer PR number');
  return alerts.filter((a) => alertPr(a) === pr);
}

module.exports = { alertPr, filterAlertsByPr };
