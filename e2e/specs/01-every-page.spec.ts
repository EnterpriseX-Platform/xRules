// Opens every screen from the sidebar and Settings; each must render its title with no API 5xx or page error.
import { test, expect, login, noErrorOnScreen, shot, PROJECT } from './fixtures';

const P = `projects/${PROJECT}`;
const PAGES: [string, string, RegExp][] = [
  ['dashboard', '', /Dashboard/],
  ['projects', 'projects', /Projects/],
  ['rules', `${P}/rules`, /Rules/],
  ['decision-flows', `${P}/flows?kind=DECISION`, /Flows/],
  ['vocabulary', `${P}/vocabulary`, /Vocabulary/],
  ['bulk', `${P}/bulk`, /Bulk Runs/],
  ['simulations', `${P}/simulations`, /Simulations/],
  ['models', `${P}/models`, /Models/],
  ['releases', `${P}/releases`, /Releases/],
  ['approvals', `projects/_all/approvals`, /Approvals/],
  ['apis', `projects/_integration/apis`, /Decision APIs/],
  ['triggers', `projects/_integration/triggers`, /Triggers/],
  ['data-sets', `projects/_integration/data-sets`, /Data sets/],
  ['connections', `projects/_integration/integrations/connections`, /Connections/],
  ['api-keys', `projects/_integration/integrations/api-keys`, /API keys/],
  ['tests', `projects/_all/tests`, /Test Suites/],
  ['test-runs', `projects/_all/test-runs`, /Test Runs/],
  ['monitor', `projects/_all/monitor`, /Overview|Monitor/],
  ['traffic', `projects/_all/monitor/traffic`, /API Traffic/],
  ['decisions', `projects/_all/monitor/decisions`, /Decisions/],
  ['data-health', `projects/_all/monitor/data-health`, /Data health/],
  ['alerts', `projects/_all/monitor/alerts`, /Alerts/],
  ['executions', `projects/_all/executions`, /All calls/],
  ['audit', `projects/_all/audit`, /Executions across projects/],
  ['access', `${P}/access`, /Members & Access/],
  ['settings', 'settings', /Settings/],
  ['tenant', 'settings/tenant', /.+/],
];


for (const [name, path, title] of PAGES) {
  test(`page ${name}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('main h1').first()).toHaveText(title);
    await page.waitForTimeout(2500); // let queries settle (some pages poll, so no networkidle)
    await noErrorOnScreen(page);
    await expect(page.locator('select'), 'no native select').toHaveCount(0);
    await expect(page.locator('input[type=file]:visible'), 'no native file picker').toHaveCount(0);
    await shot(page, `01-${name}`);
  });
}
