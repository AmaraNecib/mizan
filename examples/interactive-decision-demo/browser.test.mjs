import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(20000);
import { startBrowser } from "./browser-driver.mjs";

let browser;
let page;
const row = '#cars-tbody tr[data-car-id="1"]';
const text = (selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`);
const principal = (id) => page.click(`[data-principal="${id}"]`);
const errorDetails = (error, seen = new Set()) => {
  if (!(error instanceof Error)) return String(error);
  if (seen.has(error)) return `${error.name}: ${error.message} (circular reference)`;
  seen.add(error);
  const nested = error instanceof AggregateError ? [...error.errors] : error.cause ? [error.cause] : [];
  const details = nested.map(item => errorDetails(item, seen));
  return `${error.name}: ${error.message}${details.length ? ` [${details.join("; ")}]` : ""}`;
};
const lifecycleStage = async (stage, operation) => {
  const startedAt = Date.now();
  console.info(`[BROWSER-LIFECYCLE] start ${stage}`);
  try {
    const result = await operation();
    console.info(`[BROWSER-LIFECYCLE] done ${stage} ${Date.now() - startedAt}ms`);
    return result;
  } catch (error) {
    console.error(`[BROWSER-LIFECYCLE] failed ${stage} ${Date.now() - startedAt}ms: ${errorDetails(error)}`);
    throw error;
  }
};
const crop = async (name, selector) => {
  if (process.env.GALLERY_EVIDENCE_DIR) {
    if (name === "explanation") await page.resize(540);
    await page.screenshot(selector, `${process.env.GALLERY_EVIDENCE_DIR}/${name}.png`);
    if (name === "explanation") await page.resize(1280);
  }
};

beforeAll(async () => { browser = await lifecycleStage("browser startup", () => startBrowser()); });
beforeEach(async () => {
  page = await lifecycleStage("page setup", () => browser.page());
  await lifecycleStage("page open", () => page.open());
});
afterEach(async () => {
  try { expect(page.errors).toEqual([]); }
  finally { await lifecycleStage("page cleanup", () => page?.close()); }
});
afterAll(async () => { await lifecycleStage("browser cleanup", () => browser?.close()); });

test("characterization: denied Save from a stale editor leaves car data unchanged", async () => {
  await principal("admin");
  await page.click(`${row} button:nth-child(2)`);
  await page.fill('.update-editor-row input[aria-label="Car model"]', "Must not save");
  await page.evaluate("window.staleSave = document.querySelector('.update-editor-row button')");
  await principal("support");
  // Principal switching closes the editor. A queued/detached click must still recheck.
  await page.evaluate("window.staleSave.click()");
  await page.settle();
  expect(await text("#current-decision")).toContain("DENY");
  await crop("denied-save-trace", '[aria-labelledby="trace-heading"]');
  expect(await text("#decision-trace")).toContain("cars.update");
  expect(await text("#decision-trace")).toContain("deny");
  expect(await page.evaluate("document.querySelectorAll('#decision-trace .trace-placeholder').length")).toBe(0);
  expect(await text(`${row} .model-cell`)).toBe("Camry");
  await crop("denied-save", ".table-section");
  await page.reload();
  expect(await text(`${row} .model-cell`)).toBe("Camry");
});

test("gallery uses supported explicit-deny and no-applicable-grant decisions", async () => {
  await principal("support");
  await crop("permissions", '[aria-labelledby="perms-heading"]');
  expect(await text("#perm-summary")).toContain("explicit-deny");
  expect(await text("#perm-summary")).toContain("no-applicable-grant");
});

test("gallery explains the public contracts and browser-only trust boundary", async () => {
  await crop("explanation", ".how-body");
  expect(await text(".how-it-works")).toContain("expandRoles()");
  expect(await text(".how-it-works")).toContain("evaluate()");
  expect(await text(".security-warning")).toContain("not authentication");
  expect(await text(".security-warning")).toContain("server or API boundary");
});

test("clock refresh preserves an unsaved update draft", async () => {
  await page.click(`${row} button:nth-child(2)`);
  await page.fill('.update-editor-row input[aria-label="Car model"]', "Corolla");
  await page.click("#clock-inc");
  await crop("update-draft", '.update-editor-row input[aria-label="Car model"]');
  expect(await page.evaluate("document.querySelector('.update-editor-row input[aria-label=\"Car model\"]').value")).toBe("Corolla");
});

test("reload restores schedule controls and selected presentation mode", async () => {
  await page.change("#schedule-start-h", "11");
  await page.change("#schedule-end-m", "30");
  await page.click('[data-mode="hide"]');
  await principal("support");
  await page.reload();
  await crop("restored-schedule", ".schedule-hours");
  await crop("restored-controls", '[aria-label="Presentation mode"]');
  expect(await page.evaluate("document.querySelector('#schedule-start-h').value")).toBe("11");
  expect(await page.evaluate("document.querySelector('#schedule-end-m').value")).toBe("30");
  expect(await page.evaluate("document.querySelector('[data-mode=hide]').getAttribute('aria-checked')")).toBe("true");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').hidden`)).toBe(true);
});

