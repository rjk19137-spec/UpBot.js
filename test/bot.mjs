import test from "node:test";
import assert from "node:assert/strict";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { buildSync } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { owners, advance, urlOf, next } from "../src/core.ts";
const c = {
  minutes: 10,
  seconds: 10,
  attempts: 6,
  delay: 30,
  automatic: 1,
  remind: 60,
};
const bad = { code: 503, error: "HTTP 503", ms: 0 },
  good = { code: 200, error: "", ms: 8 };
test("owner aliases and URL validation", () => {
  assert.deepEqual(
    owners({
      OWNERS: " 1,2,3,1",
      OWNER: "4",
      OWNER_IDS: "5,6",
      OWNER_ID: "7",
      OWNER_90: "8",
      ADMIN_IDS: "9",
    }),
    ["1", "2", "3", "4", "5", "6", "7", "8"],
  );
  for (const u of [
    "https://127.0.0.1",
    "https://a:b@example.com",
    "http://test.com",
    "https://[::1]",
    "https://example.com/?token=t",
  ])
    assert.throws(() => urlOf(u));
});
test("persisted recovery schedule, no repeated burst and reminder cooldown", () => {
  let t = 1200000,
    d = {};
  for (const offset of [0, 10, 20, 30, 40, 50, 60, 90]) {
    assert.equal(t, 1200000 + offset * 1000);
    const r = advance(d, bad, c, t, t);
    assert.equal(r.event, offset === 90 ? "Offline" : "");
    d = JSON.parse(JSON.stringify(r.d));
    t = r.due;
  }
  assert.equal(t, next(1290000, 10));
  assert.equal(advance(d, bad, c, t, t).event, "");
  assert.equal(advance(d, bad, c, t, t).d.step, undefined);
  assert.equal(advance(d, bad, c, t, 4890000).event, "Reminder");
  const ok = advance(d, good, c, t, t);
  assert.equal(ok.event, "Recovered");
  assert.equal(advance(ok.d, good, c, t, t).event, "");
});
test("early recovery and target Retry-After", () => {
  const r = advance({}, { ...bad, retryAt: 999999 }, c, 100, 101);
  assert.equal(r.due, 999999);
  assert.equal(advance(r.d, good, c, 999999, 1000001).d.step, undefined);
});
test("local Worker, D1 and SQLite alarms", async (t) => {
  const code = buildSync({
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:workers"],
  }).outputFiles[0].text;
  let panelId = 91,
    id = 90,
    fail = true,
    offline = false;
  const calls = [],
    checks = [];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: code,
      compatibilityDate: "2026-06-01",
      bindings: { BOT_TOKEN: "fake", OWNERS: "1,2" },
      d1Databases: ["DB"],
      durableObjects: { ENGINE: { className: "Engine", useSQLite: true } },
      outboundService: async (r) => {
        if (!r.url.includes("api.telegram.org")) {
          checks.push(r.url);
          return new Response(null, { status: offline ? 503 : 200 });
        }
        const method = r.url.split("/").pop(),
          body = await r.json();
        calls.push({ method, ...body, at: Date.now() });
        if (method === "sendMessage" && fail) {
          fail = false;
          return Response.json(
            { ok: false, error_code: 429, parameters: { retry_after: 1 } },
            { status: 429 },
          );
        }
        return Response.json({
          ok: true,
          result: method === "sendMessage" ? { message_id: ++id } : true,
        });
      },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db.exec(readFileSync("migrations/0001_monitor.sql", "utf8").trim());
  await db.exec(readFileSync("migrations/0003_diagnostics.sql", "utf8").trim());
  const secret = createHash("sha256")
    .update("upbot-webhook:fake")
    .digest("hex");
  async function send(n, text, who = 1, token = secret) {
    const m = {
      chat: { id: who, type: "private" },
      from: { id: who },
      text,
      message_id: n,
    };
    const data = text.startsWith("#")
      ? {
          callback_query: {
            id: String(n),
            from: m.from,
            data: text.slice(1),
            message: { ...m, message_id: panelId },
          },
        }
      : { message: m };
    return (
      await mf.dispatchFetch("https://bot.example.com/telegram", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": token },
        body: JSON.stringify({ update_id: n, ...data }),
      })
    ).status;
  }
  const until = async (fn) => {
    for (let i = 0; i < 180; i++) {
      if (await fn()) return;
      await sleep(40);
    }
    throw Error(JSON.stringify({ calls, checks }).slice(-1200));
  };
  assert.equal(await send(1, "/start", 1, "wrong"), 403);
  assert.equal(await send(2, "/start", 3), 204);
  await Promise.all([send(3, "/start"), send(3, "/start")]);
  await until(() => calls.some((x) => x.method === "deleteMessages"));
  await until(() => calls.some((x) => x.method === "setMyCommands"));
  assert.equal(calls.length, 4);
  const commandCall = calls.find((x) => x.method === "setMyCommands");
  assert.deepEqual(commandCall.scope, { type: "chat", chat_id: 1 });
  assert.equal(commandCall.commands[0].description, "Oᴘᴇɴ ᴅᴀꜱʜʙᴏᴀʀᴅ");
  for (const x of commandCall.commands)
    assert.match(x.description, /^[A-Z][^a-zA-Z]+$/);
  assert.ok(calls[1].at - calls[0].at >= 980);
  assert.match(calls[0].text, /^<b><u>Uᴘʙᴏᴛ<\/u><\/b>\n\n<i>/);
  await send(4, "#add");
  await until(() => calls.some((x) => x.text?.includes("Aᴅᴅ ꜱᴇʀᴠɪᴄᴇꜱ")));
  await send(5, "https://a.onrender.com Bot A\nhttps://b.onrender.com Bot B");
  await until(
    async () =>
      (await db.prepare("SELECT sum(ok) FROM daily").first("sum(ok)")) === 2,
  );
  assert.equal(checks.length, 2);
  await send(6, "#site:1:all-0");
  await until(() => calls.some((x) => x.text?.includes("Sᴇʀᴠɪᴄᴇ ᴅᴇᴛᴀɪʟꜱ")));
  await send(7, "#pause");
  await sleep(120);
  await send(8, "#pause:1:all-0");
  await until(
    async () =>
      (await db.prepare("SELECT due FROM sites WHERE id=1").first("due")) ===
      null,
  );
  await db.exec("UPDATE settings SET automatic=0");
  offline = true;
  await send(9, "/check");
  await until(
    () => calls.filter((x) => x.text?.includes("Service offline")).length === 2,
  );
  assert.deepEqual(checks.slice(2), ["https://b.onrender.com/"]);
  offline = false;
  await send(10, "/check");
  await until(
    () =>
      calls.filter((x) => x.text?.includes("Service recovered")).length === 2,
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) FROM incidents WHERE ended IS NOT NULL")
      .first("count(*)"),
    1,
  );

  await send(11, "/settings");
  await until(() => calls.some((x) => x.text?.includes("Sᴇᴛᴛɪɴɢꜱ")));
  panelId = id;
  await send(12, "#set:minutes");
  await until(() => calls.some((x) => x.text?.includes("Cʜᴇᴄᴋ ɪɴᴛᴇʀᴠᴀʟ")));
  await send(13, "#save:minutes:5");
  await until(
    async () =>
      (await db.prepare("SELECT minutes FROM settings").first("minutes")) === 5,
  );
  await send(14, "/services");
  await until(() =>
    calls.some(
      (x) => x.method === "sendMessage" && x.text?.includes("<u>Sᴇʀᴠɪᴄᴇꜱ"),
    ),
  );
  panelId = id;
  await send(15, "#site:1:all-0");
  await until(() =>
    calls.some(
      (x) => x.message_id === panelId && x.text?.includes("Sᴇʀᴠɪᴄᴇ ᴅᴇᴛᴀɪʟꜱ"),
    ),
  );
  await send(16, "#replace:1:all-0");
  await until(() => calls.some((x) => x.text?.includes("Rᴇᴘʟᴀᴄᴇ ᴜʀʟ")));
  await send(17, "https://changed.onrender.com/health");
  await until(
    async () =>
      (await db.prepare("SELECT url FROM sites WHERE id=1").first("url")) ===
      "https://changed.onrender.com/health",
  );
  assert.equal(
    await db.prepare("SELECT due FROM sites WHERE id=1").first("due"),
    null,
  );
  await send(18, "#resume:1:all-0");
  await until(() => checks.includes("https://changed.onrender.com/health"));
  for (const x of calls.filter((x) => x.reply_markup)) {
    assert.ok(x.text.split("<i>")[1].split("</i>")[0].length >= 48);
    assert.equal(
      x.reply_markup.inline_keyboard
        .flat()
        .some((b) => b.text.startsWith("❮❮")),
      !x.text.includes("<u>Uᴘʙᴏᴛ</u>"),
    );
  }
});
