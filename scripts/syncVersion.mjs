import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const version = process.argv[2]?.trim();
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/syncVersion.mjs <major.minor.patch> (e.g. 0.7.0)');
  process.exit(1);
}

const packageFiles = [
  'package.json',
  'packages/shared/package.json',
  'apps/daemon/package.json',
  'apps/web/package.json',
  'apps/desktop/package.json',
];

for (const rel of packageFiles) {
  const fullPath = path.join(repoRoot, rel);
  const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  raw.version = version;
  fs.writeFileSync(fullPath, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  console.log(`[VERSION] Updated ${rel} -> ${version}`);
}

const changelogTsPath = path.join(repoRoot, 'packages', 'shared', 'src', 'changelog.ts');
if (fs.existsSync(changelogTsPath)) {
  const content = fs.readFileSync(changelogTsPath, 'utf8');
  const updated = content.replace(
    /export const APP_VERSION = '[^']+';/,
    `export const APP_VERSION = '${version}';`,
  );
  if (updated === content && !content.includes(`APP_VERSION = '${version}'`)) {
    console.warn(`[VERSION] Warning: Could not find APP_VERSION export in ${changelogTsPath}`);
  } else {
    fs.writeFileSync(changelogTsPath, updated, 'utf8');
    console.log(`[VERSION] Updated packages/shared/src/changelog.ts APP_VERSION -> ${version}`);
  }
}

const changelogMdPath = path.join(repoRoot, 'CHANGELOG.md');
if (fs.existsSync(changelogMdPath)) {
  const md = fs.readFileSync(changelogMdPath, 'utf8');
  if (!md.includes(`## [${version}]`)) {
    console.warn(`[VERSION] Reminder: CHANGELOG.md does not yet contain a "## [${version}]" section.`);
  }
}

const readmeMdPath = path.join(repoRoot, 'README.md');
if (fs.existsSync(readmeMdPath)) {
  const readme = fs.readFileSync(readmeMdPath, 'utf8');
  const nextReadme = readme.replace(
    /> \*\*Version:\*\* `[^`]+`/,
    `> **Version:** \`${version}\``,
  );
  if (nextReadme !== readme) {
    fs.writeFileSync(readmeMdPath, nextReadme, 'utf8');
    console.log(`[VERSION] Updated README.md -> ${version}`);
  }
}
