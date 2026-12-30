// SPDX-License-Identifier: GPL-3.0-only
// Negative control for issue #591 Option B (codeql-alert-gate).
// Intentionally vulnerable to js/sql-injection (security_severity_level high).
// Throwaway branch only: this file must never be merged into main.
'use strict';

const express = require('express');
const mysql = require('mysql');

const app = express();
const pool = mysql.createPool(getConfig());

function getConfig() {
  return {
    host: '127.0.0.1',
    user: 'negctl',
    database: 'negctl',
  };
}

app.get('/negctl/books/:author', function handler(req, res) {
  const author = req.params.author;
  pool.getConnection(function (err, connection) {
    connection.query(
      'SELECT * FROM `books` WHERE `author` = ' + author,
      function (error, results) {
        connection.release();
        if (error) {
          res.status(500).end(String(error));
          return;
        }
        res.json(results);
      }
    );
  });
});

module.exports = app;
