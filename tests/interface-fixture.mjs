// ============================================================================
// tests/interface-fixture.mjs — capture scripts for the Interface pipeline's tests
// ============================================================================
//
// Real PNG files without a browser (pngBuffer of design-fixture.mjs), so the
// engine suites stay fast and never depend on Edge:
//   PROJECT_CAPTURE_SCRIPT   the fixture project's own capture command
//                            (`design.capture`): one capture per site/*.html,
//                            phone and desktop — a screen the realisation
//                            wrote is captured under its file name;
//   MAQUETTE_CAPTURE_SCRIPT  the command given to the engine by
//                            ORCH_INTERFACE_MAQUETTE_CAPTURE (tests only): one
//                            capture per page listed in maquette.json.
// The real headless capture of a mockup is checked once, on its own, in
// scripts/_test_interface.mjs.
// ============================================================================

const FIXTURE = JSON.stringify(new URL('./design-fixture.mjs', import.meta.url).href);

export const PROJECT_CAPTURE_SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
import { pngBuffer } from ${FIXTURE};
const out = process.argv[2];
if (process.env.FIXTURE_CAPTURE_FAIL === '1') { console.error('Chrome introuvable (simulé)'); process.exit(3); }
const pages = fs.existsSync('site') ? fs.readdirSync('site').filter(f => f.endsWith('.html')).sort() : [];
for (const [vp, w, h] of [['mobile', 390, 844], ['bureau', 1280, 800]]) {
  fs.mkdirSync(path.join(out, vp), { recursive: true });
  for (const f of pages) fs.writeFileSync(path.join(out, vp, f.replace(/\\.html$/, '') + '.png'), pngBuffer(w, h, [250, 250, 250]));
}
console.log(pages.length * 2 + ' captures');
`;

export const MAQUETTE_CAPTURE_SCRIPT = `import fs from 'node:fs';
import path from 'node:path';
import { pngBuffer } from ${FIXTURE};
const out = process.argv[2];
if (process.env.FIXTURE_MAQUETTE_FAIL === '1') { console.error('navigateur indisponible (simulé)'); process.exit(3); }
const m = JSON.parse(fs.readFileSync('maquette.json', 'utf8'));
for (const [vp, w, h] of [['mobile', 390, 844], ['bureau', 1280, 800]]) {
  fs.mkdirSync(path.join(out, vp), { recursive: true });
  for (const e of m.ecrans) fs.writeFileSync(path.join(out, vp, e.id + '.png'), pngBuffer(w, h, [235, 240, 255]));
}
console.log(m.ecrans.length * 2 + ' captures de la maquette');
`;
