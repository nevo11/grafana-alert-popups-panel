# Contributing / development

## Development

Requirements: Node.js 22+ and Docker.

```bash
npm install
npm run build        # or: npm run dev   (rebuilds on change)
docker compose up -d # Grafana on http://localhost:3001
```

Open the **Demo > Alert Popups demo** dashboard. The `provisioning/` folder sets up two demo alert rules:

- "Disk almost full" (critical) is always firing.
- "High latency" (warning) fires for 2 minutes, then resolves for 2 minutes.

After changing the code, rebuild and refresh the browser. To pick up changes to `plugin.json`, run `docker compose restart`.

## Tests

```bash
npm test          # unit tests for the alert-diff logic (no Grafana needed)
npm run e2e       # browser tests against the running Grafana (about 8 minutes)
npm run stress    # 1000 alerts switching on/off + random flapping (about 7 minutes)
```

The browser tests drive your installed Chrome (set `CHROME=` to another path if needed). They create their own alert rules labeled `qa="1"` in a "QA" folder and delete them at the end. Useful variables:

- `ONLY="^(4|9)"` runs only the matching tests.
- `SMOKE=1 GRAFANA_URL=http://host:port/subpath` runs a quick check against another Grafana, for example an older version or one served from a sub path.
- `DEBUG=1` prints browser console errors.

`docker-compose.yaml` is for local development only: it logs everyone in as Admin without a password.

## Installing a local build in a real Grafana (without the catalog)

1. `npm run build`
2. Copy `dist/` to Grafana's plugins folder, named after the plugin ID (`tealcanary3114-alertpopups-panel`).
3. Either sign it privately for your Grafana's URL (`npm run sign -- --rootUrls https://grafana.example.com`, needs `GRAFANA_ACCESS_POLICY_TOKEN`), or allow it unsigned in `grafana.ini`:
   ```ini
   [plugins]
   allow_loading_unsigned_plugins = tealcanary3114-alertpopups-panel
   ```
4. Restart Grafana.

## Releasing

1. One time: `npm run configure -- --org <grafana-cloud-org> --author "<name>" --repo https://github.com/<owner>/<repo>` sets the plugin ID, author and links.
2. Bump `version` in `package.json` and add an entry to `CHANGELOG.md`.
3. Commit, then tag and push: `git tag v1.0.0 && git push --tags`.
4. The **Release** GitHub workflow tests, builds, signs (if the `GRAFANA_ACCESS_POLICY_TOKEN` secret is set), packages, and attaches the zip and its SHA-1 to a GitHub release.
5. First release: submit the zip URL and SHA-1 in Grafana Cloud (**My Plugins > Submit new plugin**). Later releases: **Submit update**.

Locally, `npm run build && npm run package` creates the same zip in `plugin-dist/`.
