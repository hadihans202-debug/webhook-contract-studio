import { readFile, writeFile } from 'node:fs/promises';

const read = file => readFile(new URL(file, import.meta.url), 'utf8');
const [page, css, engine, app] = await Promise.all(
  ['src/page.html', 'src/style.css', 'src/engine.mjs', 'src/app.mjs'].map(read),
);
const demo = {};
for (const [key, file] of Object.entries({
  baseline: 'baseline', candidate: 'candidate', fixed: 'fixed', events: 'deliveries',
})) demo[key] = JSON.parse(await read('fixtures/' + file + '.json'));

const standalone = page
  .replace('/* STUDIO_CSS */', () => css.trim())
  .replace('/* STUDIO_DATA */', () => JSON.stringify(demo).replace(/</g, '\\u003c'))
  .replace('/* STUDIO_JS */', () => '"use strict";\n' +
    engine.replace(/^export (?=function )/gm, '').trim() + '\n' + app.trim());
await writeFile(new URL('index.html', import.meta.url), standalone.trimEnd() + '\n');
