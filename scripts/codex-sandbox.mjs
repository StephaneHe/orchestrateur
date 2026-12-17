// Codex sandbox outage (CODEX_SANDBOX_DOWN), recognised from machine output only.
// Pure: shared by dispatch.mjs (turn verdict) and release-check.mjs (refusal).

export const SANDBOX_DOWN_CODE = 'CODEX_SANDBOX_DOWN';

// Anchored at the start of a line: codex's own log or error lines. A model or a
// test report that merely quotes the outage does not match.
const REFUSAL_RE = /^\s*(?:(?:\S+Z\s+)?ERROR codex_core::\S+:\s+error=)?(?:exec_command failed|windows sandbox failed):.*connecting runner pipe-in/m;

/** Does this output hold a command refused because the sandbox is down? */
export const isSandboxRefusal = (text) => REFUSAL_RE.test(String(text || ''));
