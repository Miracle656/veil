/**
 * Base Sepolia by hand, for the manual spikes only: JSON-RPC, RLP and
 * EIP-1559 signing with a test key from a 0600 file. The wallet app never
 * holds an EVM key; on the page, the person's own EVM wallet signs.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'

import { secp256k1 } from '@noble/curves/secp256k1'
import { keccak_256 } from '@noble/hashes/sha3'

import { BASE_SEPOLIA, bytesToHex, hexToBytes } from '@/lib/cctp'

export async function evm<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(BASE_SEPOLIA.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) throw new Error(`${method}: ${body.error.message}`)
  return body.result as T
}

export type Rlp = Uint8Array | Rlp[]
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
export const minimal = (n: bigint) => (n === 0n ? new Uint8Array(0) : hexToBytes(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0')))
export function rlp(item: Rlp): Uint8Array {
  const length = (len: number, short: number) =>
    len < 56 ? Uint8Array.of(short + len) : concat(Uint8Array.of(short + 55 + minimal(BigInt(len)).length), minimal(BigInt(len)))
  if (item instanceof Uint8Array) return item.length === 1 && item[0] < 0x80 ? item : concat(length(item.length, 0x80), item)
  const body = concat(...item.map(rlp))
  return concat(length(body.length, 0xc0), body)
}

export type Key = { address: string; privateKey: Uint8Array }
export function loadKey(path = '~/.config/veil-testnet/base-sepolia-test-key.json'): Key {
  const file = JSON.parse(readFileSync(path.replace(/^~/, homedir()), 'utf8')) as { address: string; privateKey: string }
  const privateKey = hexToBytes(file.privateKey)
  const derived = '0x' + bytesToHex(keccak_256(secp256k1.getPublicKey(privateKey, false).slice(1)).slice(12)).slice(2)
  if (derived.toLowerCase() !== file.address.toLowerCase()) throw new Error('The key file does not match its address.')
  return { address: file.address, privateKey }
}

/** A signed type-2 (EIP-1559) transaction from `key`, ready for eth_sendRawTransaction. */
export async function signedTransaction(key: Key, to: string, data: string): Promise<string> {
  const [nonce, tip, block, gas] = await Promise.all([
    evm<string>('eth_getTransactionCount', [key.address, 'pending']),
    evm<string>('eth_maxPriorityFeePerGas', []),
    evm<{ baseFeePerGas: string }>('eth_getBlockByNumber', ['latest', false]),
    evm<string>('eth_estimateGas', [{ from: key.address, to, data }]),
  ])
  const maxPriority = BigInt(tip)
  const fields: Rlp[] = [
    minimal(BigInt(BASE_SEPOLIA.chainId)),
    minimal(BigInt(nonce)),
    minimal(maxPriority),
    minimal(BigInt(block.baseFeePerGas) * 2n + maxPriority),
    minimal((BigInt(gas) * 12n) / 10n),
    hexToBytes(to),
    new Uint8Array(0),
    hexToBytes(data),
    [],
  ]
  const digest = keccak_256(concat(Uint8Array.of(2), rlp(fields)))
  const sig = secp256k1.sign(digest, key.privateKey)
  // The network takes the sender from the signature: make sure it is this key.
  const signer = '0x' + bytesToHex(keccak_256(sig.recoverPublicKey(digest).toRawBytes(false).slice(1)).slice(12)).slice(2)
  if (signer.toLowerCase() !== key.address.toLowerCase()) throw new Error('The signature does not recover to the key.')
  return bytesToHex(concat(Uint8Array.of(2), rlp([...fields, minimal(BigInt(sig.recovery)), minimal(sig.r), minimal(sig.s)])))
}

/** Sign and send a transaction from `key`, and wait for it to succeed. */
export async function send(key: Key, to: string, data: string): Promise<string> {
  const hash = await evm<string>('eth_sendRawTransaction', [await signedTransaction(key, to, data)])
  for (let i = 0; i < 90; i += 1) {
    const receipt = await evm<{ status: string } | null>('eth_getTransactionReceipt', [hash])
    if (receipt) {
      if (receipt.status !== '0x1') throw new Error(`${hash} failed on Base Sepolia`)
      return hash
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`${hash} was not confirmed`)
}
