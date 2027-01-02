import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';

/** What a build took from other packages, as a list of their folders. Only `pnpm run build` asks for it, and removes it again. */
const LIST = '.packages.json';
const LICENSE_FILE = /^(licen[sc]e|copying|notice|third-party)/i;

const folderOf = (id: string) => /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/?]+)\//.exec(id)?.[1];

/** Lists the packages in a build and in its workers, which are builds of their own. */
export function listPackages(): { main: Plugin; worker: () => Plugin[] } {
  const folders = new Set<string>();
  const collect = (name: string): Plugin => ({
    name,
    generateBundle(_, bundle) {
      for (const part of Object.values(bundle)) {
        for (const id of part.type === 'chunk' ? Object.keys(part.modules) : []) {
          const folder = folderOf(id);
          if (folder) folders.add(folder);
        }
      }
    },
  });
  return {
    main: {
      ...collect('list-packages'),
      writeBundle({ dir }) {
        if (process.env['LIST_PACKAGES']) writeFileSync(join(dir!, LIST), JSON.stringify([...folders].sort()));
      },
    },
    worker: () => [collect('list-packages-of-worker')],
  };
}

interface Package {
  name: string;
  version: string;
  license: string;
  address: string;
  texts: string[];
}

function readPackage(folder: string): Package {
  const { name, version, license, repository, homepage } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
    name: string; version: string; license?: string; homepage?: string; repository?: string | { url?: string };
  };
  const files = [
    ...readdirSync(folder).filter((file) => LICENSE_FILE.test(file)),
    ...['codec/LICENSE.codec.md', 'dist/third-party.txt'].filter((file) => existsSync(join(folder, file))),
  ];
  if (!license && !files.length) throw new Error(`${name} does not say what its license is`);
  const address = homepage ?? (typeof repository === 'string' ? repository : repository?.url) ?? `https://www.npmjs.com/package/${name}`;
  return {
    name, version, license: license ?? 'see its text', address: address.replace(/^git\+/, '').replace(/^(github:|git:\/\/github.com\/)/, 'https://github.com/').replace(/\.git$/, ''),
    texts: files.map((file) => readFileSync(join(folder, file), 'utf8').trim()),
  };
}

/** Copied into the image as they are, or part of a file that was built before it came here. */
const ALSO = [
  'node_modules/@napi-rs/canvas', 'node_modules/zxing-wasm', 'node_modules/@fontsource/*', 'node_modules/@fontsource-variable/*',
  'node_modules/tailwindcss', 'node_modules/vite',
  ...['@napi-rs/canvas-*', 'rolldown', 'three', 'lit', 'lit-html', 'lit-element', '@lit/reactive-element', '@monogrid/gainmap-js'].map((name) => `../node_modules/.pnpm/node_modules/${name}`),
];

const INTRODUCTION = `# Licenses of what is in this image

The app itself is under the license in LICENSE. This file lists what else is in the app, made by the build of the
image. The rest is described elsewhere:

- SYSTEM-PACKAGES.txt beside this file: the packages of Alpine Linux, with their licenses. Their sources are at
  https://gitlab.alpinelinux.org/alpine/aports.
- /usr/local/LICENSE: Node.js and what it contains.
- /opt/ocr/NOTICE, LICENSE and MODEL_LICENSES.md: the models that read dates from photos, and what they were trained on.

Some libraries contain others in machine code: zxing-wasm has zxing-cpp (https://github.com/zxing-cpp/zxing-cpp,
Apache License 2.0), and @napi-rs/canvas has Skia, whose license is at the end. Skia has further libraries in it, which
https://github.com/google/skia lists under third_party.
`;

export function describePackages(folders: string[]): string {
  const packages = new Map(folders.map(readPackage).map((found) => [`${found.name} ${found.version}`, found]));
  const sorted = [...packages].sort(([a], [b]) => (a < b ? -1 : 1));
  const table = sorted.map(([title, { license, address }]) => `| ${title} | ${license} | ${address} |`);
  const texts = sorted.map(([title, found]) =>
    `## ${title}\n\n${found.texts.join('\n\n') || `The package has no text of its license, which it calls ${found.license}.`}\n`);
  const own = [['exifless', 'src/server/exifless/LICENSE'], ['Skia', 'src/licenses/skia.txt']]
    .map(([title, file]) => `## ${title}\n\n${readFileSync(file!, 'utf8').trim()}\n`);
  return [INTRODUCTION, '| Package | License | Address |\n| --- | --- | --- |', `${table.join('\n')}\n`, ...texts, ...own].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lists = ['client', 'splash', 'server'].map((part) => join('dist', part, LIST));
  const bundled = lists.flatMap((list) => JSON.parse(readFileSync(list, 'utf8')) as string[]);
  const also = ALSO.flatMap((pattern) => {
    const found = globSync(pattern);
    if (!found.length) throw new Error(`${pattern} is not installed`);
    return found;
  });
  mkdirSync('dist/licenses', { recursive: true });
  writeFileSync('dist/licenses/THIRD-PARTY.md', describePackages([...bundled, ...also]));
  for (const list of lists) rmSync(list);
}
