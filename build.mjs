import { readFile, writeFile } from 'node:fs/promises';
import { analyze } from './src/engine.mjs';
import { pinAll } from './src/suite.mjs';

const read = file => readFile(new URL(file, import.meta.url), 'utf8');
const [page, css, engine, suite, app] = await Promise.all(
  ['src/page.html', 'src/style.css', 'src/engine.mjs', 'src/suite.mjs', 'src/app.mjs'].map(read),
);
const demo = {};
for (const [key, file] of Object.entries({
  baseline: 'baseline', candidate: 'candidate', fixed: 'fixed', events: 'deliveries',
})) demo[key] = JSON.parse(await read('fixtures/' + file + '.json'));

const comparison = analyze(demo.events, demo.baseline, demo.candidate);
demo.suite = await pinAll(demo.events, comparison.rows, 'baseline');
const workspace = {
  version: 2, deliveries: demo.events, baseline: demo.baseline, candidate: demo.candidate, suite: demo.suite,
};
await writeFile(new URL('fixtures/demo-workspace.json', import.meta.url), JSON.stringify(workspace, null, 2) + '\n');

const standalone = page
  .replace('/* STUDIO_CSS */', () => css.trim())
  .replace('/* STUDIO_DATA */', () => JSON.stringify(demo).replace(/</g, '\\u003c'))
  .replace('/* STUDIO_JS */', () => '"use strict";\n' +
    engine.replace(/^export (?=(?:async )?function |const )/gm, '').trim() + '\n' +
    suite.replace(/^import .*;\s*$/gm, '').replace(/^export (?=(?:async )?function )/gm, '').trim() + '\n' +
    app.trim());
await writeFile(new URL('index.html', import.meta.url), standalone.trimEnd() + '\n');