test("opening Create closes the previous update editor", async () => {
  await page.click(`${row} button:nth-child(2)`);
  await page.click("#create-car-btn");
  await crop("editor-switch", ".table-section");
  expect(await page.evaluate("document.querySelectorAll('.update-editor-row').length")).toBe(0);
  expect(await page.evaluate("document.querySelector('#create-form').hidden")).toBe(false);
  await page.click("#create-cancel");
  expect(await page.evaluate("document.querySelector('#create-form').hidden")).toBe(true);
});

test("all principals can create, Admin can update, and Super Admin can delete", async () => {
  for (const id of ["super-admin", "admin", "support"]) {
    await principal(id);
    await page.click("#create-car-btn");
    await page.fill("#create-make", "Tesla");
    await page.fill("#create-model", id);
    await page.click("#create-save");
    expect(await text("#cars-tbody")).toContain(id);
    expect(await text("#current-decision")).toContain("ALLOW");
    expect(await text("#decision-trace")).toContain("cars.create");
  }
  await principal("admin");
  await page.click(`${row} button:nth-child(2)`);
  await page.fill('.update-editor-row input[aria-label="Car model"]', "Corolla");
  await page.click(".update-editor-row button");
  expect(await text(`${row} .model-cell`)).toBe("Corolla");
  expect(await text("#decision-trace")).toContain("cars.update");
  await page.reload();
  expect(await text(`${row} .model-cell`)).toBe("Corolla");
  await principal("super-admin");
  await page.click(`${row} button:nth-child(3)`);
  expect(await page.evaluate(`document.querySelector('${row}') === null`)).toBe(true);
  expect(await text("#current-decision")).toContain("ALLOW");
  await page.reload();
  expect(await page.evaluate(`document.querySelector('${row}') === null`)).toBe(true);
  await page.click("#reset-demo-btn");
  await page.wait(`document.querySelector('${row} .model-cell')?.textContent === 'Camry'`);
  expect(await page.evaluate("document.querySelectorAll('#cars-tbody tr[data-car-id]').length")).toBe(3);
});

test("a stale Delete click is denied after switching to Support and traces clear", async () => {
  await page.click(`${row} button`);
  await page.evaluate(`window.staleDelete=document.querySelector('${row} button:nth-child(3)')`);
  await principal("support");
  expect(await page.evaluate("document.querySelector('#current-decision').hidden")).toBe(true);
  expect(await page.evaluate("document.querySelectorAll('#decision-trace .trace-entry').length")).toBe(0);
  await page.evaluate("window.staleDelete.click()");
  await page.settle();
  expect(await text("#current-decision")).toContain("explicit-deny");
  expect(await text(`${row} .model-cell`)).toBe("Camry");
  await page.reload();
  expect(await text(`${row} .model-cell`)).toBe("Camry");
});

test("policy grant and denial changes refresh permissions and reject hidden-control events", async () => {
  await page.click("#toggle-update-grant");
  await page.click("#toggle-delete-deny");
  await principal("support");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').disabled`)).toBe(false);
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(3)').disabled`)).toBe(false);
  // Hidden/disabled presentation is not the authorization boundary.
  await page.evaluate("{ const toggle=document.querySelector('#toggle-update-grant');toggle.checked=false;toggle.dispatchEvent(new Event('change',{bubbles:true})); }");
  await page.settle();
  expect(await page.evaluate("document.querySelector('#toggle-update-grant').checked")).toBe(true);
  expect(await text("#current-decision")).toContain("no-applicable-grant");
  await page.evaluate("{ const toggle=document.querySelector('#toggle-delete-deny');toggle.checked=true;toggle.dispatchEvent(new Event('change',{bubbles:true})); }");
  await page.settle();
  expect(await page.evaluate("document.querySelector('#toggle-delete-deny').checked")).toBe(false);
  await page.reload();
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').disabled`)).toBe(false);
  await principal("super-admin");
  await page.click("#toggle-update-grant");
  await page.click("#toggle-delete-deny");
  await principal("support");
  expect(await text("#perm-summary")).toContain("explicit-deny");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').disabled`)).toBe(true);
  await page.click('[data-mode="hide"]');
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').hidden`)).toBe(true);
  await page.click('[data-mode="disabled"]');
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(2)').hidden`)).toBe(false);
});

