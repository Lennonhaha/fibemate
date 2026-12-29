// SPDX-License-Identifier: GPL-3.0-only
'use strict';
/**
 * Single shape for a 500 response: the client gets a generic message, the
 * error (with its stack) goes to the server log only. Echoing err.message lets
 * internal details (paths, addon state) reach the caller.
 */

function sendInternalError(res, label, err) {
  console.error(label, err);
  res.status(500).json({ error: 'Internal Server Error' });
}

module.exports = { sendInternalError };
