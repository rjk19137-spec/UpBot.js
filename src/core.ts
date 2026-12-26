export interface Config {
  minutes: number;
  seconds: number;
  attempts: number;
  delay: number;
  timeout: number;
  remind: number;
  alerts: number;
  recovered: number;
  automatic: number;
}
export type State = {
  last?: number;
  online?: number;
  error?: string;
  ms?: number;
  since?: number;
  step?: number;
  down?: boolean;
  alert?: number;
  recovery?: number;
  manual?: boolean;
  code?: number;
  retryAt?: number;
};
export type Site = {
  id: number;
  url: string;
  name: string;
  due: number | null;
  rev: number;
  data: string;
};
export const day = 86400000;
export function owners(env: Record<string, unknown>) {
  const ids = new Set<string>();
  for (const [k, v] of Object.entries(env))
    if (/^OWNERS?$|^OWNER_IDS?$|^OWNER_\d+$/.test(k) && typeof v === "string")
      for (const x of v.split(",")) {
        let id = x.trim();
        if (/^[1-9]\d*$/.test(id) && Number.isSafeInteger(+id)) ids.add(id);
      }
  return [...ids];
}
export function urlOf(raw: string) {
  const u = new URL(raw);
  if (
    raw.length > 400 ||
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    !/^([a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/.test(u.hostname) ||
    /\.(local|internal|localhost|home|lan|invalid|test|onion)$|(^|\.)api\.telegram\.org$/.test(
      u.hostname,
    ) ||
    u.href.length > 400
  )
    throw Error("URL");
  return u.href;
}
export const esc = (s: unknown) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export const time = (t?: number) =>
  t
    ? new Date(t + 19800000).toISOString().slice(0, 19).replace("T", " ") +
      " IST"
    : "—";
export const duration = (ms: number) =>
  Math.floor(ms / 3600000) +
  "h " +
  (Math.floor(ms / 60000) % 60) +
  "m " +
  (Math.floor(ms / 1000) % 60) +
  "s";
export function next(t: number, m: number) {
  const period = m * 60000;
  return (Math.floor(t / period) + 1) * period;
}
export function status(s: Site) {
  const d: State = JSON.parse(s.data);
  return s.due === null
    ? "Paused"
    : d.down
      ? "Offline"
      : d.since
        ? "Recovering"
        : d.online
          ? "Online"
          : "Pending";
}
export type Probe = {
  code: number;
  error: string;
  ms: number;
  retryAt?: number;
};
export async function probe(url: string, timeout: number): Promise<Probe> {
  const start = Date.now(),
    ctrl = new AbortController(),
    timer = setTimeout(() => ctrl.abort(), timeout * 1000);
  try {
    const r = await fetch(urlOf(url), {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal: ctrl.signal,
      headers: {
        "User-Agent": "UpBot/1.0 health monitor",
        "Cache-Control": "no-cache",
      },
    });
    const ms = Date.now() - start;
    await r.body?.cancel().catch(() => {});
    const wait = r.headers.get("Retry-After");
    const retryAt =
      wait && [429, 503].includes(r.status)
        ? /^\d+$/.test(wait)
          ? Date.now() + Number(wait) * 1000
          : Date.parse(wait)
        : undefined;
    return {
      code: r.status,
      ms,
      error: r.ok
        ? ""
        : ("HTTP " + r.status + " " + r.statusText.slice(0, 65)).trim(),
      retryAt: retryAt && Number.isFinite(retryAt) ? retryAt : undefined,
    };
  } catch (e) {
    return {
      code: 0,
      ms: Date.now() - start,
      error: ctrl.signal.aborted
        ? "Timeout after " + timeout + " seconds"
        : /dns/i.test(String(e))
          ? "DNS failure"
          : /ssl|tls|certificate/i.test(String(e))
            ? "TLS failure"
            : "Connection failed",
    };
  } finally {
    clearTimeout(timer);
  }
}
export function advance(
  old: State,
  p: Probe,
  c: Config,
  start: number,
  now: number,
) {
  const d: State = { ...old, ...p, last: now, manual: false };
  let due = next(now, c.minutes),
    event = "";
  if (!p.error) {
    d.online = now;
    if (old.since) {
      d.recovery = now;
      if (old.down) event = "Recovered";
    }
    delete d.since;
    delete d.down;
    delete d.alert;
    delete d.step;
  } else {
    d.since ??= now;
    const step = old.step ?? 0;
    if ((!old.down || old.manual) && c.automatic && step <= c.attempts) {
      d.step = step + 1;
      d.manual = old.manual;
      due =
        step === c.attempts
          ? now + c.delay * 1000
          : Math.max(now, start + c.seconds * 1000);
    } else {
      d.down = true;
      delete d.step;
      if (!old.down || !old.alert || now - old.alert >= c.remind * 60000) {
        event = old.down ? "Reminder" : "Offline";
        d.alert = now;
      }
    }
    due = Math.max(due, p.retryAt || 0);
  }
  return { d, due, event };
}
