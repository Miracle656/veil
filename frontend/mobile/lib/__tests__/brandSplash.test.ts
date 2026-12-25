import fs from 'fs';
import path from 'path';

import config from '../../app.config';
import splash from '../splash.json';
import {
  BRAND_NAME,
  SPLASH_BACKGROUND,
  SPLASH_IMAGE_WIDTH,
  SPLASH_MARK_BOX,
} from '../brandSplash';

// pngjs ships no types; this is the part of it used here.
type Png = { width: number; height: number; data: Uint8Array };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PNG } = require('pngjs') as { PNG: { sync: { read: (file: Buffer) => Png } } };

const root = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

type SplashOptions = { image: string; imageWidth: number; backgroundColor: string; dark?: unknown };
const native = (config.plugins ?? []).find(
  (p): p is [string, SplashOptions] => Array.isArray(p) && p[0] === 'expo-splash-screen',
)![1];

describe('the phone’s own splash and the one the app draws are one picture', () => {
  // If these drift, the mark jumps or the background flashes at hand-over.
  it('both take their size and their background from lib/splash.json', () => {
    expect(native.imageWidth).toBe(splash.imageWidth);
    expect(SPLASH_IMAGE_WIDTH).toBe(splash.imageWidth);
    expect(native.backgroundColor).toBe(splash.background);
    expect(SPLASH_BACKGROUND).toBe(splash.background);
    expect(read('app.config.ts')).toContain("from './lib/splash.json'");
  });

  it('both draw the same file', () => {
    expect(native.image).toBe('./assets/images/splash-icon.png');
    expect(read('components/SplashMark.tsx')).toContain('../assets/images/splash-icon.png');
  });

  it('is #0F0F0F on a light phone and on a dark one', () => {
    expect(splash.background).toBe('#0F0F0F');
    // A `dark` block would be a second background to keep in step.
    expect(native.dark).toBeUndefined();
  });

  it('shows the gold mark about 48 points wide', () => {
    const png = PNG.sync.read(fs.readFileSync(path.join(root, native.image)));
    let left = png.width;
    let right = -1;
    for (let y = 0; y < png.height; y++) {
      for (let x = 0; x < png.width; x++) {
        if (png.data[(y * png.width + x) * 4] < 0x80) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    const visible = ((right - left + 1) / png.width) * native.imageWidth;
    expect(visible).toBeGreaterThan(47);
    expect(visible).toBeLessThan(49);
  });

  // The build tool lays the picture on a larger canvas and applies its
  // transparency twice, so a picture with any would be fainter on the native
  // splash than in the app.
  it('has no transparency, so both draw the lower bars at the same strength', () => {
    const png = PNG.sync.read(fs.readFileSync(path.join(root, native.image)));
    let seeThrough = 0;
    for (let i = 3; i < png.data.length; i += 4) if (png.data[i] !== 255) seeThrough += 1;
    expect(seeThrough).toBe(0);
    expect([...png.data.slice(0, 3)]).toEqual([0x0f, 0x0f, 0x0f]);
  });
});

describe('the mark as lines', () => {
  it('is as wide as the one in the picture, so nothing jumps when the app takes over', () => {
    expect((SPLASH_MARK_BOX * 52) / 96).toBeCloseTo(SPLASH_IMAGE_WIDTH * 0.516, 0);
  });

  it('is called Veil', () => {
    expect(BRAND_NAME).toBe('Veil');
  });
});

describe('the pictures', () => {
  const images = fs.readdirSync(path.join(root, 'assets/images'));

  it('hold nothing for a season, and no second copy of the icon', () => {
    expect(images.filter((f) => /festive|plain|snow/i.test(f))).toEqual([]);
  });

  it('are all there for the screens that ask for them', () => {
    const files = (dir: string): string[] =>
      fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : files(rel);
        return /\.tsx?$/.test(entry.name) ? [rel] : [];
      });
    const missing = ['app', 'components', 'hooks', 'lib', 'theme'].flatMap(files).flatMap((file) =>
      [...read(file).matchAll(/require\(['"](\.[^'"]+\.(?:png|jpg|webp|ttf|otf))['"]\)/g)]
        .filter(([, asset]) => !fs.existsSync(path.join(root, path.dirname(file), asset)))
        .map(([, asset]) => `${file} asks for ${asset}`),
    );
    expect(missing).toEqual([]);
  });

  it('draw the launcher icon as three bars on #0F0F0F and nothing else', () => {
    for (const file of ['icon.png', 'android-icon-foreground.png']) {
      const png = PNG.sync.read(fs.readFileSync(path.join(root, 'assets/images', file)));
      // Above the top bar there is only background: no flakes, no caps.
      let other = 0;
      for (let y = 0; y < Math.floor(png.height * 0.22); y++) {
        for (let x = 0; x < png.width; x++) {
          const i = (y * png.width + x) * 4;
          if (Math.max(png.data[i], png.data[i + 1], png.data[i + 2]) > 0x18) other += 1;
        }
      }
      expect([file, other]).toEqual([file, 0]);
    }
  });
});
