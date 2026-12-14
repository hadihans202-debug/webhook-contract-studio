const missing = Symbol('missing');
export const jsonObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const types = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'datetime']);
const operations = new Set(['copy', 'trim', 'lower', 'integer', 'boolean', 'not', 'phone', 'utc']);
const restricted = new Set(['__proto__', 'prototype', 'constructor']);

function checkKeys(object, allowed, label) {
  if (!jsonObject(object)) throw new Error(label + ' must be an object.');
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) throw new Error(label + ' has an unknown option: ' + key + '.');
  }
}

function pathSegments(path, label, write = false) {
  if (typeof path !== 'string' || path.length > 160) throw new Error(label + ' must be a field path.');
  const parts = path.split('.');
  if (parts.length > 12 || parts.some(part => !/^[A-Za-z_][A-Za-z0-9_-]*$|^(?:0|[1-9]\d*)$/.test(part) ||
      restricted.has(part) || (write && /^\d/.test(part)))) {
    throw new Error(label + ' is an invalid field path: ' + path + '.');
  }
  return parts;
}

function read(object, parts) {
  let value = object;
  for (const part of parts) {
    if ((!jsonObject(value) && !Array.isArray(value)) || !Object.hasOwn(value, part)) return missing;
    value = value[part];
  }
  return value;
}

function assign(object, parts, value) {
  let parent = object;
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(parent, part)) parent[part] = {};
    parent = parent[part];
  }
  parent[parts.at(-1)] = value;
}

function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return null;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return null;
  const normalized = value.replace(/(?:\.(\d{1,3}))?Z$/, (_match, fractional) =>
    '.' + (fractional ?? '').padEnd(3, '0') + 'Z');
  return normalized === time.toISOString() ? time : null;
}

function hasType(value, type) {
  if (type === 'datetime') return utc(value) !== null;
  if (type === 'number') return Number.isFinite(value);
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return jsonObject(value);
  return typeof value === type;
}

function specifications(values, label) {
  if (!jsonObject(values) || !Object.keys(values).length || Object.keys(values).length > 80) {
    throw new Error(label + ' needs between 1 and 80 field specifications.');
  }
  return Object.entries(values).map(([path, rule]) => {
    const parts = pathSegments(path, label);
    checkKeys(rule, ['type', 'required', 'nullable', 'enum'], label + ' / ' + path);
    if (!types.has(rule.type)) throw new Error(label + ' / ' + path + ' has an unknown type.');
    for (const key of ['required', 'nullable']) {
      if (Object.hasOwn(rule, key) && typeof rule[key] !== 'boolean') {
        throw new Error(label + ' / ' + path + ' ' + key + ' must be a boolean.');
      }
    }
    if (Object.hasOwn(rule, 'enum') && (!Array.isArray(rule.enum) || !rule.enum.length ||
        rule.enum.length > 50 || ['object', 'array'].includes(rule.type) ||
        rule.enum.some(value => !hasType(value, rule.type)))) {
      throw new Error(label + ' / ' + path + ' enum must hold values of its declared scalar type.');
    }
    return { ...rule, path, parts };
  });
}

function compileContract(contract) {
  checkKeys(contract, ['name', 'input', 'output', 'map', 'delivery'], 'Contract');
  if (typeof contract.name !== 'string' || !contract.name.trim() || contract.name.length > 90) {
    throw new Error('Contract needs a name between 1 and 90 characters.');
  }
  if (!Array.isArray(contract.map) || !contract.map.length || contract.map.length > 80) {
    throw new Error('Map needs between 1 and 80 rules.');
  }
  const input = specifications(contract.input, 'Input');
  const output = specifications(contract.output, 'Output');
  const paths = new Set();
  const map = contract.map.map((rule, index) => {
    const label = 'Map rule ' + (index + 1);
    checkKeys(rule, ['from', 'to', 'op', 'default'], label);
    const from = pathSegments(rule.from, label + ' source');
    const to = pathSegments(rule.to, label + ' destination', true);
    const op = rule.op ?? 'copy';
    if (!operations.has(op)) throw new Error(label + ' has an unknown operation.');
    if ([...paths].some(path => path === rule.to || path.startsWith(rule.to + '.') || rule.to.startsWith(path + '.'))) {
      throw new Error(label + ' overlaps another destination: ' + rule.to + '.');
    }
    paths.add(rule.to);
    return { ...rule, op, fromParts: from, toParts: to };
  });

  let delivery;
  if (contract.delivery !== undefined) {
    const rule = contract.delivery;
    checkKeys(rule, ['id', 'aggregate', 'clock'], 'Delivery rules');
    if (!Array.isArray(rule.aggregate) || !rule.aggregate.length || rule.aggregate.length > 5 ||
        new Set(rule.aggregate).size !== rule.aggregate.length) {
      throw new Error('Delivery rules require 1–5 unique aggregate fields.');
    }
    delivery = {
      id: { path: rule.id, parts: pathSegments(rule.id, 'Delivery ID') },
      clock: { path: rule.clock, parts: pathSegments(rule.clock, 'Delivery clock') },
      aggregate: rule.aggregate.map(path => ({ path, parts: pathSegments(path, 'Aggregate key') })),
    };
  }
  return { name: contract.name, input, output, map, delivery };
}

