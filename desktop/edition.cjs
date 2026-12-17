// Which ChemEZ edition this copy is: 'standard' (ChemEZ accounts, own key) or 'publik' (Sign in with publik).
// Packaged copies carry it in their package.json (scripts/stage-app.mjs writes it); development reads CHEMEZ_EDITION.
const path = require('node:path');
const EDITIONS = ['standard', 'publik'];
function readEdition() {
  let packaged;
  try { packaged = require(path.join(__dirname, '..', 'package.json')).chemezEdition; } catch {}
  const value = packaged || process.env.CHEMEZ_EDITION || 'standard';
  if (!EDITIONS.includes(value)) throw new Error(`Unknown ChemEZ edition: ${value}`);
  return value;
}
module.exports = { EDITIONS, edition: readEdition() };
