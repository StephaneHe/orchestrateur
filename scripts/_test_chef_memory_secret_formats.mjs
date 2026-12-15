#!/usr/bin/env node
// Protects: common secret formats beyond the named-assignment and already recognised tokens
// (OpenAI key, GitLab token, npm token, JWT, password inside a connection URL) are caught by
// findSecrets of the chef memory backup, while ordinary prose and plain URLs are not (user
// request 2026-12-16, « inclure les fichiers dans un git privé »). Imports the shipped module.
// Fictitious values, assembled in pieces so this file holds no secret-looking literal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findSecrets } from './chef-memory-backup.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-formats-'));
const filler = (n) => 'Ab3dE5gH7jK9mN1pQ4sT6vX8zC2fL0rW'.repeat(3).slice(0, n);
const cases = {
  openai: `key sk-${'proj'}-${filler(40)}`,
  gitlab: `glp${'at'}-${filler(20)}`,
  npm: `np${'m'}_${filler(36)}`,
  jwt: `eyJ${filler(20)}.eyJ${filler(24)}.${filler(30)}`,
  dburl: `postgres://user:${['pa', 'ss', 'w0rd', 'Xy'].join('')}@db.internal:5432/app`,
};
const clean = {
  prose: 'The key to a good plan is a short list; sk-learn is a library and npm is a tool.',
  url: 'see https://example.com/docs and postgres://db.internal:5432/app for the layout',
  email: 'write to someone@example.com about the token ring topology',
};
try {
  const pairs = [];
  for (const [name, text] of Object.entries({ ...cases, ...clean })) {
    const p = path.join(tmp, `${name}.md`);
    fs.writeFileSync(p, `note\n${text}\n`);
    pairs.push([p, `${name}.md`]);
  }
  const flagged = findSecrets(pairs).map((f) => f);
  const names = (list) => list.map((x) => path.basename(Array.isArray(x) ? x[0] : x, '.md')).sort();
  const got = names(flagged);
  assert.deepEqual(got, Object.keys(cases).sort(), `flagged: ${JSON.stringify(got)}`);
  console.log('chef-memory-secret-formats: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
