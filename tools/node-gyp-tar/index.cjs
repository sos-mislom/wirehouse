// node-gyp 12 passes extract() as the last stage of a Node pipeline when
// downloading headers. tar 8 accepts the incoming iterable through "input".
const tar = require('tar-v8');
exports.extract = function extract(options) {
  if (options.file) return tar.extract(options);
  return input => tar.extract({ ...options, input });
};
