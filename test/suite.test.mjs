import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, link, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { analyze } from '../src/engine.mjs';
import { pinAll, pinOne, runSuite, unpin, reproduceFailure } from '../src/suite.mjs';

const fixture = async name => JSON.parse(await readFile(new URL('../fixtures/' + name + '.json', import.meta.url)));
const [base, bad, fixed, events] = await Promise.all([
  fixture('baseline'), fixture('candidate'), fixture('fixed'), fixture('deliveries'),
]);
const run = promisify(execFile);
const report = analyze(events, base, bad);

test('pinned baseline validates both statuses and exact mapped values', async () => {
  const suite = await pinAll(events, report.rows, 'baseline');
  const broken = await runSuite(events, report.rows, suite);
  assert.equal(broken.failed, 3);
  assert.deepEqual(broken.cases.filter(item => !item.pass).map(item => item.number), [1, 3, 6]);
  assert.deepEqual(broken.cases[0].changedFields, [{ path: 'contact.canMessage', kind: 'value changed' }]);
  const repaired = await runSuite(events, analyze(events, base, fixed).rows, suite);
  assert.equal(repaired.passed, 9);
  assert.equal(repaired.unpinned, 0);
});

test('status-only pin allows an output change and distinguishes unpinned inputs', async () => {
  const suite = await pinOne(events, undefined, 1, report.rows[0].baseline, 'status');
  const result = await runSuite(events, report.rows, suite);
  assert.equal(result.passed, 1);
  assert.equal(result.unpinned, 8);
  assert.equal(unpin(suite, 1), undefined);
});

test('same batch with reordered object keys retains its signature; changed deliveries do not', async () => {
  const suite = await pinAll(events, report.rows, 'baseline');
  const equivalent = events.map(({ headers, body }) => ({ body, headers }));
  assert.equal((await runSuite(equivalent, report.rows, suite)).pinned, 9);
  const changed = structuredClone(events);
  changed[0].body.dnd = true;
  await assert.rejects(() => runSuite(changed, report.rows, suite), /sequence changed/);
  const reordered = [...events.slice(1), events[0]];
  await assert.rejects(() => runSuite(reordered, report.rows, suite), /sequence changed/);
});

test('suite rejects tampered and duplicate pins', async () => {
  const suite = await pinAll(events, report.rows, 'baseline');
  const invalid = structuredClone(suite);
  invalid.expectations[1].number = 1;
  await assert.rejects(() => runSuite(events, report.rows, invalid), /duplicate expected/);
});

test('failure replay preserves deliveries before the first selected regression', async () => {
  const suite = await pinOne(events, undefined, 6, report.rows[5].baseline, 'exact');
  const verdict = await runSuite(events, report.rows, suite);
  const fixture = await reproduceFailure({ version: 2, deliveries: events, baseline: base, candidate: bad, suite }, verdict);
  assert.equal(fixture.deliveries.length, 6);
  assert.deepEqual(fixture.deliveries, events.slice(0, 6));
  const replay = analyze(fixture.deliveries, fixture.baseline, fixture.candidate);
  assert.equal((await runSuite(fixture.deliveries, replay.rows, fixture.suite)).failed, 1);
  const repair = analyze(fixture.deliveries, fixture.baseline, fixed);
  assert.equal((await runSuite(fixture.deliveries, repair.rows, fixture.suite)).passed, 1);
});

test('CLI returns a regression code, writes a repro, and clears the repaired candidate', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'webhook-suite-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../check.mjs', import.meta.url));
  const workspace = fileURLToPath(new URL('../fixtures/demo-workspace.json', import.meta.url));
  const correction = fileURLToPath(new URL('../fixtures/fixed.json', import.meta.url));
  const repro = join(directory, 'repro.json');
  await assert.rejects(() => run(process.execPath, [cli, '--workspace', workspace, '--repro', repro]),
    error => error.code === 1 && /6\/9 pinned checks passed/.test(error.stdout));
  const { stdout } = await run(process.execPath, [cli, '--workspace', repro, '--candidate', correction]);
  assert.match(stdout, /1\/1 pinned checks passed/);
});


test('CLI refuses to overwrite its workspace, a hard-link alias or another output', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-paths-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../check.mjs', import.meta.url));
  const input = join(dir, 'workspace.json');
  const alias = join(dir, 'alias.json');
  const output = join(dir, 'output.json');
  await copyFile(new URL('../fixtures/demo-workspace.json', import.meta.url), input);
  await link(input, alias);
  const original = await readFile(input, 'utf8');
  for (const extra of [['--json', input], ['--repro', alias], ['--json', output, '--repro', output]]) {
    await assert.rejects(run(process.execPath, [cli, '--workspace', input, ...extra]), {
      code: 2, stderr: /Output must use a different file/,
    });
  }
  assert.equal(await readFile(input, 'utf8'), original);
});
