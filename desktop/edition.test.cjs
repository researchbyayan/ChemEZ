const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
function load(env) {
  const file = require.resolve('./edition.cjs');
  delete require.cache[file];
  const saved = process.env.CHEMEZ_EDITION;
  if (env === undefined) delete process.env.CHEMEZ_EDITION; else process.env.CHEMEZ_EDITION = env;
  try { return require(file); } finally { if (saved === undefined) delete process.env.CHEMEZ_EDITION; else process.env.CHEMEZ_EDITION = saved; delete require.cache[file]; }
}
test('development defaults to the standard edition', () => assert.equal(load(undefined).edition, 'standard'));
test('CHEMEZ_EDITION picks the publik edition', () => assert.equal(load('publik').edition, 'publik'));
test('an unknown edition is refused', () => assert.throws(() => load('other'), /Unknown ChemEZ edition/));
test('every edition has a build config', () => {
  for (const name of load(undefined).EDITIONS) {
    const config = require(path.join(__dirname, '..', 'editions', name, 'edition.json'));
    assert.equal(config.edition, name);
    assert.ok(config.appId && config.productName && config.tagPrefix !== undefined);
  }
});
