// Only the stage and its bundled dependencies belong on the classroom network.
const path = require('node:path');
const fs = require('node:fs');

module.exports = function webFile(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (/[\\:\0]/.test(p) || p.split('/').some(part => part.startsWith('.'))) return null;
  if (p === '/') p = '/src/index.html';
  // Relative imports from /watch resolve at the URL root.
  const file = /^\/(src|vendor)\//.test(p) ? p : '/src' + p;
  const candidate = path.join(__dirname, file);
  return fs.statSync(candidate, { throwIfNoEntry: false })?.isFile() ? candidate : null;
};
