#!/usr/bin/env node
// ============================================================================
// scripts/_test_sci_sources.mjs — scientific databases in the Recherche pipeline (0.187.0)
// ============================================================================
//
// User request (2026-11-19, « vas y »): the Recherche pipeline queries free
// scientific databases (Ai2 Asta / Semantic Scholar, OpenAlex) with any key kept
// on the server side, checks every cited reference by code (Crossref / OpenAlex),
// blocks the delivery on a missing or inconsistent reference, and offers an
// optional second researcher case (empty = off). This suite protects:
//   1. reference extraction and the lenient comparison (pure);
//   2. search and verification against local fake databases (no real network):
//      merge, rate-limit retry, invented / inconsistent / real references,
//      databases down = « unverifiable », never blocking, offline mode;
//   3. the real engine through dispatch.mjs: bases.md written by the program,
//      an invented reference refused until removed, a run never finished with
//      one, the key never in a prompt, a log, an artefact or the model's env;
//   4. the second researcher: off by default (case empty, step skipped), on
//      with its own case only, never filled by « apply to the empty cases ».
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as Sci from './sci-sources.mjs';
import * as E from './pipeline-engine.mjs';
import { OPT_IN_SLOTS } from './model-reco.mjs';
import { PIPELINES } from './model-pipelines.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const KEY = 'sk-s2-test-0123456789abcdef-SECRET';

// ---------------------------------------------------------------------------
section('1. Références d’un texte, comparaison prudente (pur)');
{
  const md = [
    '# Synthèse',
    '- Wells, D. L., Graham, L., & Hepper, P. G. (2002). « The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter ». https://doi.org/10.1000/REAL.dogs.',
    '- Rao & Callison-Burch (2026), arXiv:2604.03159v2',
    '- Une étude PubMed : https://pubmed.ncbi.nlm.nih.gov/12345678/',
    '- Bowman et al. (2015) « Four seasons in an animal rescue centre; classical music reduced environmental stress in kennelled dogs » (sans identifiant)',
    '- Article de presse « Les chiens préfèrent le reggae selon une enquête » (2017) https://www.bbc.com/news/x',
    '```',
    'doi:10.9999/in.code.block 2020',
    '```',
  ].join('\n');
  const refs = Sci.extractReferences(md);
  ok(refs.length === 4, `4 références : DOI, arXiv, PMID, titre + année ; le lien de presse et le bloc de code ignorés (${refs.map(r => r.doi || r.arxiv || r.pmid || r.title?.slice(0, 20)).join(' | ')})`);
  ok(refs[0].doi === '10.1000/real.dogs' && refs[0].year === 2002 && refs[0].surname === 'Wells' && /influence of auditory/.test(refs[0].title), 'DOI normalisé (casse, point final), année, premier auteur et titre lus');
  ok(refs[1].arxiv === '2604.03159' && refs[2].pmid === '12345678' && refs[3].titleOnly, 'arXiv (version retirée), PMID, référence sans identifiant');
  const rec = { title: 'The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter', authors: ['Deborah L. Wells', 'L. Graham', 'P. G. Hepper'], year: 2002 };
  ok(Sci.compareRecord(refs[0], rec).length === 0, 'référence exacte : aucun problème');
  ok(Sci.compareRecord({ ...refs[0], years: [2019], year: 2019 }, rec).some(p => /année 2019/.test(p)), 'année fausse : signalée');
  ok(Sci.compareRecord({ ...refs[0], text: 'Martin et al. (2002) 10.1000/real.dogs', surname: 'Martin', title: 'Dogs and reggae music in shelters' }, rec).length === 2, 'auteur et titre inventés sur un vrai DOI : signalés');
  ok(Sci.compareRecord({ ...refs[0], title: 'les chiens étaient nettement moins stressés avec la musique' }, rec).length === 0, 'passage cité entre guillemets avec les bons auteurs : pas pris pour un faux titre');
  ok(Sci.compareRecord({ ...refs[0], years: [2010, 2002], year: 2010 }, rec).length === 0, 'une autre année dans la ligne (« depuis 2010 ») : pas un faux positif');
  ok(JSON.stringify(E.basesQueries('## Question\nLes chiens aiment-ils la musique ?\n## Requêtes\n- dogs music shelter stress\n- `canine auditory enrichment`\n## Critères\nx')) === '["dogs music shelter stress","canine auditory enrichment"]', 'requêtes lues dans « ## Requêtes » du cadrage');
  ok(JSON.stringify(E.basesQueries('## Question\nLes chiens aiment-ils la musique ?\n')) === '["Les chiens aiment-ils la musique ?"]', 'sans « ## Requêtes » : la question du cadrage');
  ok(Sci.offlineReason({ ORCH_SCI_OFFLINE: '1' }) && Sci.offlineReason({ DISPATCH_ROOT_FOR_TESTS: 'x' }) && !Sci.offlineReason({ DISPATCH_ROOT_FOR_TESTS: 'x', ORCH_SCI_BASE_URL: 'http://127.0.0.1:1' }) && !Sci.offlineReason({}), 'hors ligne : instance de test et racine de test (sauf fausses bases déclarées)');
}

