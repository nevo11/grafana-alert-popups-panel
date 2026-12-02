# Alert Popups panel for Grafana

A Grafana panel that shows pop-up notifications in the corner of the screen when Grafana-managed alerts start firing or resolve. The panel can also list the alerts that are firing right now. Popups are built with [Sonner](https://sonner.emilkowal.ski/).

![Dashboard with an alert popup](https://raw.githubusercontent.com/nevo11/grafana-alert-popups-panel/main/src/img/screenshot-dashboard.png)

- Firing alerts appear as red (critical), orange (warning) or blue (info) popups, based on the alert's `severity` label.
- Resolved alerts appear as green popups.
- Each popup has a **View** button that opens the alert rule.

## How it works

While the dashboard is open, the panel checks Grafana's built-in Alertmanager (`/api/alertmanager/grafana/api/v2/alerts`) every N seconds. It compares each result with the previous one:

- An alert that starts firing gets a "Firing" popup.
- An alert that disappears gets a "Resolved" popup.
- An alert that gets **silenced** or inhibited loses its "Firing" popup but does **not** get a "Resolved" popup. If the silence ends and the alert is still firing, it gets a new "Firing" popup.
- When more than 5 alerts change in one check, a single summary popup ("8 alerts started firing") replaces the individual popups.
- Two Alert Popups panels on the same dashboard show each alert only once.

### Keeping the load on Grafana low

- **Hidden tabs don't check.** While the browser tab is in the background, the panel sends no requests. When the tab is shown again it checks right away and shows popups for whatever changed in the meantime.
- **One request per tab and filter.** Panels with the same label filter share one request (using the shortest interval among them).
- **Backs off when Grafana struggles.** If Grafana fails, the wait between checks doubles (10s, 20s, 40s, up to 60s) and returns to normal after the next success. If Grafana is slow, the panel waits at least twice as long as the last answer took.
- **Large results.** Above 2000 firing alerts the panel shows a warning suggesting a label filter, and the list only draws the newest 200 rows.

Load still grows with the number of open tabs, so for large alert counts use a label filter and a longer interval. For production, use PostgreSQL or MySQL rather than SQLite as Grafana's database: Grafana's [alerting performance docs](https://grafana.com/docs/grafana/latest/alerting/set-up/performance-limitations/) warn that SQLite struggles with many alert instances.

### Limitations

- Popups only appear while a dashboard containing this panel is open in the browser.
- Grafana loads panels lazily: a panel scrolled out of view (or in a collapsed row) doesn't check until it is shown.
- An alert that fires and resolves between two checks is never shown.
- Public / shared dashboards can't read alerts, so the panel shows an error there.
- Users need permission to read alerts (Viewer has it). Without it, the panel shows "Could not load alerts".

## Requirements

- Grafana 12.0 or later.
- Grafana-managed alerting (alert rules created in Grafana). Alerts from an external Alertmanager data source are not read.
- Users of the dashboard need permission to read alerts (the Viewer role has it).

## Getting started

1. Install the plugin from **Administration > Plugins and data > Plugins** (search for "Alert Popups").
2. Add a new visualization to a dashboard and pick **Alert Popups**. It needs no query.
3. Optionally set a **Label filter** such as `severity="critical"` and where popups appear.
4. Save the dashboard. While it is open, popups appear when alerts start firing or resolve.

## Panel options

| Option                               | Default      | Description                                                                            |
| ------------------------------------ | ------------ | -------------------------------------------------------------------------------------- |
| Check every (seconds)                | 15           | How often to check for alerts (minimum 5)                                              |
| Label filter                         | (empty)      | Alertmanager matchers, comma separated, e.g. `severity="critical", team=~"db.*"`       |
| Pop up alerts already firing on load | off          | Also show popups for the alerts that were already firing when the dashboard was opened |
| Pop up when an alert resolves        | on           | Show a green popup when an alert stops firing                                          |
| Position                             | bottom-right | Where popups appear on the screen                                                      |
| Popup duration (seconds)             | 8            | `0` keeps popups on screen until they are closed                                       |
| Colored popups                       | on           | Red for critical, orange for warning, blue for info, green for resolved                |
| Show firing alerts list in panel     | on           | Show the list of firing alerts inside the panel                                        |

## License

Apache-2.0. See [LICENSE](https://github.com/nevo11/grafana-alert-popups-panel/blob/main/LICENSE). Popups use [Sonner](https://github.com/emilkowalski/sonner) (MIT).

Developing or contributing: see [CONTRIBUTING.md](https://github.com/nevo11/grafana-alert-popups-panel/blob/main/CONTRIBUTING.md).
