import { Connection, startBrowser } from "../../examples/interactive-decision-demo/browser-driver.mjs";
import { navigateDocument } from "./browser-navigation.mjs";

const failureStages = new Set(["input", "startup", "navigation", "signin", "ssr", "signout", "switch", "switch-email", "switch-password", "switch-submit", "switch-auth", "switch-auth-denied", "switch-data", "switch-wait", "switch-identity", "switch-value", "switch-stale", "console", "cleanup"]);
let stage = "input";
let browser;
const pages = [];
const connections = [];
const pageConnections = new WeakMap();

function requireCondition(condition) {
  if (!condition) throw new Error("acceptance condition failed");
}

function validateInput(input) {
  requireCondition(input && typeof input === "object" && !Array.isArray(input));
  const origin = new URL(input.origin);
  requireCondition(origin.protocol === "http:");
  requireCondition(["127.0.0.1", "localhost", "[::1]", "::1"].includes(origin.hostname));
  requireCondition(origin.username === "" && origin.password === "" && origin.pathname === "/" && !origin.search && !origin.hash);
  for (const account of [input.first, input.second]) {
    requireCondition(account && typeof account.email === "string" && typeof account.password === "string");
    requireCondition(account.email.length > 0 && account.password.length > 0);
  }
  requireCondition(input.first.email !== input.second.email);
  requireCondition(typeof input.firstValue === "string" && input.firstValue.length > 0);
  requireCondition(typeof input.secondValue === "string" && input.secondValue.length > 0);
  requireCondition(input.firstValue !== input.secondValue);
  return { ...input, origin: origin.href };
}

async function establishSession(page, origin, account) {
  const status = await page.evaluate(`(async () => {
    const response = await fetch(new URL('/api/auth/sign-in/email', ${JSON.stringify(origin)}), {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: ${JSON.stringify(JSON.stringify({ email: account.email, password: account.password }))}
    });
    return response.status;
  })()`);
  requireCondition(status >= 200 && status < 300);
}

async function navigateHome(page, origin) {
  await navigateDocument(pageConnections.get(page), origin);
  await page.wait("document.readyState === 'complete' && (document.querySelector('.project-card') || document.querySelector('.access-panel'))");
}

async function readVisibleState(page) {
  return page.evaluate(`(() => ({
    identity: document.querySelector('.identity-line b')?.textContent?.trim() ?? '',
    value: document.querySelector('#project-note')?.value ?? '',
    hasPrivateCard: Boolean(document.querySelector('.project-card')),
    hasLogin: Boolean(document.querySelector('.access-panel')),
    content: document.body.innerText + '\\n' + [...document.querySelectorAll('textarea')].map((field) => field.value).join('\\n')
  }))()`);
}

async function assertIdentityView(page, expectedValue, forbiddenValue) {
  await page.wait("document.querySelector('.project-card') && document.querySelector('#project-note')?.value.length > 0");
  const state = await readVisibleState(page);
  requireCondition(state.hasPrivateCard && !state.hasLogin);
  requireCondition(state.identity.length > 0);
  requireCondition(state.value === expectedValue && !state.content.includes(forbiddenValue));
  return state;
}

async function fillReactInput(page, selector, value) {
  await page.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!(input instanceof HTMLInputElement)) throw new Error('input unavailable');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function signInThroughUi(page, account) {
  stage = "switch-email";
  await fillReactInput(page, '.access-panel input[type="email"]', account.email);
  stage = "switch-password";
  await fillReactInput(page, '.access-panel input[type="password"]', account.password);
  stage = "switch-submit";
  await page.click('.access-panel button[type="submit"]');
  stage = "switch-auth";
  await page.wait("[...document.querySelectorAll('.notice')].some(el => el.textContent === 'Signed in.' || el.textContent.startsWith('Sign-in failed.'))");
  const denied = await page.evaluate("[...document.querySelectorAll('.notice')].some(el => el.textContent.startsWith('Sign-in failed.'))");
  stage = denied ? "switch-auth-denied" : "switch-data";
  requireCondition(!denied);
  try {
    await page.wait("Boolean(document.querySelector('.project-card') && document.querySelector('#project-note'))");
  } catch {
    throw new Error("browser query state unavailable");
  }
}

try {
  const input = validateInput(JSON.parse(await Bun.stdin.text()));
  stage = "startup";
  browser = await startBrowser({
    serve: () => ({ url: new URL(input.origin), stop() {} }),
    connect: async (url, options) => {
      const connection = await Connection.open(url, options);
      connections.push(connection);
      return connection;
    },
  });

  stage = "navigation";
  const pageA = await browser.page();
  pages.push(pageA);
  pageConnections.set(pageA, connections.at(-1));
  const pageB = await browser.page();
  pages.push(pageB);
  pageConnections.set(pageB, connections.at(-1));
  await Promise.all([navigateHome(pageA, input.origin), navigateHome(pageB, input.origin)]);

  stage = "signin";
  await Promise.all([
    establishSession(pageA, input.origin, input.first),
    establishSession(pageB, input.origin, input.second),
  ]);
  await Promise.all([navigateHome(pageA, input.origin), navigateHome(pageB, input.origin)]);

  stage = "ssr";
  const [stateA, stateB] = await Promise.all([
    assertIdentityView(pageA, input.firstValue, input.secondValue),
    assertIdentityView(pageB, input.secondValue, input.firstValue),
  ]);
  requireCondition(stateA.identity !== stateB.identity);
  requireCondition(!stateA.content.includes(stateB.identity) && !stateB.content.includes(stateA.identity));
  const serverViews = await Promise.all([
    [pageA, stateA.identity, stateB.identity, input.secondValue],
    [pageB, stateB.identity, stateA.identity, input.firstValue],
  ].map(async ([page, expected, forbidden, forbiddenValue]) => page.evaluate(`(async () => {
    const response = await fetch('/', { credentials: 'same-origin', cache: 'no-store' });
    const html = await response.text();
    return response.status === 200 && html.includes(${JSON.stringify(expected)})
      && !html.includes(${JSON.stringify(forbidden)}) && !html.includes(${JSON.stringify(forbiddenValue)});
  })()`)));
  requireCondition(serverViews.every(Boolean));

  stage = "signout";
  await pageA.click(".quiet-button");
  await pageA.wait("document.querySelector('.access-panel') && !document.querySelector('.project-card')");
  const signedOut = await readVisibleState(pageA);
  requireCondition(signedOut.hasLogin && !signedOut.hasPrivateCard && !signedOut.content.includes(input.firstValue));

  stage = "switch";
  await signInThroughUi(pageA, input.second);
  const switched = await readVisibleState(pageA);
  stage = "switch-identity";
  requireCondition(switched.identity === stateB.identity);
  stage = "switch-value";
  requireCondition(switched.value === input.secondValue);
  stage = "switch-stale";
  requireCondition(!switched.content.includes(input.firstValue));

  stage = "console";
  requireCondition(pageA.errors.length === 0 && pageB.errors.length === 0);
  console.log("PASS BROWSER-SSR isolated account views");
  console.log("PASS BROWSER-CACHE signout and account switch");
} catch {
  console.log(`FAIL BROWSER ${failureStages.has(stage) ? stage : "navigation"}`);
  process.exitCode = 1;
} finally {
  let cleanupFailed = false;
  for (const page of pages.reverse()) {
    try { await page.close(); } catch { cleanupFailed = true; }
  }
  try { await browser?.close(); } catch { cleanupFailed = true; }
  if (cleanupFailed) {
    console.log("FAIL BROWSER cleanup");
    process.exitCode = 1;
  }
}
