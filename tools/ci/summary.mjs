#!/usr/bin/env node
// tools/ci/summary.mjs <conformance|replay> <log> <run-start-ms>: what a public CI log shows for a deep suite.
// CI logs on a public repository are public, and findings/policy.md says anything that halts or crashes an indexer,
// an SDK or stellar-core is reported privately first. A runner's own output can name the ledger or entry a crash
// happened on (sometimes across two lines), so it is never printed. This prints counts from the suite's structured
// results instead, in a fixed format: nothing in it comes from a ledger, an SDK's message or the log. To see which
// inputs failed, run the suite locally.
// It exits 1 when the run cannot count as the whole suite: no results from this run, results it cannot read (a file
// cut short when the disk filled), a run of only some builds, families or entries, results with nothing in them, or a
// name it does not know. It also exits 1 on any unexpected result. An error is never printed as it is: Node shows
// the offending text of a JSON file that fails to parse, and that text can be a variant id.
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';

const [suite, , start] = process.argv.slice(2);
const since = Number(start) || 0;
const fresh = (f) => existsSync(f) && statSync(f).mtimeMs >= since;
const n = (v) => (Number.isFinite(v) ? v : 0);
// only names this summary knows are printed; anything else stops the gate, since the runner would never write it
const FAMILIES = ['corpus', 'strkey', 'lane-s', 'depth', 'sdk-check', 'sightings']; // conformance/run.mjs ALL
const VERDICTS = ['handled', 'dropped', 'mishandled', 'stalled', 'crashed', 'halted', 'error', 'unsupported']; // replay/harness.mjs
// the builds are the ones with a pinned expectations file in this commit (conformance/expectations/<build>.json)
const BUILDS = readdirSync('conformance/expectations').filter((f) => f.endsWith('.json') && !f.endsWith('.draft.json')).map((f) => f.slice(0, -5)).sort();
const known = (ok) => { if (!ok) stop('its results named a build, family or verdict this summary does not know.'); };
const target = suite === 'replay' ? 'replay-main' : suite;
const stop = (why) => { console.log(`${suite}: ${why} Run make ${target} locally to see why.`); process.exit(1); };
const read = (f) => {
  if (!fresh(f)) stop('no results from this run; it stopped before judging anything.');
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return stop('its results file could not be read (cut short or not JSON).'); }
};

function conformance() {
  const m = read('conformance/.work/matrix.json');
  if (m.whole !== true) stop('this run covered only some builds, families or entries, so it cannot pass the gate.');
  // a whole run has exactly the pinned builds, each with counts for its families: a file that only says whole is no
  // evidence that anything ran
  if (!Array.isArray(m.testees) || !m.testees.length || m.testees.some((t) => !Object.keys(t?.counts ?? {}).length || Object.values(t.counts).some((c) => !Object.keys(c ?? {}).length)))
    stop('its results list no builds with counts, so nothing shows the suite ran.');
  for (const t of m.testees) known(BUILDS.includes(t.name) && Object.keys(t.counts).every((f) => FAMILIES.includes(f)));
  if (m.testees.map((t) => t.name).sort().join() !== BUILDS.join()) stop(`its results cover ${m.testees.length} of the ${BUILDS.length} pinned builds, so it cannot pass the gate.`);
  let unexpected = 0;
  console.log('conformance: results by build and family (pass / known / unexpected / not applicable)');
  for (const t of m.testees ?? []) {
    const parts = Object.entries(t.counts ?? {}).map(([fam, c]) => {
      unexpected += n(c.unexpected);
      return `${fam} ${n(c.pass)}/${n(c.expected)}/${n(c.unexpected)}/${n(c.na)}`;
    });
    console.log(`  ${t.name}: ${parts.join(', ')}${t.depth_max != null ? `, deepest ${n(t.depth_max)} levels` : ''}`);
  }
  // the runner's own total also counts failures outside the family counts (a wrong SDK version, a missing check)
  // whichever is larger, so a total that disagrees with the family counts can never hide a failure
  const total = Math.max(Number.isFinite(m.unexpected) ? m.unexpected : 0, unexpected);
  console.log(total ? `conformance: ${total} unexpected result(s). Run make conformance locally to see which.` : 'conformance: every result as expected.');
  // the runner already exits non-zero here; failing as well keeps the gate red if it ever does not
  if (total) process.exitCode = 1;
}

