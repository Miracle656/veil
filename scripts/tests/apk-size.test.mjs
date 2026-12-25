import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { entries, partOf, problems } from '../apk-size.mjs';

/** Just the directory of a ZIP, which is all the script reads. */
function zip(files) {
  const rows = files.map(({ name, packed = 10, size = 20 }) => {
    const row = Buffer.alloc(46 + name.length);
    row.writeUInt32LE(0x02014b50, 0);
    row.writeUInt32LE(packed, 20);
    row.writeUInt32LE(size, 24);
    row.writeUInt16LE(name.length, 28);
    row.write(name, 46);
    return row;
  });
  const directory = Buffer.concat(rows);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(directory.length, 12);
  const file = join(mkdtempSync(join(tmpdir(), 'apk-size-')), 'app.apk');
  writeFileSync(file, Buffer.concat([directory, end]));
  return file;
}

const PHONE_LIBS = [{ name: 'lib/arm64-v8a/libhermes.so' }, { name: 'lib/armeabi-v7a/libhermes.so' }];

test('reads the names and sizes in an APK', () => {
  const { files } = entries(zip([{ name: 'classes.dex', packed: 7, size: 9 }, ...PHONE_LIBS]));
  assert.equal(files.length, 3);
  assert.deepEqual(files[0], { name: 'classes.dex', packed: 7, size: 9 });
});

test('a small build for both kinds of phone is fine', () => {
  assert.deepEqual(problems(entries(zip(PHONE_LIBS))), []);
});

test('stops a build that is over the limit', () => {
  assert.match(problems({ files: PHONE_LIBS, size: 40_000_001 }, 40)[0], /over the limit of 40 MB/);
  assert.deepEqual(problems({ files: PHONE_LIBS, size: 40_000_000 }, 40), []);
});

test('stops a build with libraries for emulators, or without one kind of phone', () => {
  assert.match(problems({ files: [...PHONE_LIBS, { name: 'lib/x86_64/libhermes.so' }], size: 1 })[0], /emulators/);
  assert.match(problems({ files: [PHONE_LIBS[0]], size: 1 })[0], /No libraries for armeabi-v7a/);
});

test('stops a build that carries the payment library of WalletConnect', () => {
  assert.match(problems({ files: [...PHONE_LIBS, { name: 'lib/arm64-v8a/libuniffi_yttrium_wcpay.so' }], size: 1 })[0], /WalletConnect Pay/);
});

test('names the parts', () => {
  assert.equal(partOf('lib/arm64-v8a/libhermes.so'), 'Libraries, arm64-v8a');
  assert.equal(partOf('classes2.dex'), 'Java and Kotlin');
  assert.equal(partOf('assets/index.android.bundle'), 'JavaScript');
});
