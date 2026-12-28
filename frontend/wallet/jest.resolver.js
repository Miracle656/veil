const path = require('path')

const SDK_SOURCE = path.resolve(__dirname, '../../sdk/src') + path.sep

/**
 * Packages the SDK's source imports come from the wallet, as in next.config's
 * webpack setup, also when the SDK has its own node_modules. Two copies of
 * @stellar/stellar-sdk do not take each other's transactions.
 */
module.exports = (request, options) =>
  options.defaultResolver(
    request,
    !request.startsWith('.') && `${options.basedir}${path.sep}`.startsWith(SDK_SOURCE) ? { ...options, basedir: __dirname } : options,
  )
