/**
 * Mizan — Authorization Decision Ledger
 *
 * Interactive demo with three principals:
 * - Super Admin: full cars access + manage-policy permission
 * - Admin: full cars access only
 * - Support: read/create/delete grants with deny override for delete
 *
 * Only Super Admin can modify the in-memory policy (checked through a
 * real Mizan "manage-policy" decision). Every protected action on the
 * cars table and every policy mutation goes through evaluate() first.
 *
 * Demo state is persisted in localStorage across reloads on the same origin.
 * The browser's principal selector and policy controls are not authentication.
 */

import { evaluate } from "@mizan/core";
import type { CoreDecision, EffectiveFact, ActivitySchedule } from "@mizan/core";
import { expandRoles } from "@mizan/core/normalization";
import type { RoleDefinition, RoleAssignment } from "@mizan/core/normalization";

// ─── Types ─────────────────────────────────────────────────────────────────

type PrincipalId = "super-admin" | "admin" | "support";
type PresentationMode = "disabled" | "hide";
type CarAction = "cars.read" | "cars.create" | "cars.update" | "cars.delete";

interface Car {
  id: number;
  make: string;
  model: string;
}

interface DecisionRecord {
  principal: PrincipalId;
  action: string;
  decision: "allow" | "deny";
  reason: string | null;
  timestamp: Date;
}

interface SavedState {
  cars: Car[];
  nextCarId: number;
  updateGrant: boolean;
  deleteDeny: boolean;
  scheduleEnabled: boolean;
  scheduleStartH: number;
  scheduleStartM: number;
  scheduleEndH: number;
  scheduleEndM: number;
  clockTime: string;
  principal: PrincipalId;
  mode: PresentationMode;
}

// ─── localStorage persistence ───────────────────────────────────────────────

const STORAGE_KEY = "mizan52.state";

function saveState(): void {
  const data: SavedState = {
    cars,
    nextCarId,
    updateGrant: policySource.hasFact("support", "cars.update", "grant"),
    deleteDeny: policySource.hasFact("support", "cars.delete", "deny"),
    scheduleEnabled,
    scheduleStartH,
    scheduleStartM,
    scheduleEndH,
    scheduleEndM,
    clockTime: clockTime.toISOString(),
    principal: currentPrincipal,
    mode: presentationMode,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage full or unavailable — degrade silently */
  }
}

function loadSavedState(): SavedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return isSavedState(value) ? value : null;
  } catch {
    return null;
  }
}


function isSavedState(value: unknown): value is SavedState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as Partial<SavedState>;
  if (!Array.isArray(state.cars) || !state.cars.every((car: unknown) => {
    if (typeof car !== "object" || car === null) return false;
    const item = car as Partial<Car>;
    return Number.isSafeInteger(item.id) && item.id! > 0 &&
      typeof item.make === "string" && item.make.trim().length > 0 &&
      typeof item.model === "string" && item.model.trim().length > 0;
  })) return false;
  const ids = state.cars.map((car) => car.id);
  if (new Set(ids).size !== ids.length || !Number.isSafeInteger(state.nextCarId) ||
    state.nextCarId! <= 0 || ids.some((id) => id >= state.nextCarId!)) return false;
  if (state.principal !== "super-admin" && state.principal !== "admin" && state.principal !== "support") return false;
  if (state.mode !== "disabled" && state.mode !== "hide") return false;
  if (typeof state.updateGrant !== "boolean" || typeof state.deleteDeny !== "boolean" ||
    typeof state.scheduleEnabled !== "boolean") return false;
  for (const [number, max] of [
    [state.scheduleStartH, 23], [state.scheduleEndH, 23],
    [state.scheduleStartM, 59], [state.scheduleEndM, 59],
  ] as const) {
    if (typeof number !== "number" || !Number.isInteger(number) || number < 0 || number > max) return false;
  }
  return typeof state.clockTime === "string" && Number.isSafeInteger(Date.parse(state.clockTime));
}

