'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadOwnerPlugin } = require('./plugins.js');

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'));
  made.push(dir);
  return dir;
}

test('no owner folder → no plugin', () => {
  const dir = tmp();
  assert.equal(loadOwnerPlugin(dir), null);
});

test('an owner folder is loaded', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'owner'));
  fs.writeFileSync(path.join(dir, 'owner', 'index.js'), "module.exports = { id: 'x' };\n");
  assert.equal(loadOwnerPlugin(dir).id, 'x');
});

test('a broken site plugin fails loudly instead of reading as absent', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'owner'));
  fs.writeFileSync(path.join(dir, 'owner', 'index.js'), "throw new Error('boom');\n");
  assert.throws(() => loadOwnerPlugin(dir), /boom/);
});

