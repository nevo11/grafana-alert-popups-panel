// Sets your Grafana Cloud org, author and GitHub repo everywhere they're needed.
//   npm run configure -- --org <grafana-cloud-org-slug> --author "<Your name>" --repo https://github.com/<you>/<repo>
// Safe to run again: it replaces whatever org is currently in the plugin ID.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split(/\s*--/)
    .filter(Boolean)
    .map((a) => {
      const [k, ...v] = a.split(/\s+/);
      return [k, v.join(' ').replace(/^"|"$/g, '')];
    })
);

if (!args.org) {
  console.error('Usage: npm run configure -- --org <grafana-cloud-org-slug> [--author "Name"] [--repo https://github.com/you/repo]');
  process.exit(1);
}
if (!/^[a-z0-9]+$/.test(args.org)) {
  console.error(`Org "${args.org}" must be lowercase letters and digits only (Grafana plugin ID rule).`);
  process.exit(1);
}
if (args.repo && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(args.repo)) {
  console.error(`Repo must look like https://github.com/<owner>/<name>, got "${args.repo}"`);
  process.exit(1);
}

const pluginJsonPath = path.join(root, 'src/plugin.json');
const pluginJson = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
const oldId = pluginJson.id;
const newId = `${args.org}-alertpopups-panel`;

// 1. plugin ID in every file that references it
const files = ['src/plugin.json', 'docker-compose.yaml', 'provisioning/dashboards/alert-popups-demo.json', 'tests/e2e.mjs', 'tests/stress.mjs', 'README.md', 'CONTRIBUTING.md'];
for (const f of files) {
  const p = path.join(root, f);
  const text = fs.readFileSync(p, 'utf8');
  if (text.includes(oldId)) {
    fs.writeFileSync(p, text.split(oldId).join(newId));
    console.log(`updated ${f}`);
  }
}

// 2. author and links in plugin.json, repository in package.json
const pj = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
if (args.author) {
  pj.info.author = { name: args.author, ...(args.repo ? { url: args.repo.replace(/\/$/, '') } : {}) };
}
if (args.repo) {
  const repo = args.repo.replace(/\/$/, '');
  pj.info.links = [
    { name: 'Source code', url: repo },
    { name: 'Report a bug', url: `${repo}/issues` },
    { name: 'License', url: `${repo}/blob/main/LICENSE` },
  ];
  const ownerRepo = repo.replace('https://github.com/', '');
  const readmePath = path.join(root, 'README.md');
  const readme = fs
    .readFileSync(readmePath, 'utf8')
    .replace(/raw\.githubusercontent\.com\/[^/\s)]+\/[^/\s)]+\/main/g, `raw.githubusercontent.com/${ownerRepo}/main`)
    .replace(/github\.com\/(?!emilkowalski)[^/\s)]+\/[^/\s)]+\/blob\/main/g, `github.com/${ownerRepo}/blob/main`);
  fs.writeFileSync(readmePath, readme);
  console.log('updated README.md links');
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.repository = { type: 'git', url: `git+${repo}.git` };
  pkg.bugs = { url: `${repo}/issues` };
  pkg.homepage = `${repo}#readme`;
  if (args.author) {
    pkg.author = args.author;
  }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('updated package.json');
}
fs.writeFileSync(pluginJsonPath, JSON.stringify(pj, null, 2) + '\n');

// 3. copyright line in LICENSE
if (args.author) {
  const licensePath = path.join(root, 'LICENSE');
  const lic = fs.readFileSync(licensePath, 'utf8');
  const updated = lic.replace(
    /Copyright \[yyyy\] \[name of copyright owner\]|Copyright \d{4} [^\n]+/,
    `Copyright ${new Date().getFullYear()} ${args.author}`
  );
  if (updated !== lic) {
    fs.writeFileSync(licensePath, updated);
    console.log('updated LICENSE copyright');
  }
}

console.log(`\nPlugin ID: ${oldId} -> ${newId}`);
console.log('Next: npm run build && npm run package, then "docker compose up -d --force-recreate" for local testing.');