// Demo-owned overrides. These are complete local fixtures, not remote evidence.
class DemoPolicy {
  private readonly factsByPrincipal = new Map<string, EffectiveFact[]>();

  addFact(principalId: string, fact: EffectiveFact): void {
    const facts = this.factsByPrincipal.get(principalId) ?? [];
    facts.push(fact);
    this.factsByPrincipal.set(principalId, facts);
  }

  removeFact(principalId: string, permission: string): void {
    const facts = this.getFacts(principalId);
    this.factsByPrincipal.set(principalId, facts.filter((fact) => fact.permission !== permission));
  }

  hasFact(principalId: string, permission: string, effect: "grant" | "deny"): boolean {
    return this.getFacts(principalId).some((fact) => fact.permission === permission && fact.effect === effect);
  }

  getFacts(principalId: string): readonly EffectiveFact[] {
    return this.factsByPrincipal.get(principalId) ?? [];
  }
}

const roles: readonly RoleDefinition[] = [
  {
    name: "super-admin",
    permissions: [
      { permission: "cars.*", effect: "grant" },
      { permission: "manage-policy", effect: "grant" },
    ],
  },
  {
    name: "admin",
    permissions: ["cars.read", "cars.create", "cars.update"].map((permission) => ({ permission, effect: "grant" })),
  },
  {
    name: "support",
    permissions: ["cars.read", "cars.create", "cars.delete"].map((permission) => ({ permission, effect: "grant" })),
  },
  {
    name: "scheduled-delete",
    permissions: [{ permission: "cars.delete", effect: "grant" }],
  },
];
const knownActions = ["cars.read", "cars.create", "cars.update", "cars.delete", "manage-policy"];
const policySource = new DemoPolicy();

function applyDefaultPolicyFacts(): void {
  policySource.addFact("support", { permission: "cars.delete", effect: "deny" });
}

function restorePolicyFactsFromSaved(saved: SavedState): void {
  if (saved.deleteDeny) policySource.addFact("support", { permission: "cars.delete", effect: "deny" });
  if (saved.updateGrant) policySource.addFact("support", { permission: "cars.update", effect: "grant" });
}

/** The demo host supplies complete facts, recognized actions and its controlled clock. */
function evaluateFor(principal: PrincipalId, action: string): CoreDecision {
  const assignments: RoleAssignment[] = [{ roleName: principal }];
  if (principal === "admin") {
    assignments.push({
      roleName: "scheduled-delete",
      ...(scheduleEnabled ? {
        schedules: [makeWeekSchedule(scheduleStartH, scheduleStartM, scheduleEndH, scheduleEndM)],
      } : {}),
    });
  }
  const { facts } = expandRoles(roles, assignments, policySource.getFacts(principal));
  return evaluate({ action, snapshot: { facts, knownActions }, at: clockTime.getTime() });
}

function decideAt(permission: string): CoreDecision {
  return evaluateFor(currentPrincipal, permission);
}

// Rendering fails closed on developer errors. Mutation paths surface errors instead.
function safeDecideAt(permission: string): CoreDecision | { outcome: "deny"; code: "contract-error" } {
  try {
    return decideAt(permission);
  } catch (error) {
    console.error(error);
    return { outcome: "deny", code: "contract-error" };
  }
}

// ─── Application state ─────────────────────────────────────────────────────

let currentPrincipal: PrincipalId = "super-admin";
let presentationMode: PresentationMode = "disabled";
let lastDecision: DecisionRecord | null = null;

let scheduleEnabled = true;
let scheduleStartH = 9;
let scheduleStartM = 0;
let scheduleEndH = 17;
let scheduleEndM = 0;

const INITIAL_CLOCK = new Date("2024-06-17T10:00:00Z");
let clockTime = new Date(INITIAL_CLOCK);

// Car data — defaults, then potentially overwritten by saved state below.
const DEFAULT_CARS: Car[] = [
  { id: 1, make: "Toyota", model: "Camry" },
  { id: 2, make: "Honda", model: "Civic" },
  { id: 3, make: "Ford", model: "Focus" },
];
let cars: Car[] = [...DEFAULT_CARS];
let nextCarId = 4;

