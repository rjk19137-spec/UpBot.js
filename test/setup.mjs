import test from "node:test";
import assert from "node:assert/strict";
import { activate, secret } from "../src/setup.ts";
function fixture(t, origin = "https://upbot-js.upbot-js.workers.dev") {
  const state = {
    origin,
    updated: 1,
    phase: "pending",
    url: "",
    alarm: 0,
    methods: [],
    data: new Map(),
    flood: false,
  };
  const env = {
    BOT_TOKEN: "test",
    OWNERS: "12",
    DB: {
      prepare(q) {
        return {
          first: async () => (state.phase === "pending" ? state : null),
          bind: (value) => ({
            run: async () => {
              if (q.startsWith("UPDATE activation")) state.phase = value;
            },
          }),
        };
      },
    },
  };
  const store = {
    get: (key) => state.data.get(key),
    put: (key, obj) => state.data.set(key, structuredClone(obj)),
    setAlarm: (at) => (state.alarm = at),
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const method = url.split("/").at(-1),
      params = JSON.parse(init.body);
    state.methods.push(method);
    if (method === "setMyCommands")
      assert.deepEqual(params.scope, { type: "chat", chat_id: 12 });
    if (method === "setWebhook") {
      if (state.flood)
        return Response.json({
          ok: false,
          error_code: 429,
          parameters: { retry_after: 90000 },
        });
      assert.equal(params.secret_token, await secret("test"));
      assert.equal(params.drop_pending_updates, false);
      state.url = params.url;
    }
    return Response.json({ ok: true, result: { url: state.url } });
  });
  return { state, env, run: () => activate(env, store) };
}
test("production setup waits for secrets and verifies the webhook once", async (t) => {
  const { state, env, run } = fixture(t);
  env.OWNERS = "";
  await run();
  assert.equal(state.methods.length, 0);
  env.OWNERS = "12";
  await run();
  await run();
  await run();
  assert.equal(state.phase, "ready");
  assert.equal(state.url, state.origin + "/telegram");
  assert.deepEqual(state.methods, [
    "getWebhookInfo",
    "setWebhook",
    "getWebhookInfo",
    ...Array(4).fill("deleteMyCommands"),
    "getMe",
    "setMyCommands",
    "getMyCommands",
    "getWebhookInfo",
  ]);
});
test("refuse unrelated webhook", async (t) => {
  const { state, run } = fixture(t);
  state.url = "https://other.example.com/bot";
  await run();
  assert.equal(state.phase, "different_webhook");
  assert.deepEqual(state.methods, ["getWebhookInfo"]);
});
test("reject untrusted registration destination", async (t) => {
  const { state, run } = fixture(t, "https://upbot.example.com");
  await run();
  assert.equal(state.phase, "invalid_origin");
  assert.equal(state.methods.length, 0);
});
test("registration resumes exactly at the interrupted step after a long FloodWait", async (t) => {
  const { state, run } = fixture(t);
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  state.flood = true;
  await run();
  assert.equal(state.alarm, 90001000);
  now = state.alarm - 1;
  await run();
  assert.equal(state.methods.length, 2);
  now++;
  state.flood = false;
  await run();
  await run();
  await run();
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.methods, [
    "getWebhookInfo",
    "setWebhook",
    "setWebhook",
    "getWebhookInfo",
    ...Array(4).fill("deleteMyCommands"),
    "getMe",
    "setMyCommands",
    "getMyCommands",
    "getWebhookInfo",
  ]);
});