// ---------------------------------------------------------------------------
// Fake databases (local HTTP server)
// ---------------------------------------------------------------------------
const WORK = { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1000/real.dogs', title: 'The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter',
  publication_year: 2002, authorships: [{ author: { display_name: 'Deborah L. Wells' } }, { author: { display_name: 'L. Graham' } }, { author: { display_name: 'P. G. Hepper' } }],
  abstract_inverted_index: { Classical: [0], music: [1], calmed: [2], dogs: [3] }, best_oa_location: { pdf_url: 'https://example.org/wells2002.pdf' }, cited_by_count: 120 };
const BOWMAN = { id: 'https://openalex.org/W2', doi: 'https://doi.org/10.1000/bowman', title: 'Four seasons in an animal rescue centre; classical music reduced environmental stress for kennelled dogs', publication_year: 2015, authorships: [{ author: { display_name: 'A. Bowman' } }] };
const seen = { s2Keys: [], s2Calls: 0, urls: [] };
let s2Fail = 1;
const fakeDb = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  seen.urls.push(req.url);
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const p = decodeURIComponent(u.pathname);
  if (p === '/openalex/works') {
    const f = u.searchParams.get('filter') || '';
    if (f.startsWith('title.search:')) return json(200, { results: /four seasons/i.test(f) ? [BOWMAN] : [] });
    return json(200, { results: [WORK] });
  }
  if (p.startsWith('/openalex/works/doi:')) return p.toLowerCase().endsWith('10.1000/real.dogs') ? json(200, WORK) : json(404, {});
  if (p === '/openalex/works/pmid:12345678') return json(200, { ...WORK, title: 'Music and heart rate of dogs', doi: null, publication_year: 2020, authorships: [{ author: { display_name: 'Ann Kogan' } }] });
  if (p.startsWith('/openalex/works/')) return json(404, {});
  if (p === '/s2/graph/v1/paper/search') {
    seen.s2Calls++;
    seen.s2Keys.push(req.headers['x-api-key'] || null);
    if (s2Fail-- > 0) { res.writeHead(429, { 'retry-after': '0' }); return res.end(); }
    return json(200, { data: [{ paperId: 'abc', title: 'The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter', year: 2002, externalIds: { DOI: '10.1000/REAL.dogs' }, authors: [{ name: 'D. Wells' }], abstract: 'x' },
      { paperId: 'def', title: 'Canine responses to reggae', year: 2017, externalIds: {}, authors: [{ name: 'N. Evans' }], openAccessPdf: { url: 'https://example.org/evans.pdf' } }] });
  }
  if (p.startsWith('/crossref/works/')) {
    const doi = p.slice('/crossref/works/'.length).toLowerCase();
    if (doi === '10.1000/real.dogs') return json(200, { message: { DOI: '10.1000/real.dogs', title: [WORK.title], author: [{ given: 'Deborah L.', family: 'Wells' }, { given: 'L.', family: 'Graham' }], issued: { 'date-parts': [[2002]] } } });
    return json(404, {});
  }
  if (p === '/crossref/works') return json(200, { message: { items: [] } });
  if (p === '/arxiv/api/query') {
    const id = u.searchParams.get('id_list');
    res.writeHead(200, { 'content-type': 'application/atom+xml' });
    return res.end(id === '2604.03159' ? '<feed><entry><id>http://arxiv.org/abs/2604.03159v1</id><published>2026-04-03T00:00:00Z</published><title>How accurate are citations generated by language models</title><author><name>Delip Rao</name></author><author><name>Chris Callison-Burch</name></author></entry></feed>' : '<feed></feed>');
  }
  if (p.startsWith('/doi/api/handles/')) return p.toLowerCase().endsWith('10.5555/datacite.only') ? json(200, { responseCode: 1 }) : json(404, { responseCode: 100 });
  json(404, {});
});
await new Promise(r => fakeDb.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${fakeDb.address().port}`;
const envOn = { ORCH_SCI_BASE_URL: BASE };

// ---------------------------------------------------------------------------
section('2. Recherche et vérification contre de fausses bases (aucun réseau réel)');
{
  const s = await Sci.searchWorks('dogs music shelter', { limit: 5, keys: { s2: KEY }, env: envOn });
  ok(s.services.openalex === 'ok' && /^ok/.test(s.services.s2), `OpenAlex et Semantic Scholar interrogés (${JSON.stringify(s.services)})`);
  ok(seen.s2Calls >= 2, 'limite de débit (429) de Semantic Scholar : nouvel essai, puis réponse');
  ok(s.results.length === 2 && s.results[0].from.join() === 'openalex,s2' && s.results[0].oaUrl === 'https://example.org/wells2002.pdf' && s.results[0].doi === '10.1000/real.dogs', 'résultats fusionnés par DOI (une étude vue par les deux bases), lien du texte intégral ouvert gardé');
  ok(seen.s2Keys.every(k => k === KEY) && !JSON.stringify(s).includes(KEY) && !Sci.resultsMarkdown([s]).includes(KEY), 'la clé part seulement en en-tête vers Semantic Scholar, jamais dans le résultat');
  ok(/Canine responses to reggae/.test(Sci.resultsMarkdown([s])) && /texte intégral ouvert : https:\/\/example.org\/evans.pdf/.test(Sci.resultsMarkdown([s])), 'bases.md : titre, auteurs, année, DOI, texte intégral ouvert');

  const md = [
    '- Wells, D. L. et al. (2002). « The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter ». https://doi.org/10.1000/real.dogs',
    '- Martin, J. et al. (2019). « Reggae music and kennel stress ». https://doi.org/10.1000/invented.doi',
    '- Smith et al. (2002) « Jazz for dogs » doi:10.1000/real.dogs',
    '- Rao & Callison-Burch (2026) https://arxiv.org/abs/2604.03159',
    '- Rao et al. (2026) https://arxiv.org/abs/2699.99999',
    '- Données hors Crossref : https://doi.org/10.5555/datacite.only',
    '- Bowman et al. (2015) « Four seasons in an animal rescue centre: classical music reduced environmental stress in kennelled dogs »',
    '- Durand et al. (2021) « Une étude entièrement imaginaire sur les chiens mélomanes »',
  ].join('\n');
  const v = await Sci.verifyReferences(md, { env: envOn });
  const badLines = v.bad.map(b => b.line).sort().join();
  ok(badLines === '2,3,5,8', `inventées détectées : DOI inexistant (2), vrai DOI aux auteurs et titre inventés (3), arXiv inexistant (5), titre sans identifiant introuvable (8) — reçu ${badLines} ${JSON.stringify(v.bad)}`);
  ok(v.checked.length === 4 && v.unverifiable.length === 0, `vraies références confirmées : DOI Crossref, arXiv, DOI DataCite (existence), titre + année (${JSON.stringify(v.checked)})`);
  ok(/introuvable/.test(v.bad.find(b => b.line === 2).why) && /incohérente/.test(v.bad.find(b => b.line === 3).why), 'motif clair : introuvable / incohérente');
  ok(/corrige chacune/.test(Sci.refusalText('synthese.md', v)) && /ligne 2/.test(Sci.refusalText('synthese.md', v)), 'texte du refus : chaque référence et quoi faire');

  const down = await Sci.verifyReferences(md, { env: { ORCH_SCI_BASE_URL: 'http://127.0.0.1:9' } });
  ok(down.bad.length === 0 && down.unverifiable.length === 8, `bases injoignables : « non vérifiable », JAMAIS bloquant (${down.bad.length} bloquante(s), ${down.unverifiable.length} non vérifiable(s))`);
  const sd = await Sci.searchWorks('x', { env: { ORCH_SCI_BASE_URL: 'http://127.0.0.1:9' } });
  ok(sd.results.length === 0 && /indisponible/.test(sd.services.openalex) && /indisponible/.test(sd.services.s2), 'recherche, bases injoignables : aucun résultat, raison dite');
  const n0 = seen.urls.length;
  const off = await Sci.verifyReferences(md, { env: { ORCH_SCI_OFFLINE: '1' } });
  ok(off.bad.length === 0 && seen.urls.length === n0, 'hors ligne : aucun appel, rien de bloquant');
}

// ---------------------------------------------------------------------------
section('3. Le vrai moteur : bases.md par le programme, référence inventée bloquante, clé jamais exposée');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sci-'));
fs.mkdirSync(path.join(T, 'logs'));
fs.mkdirSync(path.join(T, 'chef'));
fs.writeFileSync(path.join(T, '.env'), `SEMANTIC_SCHOLAR_API_KEY=${KEY}\n`);
const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  const c = spawn(cmd, args, { ...opts, windowsHide: true });
  let out = '';
  c.stdout?.on('data', d => { out += d; }); c.stderr?.on('data', d => { out += d; });
  c.on('close', code => resolve({ code, out }));
});
const g = (cwd, ...a) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd });
async function repo(name) {
  const dir = path.join(T, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, '.orchestrateur'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
  fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'] }));
  await g(dir, 'init', '-q'); await g(dir, 'add', '-A'); await g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: path.join(T, 'P') }] }));
const routing = (extra = {}) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({ version: 2, history: [], enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES },
  assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, 'recherche.synthetiser': { provider: 'anthropic', model: 'claude-sonnet-5-5' }, ...extra } }, null, 2));
const DUMP = path.join(T, 'prompts.ndjson');
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', ORCH_SCI_BASE_URL: BASE, FAKE_CLAUDE_DUMP_PROMPT: DUMP,
  // In the parent's env on purpose: dispatch.mjs must not pass it to the model.
  SEMANTIC_SCHOLAR_API_KEY: KEY };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'ORCH_SCI_OFFLINE']) delete baseEnv[k];
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
async function play(request, env = {}) {
  await repo('P');
  const n0 = logOf().length;
  const r = await run(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', request, '--pipeline', 'recherche', '--mode', 'complet', '--test', 'bases scientifiques'], { env: { ...baseEnv, ...env } });
  const evs = logOf().slice(n0);
  const id = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const st = id ? JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', id, 'run.json'), 'utf8')) : null;
  return { r, evs, id, st, art: id ? path.join(T, 'P', '.orchestrateur', 'runs', id) : null };
}
const REAL = 'Wells, D. L. et al. (2002). « The influence of auditory stimulation on the behaviour of dogs housed in a rescue shelter ». https://doi.org/10.1000/real.dogs';
const FAKE_REF = 'Martin, J. et al. (2019). « Reggae music and kennel stress ». https://doi.org/10.1000/invented.doi';
{
  routing();
  let x = await play('état de l’art : les chiens aiment-ils la musique ?', { FAKE_PIPE_REFS: JSON.stringify({ synthetiser: [REAL, FAKE_REF] }), FAKE_PIPE_REFS_FIXED: JSON.stringify({ synthetiser: [REAL] }) });
  const syn = x.st?.steps.filter(s => s.id === 'synthetiser') || [];
  ok(x.r.code === 0 && x.st?.status === 'done', `exécution terminée (code ${x.r.code})`, x.r.out.slice(-900));
  ok(fs.existsSync(path.join(x.art, 'bases.md')) && /The influence of auditory stimulation/.test(fs.readFileSync(path.join(x.art, 'bases.md'), 'utf8')), 'bases.md écrit par le programme avant Rechercher, avec de vraies études de la base');
  ok(x.evs.some(e => e.subtype === 'pipeline_bases' && e.results > 0), 'événement « bases scientifiques interrogées » dans le journal du musicien');
  ok(syn[0]?.status === 'refused' && /introuvable/.test(syn[0].why) && /10\.1000\/invented\.doi/.test(syn[0].why) && syn[1]?.status === 'ok', `référence inventée : synthèse refusée (cite la référence), puis acceptée une fois retirée (${syn.map(s => s.status).join(' → ')})`);
  ok(x.evs.some(e => e.subtype === 'pipeline_references' && e.bad === 1) && fs.existsSync(path.join(T, 'logs', 'runs', x.id, `${syn[0]?.key}.references.json`)), 'vérification tracée (événement, fichier de l’étape)');
  ok(x.st.steps.find(s => s.id === 'rechercher-2')?.status === 'skipped' && /second chercheur désactivé/.test(x.st.steps.find(s => s.id === 'rechercher-2').why), 'second chercheur : case vide → étape sautée, en le disant');
  const dumps = fs.readFileSync(DUMP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const rech = dumps.find(d => /PIPELINE_STEP=rechercher\b/.test(d.prompt));
  ok(rech && /bases\.md/.test(rech.prompt) && /sci-search\.mjs/.test(rech.prompt), 'consigne de Rechercher : bases.md et la commande pour d’autres requêtes');
  ok(dumps.some(d => /REFERENCES_VERIFIEES=oui/.test(d.prompt) && /PIPELINE_STEP=recouper\b/.test(d.prompt)), 'consigne de Recouper : les références seront vérifiées par l’orchestrateur');
  ok(!dumps.some(d => d.sciKeyInEnv), 'la clé n’est jamais dans l’environnement du model (alors qu’elle est dans celui du lanceur)');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const leaks = [...walk(path.join(T, 'logs')), ...walk(path.join(T, 'P')).filter(f => !f.includes(`${path.sep}.git${path.sep}`)), DUMP].filter(f => { try { return fs.readFileSync(f, 'utf8').includes(KEY); } catch { return false; } });
  ok(!leaks.length, `clé absente de tout prompt, journal, artefact et dépôt (${leaks.join(', ')})`);
  ok(seen.s2Keys.slice(-1)[0] === KEY, 'la clé du .env de l’orchestrateur a bien servi : en-tête vers Semantic Scholar seulement');

  x = await play('état de l’art : musique et chiens', { FAKE_PIPE_REFS: JSON.stringify({ synthetiser: [REAL, FAKE_REF] }) });
  ok(x.st?.status !== 'done' && x.st.steps.filter(s => s.id === 'synthetiser').every(s => s.status !== 'ok'), `référence inventée jamais corrigée : jamais livrée (état ${x.st?.status}, ${x.st?.steps.filter(s => s.id === 'synthetiser').map(s => s.status).join(' → ')})`, x.r.out.slice(-600));

  x = await play('état de l’art : musique et chiens (bases en panne)', { ORCH_SCI_BASE_URL: 'http://127.0.0.1:9', FAKE_PIPE_REFS: JSON.stringify({ synthetiser: [REAL] }) });
  ok(x.r.code === 0 && x.st?.status === 'done', 'bases injoignables : l’exécution se termine quand même (dégradé proprement)', x.r.out.slice(-600));
  ok(/indisponible/.test(fs.readFileSync(path.join(x.art, 'bases.md'), 'utf8')) && x.evs.some(e => e.subtype === 'pipeline_references' && e.unverifiable > 0 && e.bad === 0), 'panne dite : bases.md « indisponible », références « non vérifiables », rien de bloquant');
}

// ---------------------------------------------------------------------------
section('4. Second chercheur : désactivé par défaut, activé par sa seule case');
{
  ok(E.secondResearcherSkip({}) && E.secondResearcherSkip({ 'recherche.rechercher': { provider: 'anthropic', model: 'claude-opus-5-5' } }), 'case vide : sauté, même si « rechercher » a un model (aucun héritage)');
  ok(E.secondResearcherSkip({ 'recherche.rechercher-2': { provider: 'openai', model: 'gpt-5.6-sol' } }) === null && E.resolveCase({ 'recherche.rechercher-2': { provider: 'openai', model: 'gpt-5.6-sol' } }, ['recherche.rechercher-2']).provider === 'codex', 'gpt-5.6-sol dans la case : étape active, servie par codex');
  const flow = PIPELINES.find(p => p.id === 'recherche').flow.map(s => s.id);
  ok(flow.indexOf('rechercher-2') === flow.indexOf('rechercher') + 1, 'page Models : case « Second chercheur (optionnel) » juste après Rechercher');
  ok(OPT_IN_SLOTS.has('recherche.rechercher-2'), '« Appliquer les suggestions aux étapes vides » ne la remplit jamais');
  const plan = E.planSteps('recherche', { mode: 'complet' });
  const step = plan.find(s => s.id === 'rechercher-2');
  ok(step && step.chain.join() === 'recherche.rechercher-2' && /RIEN d’autre/.test(step.role) && step.checks.references, 'étape : sa propre case seulement, rôle « trouver, jamais rédiger », références vérifiées');
  routing({ 'recherche.rechercher-2': { provider: 'anthropic', model: 'claude-haiku-5-5' } });
  const x = await play('état de l’art : chiens et musique, second chercheur', { FAKE_PIPE_REFS: JSON.stringify({ 'rechercher-2': [REAL] }) });
  const s2 = x.st?.steps.find(s => s.id === 'rechercher-2');
  ok(s2?.status === 'ok' && s2.slot === 'recherche.rechercher-2' && s2.served === 'claude-haiku-5-5' && fs.existsSync(path.join(x.art, 'sources-complement.md')), `case remplie : l’étape tourne sur SON model (${s2?.status}, ${s2?.served})`, x.r.out.slice(-600));
}

fakeDb.close();
if (!process.env.KEEP_T) { try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* Windows lock */ } } else console.log('T=' + T);
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
