// _test_apk_version.mjs — protects the update check of the Android app
// (0.183.0, user request 2026-11-16: « rajoutes dans l'application Orchestrateur
// une vérification de mise à jour disponible »). The server must report the
// version the PUBLISHED APK really carries (scripts/apk-version.mjs, read inside
// the APK), and GET /api/app-update must expose it without any secret.
//
// APKs are built here (zip + binary manifest), in a temporary folder: every
// encoding met in real builds (UTF-8 / UTF-16 string pools, with and without
// resource map, stored / deflated entry, typed string / raw value).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { manifestXml, zip, buildApk } from '../tests/apk-fixture.mjs';
import { readApkVersion, parseBinaryManifest, createApkVersionCache, appUpdateView } from './apk-version.mjs';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass++; console.log(`  ✓ ${label}`); };

// Real aapt2 layout: resource-mapped attribute names first, versionName typed string.
const S1 = ['versionCode', 'versionName', 'android', 'http://schemas.android.com/apk/res/android', '', 'package', 'manifest', '1.11.0-debug', 'com.orchestrateur.debug'];
const manifest1 = manifestXml({
  strings: S1, utf8: true, resIds: [0x0101021b, 0x0101021c], manifestIdx: 6,
  attrs: [
    { ns: 3, name: 0, type: 0x10, data: 40 },
    { ns: 3, name: 1, raw: 7, type: 0x03, data: 7 },
    { name: 5, raw: 8, type: 0x03, data: 8 },
  ],
});
// Older layout: UTF-16 pool, no resource map, hex int, name only in the raw value.
const S2 = ['manifest', 'package', 'versionCode', 'versionName', 'com.example.app', '2.3.4'];
const manifest2 = manifestXml({
  strings: S2, utf8: false, resIds: null, manifestIdx: 0,
  attrs: [
    { name: 1, raw: 4, type: 0x03, data: 4 },
    { name: 2, type: 0x11, data: 0x1f },
    { name: 3, raw: 5, type: 0x03, data: 0xffffffff },
  ],
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-version-'));
try {
  console.log('1. binary manifest');
  ok(JSON.stringify(parseBinaryManifest(manifest1)) === JSON.stringify({ packageName: 'com.orchestrateur.debug', versionName: '1.11.0-debug', versionCode: 40 }), 'UTF-8 pool + resource map: package, name and code read');
  const m2 = parseBinaryManifest(manifest2);
  ok(m2.versionCode === 31 && m2.versionName === '2.3.4' && m2.packageName === 'com.example.app', 'UTF-16 pool, no resource map, hex code read');
  assert.throws(() => parseBinaryManifest(Buffer.from('<manifest/>')), /binary XML/); pass++; console.log('  ✓ text XML refused');

  console.log('2. APK file');
  const apk1 = path.join(tmp, 'deflated.apk');
  fs.writeFileSync(apk1, zip([{ name: 'classes.dex', data: Buffer.alloc(5000, 7), deflate: true }, { name: 'AndroidManifest.xml', data: manifest1, deflate: true }]));
  ok(readApkVersion(apk1).versionCode === 40, 'deflated manifest found after another entry');
  const apk2 = path.join(tmp, 'stored.apk');
  fs.writeFileSync(apk2, zip([{ name: 'AndroidManifest.xml', data: manifest2, deflate: false }]));
  ok(readApkVersion(apk2).versionName === '2.3.4', 'stored manifest read');
  const noManifest = path.join(tmp, 'other.apk');
  fs.writeFileSync(noManifest, zip([{ name: 'a.txt', data: Buffer.from('x'), deflate: false }]));
  assert.throws(() => readApkVersion(noManifest), /missing/); pass++; console.log('  ✓ archive without manifest refused');
  const built = path.join(tmp, 'built.apk');
  fs.writeFileSync(built, buildApk({ versionName: '9.8.7', versionCode: 987 }));
  ok(readApkVersion(built).versionCode === 987, 'shared fixture (HTTP route test) builds a readable APK');

  console.log('3. cache and route body');
  const info = createApkVersionCache();
  const latest = path.join(tmp, 'latest.apk');
  fs.copyFileSync(apk2, latest);
  ok(info(latest).versionCode === 31, 'first read');
  fs.copyFileSync(apk1, latest);
  fs.utimesSync(latest, new Date(), new Date(Date.now() + 5000));
  ok(info(latest).versionCode === 40, 'a new publication is seen (size/mtime key)');
  ok(info(path.join(tmp, 'absent.apk')).missing === true, 'absent APK = not published');
  const view = appUpdateView('orchestrateur', info(latest));
  ok(view.published && view.versionName === '1.11.0-debug' && view.versionCode === 40 && view.packageName === 'com.orchestrateur.debug', 'view: version, code, package');
  ok(view.download === '/downloads/orchestrateur/apk' && typeof view.size === 'number' && view.publishedAt, 'view: download path, size, date');
  ok(Object.keys(view).every((k) => ['app', 'download', 'published', 'versionName', 'versionCode', 'packageName', 'size', 'publishedAt'].includes(k)), 'view: no other field (no secret, no path on disk)');
  const absent = appUpdateView('x', info(path.join(tmp, 'absent.apk')));
  ok(absent.published === false && absent.versionCode === null, 'view: not published');
  fs.writeFileSync(path.join(tmp, 'broken.apk'), 'not a zip');
  const broken = appUpdateView('x', info(path.join(tmp, 'broken.apk')));
  ok(broken.published && broken.versionCode === null && /unreadable/.test(broken.error), 'view: unreadable APK says so');
  // The route itself (server wiring) is covered by the HTTP journey `app-update`.
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${pass} checks passed`);
