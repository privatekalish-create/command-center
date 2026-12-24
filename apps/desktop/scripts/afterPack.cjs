const path = require('node:path');
const fs = require('node:fs');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exePath = path.join(context.appOutDir, 'Command Center.exe');
  const iconPath = path.resolve(__dirname, '..', 'assets', 'icon.ico');
  const pkgPath = path.resolve(__dirname, '..', 'package.json');
  if (!fs.existsSync(exePath)) {
    throw new Error(`[afterPack] Executable not found: ${exePath}`);
  }
  if (!fs.existsSync(iconPath)) {
    throw new Error(`[afterPack] Icon not found: ${iconPath}`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = String(pkg.version || '0.6.0');

  const { rcedit } = await import('rcedit');
  await rcedit(exePath, {
    icon: iconPath,
    'file-version': version,
    'product-version': version,
    'version-string': {
      ProductName: 'Command Center',
      FileDescription: 'Command Center — Local Multi-Agent Workspace',
      OriginalFilename: 'Command Center.exe',
      CompanyName: 'Command Center',
      InternalName: 'Command Center',
    },
  });
  console.log(`[afterPack] Stamped icon and version ${version} onto ${exePath}`);
};
