/**
 * Answers of the network, recorded and played back. The live script
 * (scripts/live-testnet.mjs) records what Stellar's testnet and Veil's server really
 * said; the tests of the services play it back and reach no network.
 *
 * Both ways that the app asks are caught: `fetch`, and axios, which the Stellar SDK
 * uses. A question is known by what it asks, so a simulated call counts as the same
 * whatever its time bounds are.
 */
import { readFileSync, writeFileSync } from 'fs';
import { request } from 'https';
import { join } from 'path';
import { gunzipSync, gzipSync } from 'zlib';

import { TransactionBuilder, Networks, scValToNative, Address } from '@stellar/stellar-sdk';
import axios from 'axios';

export interface Asked {
  method: string;
  url: string;
  body: string | null;
}
interface Answer {
  status: number;
  body: string;
}
interface Recording {
  /** When it was recorded, in Unix milliseconds: the tests are set to that time. */
  at: number;
  answers: Record<string, Answer[]>;
  /** What the test has to know besides: whose account it was, say. */
  about: Record<string, unknown>;
}

const FOLDER = join(__dirname, '..', '__tests__', 'recorded');
const shown = (value: unknown): string => JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? `${one}n` : one)) ?? '';

/** What a question asks, without what differs each time. */
export function nameOf({ method, url, body }: Asked): string {
  if (!body) return `${method} ${url}`;
  let json: { method?: string; params?: Record<string, unknown> } | null = null;
  try {
    json = JSON.parse(body);
  } catch {
    return `${method} ${url} ${body}`;
  }
  if (!json?.method) return `${method} ${url} ${body}`;
  const transaction = json.params?.transaction;
  if (json.method === 'simulateTransaction' && typeof transaction === 'string') {
    const tx = TransactionBuilder.fromXDR(transaction, url.includes('mainnet') ? Networks.PUBLIC : Networks.TESTNET);
    const [op] = tx.operations;
    if (op.type === 'invokeHostFunction' && op.func.switch().name === 'hostFunctionTypeInvokeContract') {
      const call = op.func.invokeContract();
      const args = call.args().map((arg) => shown(scValToNative(arg))).join(', ');
      return `simulate ${Address.fromScAddress(call.contractAddress()).toString()}.${call.functionName().toString()}(${args})`;
    }
  }
  return `${json.method} ${url} ${shown(json.params ?? {})}`;
}

type Answering = (asked: Asked) => Promise<Answer>;
const realFetch = globalThis.fetch;
const realAdapter = axios.defaults.adapter;

/** Has `answering` answer everything that is asked, until the function it gives is called. */
export function catchAll(answering: Answering): () => void {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string }).url ?? input);
    const { status, body } = await answering({ method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? init.body : null });
    return { ok: status >= 200 && status < 300, status, url, headers: { get: () => null }, json: async () => JSON.parse(body), text: async () => body } as unknown as Response;
  }) as typeof globalThis.fetch;
  axios.defaults.adapter = async (config) => {
    const url = axios.getUri(config);
    const { status, body } = await answering({ method: (config.method ?? 'get').toUpperCase(), url, body: typeof config.data === 'string' ? config.data : null });
    let data: unknown = body;
    try {
      data = JSON.parse(body);
    } catch {
      // Not JSON: as it came.
    }
    const response = { data, status, statusText: '', headers: {}, config, request: {} };
    if (status >= 200 && status < 300) return response;
    throw new axios.AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, {}, response as never);
  };
  return () => {
    globalThis.fetch = realFetch;
    axios.defaults.adapter = realAdapter;
  };
}

/** Plays back what was recorded under `name`. A question that was not recorded fails the test, by its name. */
export function play(name: string): { at: number; about: Record<string, unknown>; asked: Asked[]; stop: () => void } {
  const { at, answers, about } = JSON.parse(gunzipSync(readFileSync(join(FOLDER, `${name}.json.gz`))).toString('utf8')) as Recording;
  const asked: Asked[] = [];
  const times = new Map<string, number>();
  const stop = catchAll(async (question) => {
    asked.push(question);
    const key = nameOf(question);
    const known = answers[key];
    if (!known) throw new Error(`Not recorded: ${key.slice(0, 300)}`);
    const time = times.get(key) ?? 0;
    times.set(key, time + 1);
    return known[Math.min(time, known.length - 1)];
  });
  return { at, about, asked, stop };
}

/** By Node itself: Jest's React Native has a fetch that reaches nothing. */
const reach = ({ method, url, body }: Asked): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const headers = body ? { 'content-type': url.includes('/transactions') ? 'application/x-www-form-urlencoded' : 'application/json', 'content-length': Buffer.byteLength(body) } : {};
    const sent = request(url, { method, headers, timeout: 60_000 }, (response) => {
      const parts: Buffer[] = [];
      response.on('data', (part: Buffer) => parts.push(part));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }));
    });
    sent.on('timeout', () => sent.destroy(new Error('timeout')));
    sent.on('error', reject);
    sent.end(body ?? undefined);
  });

/** Asks the real network, and keeps each answer. `save` writes them down under `name`. */
export function record(): { save: (name: string, about?: Record<string, unknown>) => void; stop: () => void } {
  const answers: Recording['answers'] = {};
  const at = Date.now();
  const stop = catchAll(async (question) => {
    const answer = await reach(question);
    (answers[nameOf(question)] ??= []).push(answer);
    return answer;
  });
  return {
    stop,
    // Packed: they are large, and nobody edits them. `gunzip -c` shows one.
    save: (name, about = {}) => writeFileSync(join(FOLDER, `${name}.json.gz`), gzipSync(JSON.stringify({ at, about, answers }), { level: 9 })),
  };
}
