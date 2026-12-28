import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function validateDeploymentConfig(config, configPath) {
  if (typeof configPath !== "string" || !isAbsolute(configPath)) throw new Error("TARGET_CONFIG_ABSOLUTE_PATH_REQUIRED");
  if (resolve(dirname(configPath)) !== resolve(root)) throw new Error("TARGET_CONFIG_MUST_BE_APP_ROOT");
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("TARGET_CONFIG_INVALID");
  const allowedKeys = new Set(["$schema", "name", "main", "compatibility_date", "compatibility_flags", "assets", "d1_databases", "vars"]);
  if (Object.keys(config).some((key) => !allowedKeys.has(key))) throw new Error("TARGET_CONFIG_UNSUPPORTED_FIELD");
  if (config.name !== "mizan-tanstack-acceptance-test") throw new Error("TARGET_WORKER_NAME_INVALID");
  if (typeof config.main !== "string" || config.main !== "@tanstack/react-start/server-entry") throw new Error("TARGET_MAIN_INVALID");
  if (!Array.isArray(config.d1_databases) || config.d1_databases.length !== 1) throw new Error("TARGET_D1_BINDING_REQUIRED");
  const database = config.d1_databases[0];
  if (!database || Object.keys(database).some((key) => !["binding", "database_name", "database_id"].includes(key)) || database.binding !== "DB" || database.database_name !== "mizan-tanstack-acceptance-test" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(database.database_id ?? "")) {
    throw new Error("TARGET_D1_CONFIG_INVALID");
  }
  if (database.remote === true) throw new Error("TARGET_REMOTE_BINDING_FORBIDDEN");
  const vars = config.vars;
  if (!vars || vars.APP_PARTITION_KEY !== "sample-projects") throw new Error("TARGET_PARTITION_INVALID");
  const origin = validateTargetOrigin(vars.PUBLIC_BASE_URL);
  if (vars.TRUSTED_ORIGIN !== origin) throw new Error("TARGET_TRUSTED_ORIGIN_MISMATCH");
  if (Object.keys(vars).some((key) => !["PUBLIC_BASE_URL", "TRUSTED_ORIGIN", "APP_PARTITION_KEY"].includes(key))) throw new Error("TARGET_CONFIG_UNSUPPORTED_VAR");
  if (typeof config.compatibility_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date)) throw new Error("TARGET_COMPATIBILITY_DATE_INVALID");
  if (!Array.isArray(config.compatibility_flags) || config.compatibility_flags.length !== 1 || config.compatibility_flags[0] !== "nodejs_compat") throw new Error("TARGET_COMPATIBILITY_FLAGS_INVALID");
  if (!config.assets || Object.keys(config.assets).some((key) => !["binding", "directory"].includes(key)) || config.assets.binding !== "ASSETS" || config.assets.directory !== "dist/client") throw new Error("TARGET_ASSETS_CONFIG_INVALID");
  return { origin, configPath: resolve(configPath) };
}

function validateTargetOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("TARGET_ORIGIN_INVALID"); }
  if (url.protocol !== "https:" || !/^mizan-tanstack-acceptance-test\.[a-z0-9-]+\.workers\.dev$/i.test(url.hostname) || url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("TARGET_ORIGIN_INVALID");
  }
  return url.origin;
}

function readConfig(path) {
  if (!path || !isAbsolute(path)) throw new Error("TARGET_CONFIG_ABSOLUTE_PATH_REQUIRED");
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("TARGET_CONFIG_JSON_REQUIRED"); }
  return validateDeploymentConfig(parsed, path);
}

export function deploymentBuildInvocation(configPath, { execPath = process.execPath, environment = process.env } = {}) {
  if (typeof configPath !== "string" || !isAbsolute(configPath) || resolve(dirname(configPath)) !== resolve(root)) throw new Error("TARGET_CONFIG_MUST_BE_APP_ROOT");
  const env = { ...environment, MIZAN_ACCEPTANCE_WRANGLER_CONFIG: resolve(configPath), WRANGLER_SEND_METRICS: "false" };
  for (const key of Object.keys(env)) if (/^(?:CLOUDFLARE_|CF_)/i.test(key)) delete env[key];
  return {
    executable: execPath,
    args: [resolve(root, "node_modules/vite/bin/vite.js"), "build"],
    options: { cwd: resolve(root), env, stdio: "inherit", windowsHide: true },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error("USAGE: npm run build:deployment -- /absolute/path/to/wrangler.json");
    const target = readConfig(process.argv[2]);
    const invocation = deploymentBuildInvocation(target.configPath);
    const result = spawnSync(invocation.executable, invocation.args, invocation.options);
    if (result.error || result.status !== 0) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "DEPLOYMENT_BUILD_REJECTED");
    process.exitCode = 1;
  }
}
