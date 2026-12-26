import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
const token = process.env.BOT_TOKEN;
const origin = process.argv[2];
if (
  !token ||
  !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(origin || "")
) {
  console.error(
    "Set BOT_TOKEN privately and run npm run webhook -- https://upbot.YOUR-SUBDOMAIN.workers.dev",
  );
  process.exit(1);
}
const url = new URL("/telegram", origin).href;
const secret_token = createHash("sha256")
  .update("upbot-webhook:" + token)
  .digest("hex");
async function telegram(method, data = {}) {
  for (;;) {
    const r = await fetch(
      "https://api.telegram.org/bot" + token + "/" + method,
      {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(20000),
      },
    );
    const response = await r.json();
    if (response.ok) return response.result;
    if (response.error_code !== 429 || !(response.parameters?.retry_after > 0))
      throw Error();
    let until = Date.now() + response.parameters.retry_after * 1000;
    while (until > Date.now())
      await sleep(Math.min(2147483647, until - Date.now()));
  }
}
try {
  const ping = await fetch(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (ping.status !== 403) throw Error();
  const old = await telegram("getWebhookInfo");
  if (old.url && old.url !== url) {
    console.error("Another webhook is active. Use a dedicated bot.");
    process.exit(1);
  }
  await telegram("setWebhook", {
    url,
    secret_token,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
    max_connections: 4,
  });
  if ((await telegram("getWebhookInfo")).url !== url) throw Error();
  const list = {
    start: "Open dashboard",
    services: "Manage services",
    online: "Online services",
    offline: "Offline services",
    add: "Add services",
    check: "Check active services",
    stats: "View statistics",
    history: "View incident history",
    settings: "Manage settings",
    help: "View instructions",
    cancel: "Return to dashboard",
  };
  await telegram("setMyCommands", {
    commands: Object.entries(list).map(([command, description]) => ({
      command,
      description,
    })),
  });
  console.log(
    "Webhook URL verified and commands registered. Send /start from each owner account.",
  );
} catch {
  console.error(
    "Setup incomplete. Verify the Worker deployment, bot token and network before retrying.",
  );
  process.exitCode = 1;
}
