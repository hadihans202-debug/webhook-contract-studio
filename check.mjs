#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { checkOutputPaths } from './src/paths.mjs';
import { analyze } from './src/engine.mjs';
import { reproduceFailure, runSuite } from './src/suite.mjs';

try {
  const { values } = parseArgs({ options: {
    workspace: { type: 'string' }, candidate: { type: 'string' }, json: { type: 'string' },
    repro: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node check.mjs --workspace FILE [--candidate FILE] [--json FILE] [--repro FILE]');
  } else {
    if (!values.workspace) throw new Error('Provide a saved workspace with --workspace FILE.');
    await checkOutputPaths([values.workspace, values.candidate], [values.json, values.repro]);
    const workspace = JSON.parse(await readFile(values.workspace, 'utf8'));
    if (workspace?.version !== 2 || !workspace.suite) throw new Error('Use a version 2 workspace with pinned expectations.');
    if (values.candidate) workspace.candidate = JSON.parse(await readFile(values.candidate, 'utf8'));
    const comparison = analyze(workspace.deliveries, workspace.baseline, workspace.candidate);
    const verdict = await runSuite(workspace.deliveries, comparison.rows, workspace.suite);
    for (const row of verdict.cases.filter(item => !item.pass)) {
      const detail = row.changedFields.map(field => field.path + ' (' + field.kind + ')').join(', ');
      console.log('FAIL delivery ' + row.number + ' · ' + (detail || 'expected ' + row.expected + ', got ' + row.actual));
    }
    console.log(verdict.passed + '/' + verdict.pinned + ' pinned checks passed. ' + verdict.unpinned + ' unpinned.');
    if (values.json) await writeFile(values.json, JSON.stringify(verdict, null, 2) + '\n');
    if (values.repro && verdict.failed) {
      const repro = await reproduceFailure(workspace, verdict);
      await writeFile(values.repro, JSON.stringify(repro, null, 2) + '\n');
    }
    process.exitCode = verdict.failed ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