// ─── Restore persisted state ───────────────────────────────────────────────

const saved = loadSavedState();
if (saved && Array.isArray(saved.cars)) {
  cars = saved.cars;
  nextCarId = saved.nextCarId;
  currentPrincipal = saved.principal;
  presentationMode = saved.mode;
  scheduleEnabled = saved.scheduleEnabled;
  scheduleStartH = saved.scheduleStartH;
  scheduleStartM = saved.scheduleStartM;
  scheduleEndH = saved.scheduleEndH;
  scheduleEndM = saved.scheduleEndM;
  // Clamp persisted values to valid ranges (corrupted localStorage guard).
  scheduleStartH = Math.max(0, Math.min(23, scheduleStartH));
  scheduleStartM = Math.max(0, Math.min(59, scheduleStartM));
  scheduleEndH = Math.max(0, Math.min(23, scheduleEndH));
  scheduleEndM = Math.max(0, Math.min(59, scheduleEndM));
  clockTime = new Date(saved.clockTime);
  if (isNaN(clockTime.getTime())) {
    clockTime = new Date(INITIAL_CLOCK);
  }
  restorePolicyFactsFromSaved(saved);
} else {
  applyDefaultPolicyFacts();
}

// ─── DOM helpers ───────────────────────────────────────────────────────────

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} not found`);
  return el as T;
}

// ─── Feedback ──────────────────────────────────────────────────────────────

let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

function showFeedback(msg: string, type: "success" | "error" | "info" = "info"): void {
  const el = byId("feedback");
  el.textContent = msg;
  el.className = `feedback feedback-${type} visible`;
  if (feedbackTimer) clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => el.classList.remove("visible"), 3500);
}

// ─── Decision banner ───────────────────────────────────────────────────────

function showDecision(
  principal: PrincipalId,
  action: string,
  decision: "allow" | "deny",
  reason: string | null,
): void {
  lastDecision = { principal, action, decision, reason, timestamp: new Date() };
  updateDecisionBanner();
}

function clearDecision(): void {
  lastDecision = null;
  const strip = byId("current-decision");
  // Wipe all visible state so no stale actor/permission leaks through.
  strip.className = "decision-strip";
  strip.querySelector(".decision-actor-label")!.textContent = "";
  strip.querySelector(".decision-verb")!.textContent = "";
  strip.querySelector(".decision-outcome")!.textContent = "";
  strip.querySelector(".decision-reason")!.textContent = "";
  strip.hidden = true;
  const trace = byId("decision-trace");
  trace.innerHTML = `<p class="trace-placeholder">${formatPrincipal(currentPrincipal)} selected — attempt an action to see the decision trace.<\/p>`;
}

function updateDecisionBanner(): void {
  const strip = byId("current-decision");
  const labelEl = strip.querySelector(".decision-actor-label")!;
  const verbEl = strip.querySelector(".decision-verb")!;
  const outcomeEl = strip.querySelector(".decision-outcome")!;
  const reasonEl = strip.querySelector(".decision-reason")!;

  if (!lastDecision) {
    strip.hidden = true;
    return;
  }

  strip.hidden = false;
  const d = lastDecision;
  const isAllow = d.decision === "allow";
  strip.className = `decision-strip result-${d.decision}`;
  labelEl.textContent = formatPrincipal(d.principal);
  verbEl.textContent = `· ${d.action} →`;
  outcomeEl.textContent = isAllow ? "ALLOW" : "DENY";
  reasonEl.textContent = d.reason ? d.reason : "";
}

function formatPrincipal(id: PrincipalId): string {
  switch (id) {
    case "super-admin": return "Super Admin";
    case "admin": return "Admin";
    case "support": return "Support";
  }
}

// ─── Permission summary (sidebar) ────────────────────────────────────────

/** Evaluate every relevant permission for the current principal and render the sidebar list. */
async function renderPermissions(): Promise<void> {
  const list = byId<HTMLUListElement>("perm-summary");
  const perms = [
    "cars.read",
    "cars.create",
    "cars.update",
    "cars.delete",
    "manage-policy",
  ];
  const results = await Promise.all(
    perms.map(async (p) => {
      try {
        const r = decideAt(p);
        return { permission: p, result: r };
      } catch {
        return { permission: p, result: { outcome: "deny" as const, code: "contract-error" } };
      }
    }),
  );

  list.innerHTML = results
    .map(({ permission, result }) => {
      const isAllow = result.outcome === "allow";
      const cls = isAllow ? "allow" : "deny";
      const badge = isAllow ? "✓" : `✗ ${result.code ?? ""}`;
      return `<li class="perm-${cls}"><span class="perm-key">${permission}</span><span class="perm-badge ${cls}">${badge}</span></li>`;
    })
    .join("");
}

// ─── Decision trace ────────────────────────────────────────────────────────

function updateTrace(
  action: string,
  decision: "allow" | "deny",
  reason: string | null,
  details?: string[],
): void {
  const trace = byId("decision-trace");
  const entry = document.createElement("div");
  entry.className = "trace-entry";

  const isAllow = decision === "allow";

  const permSpan = document.createElement("span");
  permSpan.className = "trace-permission";
  permSpan.textContent = action;
  entry.appendChild(permSpan);

  const resultSpan = document.createElement("span");
  resultSpan.className = `trace-result trace-result--${decision}`;
  resultSpan.textContent = isAllow ? "✓ allow" : "✗ deny";
  entry.appendChild(resultSpan);

  if (reason) {
    const reasonSpan = document.createElement("span");
    reasonSpan.className = "trace-reason";
    reasonSpan.textContent = reason;
    entry.appendChild(reasonSpan);
  }

  if (details) {
    for (const d of details) {
      const detailDiv = document.createElement("div");
      detailDiv.className = "trace-detail";
      detailDiv.textContent = d;
      entry.appendChild(detailDiv);
    }
  }

  trace.querySelector(".trace-placeholder")?.remove();
  trace.prepend(entry);
  while (trace.children.length > 8) {
    trace.lastElementChild?.remove();
  }
}

// ─── Protected action path (cars table) ────────────────────────────────────

async function attemptAction(action: CarAction, onAllowed: () => void): Promise<void> {
  try {
    const result = decideAt(action);
    showDecision(currentPrincipal, action, result.outcome, result.code);

    if (result.outcome === "allow") {
      onAllowed();
      showFeedback(`"${action}" → allowed`, "success");
      updateTrace(action, "allow", null, [
        `Principal: ${formatPrincipal(currentPrincipal)}`,
        "Grant from role or policy source matched.",
      ]);
    } else {
      const reason = result.code ?? "unknown";
      showFeedback(`"${action}" → denied (${reason})`, "error");
      updateTrace(action, "deny", reason, [
        `Principal: ${formatPrincipal(currentPrincipal)}`,
        `Denial reason: ${reason}.`,
      ]);
    }
  } catch {
    showFeedback(`${action} check failed`, "error");
  }
  await renderTable();
}

// ─── Protected management path ─────────────────────────────────────────────

function attemptManagement(
  onAllowed: () => void,
  label: string = "Policy change",
): boolean {
  try {
    const result = decideAt("manage-policy");
    showDecision(currentPrincipal, "manage-policy", result.outcome, result.code);

    if (result.outcome === "allow") {
      onAllowed();
      showFeedback("Policy change applied → re-evaluated", "success");
      updateTrace("manage-policy", "allow", null, [`${label} — granted.`]);
      saveState();
      return true;
    } else {
      showFeedback("Policy management denied — only Super Admin can manage policy", "error");
      updateTrace("manage-policy", "deny", result.code, [`${label} — blocked.`]);
      return false;
    }
  } catch {
    showFeedback("Policy check failed", "error");
    return false;
  }
}

// ─── Render cars table ─────────────────────────────────────────────────────

async function renderTable(): Promise<void> {
  const tbody = byId<HTMLTableSectionElement>("cars-tbody");

  const [readResult, updateResult, deleteResult] = await Promise.all([
    safeDecideAt("cars.read"),
    safeDecideAt("cars.update"),
    safeDecideAt("cars.delete"),
  ]);

  tbody.innerHTML = "";

  for (const car of cars) {
    const tr = document.createElement("tr");
    tr.dataset.carId = String(car.id);
    appendTd(tr, String(car.id));
    appendTd(tr, car.make);
    const modelTd = document.createElement("td");
    modelTd.className = "model-cell";
    modelTd.textContent = car.model;
    tr.appendChild(modelTd);

    const actionsTd = document.createElement("td");
    actionsTd.className = "actions-cell";

    addActionBtn(actionsTd, "Read", readResult, () =>
      attemptAction("cars.read", () =>
        showFeedback(`Car #${car.id}: ${car.make} ${car.model}`, "info"),
      ),
    );
    addActionBtn(actionsTd, "Update", updateResult, () =>
      attemptAction("cars.update", () => {
        closeActiveEditor();
        activeEditor = car.id;
        renderTable();
      }),
    );
    addActionBtn(actionsTd, "Delete", deleteResult, () =>
      attemptAction("cars.delete", () => {
        cars = cars.filter((c) => c.id !== car.id);
        showFeedback(`Car #${car.id} deleted`, "success");
        saveState();
        renderTable();
      }),
    );

    tr.appendChild(actionsTd);
    tbody.appendChild(tr);

    // If this car is being edited, render the update editor row directly below.
    if (activeEditor === car.id) {
      tbody.appendChild(buildUpdateEditorRow(car));
    }
  }

  const createResult = await safeDecideAt("cars.create");
  const createBtn = byId<HTMLButtonElement>("create-car-btn");
  if (createResult.outcome === "allow") {
    createBtn.removeAttribute("disabled");
  } else {
    createBtn.disabled = true;
  }
}

