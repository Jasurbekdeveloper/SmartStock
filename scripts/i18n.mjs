#!/usr/bin/env node
// Translations live in 4 files: src/assets/i18n/{uz,uz-cyrillic,ru,en}.json.
//
//   node scripts/i18n.mjs set <key> <uz> <uz-cyrillic> <ru> <en>   add or replace one key in all 4
//   node scripts/i18n.mjs add <file.json>                          many keys: { "a.b": { "uz": "…", "uz-cyrillic": "…", "ru": "…", "en": "…" } }
//   node scripts/i18n.mjs get <key>                                show a key in all 4
//   node scripts/i18n.mjs check                                    same keys everywhere, and every 'x.y' | translate in the app exists
//
// `set`/`add` refuse to overwrite an existing key unless --force is given.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DIR = 'src/assets/i18n';
const LANGS = ['uz', 'uz-cyrillic', 'ru', 'en'];
const file = (lang) => join(DIR, `${lang}.json`);
const load = (lang) => JSON.parse(readFileSync(file(lang), 'utf8'));
const save = (lang, data) => writeFileSync(file(lang), JSON.stringify(data, null, 2) + '\n');

function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}
function setPath(obj, key, value) {
  const parts = key.split('.');
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    if (cur[p] === undefined) cur[p] = {};
    if (typeof cur[p] !== 'object') throw new Error(`"${key}": "${p}" is already a text, not a section`);
    cur = cur[p];
  }
  cur[parts.at(-1)] = value;
}
function flat(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flat(v, key, out);
    else out.set(key, v);
  }
  return out;
}
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(html|ts)$/.test(name) && !name.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

function applyEntries(entries, force) {
  const data = Object.fromEntries(LANGS.map((l) => [l, load(l)]));
  for (const [key, values] of Object.entries(entries)) {
    for (const lang of LANGS) {
      const text = values[lang];
      if (typeof text !== 'string' || !text.trim()) throw new Error(`"${key}": no ${lang} text`);
      if (getPath(data[lang], key) !== undefined && !force) throw new Error(`"${key}" already exists in ${lang} (use --force to replace)`);
    }
  }
  for (const [key, values] of Object.entries(entries)) for (const lang of LANGS) setPath(data[lang], key, values[lang]);
  for (const lang of LANGS) save(lang, data[lang]);
  console.log(`ok: ${Object.keys(entries).length} key(s) in ${LANGS.length} files`);
}

export function check() {
  const maps = Object.fromEntries(LANGS.map((l) => [l, flat(load(l))]));
  const all = new Set(LANGS.flatMap((l) => [...maps[l].keys()]));
  const problems = [];
  for (const lang of LANGS) for (const key of all) if (!maps[lang].has(key)) problems.push(`${lang}: missing "${key}"`);
  const used = /'([a-zA-Z][\w-]*(?:\.[\w-]+)+)'\s*\|\s*translate/g;
  for (const f of walk('src/app')) {
    for (const m of readFileSync(f, 'utf8').matchAll(used)) if (!maps.uz.has(m[1])) problems.push(`${f}: "${m[1]}" is not in uz.json`);
  }
  return problems;
}

const [cmd, ...args] = process.argv.slice(2);
const force = args.includes('--force');
const rest = args.filter((a) => a !== '--force');
try {
  if (cmd === 'set') {
    const [key, ...texts] = rest;
    if (!key || texts.length !== 4) throw new Error('usage: set <key> <uz> <uz-cyrillic> <ru> <en>');
    applyEntries({ [key]: Object.fromEntries(LANGS.map((l, i) => [l, texts[i]])) }, force);
  } else if (cmd === 'add') {
    applyEntries(JSON.parse(readFileSync(rest[0], 'utf8')), force);
  } else if (cmd === 'get') {
    for (const lang of LANGS) console.log(`${lang.padEnd(12)} ${JSON.stringify(getPath(load(lang), rest[0]))}`);
  } else if (cmd === 'check') {
    const problems = check();
    problems.forEach((p) => console.log(p));
    console.log(problems.length ? `${problems.length} problem(s)` : 'ok: all 4 files match');
    process.exitCode = problems.length ? 1 : 0;
  } else {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).join('\n'));
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
}
