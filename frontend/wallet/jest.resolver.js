const path = require('path')

const SDK_SOURCE = path.resolve(__dirname, '../../sdk/src') + path.sep
const MOBILE_SOURCE = path.resolve(__dirname, '../mobile') + path.sep

/**
 * Packages the SDK's or shared mobile modules' imports come from the wallet, as
 * in next.config's webpack setup, also when the sibling has its own
 * node_modules. Two copies of @stellar/stellar-sdk do not take each other's
 * transactions, and two copies of React break hook dispatchers.
 */
module.exports = (request, options) => {
  const basedir = `${options.basedir}${path.sep}`
  const fromSharedSource = basedir.startsWith(SDK_SOURCE) || basedir.startsWith(MOBILE_SOURCE)
  return options.defaultResolver(
    request,
    !request.startsWith('.') && fromSharedSource ? { ...options, basedir: __dirname } : options,
  )
}
