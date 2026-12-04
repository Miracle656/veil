/*!
 * Veil Connect (pilot) — https://app.useveilapp.xyz/connect.js
 *
 *   <script src="https://app.useveilapp.xyz/connect.js"></script>
 *   const veil = VeilConnect.init({ app: 'your-app-id' })
 *   const { address } = await veil.connect()
 *   const { hash, reference } = await veil.pay({ to, amount: '20', asset: 'USDC', reference: 'order-123' })
 *   const { hash, result } = await veil.invoke({ contract, method, args: [{ type: 'address', value: address }] })
 *   await veil.addMoney()
 *
 * Call these from a click or tap. Browsers block a window that opens any
 * other way.
 *
 * IMPORTANT: a result is what the user's browser says happened. Before your
 * server credits a payment it must look the hash up on Stellar and check the
 * destination, the asset and the amount, and must accept each hash only once.
 */
(function (global) {
  'use strict'

  var CHANNEL = 'veil-connect'
  var VERSION = 1

  // Veil's origin is wherever this file was loaded from.
  var script = document.currentScript
  var VEIL_ORIGIN = script && script.src ? new URL(script.src).origin : 'https://app.useveilapp.xyz'

  function newId() {
    var bytes = new Uint8Array(16)
    global.crypto.getRandomValues(bytes)
    var out = ''
    for (var i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2)
    return out
  }

  function VeilError(code, message) {
    var error = new Error(message)
    error.name = 'VeilConnectError'
    error.code = code
    return error
  }

  function open(appId, request) {
    return new Promise(function (resolve, reject) {
      request.id = newId()
      var url = VEIL_ORIGIN + '/connect?app=' + encodeURIComponent(appId)
      var popup = global.open(url, 'veil-connect', 'popup,width=440,height=720')
      if (!popup) {
        reject(VeilError('blocked', 'The browser blocked the Veil window. Call this from a click or tap.'))
        return
      }

      var done = false
      function finish(fn, value) {
        if (done) return
        done = true
        global.removeEventListener('message', onMessage)
        global.clearInterval(watch)
        fn(value)
      }

      function onMessage(event) {
        if (event.origin !== VEIL_ORIGIN || event.source !== popup) return
        var data = event.data
        if (!data || data.channel !== CHANNEL) return

        if (data.kind === 'ready') {
          popup.postMessage({ channel: CHANNEL, v: VERSION, kind: 'request', request: request }, VEIL_ORIGIN)
          return
        }
        if (data.kind === 'result' && data.id === request.id) {
          var result = data.result || {}
          if (result.ok) finish(resolve, result)
          else finish(reject, VeilError(result.error || 'refused', result.reason || 'The request was not completed.'))
        }
      }
      global.addEventListener('message', onMessage)

      // The user can simply close the window.
      var watch = global.setInterval(function () {
        if (popup.closed) finish(reject, VeilError('cancelled', 'The Veil window was closed.'))
      }, 500)
    })
  }

  function init(options) {
    var appId = options && options.app
    if (!appId) throw VeilError('config', 'VeilConnect.init needs { app: "<your app id>" }.')
    return {
      /** Resolves with { address, network }. */
      connect: function () {
        return open(appId, { type: 'connect' })
      },
      /**
       * Resolves with { hash, reference, network, from, memo }. Verify the hash
       * on your server. `from` is the G… address the money left, which is not
       * the C… address connect() gives you. `memo` is the text memo written on
       * the payment: your reference when it is 28 characters or fewer, else
       * null (no memo is written).
       */
      pay: function (payment) {
        payment = payment || {}
        return open(appId, {
          type: 'pay',
          to: payment.to,
          amount: String(payment.amount),
          asset: payment.asset || 'USDC',
          reference: payment.reference,
        })
      },
      /**
       * Asks the person to approve one call to one of YOUR contracts. The
       * contract must be registered for your app id.
       *
       *   veil.invoke({
       *     contract: 'C…',
       *     method: 'join_challenge',
       *     args: [
       *       { type: 'address', value: address },
       *       { type: 'u32', value: 7 },
       *       { type: 'i128', value: '50000000' },   // 5 USDC, in stroops
       *     ],
       *   })
       *
       * Argument types: address, bool, u32, i32, u64, i64, u128, i128, string,
       * symbol, bytes (hex). Pass large numbers as strings.
       *
       * A struct is { type: 'struct', fields: [{ name, type, value }, ...] }: named
       * fields, each one single value (no struct inside a struct).
       *
       * Resolves with { hash, network, contract, method, signer, from, result }.
       * `signer` is the C… wallet that approved. `from` is the G… account that
       * carried the transaction. `result` is the contract's return value as
       * base64 XDR (an ScVal), or null. Verify the hash on your server.
       */
      invoke: function (call) {
        call = call || {}
        var args = []
        var given = call.args || []
        for (var i = 0; i < given.length; i++) {
          var a = given[i] || {}
          if (a.type === 'struct') {
            var fields = []
            var given_fields = a.fields || []
            for (var j = 0; j < given_fields.length; j++) {
              var f = given_fields[j] || {}
              fields.push({ name: f.name, type: f.type, value: f.value === undefined || f.value === null ? f.value : String(f.value) })
            }
            args.push({ type: 'struct', fields: fields })
            continue
          }
          args.push({ type: a.type, value: a.value === undefined || a.value === null ? a.value : String(a.value) })
        }
        return open(appId, { type: 'invoke', contract: call.contract, method: call.method, args: args })
      },
      /** Opens "Buy with naira" in Veil. Resolves once the user is on their way. */
      addMoney: function () {
        return open(appId, { type: 'fund' })
      },
      /**
       * Opens "Cash out" in Veil, where the person sends their own USDC to
       * their own bank account as naira. Resolves once they are on their way.
       * You do not pass an amount or a bank: the person chooses both in Veil.
       */
      cashOut: function () {
        return open(appId, { type: 'cashout' })
      },
    }
  }

  global.VeilConnect = { init: init, origin: VEIL_ORIGIN }
})(window)
