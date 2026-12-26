import { cacheProfile } from "./profile.ts";
import { globalScopes, menu, chatScope, commands } from "./menus.ts";
import { owners } from "./core.ts";
import type { Env } from "./index.ts";
export async function secret(token: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode("upbot-webhook:" + token),
      ),
    ),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
export async function record(e: Env, event: string, detail: string) {
  await e.DB.prepare(
    "INSERT INTO diagnostics(event,detail,stamp) VALUES(?,?,unixepoch()) ON CONFLICT(event) DO UPDATE SET detail=excluded.detail,stamp=excluded.stamp",
  )
    .bind(event, detail)
    .run();
}
export type Activation = {
  cachedBot?: string;
  origin: string;
  updated: number;
};
// Only a production deployment can create a pending record. No request Host header is trusted.
export async function activate(e: Env, store: DurableObjectStorage) {
  const request = await e.DB.prepare(
    "SELECT origin,updated,(SELECT json_extract(detail,'$.botId') FROM diagnostics WHERE event='profile') AS cachedBot FROM activation WHERE id=1 AND state='pending'",
  ).first<Activation>();
  if (!request || !e.BOT_TOKEN || !owners(e).length) return;
  const finish = async (state: string) => {
    await e.DB.prepare(
      "UPDATE activation SET state=? WHERE id=1 AND origin=? AND updated=?",
    )
      .bind(state, request.origin, request.updated)
      .run();
    if (state !== "ready") console.warn("Webhook setup", state);
  };
  if (!/^https:\/\/upbot-js\.upbot-js\.workers\.dev$/.test(request.origin))
    return finish("invalid_origin");
  const url = request.origin + "/telegram",
    secret_token = await secret(e.BOT_TOKEN);
  const ids = owners(e).sort();
  const known = (await store.get<string[]>("known")) || [];
  const version = request.updated + url + secret_token + ids.join(",");

  const old = await store.get<{ version: string; step: number; until: number }>(
    "activation",
  );
  const current =
    old?.version === version ? old : { version, step: 0, until: 0 };
  if (current.until > Date.now()) {
    await store.setAlarm(current.until);
    return;
  }
  const steps: [string, object][] = [
    ["getWebhookInfo", {}],
    [
      "setWebhook",
      {
        url,
        secret_token,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false,
        max_connections: 4,
      },
    ],
    ["getWebhookInfo", {}],
    ...globalScopes.map(
      (type) => ["deleteMyCommands", { scope: { type } }] as [string, object],
    ),
    ...known
      .filter((id) => !ids.includes(id))
      .map(
        (id) =>
          ["deleteMyCommands", { scope: chatScope(id) }] as [string, object],
      ),
    ["getMe", {}],
    ...ids.flatMap((id): [string, object][] => [
      ["setMyCommands", menu(id)],
      ["getMyCommands", { scope: chatScope(id) }],
    ]),
    ["getWebhookInfo", {}],
  ];
  const end = Math.min(steps.length, current.step + 5);
  while (current.step < end) {
    const [method, params] = steps[current.step];
    if (method === "getMe" && request.cachedBot === e.BOT_TOKEN.split(":")[0]) {
      current.step++;
      await store.put("activation", current);
      continue;
    }
    let data: any;
    try {
      const r = await fetch(
        "https://api.telegram.org/bot" + e.BOT_TOKEN + "/" + method,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          redirect: "manual",
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(5000),
        },
      );
      data = await r.json();
    } catch {
      return finish("review_" + method);
    }
    if (data?.error_code === 429 && data.parameters?.retry_after > 0) {
      current.until = Date.now() + data.parameters.retry_after * 1000;
      await store.put("activation", current);
      await store.setAlarm(current.until);
      return;
    }
    // Telegram may not know an owner's private chat until their first /start.
    const missingChat =
      ["getMyCommands", "setMyCommands"].includes(method) &&
      [400, 403].includes(data?.error_code) &&
      /chat not found|blocked|deactivated/i.test(data?.description || "");
    if (method === "getWebhookInfo" && data?.ok) {
      const info = data.result;
      await record(
        e,
        current.step === 0 ? "before" : "webhook",
        JSON.stringify({
          matches: info.url === url,
          pending: info.pending_update_count,
          last_error: info.last_error_message?.slice(0, 120),
          error_at: info.last_error_date,
          updates: info.allowed_updates,
        }),
      );
    }
    if (method === "getMe" && data?.ok) {
      await cacheProfile(e, data.result);
      await record(e, "bot", data.result.username || "unknown");
    }
    if (method.endsWith("MyCommands") && method !== "deleteMyCommands") {
      const n = ids.indexOf(String((params as any).scope.chat_id)) + 1;
      const match =
        method === "getMyCommands" &&
        Array.isArray(data.result) &&
        data.result.length === commands.length &&
        commands.every(
          (x, i) =>
            x.command === data.result[i]?.command &&
            x.description === data.result[i]?.description,
        );
      await record(
        e,
        "menu_" + n,
        !data.ok
          ? "unavailable_" + data.error_code
          : method === "setMyCommands"
            ? "saved"
            : match
              ? "verified"
              : "mismatch",
      );
    }
    if (!data?.ok && !missingChat) return finish("failed_" + method);
    if (
      method === "getWebhookInfo" &&
      data.result.url !== url &&
      (current.step !== 0 || data.result.url)
    )
      return finish("different_webhook");
    current.step++;
    await store.put("activation", current);
  }
  if (current.step < steps.length) {
    await store.setAlarm(Date.now());
    return;
  }
  await finish("ready");
  await store.put("known", ids);
}
