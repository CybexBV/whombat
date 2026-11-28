// Metro: the browser runtimes (`preview-runtime.cjs`) become modules whose default export is a `data:` URL of the file;
// everything else goes to Expo's Babel transformer.
// The transformer `expo/metro-config` sets by default (metro.config.cjs replaces it with this file).
const upstream = require(
  require.resolve('@expo/metro-config/babel-transformer', { paths: [require.resolve('expo/package.json')] }),
);
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { isRuntimeFile, runtimeModuleSource } = require('./preview-runtime.cjs');

// Metro keys its cache by this file's contents and the upstream key, not by what it requires: preview-runtime.cjs joins in.
const runtimeKey = createHash('sha1')
  .update(readFileSync(require.resolve('./preview-runtime.cjs')))
  .digest('hex');

module.exports = {
  ...upstream,
  getCacheKey(...args) {
    return `${upstream.getCacheKey ? upstream.getCacheKey(...args) : ''}$preview-runtime:${runtimeKey}`;
  },
  transform(params) {
    if (isRuntimeFile(params.filename))
      return upstream.transform({ ...params, src: runtimeModuleSource(params.src) });
    return upstream.transform(params);
  },
};