function changedValue(value, op) {
  switch (op) {
    case 'copy':
      return structuredClone(value);
    case 'trim':
    case 'lower':
      if (typeof value !== 'string') throw new Error('Expected text for normalization.');
      return op === 'lower' ? value.trim().toLowerCase() : value.trim();
    case 'integer': {
      const output = typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()) ? Number(value.trim()) : value;
      if (!Number.isSafeInteger(output)) throw new Error('Expected a safe integer or integer text.');
      return output;
    }
    case 'boolean':
    case 'not': {
      const source = typeof value === 'string' ? value.trim().toLowerCase() : value;
      if (![true, false, 'true', 'false'].includes(source)) throw new Error('Expected true or false.');
      const boolean = source === true || source === 'true';
      return op === 'not' ? !boolean : boolean;
    }
    case 'phone': {
      const output = typeof value === 'string' ? value.trim().replace(/[ ().-]/g, '') : '';
      if (!/^\+[1-9]\d{7,14}$/.test(output)) throw new Error('Expected an international phone number beginning with +.');
      return output;
    }
    case 'utc': {
      const result = utc(value);
      if (!result) throw new Error('Expected a valid UTC date-time ending in Z.');
      return result.toISOString();
    }
    default:
      throw new Error('Unknown mapping operation.');
  }
}

function issue(stage, path, code, message) {
  return { stage, path, code, message };
}

