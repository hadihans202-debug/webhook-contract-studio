import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { analyze, readEvents, portableReport, impactGroups } from '../src/engine.mjs';

const fixture = async name => JSON.parse(await readFile(new URL('../fixtures/' + name + '.json', import.meta.url)));
const [baseline, candidate, fixed, events] = await Promise.all([
  fixture('baseline'), fixture('candidate'), fixture('fixed'), fixture('deliveries'),
]);
const sample = (id, stamp, options = {}) => ({
  headers: { deliveryId: id },
  body: {
    type: 'ContactUpdate', id: 'record-1', locationId: 'location-1', dateUpdated: stamp,
    dnd: false, email: 'demo@example.test', ...options,
  },
});
const time = '2026-07-01T08:00:00.000Z';

test('impact groups rank changed fields and link new and removed diagnostics to delivery numbers', () => {
  const report = analyze(events, baseline, candidate);
  const groups = impactGroups(report.rows);
  assert.deepEqual(groups[0], { label: 'contact.canMessage · value changed', numbers: new Set([1, 3]) });
  assert.deepEqual(groups.find(g => g.label.startsWith('New output issue · contact.email')).numbers, new Set([6]));
  assert.deepEqual(groups.find(g => g.label === 'accepted → invalid').numbers, new Set([6]));
  assert.deepEqual(impactGroups(analyze(events, baseline, fixed).rows), []);
  const reverse = analyze(events, candidate, baseline);
  const rejected = reverse.rows[5].baseline;
  rejected.issues.push(...rejected.issues);
  const removed = impactGroups(reverse.rows).filter(g => g.label.startsWith('Removed output issue'));
  assert.deepEqual(removed.map(g => [...g.numbers]), [[6]]);
});

test('example identifies consent inversion separately from new delivery rejection', () => {
  const report = analyze(events, baseline, candidate);
  assert.deepEqual(report.summary, { deliveries: 9, changed: 3, newRejections: 1, newAcceptances: 0 });
  assert.deepEqual(report.rows[0].changes, [{ path: 'contact.canMessage', kind: 'value changed', before: true, after: false }]);
  assert.deepEqual(report.rows[2].changes, [{ path: 'contact.canMessage', kind: 'value changed', before: false, after: true }]);
  assert.equal(report.rows[5].candidate.issues[0].path, 'contact.email');
  assert.equal(report.rows[5].comparison, 'new rejection');
  assert.equal(report.rows[5].baseline.status, 'accepted');
});

test('reference replay distinguishes duplicates, ID conflicts, stale and malformed deliveries', () => {
  const report = analyze(events, baseline, fixed);
  assert.equal(report.summary.changed, 0);
  assert.deepEqual(report.rows.map(({ baseline }) => baseline.status), [
    'accepted', 'duplicate', 'accepted', 'stale', 'conflict', 'accepted', 'invalid', 'invalid', 'duplicate',
  ]);
});

test('failed mappings do not advance a record clock', () => {
  const incoming = [sample('one', time, { phone: 'missing-plus' }), sample('two', '2026-07-01T07:00:00Z')];
  const { rows } = analyze(incoming, baseline, fixed);
  assert.deepEqual(rows.map(({ baseline }) => baseline.status), ['invalid', 'accepted']);
});

test('records from different locations with the same contact ID have separate clocks', () => {
  const incoming = [sample('one', time), sample('two', '2026-07-01T07:00:00Z', { locationId: 'location-2' })];
  assert.deepEqual(analyze(incoming, baseline, fixed).rows.map(({ baseline }) => baseline.status),
    ['accepted', 'accepted']);
});

test('same record timestamp with a different output is explicit conflict', () => {
  const incoming = [sample('one', time), sample('two', time, { dnd: true })];
  assert.equal(analyze(incoming, baseline, fixed).rows[1].candidate.issues[0].code, 'version_conflict');
});

test('relaxing an input type can introduce a new acceptance', () => {
  const tolerant = structuredClone(baseline);
  tolerant.input['body.dnd'].type = 'string';
  const incoming = [sample('one', time, { dnd: 'false' })];
  const report = analyze(incoming, baseline, tolerant);
  assert.equal(report.summary.newAcceptances, 1);
  assert.equal(report.rows[0].candidate.output.contact.canMessage, true);
});

