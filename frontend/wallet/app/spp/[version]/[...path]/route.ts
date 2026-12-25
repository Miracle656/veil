import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { NextResponse } from 'next/server'

import { SPP_SDK_VERSION } from '@/lib/privacy/sdkVersion'

/**
 * The SPP SDK's workers and circuits, from the installed npm package.
 *
 * The workers are served from here because webpack copies a worker's entry file
 * but not the module and WASM it imports beside it.
 *
 * The version is in the URL because the files are cached as immutable: at an
 * unversioned URL, a browser would keep proving with the last release's keys.
 */
const SDK_DIST = path.join(process.cwd(), 'node_modules/stellar-private-payments/dist')

/**
 * Only what the wallet uses: the serial workers, the circuit of the standard
 * block-list pool, and the one that registers privacy keys. The package holds
 * 270 MB of circuits; next.config.js names the same files, to put them in the
 * deployment, so add a circuit in both places.
 */
const SERVED = [
  /^workers\/(storage|prover)-worker(-module)?(\.js|_bg\.wasm)$/,
  /^circuits\/(policy_tx_2_2_B|keyOwnership)(\.graph\.bin|\.r1cs|_proving_key\.bin)$/,
]

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ version: string; path: string[] }> },
) {
  const { version, path: segments } = await params
  const file = segments.join('/')
  if (version !== SPP_SDK_VERSION || !SERVED.some((pattern) => pattern.test(file))) {
    return new NextResponse('Not found', { status: 404 })
  }

  const filePath = path.join(SDK_DIST, file)
  try {
    const { size } = await stat(filePath)
    // Streamed: the largest is 13 MB, over what a function may buffer.
    const body = Readable.toWeb(createReadStream(filePath)) as ReadableStream
    return new NextResponse(body, {
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': String(size),
        'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
      },
    })
  } catch {
    return new NextResponse('Not found', { status: 404 })
  }
}
