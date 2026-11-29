// Stable codes of the known pause / failure causes (engine, verify-job, lane
// delivery). The registry is failure-codes.json; documented in
// docs/claude/failure-codes.md. Pure apart from reading the registry once.
// The patterns read machine output only, never the user's text.

import fs from 'node:fs';

export const FAILURE_CODES = Object.freeze(JSON.parse(fs.readFileSync(new URL('./failure-codes.json', import.meta.url), 'utf8')).codes);

/** Code of a cause known to a source ('engine' | 'lane' | 'verify'), or null (unknown cause). */
export function codeFor(source, key) {
  return Object.keys(FAILURE_CODES).find(c => FAILURE_CODES[c].match?.[source]?.includes(key)) || null;
}

const TEMP_BUSY_RE = [
  /\b(?:EBUSY|ENOTEMPTY|EPERM)\b[^\n]{0,100}?\b(?:rmdir|unlink|rm|scandir|lstat)\b[^\n]{0,300}?[\\/]+(?:Temp|tmp)[\\/]+/i,
  /\bWinError (?:32|145)\b[^\n]{0,300}?[\\/]+(?:Temp|tmp)[\\/]+/i,
];
const PASSED_LINE_RE = /^\s*(?:✔|✓|ok\b|PASS)/;
// A failure of its own (assertion, a script's ✗ line): the busy folder is then only a cleanup warning.
const OTHER_FAILURE_RE = /\bAssertionError\b|\bERR_ASSERTION\b|^\s*✗\s/;

/**
 * Is a temporary directory Windows refused to remove the cause of this red output?
 * False when another failure shows beside it: retrying would hide a real red.
 */
export function isTempDirBusy(output) {
  const lines = String(output || '').split('\n').filter(l => !PASSED_LINE_RE.test(l));
  const busy = (l) => TEMP_BUSY_RE.some(re => re.test(l));
  if (lines.some(l => OTHER_FAILURE_RE.test(l) && !busy(l))) return false;
  return TEMP_BUSY_RE.some(re => re.test(lines.join('\n')));
}

/** Code of an engine pause: the test output first, then the diagnosed kind. */
export function engineCode({ kind, testOutput = null }) {
  return isTempDirBusy(testOutput) ? 'TEMP_DIR_BUSY' : codeFor('engine', kind);
}

/** The lines a message starts with; empty for an unknown cause. */
export function codeHead(code) {
  const c = FAILURE_CODES[code];
  return c ? `${code} — ${c.cause}\nRemède : ${c.remedy} (tranché par : ${c.decider})` : '';
}