function replay() {
  const r = read('replay/runs/wallet-backend@main/report.json');
  // a partial run (--entries, --variants) skips the judged-set check, so it says nothing about the corpus as a whole
  if (r.partial !== false) stop('this run judged only some variants, so it cannot pass the gate.');
  // a whole run judged variants, and its verdict counts add up to them: a file that only says partial false is no
  // evidence that anything ran
  const c = r.counts ?? {}, judgedSum = Object.entries(c).filter(([k]) => k !== 'unsupported').reduce((a, [, v]) => a + n(v), 0);
  if (!Number.isInteger(r.judged) || r.judged < 1 || judgedSum !== r.judged || !Array.isArray(r.mismatches) || !Array.isArray(r.errors))
    stop('its results do not show variants judged, so nothing shows the suite ran.');
  known(Object.keys(c).every((k) => VERDICTS.includes(k)) && typeof r.ref === 'string' && /^[0-9a-f]{40}$/.test(r.ref));
  // the pinned expectations say which commit and how many variants a whole run judges (the harness also checks the
  // judged set's hash; this keeps the summary from calling a smaller run complete)
  const exp = JSON.parse(readFileSync('replay/expectations/wallet-backend@main.json', 'utf8'));
  if (r.ref !== exp.ref || r.judged !== exp.judged?.count || n(c.unsupported) !== (exp.unsupported ?? []).length)
    stop('its results do not match the pinned commit and variant count, so it cannot pass the gate.');
  const counts = Object.entries(c).map(([k, v]) => `${n(v)} ${k}`).join(', ');
  console.log(`replay: wallet-backend ${r.ref.slice(0, 12)}, ${r.judged} variants judged`);
  console.log(`  verdicts: ${counts || 'none'}`);
  console.log(`  mismatches with replay/expectations: ${n(r.mismatches?.length)}; harness errors: ${n(r.errors?.length)}`);
  // a harness or adapter error is XDRProof's own failure, but its message can still name a variant, a database or a
  // ledger, and an error session can follow an indexer crash, so only fixed categories and their counts are shown
  const CATS = [['reading or deriving the ledger', /^harness:|derive|decode|native/i], ['the adapter reading the cursor', /cursor/i],
    ['the adapter reading the database', /observe|probe|database|sql|psql/i], ['a time limit', /time ?out|timed out|limit/i]];
  const cats = {};
  for (const x of (r.sessions ?? []).filter((y) => y.verdict === 'error')) {
    const text = [x.error ?? '', ...(x.failures ?? []).filter((f) => f.status === 'error').map((f) => `${f.kind} ${f.got}`)].join(' ');
    const cat = CATS.find(([, re]) => re.test(text))?.[0] ?? 'other';
    cats[cat] = (cats[cat] ?? 0) + 1;
  }
  if (Object.keys(cats).length) console.log(`  harness or adapter errors: ${Object.entries(cats).map(([k, v]) => `${v} while ${k}`).join(', ')}`);
  if (r.harness_peak_rss_bytes) console.log(`  harness peak memory: ${Math.round(r.harness_peak_rss_bytes / 1048576)} MiB`);
  const failed = r.mismatches.length || r.errors.length || n(c.error);
  console.log(failed ? 'replay: run make replay-main locally to see which variants.' : 'replay: every verdict as expected.');
  if (failed) process.exitCode = 1;
}

const run = { conformance, replay }[suite];
if (!run) { console.log('summary: the suite must be conformance or replay.'); process.exit(2); }
// a report with an unexpected shape must not end in Node printing the error with its text either
try { run(); } catch { stop('its results had a shape this summary does not know.'); }