function appendTd(tr: HTMLTableRowElement, text: string): void {
  const td = document.createElement("td");
  td.textContent = text;
  tr.appendChild(td);
}

function addActionBtn(
  container: HTMLElement,
  label: string,
  result: ReturnType<typeof safeDecideAt>,
  onClick: () => void,
): void {
  const btn = document.createElement("button");
  btn.textContent = label;
  btn.className = "action-btn";

  if (result.outcome === "deny") {
    btn.classList.add("action-btn--denied");
    btn.title = `Denied: ${result.code ?? "unknown"}`;
    if (presentationMode === "hide") {
      btn.hidden = true;
    } else {
      btn.disabled = true;
      if (result.code) {
        const badge = document.createElement("span");
        badge.className = "deny-reason";
        badge.textContent = result.code;
        btn.appendChild(document.createTextNode(" "));
        btn.appendChild(badge);
      }
    }
  } else {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      onClick();
    });
  }
  container.appendChild(btn);
}

// ─── Principal switching ───────────────────────────────────────────────────

function syncScheduleUI(): void {
  byId<HTMLInputElement>("toggle-schedule").checked = scheduleEnabled;
  byId<HTMLInputElement>("schedule-start-h").value = String(scheduleStartH);
  byId<HTMLInputElement>("schedule-start-m").value = String(scheduleStartM);
  byId<HTMLInputElement>("schedule-end-h").value = String(scheduleEndH);
  byId<HTMLInputElement>("schedule-end-m").value = String(scheduleEndM);
  const isSuper = currentPrincipal === "super-admin";
  byId<HTMLInputElement>("toggle-schedule").disabled = !isSuper;
  byId<HTMLInputElement>("schedule-start-h").disabled = !isSuper;
  byId<HTMLInputElement>("schedule-start-m").disabled = !isSuper;
  byId<HTMLInputElement>("schedule-end-h").disabled = !isSuper;
  byId<HTMLInputElement>("schedule-end-m").disabled = !isSuper;
  byId<HTMLButtonElement>("clock-dec").disabled = !isSuper;
  byId<HTMLButtonElement>("clock-inc").disabled = !isSuper;
  byId<HTMLButtonElement>("clock-reset").disabled = !isSuper;
}

