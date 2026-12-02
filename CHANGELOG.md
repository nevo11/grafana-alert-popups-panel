# Changelog

## 1.0.1

- Built with Grafana's standard plugin tooling (create-plugin), as required for the plugin catalog.
- The popup's **View** button now opens the alert rule with a plain same-tab navigation instead of `window.open`.
- Unit tests run with Jest; added Playwright tests that run against several Grafana versions in CI.

## 1.0.0

First release.

- Pop-up notifications (built with Sonner) when a Grafana-managed alert starts firing or resolves.
- Popup color follows the alert's `severity` label: red (critical), orange (warning), blue (info); green when resolved.
- **View** button on each popup opens the alert rule.
- Silenced or inhibited alerts close their popup without a false "Resolved" popup.
- More than 5 changes at once are summarized in one popup.
- Optional list of firing alerts in the panel (newest 200 shown), with a warning above 2000 alerts.
- Label filter using Alertmanager matchers, e.g. `severity="critical", team=~"db.*"`.
- Light and dark theme support.
- Load protection: no checks while the browser tab is hidden, one shared request per tab and filter, automatic back-off when Grafana is slow or failing.
