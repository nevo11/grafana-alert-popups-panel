import { test, expect } from '@grafana/plugin-e2e';

// The provisioned demo rule "Disk almost full" is always firing, but Grafana needs one
// evaluation (about 10s after start) before it fires, so allow time for that.
test.setTimeout(120_000);

test('lists the firing demo alert and shows a popup for it', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'alert-popups-demo.json' });
  await gotoDashboardPage(dashboard);

  // In the panel's list
  await expect(page.getByText('Disk almost full').first()).toBeVisible({ timeout: 60_000 });

  // As a popup, with a View button that links to the rule
  const popup = page.locator('[data-sonner-toast]').filter({ hasText: 'Firing: Disk almost full' });
  await expect(popup).toBeVisible({ timeout: 60_000 });
  await expect(popup.getByRole('button', { name: 'View' })).toBeVisible();
});

test('can be added to a dashboard and shows its options', async ({ panelEditPage, page }) => {
  await panelEditPage.setVisualization('Alert Popups');
  await expect(page.getByText(/firing|All clear/).first()).toBeVisible({ timeout: 60_000 });

  await expect(page.getByText('Check every (seconds)')).toBeVisible();
  await expect(page.getByText('Label filter')).toBeVisible();
});