async function setPrincipal(id: PrincipalId): Promise<void> {
  currentPrincipal = id;

  document.querySelectorAll<HTMLButtonElement>(".segmented-btn[data-principal]").forEach((btn) => {
    const isActive = btn.dataset.principal === id;
    btn.setAttribute("aria-checked", String(isActive));
    btn.classList.toggle("active", isActive);
  });

  const isSuper = id === "super-admin";
  byId("policy-super-admin").hidden = !isSuper;
  byId("policy-locked").hidden = isSuper;

  // Schedule bar is visible to all principals (so everyone sees the status)
  // but only Super Admin can interact with the controls.
  byId("schedule-bar").hidden = false;
  syncScheduleUI();

  document.querySelectorAll<HTMLSpanElement>(".actor-name").forEach((el) => {
    el.style.display = el.dataset.actor === id ? "inline" : "none";
  });

  closeActiveEditor();
  clearDecision();
  syncPolicyUI();
  await Promise.all([
    renderPermissions(),
    renderTable(),
  ]);
}

// ─── Policy UI sync ────────────────────────────────────────────────────────

function syncPolicyUI(): void {
  byId<HTMLInputElement>("toggle-update-grant").checked =
    policySource.hasFact("support", "cars.update", "grant");
  byId<HTMLInputElement>("toggle-delete-deny").checked =
    policySource.hasFact("support", "cars.delete", "deny");
}