test('input reader supports JSON objects, arrays, BOM and line-numbered JSONL', () => {
  assert.deepEqual(readEvents('\ufeff{"a":1}\r\n\r\n{"b":2}'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(readEvents('  [1, true] '), [1, true]);
  assert.deepEqual(readEvents('{"a":1}'), [{ a: 1 }]);
  assert.throws(() => readEvents('{"a":1}\njson'), /line 2/);
  assert.throws(() => readEvents('[]'), /1 and 1,000/);
});

test('contracts reject overlapping or prototype-sensitive destinations and misspelled options', () => {
  const unsafe = structuredClone(baseline);
  unsafe.map[0].to = 'contact.__proto__.value';
  assert.throws(() => analyze(events, baseline, unsafe), /invalid field path/);
  const overlapping = structuredClone(baseline);
  overlapping.map[0].to = 'contact';
  assert.throws(() => analyze(events, baseline, overlapping), /overlaps/);
  const wrongOption = structuredClone(baseline);
  wrongOption.input['body.id'].requried = true;
  assert.throws(() => analyze(events, baseline, wrongOption), /unknown option/);
});

test('dates preserve milliseconds and reject rollover or extra precision', () => {
  for (const bad of ['2026-02-30T08:00:00Z','2026-07-01T08:00:00.1234Z','2026-07-01T08:00:00+01:00']) {
    assert.equal(analyze([sample('a', bad)], baseline, fixed).rows[0].candidate.status, 'invalid');
  }
  assert.equal(analyze([sample('a', '2026-07-01T08:00:00.1Z')], baseline, fixed).rows[0]
    .candidate.output.updatedAt, '2026-07-01T08:00:00.100Z');
});

test('array source paths, nullable outputs and explicit defaults work independently', () => {
  const contract = {
    name: 'Array projection',
    input: { 'items.0.name': { type: 'string', required: true } },
    output: { name: { type: 'string', required: true }, quantity: { type: 'integer', required: true },
      hint: { type: 'string', nullable: true, required: true } },
    map: [{ from: 'items.0.name', to: 'name', op: 'trim' }, { from: 'units', to: 'quantity', op: 'integer', default: '2' },
      { from: 'note', to: 'hint', default: null }],
  };
  const event = { items: [{ name: '  Ada  ' }] };
  assert.deepEqual(analyze([event], contract, contract).rows[0].candidate.output,
    { name: 'Ada', quantity: 2, hint: null });
});

test('reports omit source, values and identifiers unless output values are requested', () => {
  const analysis = analyze(events, baseline, candidate);
  const report = portableReport(analysis);
  const compact = JSON.stringify(report);
  assert.doesNotMatch(compact, /example.customer|contact-42|evt-001/);
  assert.ok(report.rows.every(row => !Object.hasOwn(row.baseline, 'output') &&
    !Object.hasOwn(row.candidate, 'output') && row.changes.every(change =>
      !Object.hasOwn(change, 'before') && !Object.hasOwn(change, 'after'))));
  assert.match(compact, /contact.canMessage/);
  assert.match(JSON.stringify(portableReport(analysis, true)), /example.customer/);
});


test('literal dots in copied keys get their own impact group', () => {
  const contract = field => ({
    name: field,
    input: { before: { type: 'object' }, after: { type: 'object' } },
    output: { data: { type: 'object', required: true } },
    map: [{ from: field, to: 'data' }],
  });
  const before = { 'a.b': 1, a: { b: 10 } };
  const samples = [
    { before, after: { ...before, 'a.b': 2 } },
    { before, after: { ...before, a: { b: 11 } } },
  ];
  const result = analyze(samples, contract('before'), contract('after'));
  assert.deepEqual(impactGroups(result.rows), [
    { label: 'data["a.b"] · value changed', numbers: new Set([1]) },
    { label: 'data.a.b · value changed', numbers: new Set([2]) },
  ]);
});
