// Packages dist/ the way Grafana's catalog expects:
//   plugin-dist/<plugin-id>-<version>.zip  containing  <plugin-id>/module.js, plugin.json, ...
// plus a .sha1 file with the checksum the submission form asks for.
// Run after `npm run build` (and after signing, if you sign): npm run package
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ZipArchive } from 'archiver';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const plugin = JSON.parse(fs.readFileSync(path.join(dist, 'plugin.json'), 'utf8'));
const { id } = plugin;
const version = plugin.info.version;

for (const f of ['module.js', 'plugin.json', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
  if (!fs.existsSync(path.join(dist, f))) {
    console.error(`dist/${f} is missing. Run "npm run build" first.`);
    process.exit(1);
  }
}
if (version.includes('%')) {
  console.error('plugin.json version was not filled in. Run "npm run build" first.');
  process.exit(1);
}

const outDir = path.join(root, 'plugin-dist');
fs.mkdirSync(outDir, { recursive: true });
const zipPath = path.join(outDir, `${id}-${version}.zip`);

await new Promise((resolve, reject) => {
  const out = fs.createWriteStream(zipPath);
  const zip = new ZipArchive({ zlib: { level: 9 } });
  out.on('close', resolve);
  zip.on('error', reject);
  zip.pipe(out);
  // archiver always writes forward slashes, which the plugin validator requires.
  zip.directory(dist, id);
  zip.finalize();
});

const sha1 = crypto.createHash('sha1').update(fs.readFileSync(zipPath)).digest('hex');
fs.writeFileSync(`${zipPath}.sha1`, `${sha1}\n`);
console.log(`Created ${path.relative(root, zipPath)}`);
console.log(`SHA-1   ${sha1}`);
console.log(`Signed: ${fs.existsSync(path.join(dist, 'MANIFEST.txt')) ? 'yes' : 'no (fine for the first submission)'}`);
