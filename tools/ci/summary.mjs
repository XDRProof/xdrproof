#!/usr/bin/env node
// tools/ci/summary.mjs <conformance|replay> <log> <run-start-ms>: what a public CI log shows for a deep suite.
// CI logs on a public repository are public, and findings/policy.md says anything that halts or crashes an indexer,
// an SDK or stellar-core is reported privately first. A runner's own output can name the ledger or entry a crash
// happened on (sometimes across two lines), so it is never printed. This prints counts from the suite's structured
// results instead, in a fixed format: nothing in it comes from a ledger, an SDK's message or the log. To see which
// inputs failed, run the suite locally.
// It exits 1 when the run cannot count as the whole suite: no results from this run, results it cannot read (a file
// cut short when the disk filled), or a run of only some builds, families or entries. An error is never printed as
// it is: Node shows the offending text of a JSON file that fails to parse, and that text can be a variant id.
import { readFileSync, existsSync, statSync } from 'node:fs';

const [suite, , start] = process.argv.slice(2);
const since = Number(start) || 0;
const fresh = (f) => existsSync(f) && statSync(f).mtimeMs >= since;
const n = (v) => (Number.isFinite(v) ? v : 0);
const target = suite === 'replay' ? 'replay-main' : suite;
const stop = (why) => { console.log(`${suite}: ${why} Run make ${target} locally to see why.`); process.exit(1); };
const read = (f) => {
  if (!fresh(f)) stop('no results from this run; it stopped before judging anything.');
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return stop('its results file could not be read (cut short or not JSON).'); }
};

function conformance() {
  const m = read('conformance/.work/matrix.json');
  if (m.whole !== true) stop('this run covered only some builds, families or entries, so it cannot pass the gate.');
  let unexpected = 0;
  console.log('conformance: results by build and family (pass / known / unexpected / not applicable)');
  for (const t of m.testees ?? []) {
    const parts = Object.entries(t.counts ?? {}).map(([fam, c]) => {
      unexpected += n(c.unexpected);
      return `${fam} ${n(c.pass)}/${n(c.expected)}/${n(c.unexpected)}/${n(c.na)}`;
    });
    console.log(`  ${String(t.name).replace(/[^\w.@-]/g, '?')}: ${parts.join(', ')}${t.depth_max != null ? `, deepest ${n(t.depth_max)} levels` : ''}`);
  }
  // the runner's own total also counts failures outside the family counts (a wrong SDK version, a missing check)
  const total = Number.isFinite(m.unexpected) ? m.unexpected : unexpected;
  console.log(total ? `conformance: ${total} unexpected result(s). Run make conformance locally to see which.` : 'conformance: every result as expected.');
}

function replay() {
  const r = read('replay/runs/wallet-backend@main/report.json');
  // a partial run (--entries, --variants) skips the judged-set check, so it says nothing about the corpus as a whole
  if (r.partial !== false) stop('this run judged only some variants, so it cannot pass the gate.');
  const counts = Object.entries(r.counts ?? {}).map(([k, v]) => `${n(v)} ${String(k).replace(/[^a-z_-]/gi, '?')}`).join(', ');
  console.log(`replay: wallet-backend ${String(r.ref ?? '').replace(/[^0-9a-f]/g, '').slice(0, 12)}, ${n(r.judged)} variants judged`);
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
  console.log(r.mismatches?.length || r.errors?.length ? 'replay: run make replay-main locally to see which variants.' : 'replay: every verdict as expected.');
}

const run = { conformance, replay }[suite];
if (!run) { console.log('summary: the suite must be conformance or replay.'); process.exit(2); }
// a report with an unexpected shape must not end in Node printing the error with its text either
try { run(); } catch { stop('its results had a shape this summary does not know.'); }
