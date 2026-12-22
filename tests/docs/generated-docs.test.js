// The generated reference docs must match the code. If this fails, run `npm run docs` and commit the result.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { generateAll, DOCS } = require('../../scripts/generate-docs');

const normalise = (text) => text.replace(/\r\n/g, '\n');

for (const [name, expected] of Object.entries(generateAll())) {
  test(`docs/${name} is up to date with the code`, () => {
    const committed = normalise(fs.readFileSync(path.join(DOCS, name), 'utf8'));
    assert.equal(committed, expected, `docs/${name} is stale: run "npm run docs"`);
  });
}
