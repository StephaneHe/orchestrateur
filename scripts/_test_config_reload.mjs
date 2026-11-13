#!/usr/bin/env node
// ============================================================================
// scripts/_test_config_reload.mjs — a hot reload of config.json refreshes every
// top-level key, and the server never writes config.json by a plain rename
// ============================================================================
//
// User request (2026-11-12), verbatim: « demandes lui de faire une revue
// complète du projet orchestrateur (version dev peut-être ?) et de faire des
// améliorations ou corrections dans le code et l'UI ».
//
// Found by that review: the reload refreshed `projects`, `conductor` and `ui`
// only. `defaults` stayed as at boot, and the next write of the server put the
// stale values back on disk (the rollback `"defaults": {"maxParallel": 1}`,
// documented « sans redémarrage », could be undone by one click).
//
//   node scripts/_test_config_reload.mjs
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { topLevelSync, RECONCILED_KEYS } from './config-reload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };
const apply = (current, parsed) => {
  const { set, remove } = topLevelSync(current, parsed);
  return Object.fromEntries(Object.entries({ ...current, ...set }).filter(([k]) => !remove.includes(k)));
};

console.log('\n── 1. Clés relues');
{
  const boot = Object.freeze({ projects: [{ name: 'a' }], conductor: 'chef', ui: { tts: true },
    defaults: Object.freeze({ maxParallel: 2, model: 'm1' }), old: 1 });
  const disk = { projects: [{ name: 'b' }], conductor: 'autre', ui: {}, defaults: { maxParallel: 1, model: 'm1' }, added: { x: 1 } };
  const r = topLevelSync(boot, disk);
  ok(r.set.defaults?.maxParallel === 1, 'defaults modifié sur le disque est relu', JSON.stringify(r));
  ok(r.set.added?.x === 1 && r.remove.join() === 'old', 'clé ajoutée relue, clé retirée du fichier retirée', JSON.stringify(r));
  ok(RECONCILED_KEYS.every(k => !(k in r.set) && !r.remove.includes(k)), 'projects, conductor et ui restent au rapprochement du serveur');
  const after = apply(boot, disk);
  ok(after.defaults.maxParallel === 1 && after.projects[0].name === 'a' && !('old' in after) && boot.defaults.maxParallel === 2,
    'appliqué : la valeur du disque est celle que le serveur réécrira ; l’entrée n’est pas modifiée');
  const same = topLevelSync(boot, { ...boot, defaults: { maxParallel: 2, model: 'm1' } });
  ok(!Object.keys(same.set).length && !same.remove.length, 'fichier identique : rien à faire');
  const evil = topLevelSync({}, JSON.parse('{"__proto__": {"polluted": 1}, "constructor": 2, "defaults": {}}'));
  ok(Object.keys(evil.set).join() === 'defaults' && ({}).polluted === undefined, 'clés dangereuses ignorées');
}

console.log('\n── 2. Branchement dans le serveur');
{
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const reload = src.slice(src.indexOf('function reloadConfigFromDisk()'), src.indexOf('// Fast path: react within'));
  ok(/topLevelSync\(config, parsed\)/.test(reload) && /config\[k\] = v/.test(reload) && /delete config\[k\]/.test(reload), 'reloadConfigFromDisk applique topLevelSync');
  const writer = src.slice(src.indexOf('function atomicWriteJson('), src.indexOf('function atomicWriteJson(') + 400);
  ok(/writeFileAtomic\(filePath/.test(writer) && !/renameSync/.test(writer), 'atomicWriteJson renomme avec nouveaux essais');
  ok(!/writeFileSync\(CONFIG_PATH/.test(src), 'aucune écriture directe de config.json');
}

console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} réussis, ${fail} échoués`);
process.exitCode = fail ? 1 : 0;
