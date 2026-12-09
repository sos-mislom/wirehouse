const modern = require('glob-v14');
const { callbackify } = require('node:util');

// asar promisifies glob.glob and rimraf uses the callback, sync and hasMagic APIs.
// These callers pass native Windows paths, where backslashes separate directories.
const legacyOptions = options => ({ windowsPathsNoEscape: process.platform === 'win32', ...options });
const callbackGlob = callbackify((pattern, options) => modern.glob(pattern, legacyOptions(options)));
function glob(pattern, options, callback) {
  if (typeof options === 'function') return callbackGlob(pattern, {}, options);
  return callbackGlob(pattern, options, callback);
}
module.exports = Object.assign(glob, {
  glob,
  sync: (pattern, options) => modern.globSync(pattern, legacyOptions(options)),
  hasMagic: (pattern, options) => modern.hasMagic(pattern, legacyOptions(options)),
});
