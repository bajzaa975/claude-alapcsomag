'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../bajzi');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const page = read('docs/ROUTING.md').trimEnd();

test('routing help tracks the released plugin and uses plain Markdown', () => {
  const version = JSON.parse(read('.claude-plugin/plugin.json')).version;
  assert.match(page, /^# .+/);
  assert.equal(page.split('\n').slice(0, 5).find(line => line.startsWith('Plugin version:')), `Plugin version: ${version}`);
  assert.doesNotMatch(page, /<\/?[a-z][^>]*>|<!|<\?/i);
});

test('each level has one short, populated table', () => {
  const sections = page.split(/^## /m).slice(1);
  for (let level = 0; level <= 3; level++) {
    const matches = sections.filter(s => new RegExp(`^Level ${level}\\b`).test(s));
    assert.equal(matches.length, 1, `Level ${level}`);
    const tables = matches[0].match(/(?:^\|.*\|[ \t]*(?:\n|$))+/gm) || [];
    assert.equal(tables.length, 1, `Level ${level} table`);
    const rows = tables[0].trim().split('\n');
    assert.ok(rows.length >= 3);
    const width = rows[0].split('|').length - 2;
    assert.ok(width >= 3 && width <= 4);
    for (const row of rows) assert.equal(row.split('|').length - 2, width, row);
    assert.match(rows[1], /^\|(?:\s*:?-{3,}:?\s*\|)+$/);
  }
  for (const row of page.match(/^\|.*$/gm) || []) assert.ok(row.split('|').length <= 6, row);
});

test('critical builds start high and reproducible debugging reaches the main session at Level 0', () => {
  const l0 = page.split('## Level 0')[1].split('## ')[0];
  assert.match(l0, /^\| Full build \| [^|]*high for critical builds[^|]*\|/m);
  assert.match(l0, /^\| Debug a reproducible failure \| Sonnet high \| Fresh Sonnet, then Opus, then main session \|/m);
});

test('the default Level 3 main waits for other unavailable GLM steps', () => {
  assert.match(page, /Level 3 with GPT[^.]*queue[^.]*or park/i);
});

test('routing help matches the current rules fingerprint', () => {
  const hash = createHash('sha256');
  for (const name of ['DAY-RUN-RULES.md', 'SAVER-L1.md', 'SAVER-RULES.md', 'SAVER-L3-CLAUDE.md', 'GPT-SESSION.md', 'SAVER-USE.md']) {
    hash.update(name + '\n').update(read('skills/mode/' + name));
  }
  const line = `Rules fingerprint: ${hash.digest('hex')}`;
  assert.equal(page.split('\n').at(-1), line, `Check the page against the changed rules, then update the last line to: ${line}`);
});
