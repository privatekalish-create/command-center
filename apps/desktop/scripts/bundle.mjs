import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const webSourceDist = path.resolve(desktopDir, '..', 'web', 'dist');
const webTargetDist = path.join(desktopDir, 'web-dist');

if (!fs.existsSync(path.join(webSourceDist, 'index.html'))) {
  console.error(`[BUNDLE] Missing web UI build at ${webSourceDist}. Run "npm run build" first.`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = String(pkg.version || '0.6.0');

fs.mkdirSync(path.join(desktopDir, 'dist'), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src', 'main.ts')],
  outfile: path.join(desktopDir, 'dist', 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:sqlite', 'playwright-core', 'bufferutil', 'utf-8-validate'],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  sourcemap: true,
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src', 'preload.ts')],
  outfile: path.join(desktopDir, 'dist', 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  logLevel: 'info',
});

// Copy built web UI into apps/desktop/web-dist so electron-builder ships it via extraResources
fs.rmSync(webTargetDist, { recursive: true, force: true });
fs.cpSync(webSourceDist, webTargetDist, { recursive: true });

function collectFiles(dir, relBase = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectFiles(fullPath, relPath, out);
    else if (entry.isFile()) out.push({ fullPath, relPath });
  }
  return out;
}

const hash = crypto.createHash('sha256');
for (const file of ['main.cjs', 'preload.cjs']) {
  const fullPath = path.join(desktopDir, 'dist', file);
  hash.update(`dist/${file}\0`);
  hash.update(fs.readFileSync(fullPath));
}
const webFiles = collectFiles(webTargetDist).sort((a, b) => a.relPath.localeCompare(b.relPath, 'en'));
for (const wf of webFiles) {
  hash.update(`web-dist/${wf.relPath}\0`);
  hash.update(fs.readFileSync(wf.fullPath));
}
const contentHash = hash.digest('hex');
const builtAt = new Date().toISOString();
const compactTime = builtAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const buildId = `${version}-${compactTime}-${contentHash.slice(0, 8)}`;
const isPublicBuild = process.env.CI === 'true' || process.env.CC_PUBLIC_RELEASE === '1';
const defaultFeedPath = isPublicBuild
  ? ''
  : path.resolve(desktopDir, '..', '..', 'release', 'latest-build.json');

const buildInfo = {
  version,
  buildId,
  builtAt,
  contentHash,
  defaultFeedPath,
};
fs.writeFileSync(path.join(desktopDir, 'dist', 'build-info.json'), JSON.stringify(buildInfo, null, 2) + '\n', 'utf8');
console.log(`[BUNDLE] Bundled main.cjs, preload.cjs, build-info.json (${buildId}), and copied web-dist (${webTargetDist})`);
