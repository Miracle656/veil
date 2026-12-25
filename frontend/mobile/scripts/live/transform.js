/**
 * Jest's own transform for the app, but for one line: the v2 wallet loads its large
 * quantum-safe code with import(), as Metro allows, and Jest cannot.
 */
const babelJest = require('babel-jest').default;

const asRequire = (source) => source.replace(/await import\((['"][^'"]+['"])\)/g, 'require($1)');

module.exports = {
  createTransformer(options) {
    const inner = babelJest.createTransformer(options);
    return {
      ...inner,
      process: (source, ...rest) => inner.process(asRequire(source), ...rest),
      getCacheKey: (source, ...rest) => inner.getCacheKey(asRequire(source), ...rest),
    };
  },
};
