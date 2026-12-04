import { pathToFileURL } from "node:url";

export const requiredJobs = ["core_memory", "compose", "gallery", "packaging"];

export function evaluateNeeds(raw) {
  if (typeof raw !== "string" || raw.length === 0) return false;

  let needs;
  try {
    needs = JSON.parse(raw);
  } catch {
    return false;
  }

  if (needs === null || typeof needs !== "object" || Array.isArray(needs)) return false;
  const actualJobs = Object.keys(needs).sort();
  const expectedJobs = [...requiredJobs].sort();
  if (actualJobs.length !== expectedJobs.length
    || actualJobs.some((job, index) => job !== expectedJobs[index])) return false;

  return requiredJobs.every((job) => needs[job]?.result === "success");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const needs = process.env.NEEDS_JSON;
  if (!evaluateNeeds(needs)) {
    console.error("Required CI jobs are missing or did not all succeed.");
    process.exitCode = 1;
  }
}
