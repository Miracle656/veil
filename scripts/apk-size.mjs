#!/usr/bin/env node
/**
 * What is inside an Android build, and a stop when it grows too large.
 *
 *     node scripts/apk-size.mjs app.apk
 *     node scripts/apk-size.mjs app.apk --max 40
 *
 * People download Veil as one file, many of them on paid mobile data. The
 * community build runs this before it publishes: exit status 1 means the file is
 * over the limit (40 MB, a megabyte is 1,000,000 bytes), or holds something that
 * must never be in it. Reads the list of files in the APK, so it needs nothing
 * but Node.
 */
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const LIMIT_MB = 40;
const MB = 1_000_000;

/** What must not be in it, and how to take it out. */
export const NEVER = [
  [/^lib\/x86(_64)?\//, 'Libraries for emulators. APP_ENV was not set when the Android project was written (app.config.ts).'],
  [/\/libuniffi_yttrium_wcpay\.so$/, 'WalletConnect Pay, which Veil does not use (plugins/withAndroidSmallApk.js).'],
  [/\.map$/, 'A source map. It belongs with the crash reports, not on phones.'],
];

/** The two kinds of processor phones have. One file has to run on all of them. */
export const PHONES = ['arm64-v8a', 'armeabi-v7a'];

/** Name and packed size of every file, from the directory at the end of a ZIP. */
export function entries(file) {
  const fd = openSync(file, 'r');
  try {
    const { size } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, 65_557));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
    if (end < 0) throw new Error(`${file} is not an APK.`);
    const directory = Buffer.alloc(tail.readUInt32LE(end + 12));
    readSync(fd, directory, 0, directory.length, tail.readUInt32LE(end + 16));
    const files = [];
    for (let at = 0; at < directory.length; ) {
      const [name, extra, comment] = [28, 30, 32].map((offset) => directory.readUInt16LE(at + offset));
      files.push({
        name: directory.toString('utf8', at + 46, at + 46 + name),
        packed: directory.readUInt32LE(at + 20),
        size: directory.readUInt32LE(at + 24),
      });
      at += 46 + name + extra + comment;
    }
    return { files, size };
  } finally {
    closeSync(fd);
  }
}

/** The part of the app a file belongs to. */
export function partOf(name) {
  if (name.startsWith('lib/')) return `Libraries, ${name.split('/')[1]}`;
  if (/^classes\d*\.dex$/.test(name)) return 'Java and Kotlin';
  if (name.endsWith('.bundle')) return 'JavaScript';
  if (/\.(ttf|otf)$/.test(name)) return 'Fonts';
  if (name.startsWith('assets/mlkit')) return 'Models of the code reader';
  if (name.startsWith('res/') || name === 'resources.arsc') return 'Pictures and words of Android';
  return 'Everything else';
}

/** What is wrong with a build. Empty: nothing. */
export function problems({ files, size }, limit = LIMIT_MB) {
  const found = [];
  if (size > limit * MB) {
    found.push(`${(size / MB).toFixed(1)} MB is over the limit of ${limit} MB. The list above says where it went.`);
  }
  for (const [pattern, why] of NEVER) {
    const hit = files.find(({ name }) => pattern.test(name));
    if (hit) found.push(`${hit.name}: ${why}`);
  }
  for (const phone of PHONES) {
    if (!files.some(({ name }) => name.startsWith(`lib/${phone}/`))) found.push(`No libraries for ${phone}: phones of that kind cannot install this file.`);
  }
  return found;
}

function main([file, flag, value]) {
  const limit = flag === '--max' ? Number(value) : LIMIT_MB;
  if (!file || !(limit > 0)) {
    console.error('Usage: node scripts/apk-size.mjs app.apk [--max megabytes]');
    return 2;
  }
  const apk = entries(file);
  const parts = new Map();
  for (const { name, packed, size } of apk.files) {
    const part = parts.get(partOf(name)) ?? { packed: 0, size: 0 };
    parts.set(partOf(name), { packed: part.packed + packed, size: part.size + size });
  }
  const line = (name, packed, size) => console.log(`${name.padEnd(34)}${(packed / MB).toFixed(2).padStart(8)}${(size / MB).toFixed(2).padStart(10)}`);
  console.log(`${'MB'.padEnd(34)}${'in file'.padStart(8)}${'unpacked'.padStart(10)}`);
  for (const [name, { packed, size }] of [...parts].sort((a, b) => b[1].packed - a[1].packed)) line(name, packed, size);
  console.log('\nLargest files');
  for (const { name, packed, size } of [...apk.files].sort((a, b) => b.packed - a.packed).slice(0, 12)) line(name.slice(-33), packed, size);
  console.log(`\nDownload: ${(apk.size / MB).toFixed(1)} MB (limit ${limit})`);
  const wrong = problems(apk, limit);
  for (const text of wrong) console.log(`${process.env.GITHUB_ACTIONS ? '::error::' : 'ERROR '}${text}`);
  return wrong.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