// ─── Policy toggle handlers (protected by management check) ─────────────────

function setupPolicyToggles(): void {
  byId<HTMLInputElement>("toggle-update-grant").addEventListener("change", async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    const granted = attemptManagement(() => {
      if (checked) {
        policySource.addFact("support", { permission: "cars.update", effect: "grant" });
      } else {
        policySource.removeFact("support", "cars.update");
      }
    }, `Toggle cars.update grant: ${checked ? "add" : "remove"}`);
    if (!granted) {
      byId<HTMLInputElement>("toggle-update-grant").checked = !checked;
    }
    await renderTable();
    renderPermissions();
    saveState();
  });

  byId<HTMLInputElement>("toggle-delete-deny").addEventListener("change", async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    const granted = attemptManagement(() => {
      if (checked) {
        policySource.addFact("support", { permission: "cars.delete", effect: "deny" });
      } else {
        policySource.removeFact("support", "cars.delete");
      }
    }, `Toggle cars.delete deny: ${checked ? "add" : "remove"}`);
    if (!granted) {
      byId<HTMLInputElement>("toggle-delete-deny").checked = !checked;
    }
    await renderTable();
    renderPermissions();
    saveState();
  });
}

// ─── Schedule helpers ───────────────────────────────────────────────────────

function makeWeekSchedule(sh: number, sm: number, eh: number, em: number): ActivitySchedule {
  const start = `${String(sh).padStart(2, "0")}:${String(sm).padStart(2, "0")}`;
  const end = `${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}`;
  const times = [{ start, end }];
  return {
    timezone: "UTC",
    weeks: [
      { day: "monday", times },
      { day: "tuesday", times },
      { day: "wednesday", times },
      { day: "thursday", times },
      { day: "friday", times },
    ],
  };
}

