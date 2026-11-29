#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import degit from 'degit';
import prompts from 'prompts';

const require = createRequire(import.meta.url);
const { name: packageName, version } = require('../package.json') as {
  name: string;
  version: string;
};

const DEFAULT_REPO = 'Miracle656/veil';

const TEMPLATES = {
  next: { label: 'Next.js', dir: 'examples/nextjs' },
  vite: { label: 'Vite + React', dir: 'examples/vite-react' },
  vanilla: { label: 'Vanilla JS', dir: 'examples/vanilla' },
} as const;

type TemplateKey = keyof typeof TEMPLATES;

function isTemplateKey(value: string): value is TemplateKey {
  return value in TEMPLATES;
}

function run(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`"${cmd} ${args.join(' ')}" exited with code ${code}`));
    });
  });
}

function replaceInFile(filePath: string, search: string, replace: string) {
  if (!fs.existsSync(filePath)) return;
  const contents = fs.readFileSync(filePath, 'utf8');
  fs.writeFileSync(filePath, contents.split(search).join(replace));
}

// The vendored sdk/ is consumed as a built dependency, not project source.
// Without this, a template's own tsconfig.json (e.g. Next.js's "**/*.ts"
// include) sweeps up the SDK's raw TypeScript and type-checks it against
// the app's compiler target, which can fail (e.g. ES2017 vs. the SDK's
// ES2020 BigInt literals).
function excludeSdkFromTsconfig(targetDir: string) {
  const tsconfigPath = path.join(targetDir, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return;
  try {
    const config = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8'));
    const exclude: string[] = Array.isArray(config.exclude) ? config.exclude : [];
    if (!exclude.includes('sdk')) exclude.push('sdk');
    config.exclude = exclude;
    fs.writeFileSync(tsconfigPath, `${JSON.stringify(config, null, 2)}\n`);
  } catch {
    console.warn('Could not update tsconfig.json to exclude sdk/ — you may need to add it manually.');
  }
}

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  let template: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith('--template=')) template = arg.slice('--template='.length);
    else if (!arg.startsWith('-')) positionals.push(arg);
  }

  return { name: positionals[0], template };
}

function formatCloneError(err: unknown, repo: string, ref: string): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  const message = err instanceof Error ? err.message : String(err);

  if (code === 'MISSING_REF') {
    return new Error(
      `Template tag "${ref}" does not exist in ${repo}. Check that this version has been released (or set VEIL_TEMPLATE_REF to override).`,
      { cause: err },
    );
  }

  return new Error(`Failed to fetch template from ${repo}#${ref}: ${message}`, { cause: err });
}

export interface ScaffoldOptions {
  name?: string;
  skipInstall?: boolean;
}

export async function scaffold(
  template: TemplateKey,
  targetDir: string,
  options: ScaffoldOptions = {}
) {
  const { dir, label } = TEMPLATES[template];
  const name = options.name ?? path.basename(targetDir);

  const overrideRepo = process.env.VEIL_TEMPLATE_REPO;
  const repo = overrideRepo || DEFAULT_REPO;
  if (overrideRepo) {
    console.warn(`[create-veil-app] using repo override: ${repo}`);
  }

  const overrideRef = process.env.VEIL_TEMPLATE_REF;
  const ref = overrideRef || `${packageName}@${version}`;
  if (overrideRef) {
    console.warn(`[create-veil-app] using ref override: ${ref}`);
  }

  console.log(`\nScaffolding ${label} app in ./${name}...\n`);
  try {
    await degit(`${repo}/${dir}#${ref}`, { force: true }).clone(targetDir);

    console.log('Fetching the Veil SDK...');
    await degit(`${repo}/sdk#${ref}`, { force: true }).clone(path.join(targetDir, 'sdk'));
  } catch (err: unknown) {
    throw formatCloneError(err, repo, ref);
  }

  // Templates reference the SDK from the monorepo (file:../../sdk); once
  // scaffolded standalone the SDK lives at ./sdk instead.
  replaceInFile(path.join(targetDir, 'package.json'), 'file:../../sdk', 'file:./sdk');
  replaceInFile(path.join(targetDir, 'index.html'), '../../sdk/dist/vanilla.js', './sdk/dist/vanilla.js');
  excludeSdkFromTsconfig(targetDir);

  if (!options.skipInstall) {
    console.log('Installing SDK dependencies and building...');
    await run('npm', ['install'], path.join(targetDir, 'sdk'));
    await run('npm', ['run', 'build'], path.join(targetDir, 'sdk'));

    if (fs.existsSync(path.join(targetDir, 'package.json'))) {
      console.log('Installing app dependencies...');
      await run('npm', ['install'], targetDir);
    }
  }
}

export async function main() {
  const { name: nameArg, template: templateArg } = parseArgs(process.argv.slice(2));

  let name = nameArg;
  if (!name) {
    const response = await prompts(
      { type: 'text', name: 'name', message: 'Project name', initial: 'my-veil-app' },
      { onCancel: () => process.exit(1) },
    );
    name = response.name;
  }
  if (!name) {
    console.error('A project name is required.');
    process.exit(1);
  }

  const targetDir = path.resolve(process.cwd(), name);
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    console.error(`Directory "${name}" already exists and is not empty.`);
    process.exit(1);
  }

  let template = templateArg;
  if (!template || !isTemplateKey(template)) {
    const response = await prompts(
      {
        type: 'select',
        name: 'template',
        message: 'Choose a template',
        choices: Object.entries(TEMPLATES).map(([value, { label }]) => ({ title: label, value })),
      },
      { onCancel: () => process.exit(1) },
    );
    template = response.template;
  }
  if (!template || !isTemplateKey(template)) {
    console.error(`A template choice is required. Available: ${Object.keys(TEMPLATES).join(', ')}`);
    process.exit(1);
  }

  await scaffold(template, targetDir, { name });

  console.log(`\nDone! Next steps:\n`);
  console.log(`  cd ${name}`);
  console.log(template === 'vanilla' ? '  npx http-server .   # or any static file server' : '  npm run dev');
  console.log(`\nSee ${name}/README.md for environment variables (factory address, RPC URL, etc.).\n`);
}

function isCliEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isCliEntryPoint()) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
