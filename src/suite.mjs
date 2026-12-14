import { canonical, compareOutput, jsonObject } from './engine.mjs';

const verdicts = ['accepted', 'invalid', 'duplicate', 'stale', 'conflict'];

async function sequenceDigest(events) {
  if (!Array.isArray(events) || !events.length || events.length > 1000) {
    throw new Error('A suite needs between 1 and 1,000 deliveries.');
  }
  const text = new TextEncoder().encode(canonical(events));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', text);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function expectationOf(number, outcome, mode) {
  if (!Number.isInteger(number) || number < 1 || !verdicts.includes(outcome?.status)) {
    throw new Error('Choose a delivery with a valid expected outcome.');
  }
  if (!['status', 'exact'].includes(mode)) throw new Error('Choose status only or status and output.');
  const output = mode === 'exact' && outcome.status === 'accepted' ? structuredClone(outcome.output) : undefined;
  return { number, status: outcome.status, ...(output === undefined ? {} : { output }) };
}

function validateSuite(suite, count) {
  if (!jsonObject(suite) || suite.version !== 1 || !/^[a-f0-9]{64}$/.test(suite.sequence ?? '') ||
      !Array.isArray(suite.expectations) || !suite.expectations.length || suite.expectations.length > count) {
    throw new Error('Invalid version 1 regression suite.');
  }
  const used = new Set();
  for (const item of suite.expectations) {
    if (!jsonObject(item) || !Number.isInteger(item.number) || item.number < 1 || item.number > count ||
        used.has(item.number) || !verdicts.includes(item.status) ||
        (Object.hasOwn(item, 'output') && (item.status !== 'accepted' || !jsonObject(item.output)))) {
      throw new Error('Invalid or duplicate expected delivery outcome.');
    }
    used.add(item.number);
  }
}

export async function pinAll(events, rows, side, mode = 'exact') {
  if (!['baseline', 'candidate'].includes(side) || events.length !== rows.length) {
    throw new Error('Compare the current deliveries before pinning expected outcomes.');
  }
  const suite = {
    version: 1,
    sequence: await sequenceDigest(events),
    expectations: rows.map(row => expectationOf(row.number, row[side], mode)),
  };
  validateSuite(suite, events.length);
  return suite;
}

export async function pinOne(events, previous, number, outcome, mode) {
  const sequence = await sequenceDigest(events);
  if (previous) {
    validateSuite(previous, events.length);
    if (previous.sequence !== sequence) throw new Error('Deliveries changed. Start a new suite or restore the original sequence.');
  }
  const pinned = expectationOf(number, outcome, mode);
  const retained = (previous?.expectations ?? []).filter(item => item.number !== number);
  const suite = { version: 1, sequence, expectations: [...retained, pinned].sort((a, b) => a.number - b.number) };
  validateSuite(suite, events.length);
  return suite;
}

export function unpin(suite, number) {
  const expectations = suite?.expectations.filter(item => item.number !== number);
  return expectations?.length ? { ...suite, expectations } : undefined;
}

export async function runSuite(events, rows, suite) {
  const sequence = await sequenceDigest(events);
  if (suite?.sequence !== sequence) {
    throw new Error('The delivery sequence changed. Restore it or clear the suite and pin the new expectations.');
  }
  validateSuite(suite, events.length);
  if (rows.length !== events.length) throw new Error('The comparison does not match the delivery count.');
  const cases = suite.expectations.map(item => {
    const current = rows[item.number - 1].candidate;
    const paths = item.status === 'accepted' && current.status === 'accepted' && Object.hasOwn(item, 'output')
      ? compareOutput(item.output, current.output).map(({ path, kind }) => ({ path, kind })) : [];
    return {
      number: item.number, expected: item.status, actual: current.status,
      checksOutput: Object.hasOwn(item, 'output'),
      changedFields: paths,
      pass: item.status === current.status && !paths.length,
    };
  });
  const passed = cases.filter(item => item.pass).length;
  return { passed, failed: cases.length - passed, pinned: cases.length, unpinned: events.length - cases.length, cases };
}

export async function reproduceFailure(workspace, verdict) {
  const first = verdict.cases.find(item => !item.pass);
  if (!first) throw new Error('No failing check to reproduce.');
  const deliveries = workspace.deliveries.slice(0, first.number);
  const expected = workspace.suite.expectations.find(item => item.number === first.number);
  return {
    version: 2, deliveries, baseline: workspace.baseline, candidate: workspace.candidate,
    suite: { version: 1, sequence: await sequenceDigest(deliveries), expectations: [structuredClone(expected)] },
  };
}
