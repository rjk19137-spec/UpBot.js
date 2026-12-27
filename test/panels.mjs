import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const { outputFiles } = await build({
  entryPoints: ["src/ui.ts"],
  bundle: true,
  write: false,
  format: "esm",
  plugins: [
    {
      name: "runtime",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "workers",
          namespace: "mock",
        }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents: "export class DurableObject {}",
        }));
      },
    },
  ],
});
const { render, handle } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
function fixture(profile) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync("migrations/0003_diagnostics.sql", "utf8"));
  sql.exec(readFileSync("migrations/0001_monitor.sql", "utf8"));
  sql.exec(
    "INSERT INTO sites(name,url,due) VALUES('Test <Bot>','https://example.com',1)",
  );
  if (profile)
    sql
      .prepare("INSERT INTO diagnostics VALUES(?,?,?)")
      .run("profile", JSON.stringify(profile), 1);
  const db = {
    prepare(q) {
      const stmt = sql.prepare(q);
      return {
        bind(...args) {
          return {
            all: () => ({ results: stmt.all(...args) }),
            first: (k) => (k ? stmt.get(...args)?.[k] : stmt.get(...args)),
          };
        },
        first: () => stmt.get(),
      };
    },
  };
  return db;
}
test("all panel types use meaningful widths, fixed parent callbacks and styled headings", async () => {
  const db = fixture();
  const pages = {
    home: null,
    help: "home",
    review: "home",
    settings: "home",
    Online: "home",
    Offline: "home",
    history: "home",
    stats: "home",
    add: "home",
    all: "home",
    "site:1:all-0": "all:0",
    "site:1:Offline-2": "Offline:2",
    "site:999:all-0": "all:0",
    "site:999:Offline-2": "Offline:2",
    "delete:999:Online-1": "Online:1",
  };
  for (const key of [
    "minutes",
    "seconds",
    "attempts",
    "timeout",
    "delay",
    "alerts",
    "automatic",
    "remind",
    "recovered",
  ])
    pages["set:" + key] = "settings";
  for (const key of ["rename", "replace", "history", "stats", "delete"])
    pages[key + ":1:all-0"] = "site:1:all-0";
  for (const [page, parent] of Object.entries(pages)) {
    const p = await render(db, page);
    assert.match(
      p.text,
      /^<b><u>[A-Z][ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡxʏᴢ ]+<\/u><\/b>\n\n<i>[^\n][\s\S]*<\/i>$/,
    );
    assert.ok(p.text.split("<i>")[1].split("</i>")[0].length >= 48, page);
    assert.ok(!p.text.includes("<Bot>"));
    const buttons = p.reply_markup.inline_keyboard.flat();
    assert.deepEqual(
      buttons
        .filter((x) => x.text.startsWith("❮❮"))
        .map((b) => b.callback_data),
      parent ? [parent] : [],
      page,
    );
    for (const b of buttons) {
      assert.ok(Buffer.byteLength(b.callback_data) <= 64);
      assert.doesNotMatch(b.text, /[A-Z]/);
      if (b.callback_data === "add") assert.equal(b.text, "✚ ᴀᴅᴅ ꜱᴇʀᴠɪᴄᴇ");
    }
  }
});
test("same-page refresh keeps prompts and leaving the page edits before cleanup", async () => {
  const calls = [];
  const api = async (m, p) => {
    calls.push({ m, p });
    return 1;
  };
  let session = { page: "all", panel: 80, prompts: [70, 71] };
  const run = async (action) =>
    handle(
      { DB: fixture() },
      { id: "1", cb: "ok", mid: 80, action },
      session,
      api,
      {},
      () => {},
    );
  session = await run("all");
  assert.deepEqual(session.prompts, [70, 71]);
  assert.deepEqual(
    calls.map((c) => c.m),
    ["answerCallbackQuery", "editMessageText"],
  );
  session = await run("home");
  assert.deepEqual(session.prompts, []);
  assert.equal(calls.at(-2).m, "editMessageText");
  assert.deepEqual(calls.at(-1).p.message_ids, [70, 71]);
});
test("slash command sends before batch cleanup and keeps previous panel on failure", async () => {
  const session = { page: "settings", panel: 80, prompts: [70, 71] },
    calls = [];
  const run = async (id) =>
    handle(
      { DB: fixture() },
      { id: "1", mid: 81, text: "/start" },
      session,
      async (m, p) => {
        calls.push({ m, p });
        return id;
      },
      {},
      () => {},
    );
  assert.equal(await run(0), session);
  assert.equal(calls.length, 1);
  assert.equal((await run(82)).panel, 82);
  assert.deepEqual(
    calls.map((c) => c.m),
    ["sendMessage", "sendMessage", "deleteMessages"],
  );
  assert.deepEqual(calls.at(-1).p.message_ids, [80, 70, 71, 81]);
});
test("homepage links the cached mixed-case bot name only and disables previews", async () => {
  const db = fixture({ first_name: "Up & <Bot>", username: "Js_UpBot" });
  const home = await render(db, "home");
  assert.ok(
    home.text.startsWith(
      '<b><u>Uᴘʙᴏᴛ</u> <i><a href="https://t.me/Js_UpBot">Up &amp; &lt;Bot&gt;</a></i></b>\n\n<i>',
    ),
  );
  assert.equal(home.link_preview_options.is_disabled, true);
  assert.ok(!(await render(db, "settings")).text.includes("t.me/"));
});
test("replacement errors stay on the same panel and describe only one URL", async () => {
  const calls = [];
  const session = { page: "replace:1:Offline-2", panel: 80, prompts: [70] };
  const result = await handle(
    { DB: fixture() },
    { id: "1", mid: 81, text: "https://example.com Name" },
    session,
    async (method, payload) => {
      calls.push({ method, payload });
      return 82;
    },
    {},
    () => {},
  );
  assert.equal(result.panel, 80);
  assert.deepEqual(result.prompts, [70, 82]);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["editMessageText", "deleteMessages", "sendMessage"],
  );
  assert.deepEqual(calls[1].payload.message_ids, [81]);
  assert.match(calls[2].payload.text, /^<i>Send one public HTTPS URL.*<\/i>$/);
});
test("a stale service action returns to its filtered list without replacing the panel", async () => {
  const action = "pause:999:Offline-2";
  const calls = [];
  const result = await handle(
    { DB: fixture() },
    { id: "1", cb: "ok", mid: 80, action },
    { page: "site:999:Offline-2", panel: 80, prompts: [71], actions: [action] },
    async (method, payload) => {
      calls.push({ method, payload });
      return 82;
    },
    {},
    () => {},
  );
  assert.equal(result.page, "Offline:2");
  assert.equal(result.panel, 80);
  assert.deepEqual(result.prompts, [82]);
  assert.equal(calls[1].method, "editMessageText");
  assert.deepEqual(calls[2].payload.message_ids, [71]);
});