function updateClockDisplay(): void {
  const display = byId("clock-display");
  display.textContent = clockTime.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/** Display Admin's scheduled assignment result and refresh the current principal. */
async function evaluateSchedule(): Promise<void> {
  try {
    const result = evaluateFor("admin", "cars.delete");
    const el = byId("schedule-result");
    const isAllow = result.outcome === "allow";
    el.innerHTML = `<div class="${isAllow ? "allow" : "deny"}">${
      isAllow
        ? scheduleEnabled
          ? "✓ cars.delete (Admin) — inside schedule"
          : "✓ cars.delete (Admin) — no restriction"
        : `✗ cars.delete (Admin) — ${result.code ?? "unknown"}`
    }</div>`;
    el.className = "schedule-result";

    await Promise.all([
      renderTable(),
      renderPermissions(),
    ]);
  } catch {
    byId("schedule-result").innerHTML = "<div>Error evaluating schedule</div>";
  }
}

function setupScheduleControls(): void {
  const toggle = byId<HTMLInputElement>("toggle-schedule");
  toggle.addEventListener("change", async () => {
    const checked = toggle.checked;
    const granted = attemptManagement(() => {
      scheduleEnabled = checked;
    }, `Toggle schedule: ${checked ? "enable" : "disable"}`);
    if (!granted) {
      toggle.checked = !checked;
      return;
    }
    await evaluateSchedule();
    saveState();
  });

  const setupHourInput = (id: string, setter: (v: number) => void): void => {
    const input = byId<HTMLInputElement>(id);
    input.addEventListener("change", async () => {
      const val = Number(input.value);
      if (!Number.isFinite(val)) {
        syncScheduleUI();
        return;
      }
      const max = input.classList.contains("minute") ? 59 : 23;
      input.value = String(Math.max(0, Math.min(max, Math.trunc(val))));

      const granted = attemptManagement(() => {
        setter(Number(input.value));
      }, "Adjust schedule hours");
      if (!granted) {
        const isHour = !input.classList.contains("minute");
        input.value = String(
          id.includes("start")
            ? (isHour ? scheduleStartH : scheduleStartM)
            : (isHour ? scheduleEndH : scheduleEndM),
        );
        return;
      }
      await evaluateSchedule();
      saveState();
    });
  };

  setupHourInput("schedule-start-h", (v) => { scheduleStartH = v; });
  setupHourInput("schedule-start-m", (v) => { scheduleStartM = v; });
  setupHourInput("schedule-end-h", (v) => { scheduleEndH = v; });
  setupHourInput("schedule-end-m", (v) => { scheduleEndM = v; });

  byId("clock-inc").addEventListener("click", async () => {
    const granted = attemptManagement(() => {
      clockTime = new Date(clockTime.getTime() + 3_600_000);
    }, "Advance clock");
    if (!granted) return;
    updateClockDisplay();
    await evaluateSchedule();
    saveState();
  });

  byId("clock-dec").addEventListener("click", async () => {
    const granted = attemptManagement(() => {
      clockTime = new Date(clockTime.getTime() - 3_600_000);
    }, "Rewind clock");
    if (!granted) return;
    updateClockDisplay();
    await evaluateSchedule();
    saveState();
  });

  byId("clock-reset").addEventListener("click", async () => {
    const granted = attemptManagement(() => {
      clockTime = new Date(INITIAL_CLOCK);
    }, "Reset clock");
    if (!granted) return;
    updateClockDisplay();
    await evaluateSchedule();
    saveState();
  });
}

// ─── Inline create form ────────────────────────────────────────────────────

let activeEditor: "create" | number | null = null;
let updateDraft: Car | null = null;

function closeActiveEditor(): void {
  updateDraft = null;
  if (activeEditor === "create") {
    byId("create-form").hidden = true;
  }
  activeEditor = null;
}

function showCreateForm(): void {
  if (activeEditor !== null) closeActiveEditor();
  activeEditor = "create";
  byId("create-form").hidden = false;
  byId<HTMLInputElement>("create-make").value = "";
  byId<HTMLInputElement>("create-model").value = "";
  byId<HTMLInputElement>("create-make").focus();
  renderTable();
}

function hideCreateForm(): void {
  byId("create-form").hidden = true;
  if (activeEditor === "create") activeEditor = null;
}

function setupCreateForm(): void {
  byId<HTMLButtonElement>("create-car-btn").addEventListener("click", async () => {
    const result = decideAt("cars.create");
    if (result.outcome === "allow") {
      showCreateForm();
    } else {
      showDecision(currentPrincipal, "cars.create", result.outcome, result.code);
      showFeedback("cars.create denied", "error");
    }
  });

  byId<HTMLButtonElement>("create-save").addEventListener("click", async () => {
    const make = byId<HTMLInputElement>("create-make").value.trim();
    const model = byId<HTMLInputElement>("create-model").value.trim();
    if (!make || !model) return;
    hideCreateForm();
    await attemptAction("cars.create", () => {
      cars.push({ id: nextCarId++, make, model });
      saveState();
    });
  });

  byId<HTMLButtonElement>("create-cancel").addEventListener("click", hideCreateForm);

  byId<HTMLInputElement>("create-model").addEventListener("keydown", (e) => {
    if (e.key === "Enter") byId<HTMLButtonElement>("create-save").click();
    if (e.key === "Escape") hideCreateForm();
  });
  byId<HTMLInputElement>("create-make").addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideCreateForm();
  });
}

