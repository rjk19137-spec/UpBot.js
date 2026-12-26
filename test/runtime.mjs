import test from "node:test";
import { Miniflare, convertV4MiniflareOptions, Response } from "miniflare";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
const calls = [],
  menus = [],
  pings = [];
let url = "";
const code = buildSync({
  entryPoints: ["src/index.ts"],
  bundle: true,
  write: false,
  format: "esm",
  external: ["cloudflare:workers"],
}).outputFiles[0].text;
test("scheduled event registers private commands through real Worker fetch and alarms", async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: code,
      compatibilityDate: "2026-06-01",
      bindings: { BOT_TOKEN: "fake", OWNERS: "11,22,33" },
      d1Databases: ["DB"],
      durableObjects: { ENGINE: { className: "Engine", useSQLite: true } },
      outboundService: async (r) => {
        if (!r.url.includes("api.telegram.org")) {
          pings.push([r.url, Date.now()]);
          return new Response(null, { status: 503 });
        }
        const method = r.url.split("/").at(-1),
          body = await r.json();
        calls.push(method);
        if (method === "setWebhook") url = body.url;
        if (method === "setMyCommands") menus.push(body.scope);
        return Response.json({
          ok: true,
          result:
            method === "getWebhookInfo"
              ? { url }
              : method === "sendMessage"
                ? { message_id: calls.length }
                : true,
        });
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    for (const sql of ["0001_monitor", "0002_activation", "0003_diagnostics"])
      await db.exec(readFileSync("migrations/" + sql + ".sql", "utf8").trim());
    await db.exec(
      "INSERT INTO activation(id,origin,updated) VALUES (1,'https://upbot-js.upbot-js.workers.dev',1)",
    );
    const worker = await mf.getWorker();
    await worker.scheduled({ cron: "*/5 * * * *" });
    for (let i = 0; i < 25; i++) {
      await delay(300);
      if (
        (await db.prepare("SELECT state FROM activation").first("state")) ===
        "ready"
      )
        break;
    }
    assert.equal(
      await db.prepare("SELECT state FROM activation").first("state"),
      "ready",
    );
    assert.deepEqual(
      menus.map((m) => m.chat_id),
      [11, 22, 33],
    );
  } finally {
    await mf.dispose();
  }
});
