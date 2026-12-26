// Production deployment only. Never read Telegram credentials in a build.
import { spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
function wrangler(...args) {
  const run = spawnSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  process.stdout.write(run.stdout || "");
  if (run.status !== 0) process.exit(run.status || 1);
  return stripVTControlCharacters(run.stdout);
}
wrangler("d1", "migrations", "apply", "DB", "--remote");
const result = wrangler("deploy", "--keep-vars");
const origin = result.match(
  /^\s*(https:\/\/upbot-js\.upbot-js\.workers\.dev)\/?\s*$/im,
)?.[1];
if (!origin) {
  console.error(
    "No production upbot workers.dev route found. Use scripts/connect.sh to register manually.",
  );
  process.exitCode = 1;
} else {
  wrangler(
    "d1",
    "execute",
    "DB",
    "--remote",
    "--command",
    `INSERT INTO activation(id,origin,updated) VALUES(1,'${origin}',unixepoch()) ON CONFLICT(id) DO UPDATE SET origin=excluded.origin,state='pending',updated=excluded.updated`,
  );
  console.log(
    "Production webhook verification queued for the next scheduled event.",
  );
}