function validate(value, fields, stage) {
  const errors = [];
  for (const field of fields) {
    const candidate = read(value, field.parts);
    if (candidate === missing) {
      if (field.required) errors.push(issue(stage, field.path, 'required', 'Required field is missing.'));
    } else if (!(candidate === null && field.nullable)) {
      if (!hasType(candidate, field.type)) {
        errors.push(issue(stage, field.path, 'type', 'Expected ' + field.type + '.'));
      } else if (field.enum && !field.enum.includes(candidate)) {
        errors.push(issue(stage, field.path, 'enum', 'Value is outside the allowed set.'));
      }
    }
  }
  return errors;
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (jsonObject(value)) {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function deliveryKeys(value, delivery) {
  const errors = [];
  function identifier(field) {
    const entry = read(value, field.parts);
    if ((typeof entry !== 'string' || !entry.trim() || entry.length > 300) && !Number.isSafeInteger(entry)) {
      errors.push(issue('delivery', field.path, 'id', 'Expected a nonempty string or safe integer identifier.'));
    }
    return entry;
  }
  const id = identifier(delivery.id);
  const aggregate = delivery.aggregate.map(identifier);
  const time = utc(read(value, delivery.clock.parts));
  if (!time) errors.push(issue('delivery', delivery.clock.path, 'clock', 'Expected a valid UTC timestamp.'));
  return { id, aggregate, time: time?.getTime(), errors };
}

function result(status, issues, output = null) {
  return { status, issues, output };
}

function applyContract(contract, events) {
  const ledger = new Map();
  const versions = new Map();
  return events.map(event => {
    if (!jsonObject(event)) return result('invalid', [issue('input', '$', 'object', 'Delivery must be a JSON object.')]);
    const inputErrors = validate(event, contract.input, 'input');
    if (inputErrors.length) return result('invalid', inputErrors);

    const keys = contract.delivery && deliveryKeys(event, contract.delivery);
    if (keys?.errors.length) return result('invalid', keys.errors);
    const identity = keys && canonical(keys.id);
    const fingerprint = keys && canonical(event);
    if (ledger.has(identity)) {
      const same = ledger.get(identity) === fingerprint;
      return result(same ? 'duplicate' : 'conflict', [
        issue('delivery', contract.delivery.id.path, same ? 'duplicate' : 'id_reuse',
          same ? 'This delivery was already accepted.' : 'The delivery ID was reused with different content.'),
      ]);
    }

    const output = {};
    const mapErrors = [];
    for (const rule of contract.map) {
      let value = read(event, rule.fromParts);
      if (value === missing) {
        if (!Object.hasOwn(rule, 'default')) continue;
        value = rule.default;
      }
      try {
        assign(output, rule.toParts, changedValue(value, rule.op));
      } catch (error) {
        mapErrors.push(issue('map', rule.to, 'transform', error.message));
      }
    }
    const errors = [...mapErrors, ...validate(output, contract.output, 'output')];
    if (errors.length) return result('invalid', errors);
    if (keys) {
      const recordKey = canonical(keys.aggregate);
      const version = versions.get(recordKey);
      if (version?.time > keys.time) {
        return result('stale', [issue('delivery', contract.delivery.clock.path, 'stale',
          'An accepted delivery for this record has a later timestamp.')]);
      }
      const outputSignature = canonical(output);
      if (version?.time === keys.time) {
        const same = version.signature === outputSignature;
        if (same) ledger.set(identity, fingerprint);
        return result(same ? 'duplicate' : 'conflict', [
          issue('delivery', contract.delivery.clock.path, same ? 'duplicate_version' : 'version_conflict',
            same ? 'The same record version already produced this output.' : 'The same record timestamp produced a different output.'),
        ]);
      }
      ledger.set(identity, fingerprint);
      versions.set(recordKey, { time: keys.time, signature: outputSignature });
    }
    return result('accepted', [], output);
  });
}

export function compareOutput(before, after, prefix = '') {
  if (jsonObject(before) && jsonObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap(key => compareOutput(
      Object.hasOwn(before, key) ? before[key] : missing,
      Object.hasOwn(after, key) ? after[key] : missing,
      /^[A-Za-z_][A-Za-z0-9_-]*$|^(?:0|[1-9]\d*)$/.test(key)
        ? (prefix ? prefix + '.' : '') + key
        : prefix + '[' + JSON.stringify(key) + ']',
    ));
  }
  if (before === missing) return [{ path: prefix, kind: 'added', after }];
  if (after === missing) return [{ path: prefix, kind: 'removed', before }];
  if (canonical(before) === canonical(after)) return [];
  return [{ path: prefix, kind: hasType(before, 'object') !== hasType(after, 'object') ||
      Array.isArray(before) !== Array.isArray(after) || typeof before !== typeof after || (before === null) !== (after === null)
    ? 'type changed' : 'value changed', before, after }];
}

function comparison(before, after) {
  if (before.status !== after.status) {
    if (before.status === 'accepted') return 'new rejection';
    if (after.status === 'accepted') return 'new acceptance';
    return 'handling changed';
  }
  if (canonical(before.issues) !== canonical(after.issues)) return 'diagnostics changed';
  return 'unchanged';
}

export function readEvents(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Enter a JSON object, array, or newline-delimited JSON.');
  if (text.length > 2_000_000) throw new Error('Use a batch smaller than 2 MB.');
  const raw = text.replace(/^\uFEFF/, '');
  let events;
  try {
    const value = JSON.parse(raw);
    events = Array.isArray(value) ? value : [value];
  } catch {
    events = raw.split(/\r?\n/).flatMap((line, index) => {
      if (!line.trim()) return [];
      try { return [JSON.parse(line)]; }
      catch { throw new Error('Invalid JSON on line ' + (index + 1) + '.'); }
    });
  }
  if (!events.length || events.length > 1000) throw new Error('Use between 1 and 1,000 deliveries.');
  return events;
}

export function analyze(events, baseline, candidate) {
  if (!Array.isArray(events) || !events.length || events.length > 1000) throw new Error('Use between 1 and 1,000 deliveries.');
  const definitions = [baseline, candidate].map((contract, index) => {
    try { return compileContract(contract); }
    catch (error) { throw new Error((index ? 'Candidate' : 'Baseline') + ': ' + error.message); }
  });
  const [before, after] = definitions;
  const reference = applyContract(before, events);
  const proposed = applyContract(after, events);
  const rows = reference.map((original, index) => {
    const updated = proposed[index];
    const changes = original.status === 'accepted' && updated.status === 'accepted'
      ? compareOutput(original.output, updated.output) : [];
    return {
      number: index + 1,
      comparison: changes.length ? 'output changed' : comparison(original, updated),
      baseline: original, candidate: updated, changes,
    };
  });
  return {
    baseline: before.name, candidate: after.name, rows,
    summary: {
      deliveries: rows.length,
      changed: rows.filter(row => row.comparison !== 'unchanged').length,
      newRejections: rows.filter(row => row.comparison === 'new rejection').length,
      newAcceptances: rows.filter(row => row.comparison === 'new acceptance').length,
    },
  };
}

// Group by affected delivery, even if several rules emit the same diagnostic.
export function impactGroups(rows) {
  const groups = new Map();
  function track(label, number) {
    if (!groups.has(label)) groups.set(label, new Set());
    groups.get(label).add(number);
  }
  for (const { number, baseline, candidate, changes, comparison } of rows) {
    if (comparison === 'unchanged') continue;
    for (const { path, kind } of changes) track(path + ' · ' + kind, number);
    const before = new Set(baseline.issues.map(canonical));
    const after = new Set(candidate.issues.map(canonical));
    for (const [side, other, action] of [[candidate, before, 'New'], [baseline, after, 'Removed']]) {
      for (const issue of side.issues) {
        if (!other.has(canonical(issue))) {
          track(action + ' ' + issue.stage + ' issue · ' + issue.path + ' · ' + issue.message, number);
        }
      }
    }
    if (baseline.status !== candidate.status) track(baseline.status + ' → ' + candidate.status, number);
  }
  return Array.from(groups, ([label, numbers]) => ({ label, numbers }))
    .sort((a, b) => b.numbers.size - a.numbers.size);
}

export function portableReport(report, includePayloads = false) {
  if (includePayloads) return { version: 1, ...report };
  const compact = ({ status, issues }) => ({ status, issues });
  return { version: 1, ...report, rows: report.rows.map(row => ({
    ...row, baseline: compact(row.baseline), candidate: compact(row.candidate),
    changes: row.changes.map(({ path, kind }) => ({ path, kind })),
  })) };
}
