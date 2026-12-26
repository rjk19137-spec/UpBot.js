import { esc } from "./core.ts";
import type { Env } from "./index.ts";
export const istDay = (time: number) =>
  Math.floor((time + 19800000) / 86400000);
export const PROFILE_CRON = "30 18 * * *";
export function profileLink(raw?: string) {
  if (!raw) return "";
  try {
    const { username, first_name } = JSON.parse(raw);
    if (
      typeof username !== "string" ||
      !/^[A-Za-z0-9_]+$/.test(username) ||
      typeof first_name !== "string" ||
      !first_name.trim()
    )
      return "";
    return (
      ' <i><a href="https://t.me/' +
      username +
      '">' +
      esc(first_name) +
      "</a></i>"
    );
  } catch {
    return "";
  }
}
export async function cacheProfile(
  e: Env,
  result: { first_name: string; username: string },
) {
  const raw = JSON.stringify({
    botId: e.BOT_TOKEN.split(":")[0],
    first_name: result?.first_name,
    username: result?.username,
  });
  if (!profileLink(raw)) return false;
  await e.DB.prepare(
    "INSERT INTO diagnostics(event,detail,stamp) VALUES('profile',?,unixepoch()) ON CONFLICT(event) DO UPDATE SET detail=excluded.detail,stamp=excluded.stamp",
  )
    .bind(raw)
    .run();
  return true;
}
export async function refresh(e: Env, s: DurableObjectStorage) {
  const job = await s.get<{ day: number; due: number; profile?: any }>("daily");
  if (!job) return;
  if (job.due > Date.now()) {
    await s.setAlarm(job.due);
    return;
  }
  if (!job.profile) {
    const r = await fetch(
      "https://api.telegram.org/bot" + e.BOT_TOKEN + "/getMe",
      {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(6000),
      },
    );
    const data = await r.json<any>();
    if (data.error_code === 429 && data.parameters?.retry_after > 0) {
      job.due = Date.now() + data.parameters.retry_after * 1000;
      await s.put("daily", job);
      await s.setAlarm(job.due);
      return;
    }
    if (!data.ok || !data.result) throw Error("Telegram profile unavailable");
    job.profile = data.result;
    await s.put("daily", job);
  }
  if (!(await cacheProfile(e, job.profile)))
    throw Error("Incomplete Telegram profile");
  await s.put("lastDay", job.day);
  await s.delete("daily");
}
