const demos = JSON.parse(document.querySelector('#demo-data').textContent);
const $ = (id) => document.getElementById(id);
const editors = { baseline: $('baseline'), candidate: $('candidate'), events: $('events') };
const contractTabs = [...document.querySelectorAll('[data-editor]')];
let lastReport;
let selected = 1;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function write(name, value) {
  editors[name].value = JSON.stringify(value, null, 2);
}

function message(value, error = false) {
  const status = $('status');
  status.textContent = value;
  status.classList.toggle('error', error);
}

function setOutdated() {
  lastReport = undefined;
  $('download-report').disabled = true;
  $('results').hidden = true;
  message('Inputs changed. Run the comparison to refresh results.');
}

function label(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function pill(status) {
  const tag = element('span', label(status), 'pill');
  if (status === 'accepted') tag.classList.add('good');
  if (['invalid', 'conflict'].includes(status)) tag.classList.add('warning');
  return tag;
}

function editorTab(name, focus = false) {
  for (const tab of contractTabs) {
    const active = tab.dataset.editor === name;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $('panel-' + tab.dataset.editor).hidden = !active;
    if (focus && active) tab.focus();
  }
}

function loadDemo(useFixed = false) {
  write('baseline', demos.baseline);
  write('candidate', useFixed ? demos.fixed : demos.candidate);
  write('events', demos.events);
  editorTab('candidate');
  run();
}

function readContract(name) {
  try { return JSON.parse(editors[name].value); }
  catch { throw new Error(label(name) + ' contract contains invalid JSON.'); }
}

function run() {
  try {
    const events = readEvents(editors.events.value);
    const baseline = readContract('baseline');
    const candidate = readContract('candidate');
    lastReport = analyze(events, baseline, candidate);
    selected = lastReport.rows.find(row => row.comparison !== 'unchanged')?.number ?? 1;
    $('changed-only').checked = false;
    $('download-report').disabled = false;
    draw();
    message('Compared ' + events.length + (events.length === 1 ? ' delivery.' : ' deliveries.'));
  } catch (error) {
    lastReport = undefined;
    $('download-report').disabled = true;
    $('results').hidden = true;
    message(error.message, true);
  }
}

function draw() {
  const { summary, baseline, candidate } = lastReport;
  $('result-caption').textContent = baseline + ' → ' + candidate;
  for (const [id, key] of [
    ['count-deliveries', 'deliveries'], ['count-changed', 'changed'],
    ['count-rejections', 'newRejections'], ['count-acceptances', 'newAcceptances'],
  ]) $(id).textContent = summary[key].toLocaleString();
  $('results').hidden = false;
  drawList();
}

function drawList() {
  if (!lastReport) return;
  const rows = lastReport.rows.filter(row => !$('changed-only').checked || row.comparison !== 'unchanged');
  if (!rows.some(row => row.number === selected)) selected = rows[0]?.number;
  $('visible-count').textContent = rows.length + ' of ' + lastReport.rows.length;
  $('row-list').replaceChildren(...rows.map(row => {
    const item = element('li');
    const button = element('button', undefined, 'delivery');
    button.type = 'button';
    button.dataset.delivery = String(row.number);
    if (row.number === selected) button.setAttribute('aria-current', 'true');
    button.append(element('span', String(row.number).padStart(2, '0'), 'delivery-number'));
    const names = element('span', undefined, 'delivery-status');
    names.append(pill(row.baseline.status), element('span', '→', 'arrow'), pill(row.candidate.status));
    button.append(names, element('span', label(row.comparison), 'comparison ' +
      (row.comparison === 'unchanged' ? 'quiet' : 'flagged')));
    button.addEventListener('click', () => {
      selected = row.number;
      drawList();
      $('row-list').querySelector('[data-delivery="' + row.number + '"]')?.focus();
    });
    item.append(button);
    return item;
  }));
  if (!rows.length) $('row-list').append(element('li', 'No changed deliveries.', 'empty'));
  drawDetail(lastReport.rows.find(row => row.number === selected));
}

function column(name, state) {
  const section = element('section', undefined, 'evidence-column');
  const title = element('h4', name);
  title.append(document.createTextNode(' '), pill(state.status));
  section.append(title);
  if (state.issues.length) {
    const list = element('ul', undefined, 'issues');
    for (const issue of state.issues) {
      const item = element('li');
      item.append(element('code', issue.stage + '.' + issue.path), element('span', issue.message));
      list.append(item);
    }
    section.append(list);
  }
  if (state.output !== null) section.append(element('pre', JSON.stringify(state.output, null, 2)));
  return section;
}

function drawDetail(row) {
  const detail = $('detail');
  detail.replaceChildren();
  if (!row) {
    detail.append(element('p', 'Select a delivery to inspect its evidence.', 'empty'));
    return;
  }
  detail.append(element('h3', 'Delivery ' + row.number + ' · ' + label(row.comparison)));
  if (row.changes.length) {
    const table = element('table', undefined, 'changes');
    const heading = element('thead');
    const header = element('tr');
    for (const title of ['Field', 'Baseline', 'Candidate']) {
      const column = element('th', title);
      column.scope = 'col';
      header.append(column);
    }
    heading.append(header);
    table.append(heading);
    const rows = element('tbody');
    for (const change of row.changes) {
      const line = element('tr');
      const field = element('td');
      field.append(element('code', change.path), element('span', label(change.kind), 'change-type'));
      const before = element('td', Object.hasOwn(change, 'before') ? JSON.stringify(change.before) : 'Missing');
      const after = element('td', Object.hasOwn(change, 'after') ? JSON.stringify(change.after) : 'Missing');
      line.append(field, before, after);
      rows.append(line);
    }
    table.append(rows);
    const wrap = element('div', undefined, 'table-wrap');
    wrap.append(table);
    detail.append(wrap);
  }
  const outcomes = element('div', undefined, 'evidence-grid');
  outcomes.append(column('Baseline', row.baseline), column('Candidate', row.candidate));
  detail.append(outcomes);
}

function download(name, value) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function readFile(input, limit) {
  const file = input.files[0];
  input.value = '';
  if (!file) return null;
  if (file.size > limit) throw new Error('That file exceeds the size limit.');
  return file.text();
}

async function importWorkspace(event) {
  try {
    const workspaceText = await readFile(event.currentTarget, 3_000_000);
    if (workspaceText === null) return;
    const bundle = JSON.parse(workspaceText);
    if (!bundle || bundle.version !== 1) throw new Error('Choose a version 1 Studio workspace.');
    analyze(bundle.deliveries, bundle.baseline, bundle.candidate);
    write('events', bundle.deliveries);
    write('baseline', bundle.baseline);
    write('candidate', bundle.candidate);
    run();
  } catch (error) {
    message('Workspace not opened. ' + error.message, true);
  }
}

$('run').addEventListener('click', run);
$('load-demo').addEventListener('click', () => loadDemo(false));
$('load-fixed').addEventListener('click', () => loadDemo(true));
$('changed-only').addEventListener('change', drawList);
$('workspace-file').addEventListener('change', importWorkspace);
$('payload-file').addEventListener('change', async event => {
  try {
    const contents = await readFile(event.currentTarget, 2_000_000);
    if (contents === null) return;
    readEvents(contents);
    editors.events.value = contents;
    setOutdated();
    editors.events.focus();
  } catch (error) {
    message('Deliveries not opened. ' + error.message, true);
  }
});
$('download-workspace').addEventListener('click', () => {
  try {
    const deliveries = readEvents(editors.events.value);
    const baseline = readContract('baseline');
    const candidate = readContract('candidate');
    analyze(deliveries, baseline, candidate);
    download('webhook-studio-workspace.json', { version: 1, deliveries, baseline, candidate });
  } catch (error) {
    message('Workspace not saved. ' + error.message, true);
  }
});
$('download-report').addEventListener('click', () => {
  if (lastReport) download('webhook-comparison.json', portableReport(lastReport, $('with-payloads').checked));
});
for (const editor of Object.values(editors)) {
  editor.addEventListener('input', setOutdated);
}
contractTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => editorTab(tab.dataset.editor));
  tab.addEventListener('keydown', event => {
    let next;
    if (event.key === 'ArrowLeft') next = (index - 1 + contractTabs.length) % contractTabs.length;
    if (event.key === 'ArrowRight') next = (index + 1) % contractTabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = contractTabs.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    editorTab(contractTabs[next].dataset.editor, true);
  });
});
loadDemo(false);
