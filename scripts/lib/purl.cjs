// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
// npm package URLs, built the way the purl spec defines them.
//
// Spec: https://github.com/package-url/purl-spec/blob/main/types-doc/npm-definition.md
// The '@' that starts a scope is percent-encoded, and the '/' between scope and
// name stays literal. Encoding the separator instead (%2F) produces a string that
// looks plausible and that scanners reject as an invalid purl, which is how 73
// scoped packages went unscanned (issue #820).

'use strict';

function encodeSegment(s) {
  return encodeURIComponent(s);
}

function npmPurl(name, version) {
  if (typeof name !== 'string' || name.length === 0) throw new TypeError('name is required');
  if (typeof version !== 'string' || version.length === 0) throw new TypeError('version is required');

  const v = encodeSegment(version);
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 2 || slash === name.length - 1) throw new TypeError('scoped name must look like @scope/name: ' + name);
    const scope = name.slice(1, slash);
    const pkg = name.slice(slash + 1);
    if (pkg.includes('/')) throw new TypeError('name must not contain a second slash: ' + name);
    return `pkg:npm/%40${encodeSegment(scope)}/${encodeSegment(pkg)}@${v}`;
  }
  if (name.includes('/')) throw new TypeError('unscoped name must not contain a slash: ' + name);
  return `pkg:npm/${encodeSegment(name)}@${v}`;
}

module.exports = { npmPurl };
