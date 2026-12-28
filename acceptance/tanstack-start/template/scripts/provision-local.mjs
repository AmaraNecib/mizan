import { execFileSync } from "node:child_process";

const [firstId, secondId, thirdId, configPath, ...extra] = process.argv.slice(2);
if (!firstId || !secondId || !thirdId || !configPath || extra.length || new Set([firstId, secondId, thirdId]).size !== 3) {
  console.error("Usage: node scripts/provision-local.mjs <administrator-id> <member-id> <revocation-target-id> <generated-wrangler-config>");
  process.exitCode = 2;
} else {
  const literal = (value) => `'${value.replaceAll("'", "''")}'`;
  const first = literal(firstId);
  const second = literal(secondId);
  const third = literal(thirdId);
  const partition = literal("sample-projects");
  const otherPartition = literal("sample-other");
  const sql = `
    INSERT INTO partition_policy_revision (partition_id, revision)
    VALUES (${partition}, 1), (${otherPartition}, 1)
    ON CONFLICT (partition_id) DO UPDATE SET revision = partition_policy_revision.revision + 1;

    INSERT INTO host_partition_membership (principal_id, partition_id, role) VALUES
      (${first}, ${partition}, 'administrator'),
      (${second}, ${partition}, 'member'),
      (${third}, ${partition}, 'member'),
      (${first}, ${otherPartition}, 'member')
    ON CONFLICT (principal_id, partition_id) DO UPDATE SET role = excluded.role;

    DELETE FROM authorization_fact
    WHERE (partition_id = ${partition} AND subject_principal_id IN (${first}, ${second}, ${third}))
       OR (partition_id = ${otherPartition} AND subject_principal_id = ${first});

    INSERT INTO authorization_fact (partition_id, subject_principal_id, permission_key, effect) VALUES
      (${partition}, ${first}, 'projects.read', 'grant'),
      (${partition}, ${first}, 'projects.write', 'grant'),
      (${partition}, ${first}, 'projects.manage', 'grant'),
      (${partition}, ${second}, 'projects.read', 'grant'),
      (${partition}, ${second}, 'projects.write', 'grant'),
      (${partition}, ${second}, 'projects.write', 'deny'),
      (${partition}, ${third}, 'projects.read', 'grant'),
      (${otherPartition}, ${first}, 'projects.read', 'grant'),
      (${otherPartition}, ${first}, 'projects.write', 'grant');

    INSERT INTO protected_resource (resource_id, partition_id, owner_principal_id, value, version) VALUES
      ('project-first', ${partition}, ${first}, 'First account project note', 1),
      ('project-second', ${partition}, ${second}, 'Second account project note', 1),
      ('project-revocation', ${partition}, ${third}, 'Revocation target project note', 1),
      ('project-other-partition', ${otherPartition}, ${first}, 'Other partition private note', 1)
    ON CONFLICT (resource_id) DO UPDATE SET
      partition_id = excluded.partition_id,
      owner_principal_id = excluded.owner_principal_id,
      value = excluded.value,
      version = 1;
  `;
  console.log("Provisioning only local D1. This command never runs against a remote database.");
  execFileSync(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js",
    "d1", "execute", "DB", "--local", "--config", configPath, "--command", sql,
  ], { stdio: "inherit" });
}
