// api.<domain> told every caller "x-powered-by: Express" (security read S12): a free fingerprint
// for anyone matching the server to a known flaw. The app switches the header off the line after
// it is made, before any route or middleware. The second test runs express to show that setting is
// what removes it.
// Run: node --test powered-by.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

test("index.js switches x-powered-by off right where the app is made", () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /\nconst app\s+= express\(\);\napp\.disable\('x-powered-by'\);\n/);
});

test("with that setting express sends no x-powered-by; without it, it does", async () => {
  async function header(disable) {
    const app = express();
    if (disable) app.disable('x-powered-by');
    app.get('/', (_req, res) => res.send('ok'));
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
      await res.text();
      return res.headers.get('x-powered-by');
    } finally {
      server.close();
    }
  }
  assert.equal(await header(false), 'Express', 'the control: express sends it by default');
  assert.equal(await header(true), null);
});