test("Admin delete follows half-open schedule boundaries and the unrestricted toggle", async () => {
  await page.change("#schedule-start-h", "10");
  await page.change("#schedule-end-h", "11");
  await principal("admin");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(3)').disabled`)).toBe(false);
  await page.evaluate(`window.staleDelete=document.querySelector('${row} button:nth-child(3)')`);
  await principal("super-admin");
  await page.click("#clock-inc");
  await principal("admin");
  expect(await text("#schedule-result")).toContain("no-applicable-grant");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(3)').disabled`)).toBe(true);
  await page.evaluate("window.staleDelete.click()");
  await page.settle();
  expect(await text("#current-decision")).toContain("DENY");
  expect(await text(`${row} .model-cell`)).toBe("Camry");
  await principal("super-admin");
  await page.click("#toggle-schedule");
  expect(await text("#schedule-result")).toContain("no restriction");
  await principal("admin");
  expect(await page.evaluate(`document.querySelector('${row} button:nth-child(3)').disabled`)).toBe(false);
  await page.click(`${row} button:nth-child(3)`);
  expect(await page.evaluate(`document.querySelector('${row}') === null`)).toBe(true);
});

test("Admin weekday delete remains denied on Saturday and Sunday", async () => {
  await principal("admin");
  for (const clock of ["2024-06-22T10:00:00.000Z", "2024-06-23T10:00:00.000Z"]) {
    // Seed the public persisted demo clock, then exercise the real reloaded gallery.
    await page.evaluate(`{ const state=JSON.parse(localStorage.getItem('mizan52.state'));state.clockTime=${JSON.stringify(clock)};localStorage.setItem('mizan52.state',JSON.stringify(state)); }`);
    await page.reload();
    expect(await text("#schedule-result")).toContain("no-applicable-grant");
    expect(await page.evaluate(`document.querySelector('${row} button:nth-child(3)').disabled`)).toBe(true);
    await principal("super-admin");
    await page.evaluate(`window.weekendDelete=document.querySelector('${row} button:nth-child(3)')`);
    await principal("admin");
    await page.evaluate("window.weekendDelete.click()");
    await page.settle();
    expect(await text("#current-decision")).toContain("DENY");
    expect(await text(`${row} .model-cell`)).toBe("Camry");
    await page.reload();
    expect(await text(`${row} .model-cell`)).toBe("Camry");
  }
});

test("malformed persisted demo state resets to the working defaults", async () => {
  await principal("admin");
  await page.evaluate("{ const state=JSON.parse(localStorage.getItem('mizan52.state'));state.principal='invented';state.scheduleStartH=null;state.cars=[{id:1,make:'Broken',model:'Broken'}];localStorage.setItem('mizan52.state',JSON.stringify(state)); }");
  await page.reload();
  expect(await page.evaluate("document.querySelector('[data-principal=super-admin]').getAttribute('aria-checked')")).toBe("true");
  expect(await text(`${row} .model-cell`)).toBe("Camry");
  expect(await text("#schedule-result")).toContain("inside schedule");
});

test("non-managers cannot change schedule settings or the evaluation clock", async () => {
  await principal("admin");
  await page.evaluate("const el=document.querySelector('#toggle-schedule');el.checked=false;el.dispatchEvent(new Event('change',{bubbles:true}))");
  await page.settle();
  expect(await page.evaluate("document.querySelector('#toggle-schedule').checked")).toBe(true);
  await page.change("#schedule-start-h", "12");
  expect(await page.evaluate("document.querySelector('#schedule-start-h').value")).toBe("9");
  await page.evaluate("const button=document.querySelector('#clock-inc');button.disabled=false;button.click()");
  await page.settle();
  expect(await text("#clock-display")).toBe("2024-06-17 10:00 UTC");
  expect(await text("#current-decision")).toContain("DENY");
  await page.reload();
  expect(await page.evaluate("document.querySelector('#toggle-schedule').checked")).toBe(true);
  expect(await text("#clock-display")).toBe("2024-06-17 10:00 UTC");
});