// ─── Update editor row (rendered deterministically inside renderTable) ────

function buildUpdateEditorRow(car: Car): HTMLTableRowElement {
  const row = document.createElement("tr");
  row.className = "update-editor-row";

  const mkInput = (val: string, label: string) => {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "inline-input";
    inp.value = val;
    inp.setAttribute("aria-label", label);
    return inp;
  };

  if (updateDraft?.id !== car.id) updateDraft = { ...car };
  const makeInput = mkInput(updateDraft.make, "Car make");
  const modelInput = mkInput(updateDraft.model, "Car model");
  const rememberDraft = () => {
    updateDraft = { id: car.id, make: makeInput.value, model: modelInput.value };
  };
  makeInput.addEventListener("input", rememberDraft);
  modelInput.addEventListener("input", rememberDraft);

  const saveBtn = document.createElement("button");
  saveBtn.className = "inline-btn inline-btn--primary";
  saveBtn.textContent = "Save";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "inline-btn";
  cancelBtn.textContent = "Cancel";

  const finish = async (save: boolean) => {
    if (save) {
      const newMake = makeInput.value.trim();
      const newModel = modelInput.value.trim();
      if (!newMake || !newModel) {
        showFeedback("Make and model cannot be empty", "error");
        return;
      }
      // Save uses the same current authorization, banner and trace as other actions.
      activeEditor = null;
      updateDraft = null;
      await attemptAction("cars.update", () => {
        car.make = newMake;
        car.model = newModel;
        saveState();
      });
      return;
    }
    closeActiveEditor();
    renderTable();
  };

  saveBtn.addEventListener("click", () => finish(true));
  cancelBtn.addEventListener("click", () => finish(false));
  makeInput.addEventListener("keydown", (e) => { if (e.key === "Escape") finish(false); });
  modelInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });

  // ID cell (empty)
  row.appendChild(document.createElement("td"));
  // Make cell
  const makeTd = document.createElement("td");
  makeTd.appendChild(makeInput);
  row.appendChild(makeTd);
  // Model cell
  const modelTd = document.createElement("td");
  modelTd.appendChild(modelInput);
  row.appendChild(modelTd);
  // Actions cell
  const actionsTd = document.createElement("td");
  actionsTd.appendChild(saveBtn);
  actionsTd.appendChild(document.createTextNode(" "));
  actionsTd.appendChild(cancelBtn);
  row.appendChild(actionsTd);

  // Focus the first field after render.
  requestAnimationFrame(() => makeInput.focus());

  return row;
}

// ─── Bootstrap ─────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll<HTMLButtonElement>("[data-principal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setPrincipal(btn.dataset.principal as PrincipalId);
      saveState();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      presentationMode = btn.dataset.mode as PresentationMode;
      document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
        const isActive = b.dataset.mode === presentationMode;
        b.setAttribute("aria-checked", String(isActive));
      });
      renderTable();
      saveState();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => {
    button.setAttribute("aria-checked", String(button.dataset.mode === presentationMode));
  });
  setupCreateForm();

  byId<HTMLButtonElement>("reset-demo-btn").addEventListener("click", () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    location.reload();
  });

  setupPolicyToggles();
  setupScheduleControls();

  setPrincipal(currentPrincipal);
  updateClockDisplay();
  evaluateSchedule();
  // Decision strip starts hidden — no stale state.
});
