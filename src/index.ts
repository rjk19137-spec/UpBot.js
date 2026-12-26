import { PROFILE_CRON, istDay, refresh } from "./profile.ts";
import { menu } from "./menus.ts";
import { activate, secret, record } from "./setup.ts";
import { DurableObject } from "cloudflare:workers";
import { owners, day, type State } from "./core.ts";
import { cycle } from "./monitor.ts";
import { handle, type Session, type Api } from "./ui.ts";
export interface Env extends Record<string, unknown> {
  DB: D1Database;
  ENGINE: DurableObjectNamespace<Engine>;
  BOT_TOKEN: string;
}
export function stub(e: Env, id = "clock") {
  return e.ENGINE.get(e.ENGINE.idFromName(id), { locationHint: "apac-se" });
}
export type Job = {
  key: string;
  id: string;
  alert?: { site: number; kind: string; stamp: number; body: string };
  text?: string;
  mid?: number;
  cb?: string;
  action?: string;
};
class Wait extends Error {
  at: number;
  constructor(at: number) {
    super();
    this.at = at;
  }
}
class Review extends Error {}
export class Engine extends DurableObject<Env> {
  get store() {
    return this.ctx.storage;
  }
  get sql() {
    return this.store.sql;
  }
  constructor(ctx: DurableObjectState, e: Env) {
    super(ctx, e);
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS jobs(seq INTEGER PRIMARY KEY,k TEXT UNIQUE,body TEXT,done INTEGER DEFAULT 0,stamp INTEGER,trace TEXT DEFAULT '{}')",
    );
    this.sql.exec("CREATE INDEX IF NOT EXISTS pending ON jobs(done,seq)");
  }
  async midnightProfile(time: number) {
    const day = istDay(time);
    await this.store.transaction(async (tx) => {
      if (((await tx.get<number>("lastDay")) ?? -1) >= day) return;
      const old = await tx.get<{ day: number; due: number }>("daily");
      if (old && old.day >= day) return;
      const due = Math.max(Date.now(), old?.due || 0);
      await tx.put("daily", { day, due });
      await tx.setAlarm(due);
    });
  }
  async initializeBot() {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.store.put("setup", true);
      if (!(await this.store.getAlarm())) await this.store.setAlarm(Date.now());
    });
  }
  async wake() {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.store.put("clock", true);
      const alarm = await this.store.getAlarm();
      if (!alarm || alarm > Date.now()) await this.store.setAlarm(Date.now());
    });
  }
  async enqueue(j: Job) {
    return this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(
        "INSERT OR IGNORE INTO jobs(k,body,stamp) VALUES(?,?,?)",
        j.key,
        JSON.stringify(j),
        Date.now(),
      );
      if (!(await this.store.getAlarm()))
        await this.store.setAlarm(
          Math.max(Date.now(), (await this.store.get<number>("wait")) || 0),
        );
    });
  }
  async alarm() {
    if (await this.store.get("daily")) return refresh(this.env, this.store);
    if (await this.store.get("setup")) return activate(this.env, this.store);
    if (await this.store.get("clock")) {
      const due = await cycle(this.env);
      await this.ctx.blockConcurrencyWhile(async () => {
        const other = await this.store.getAlarm();
        if (due && !other) await this.store.setAlarm(due);
      });
      return;
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      const wait = (await this.store.get<number>("wait")) || 0;
      if (wait > Date.now()) {
        await this.store.setAlarm(wait);
        return;
      }
      const row = this.sql
        .exec<{ seq: number; body: string; trace: string }>(
          "SELECT seq,body,trace FROM jobs WHERE done=0 ORDER BY seq LIMIT 1",
        )
        .toArray()[0];
      if (!row) return;
      // Keep a safety alarm if the isolate is evicted during a network call.
      await this.store.setAlarm(Date.now() + 35000);
      const j: Job = JSON.parse(row.body),
        trace = JSON.parse(row.trace);
      let index = 0;
      const save = () =>
        this.sql.exec(
          "UPDATE jobs SET trace=? WHERE seq=?",
          JSON.stringify(trace),
          row.seq,
        );
      const api: Api = async (method, params) => {
        const i = index++;
        if (trace[i]?.until > Date.now()) throw new Wait(trace[i].until);
        if (trace[i]?.uncertain) {
          if (method === "answerCallbackQuery") return 0;
          throw new Review();
        }
        if (trace[i]?.result !== undefined) return trace[i].result;
        const payload = trace[i]?.payload || {
          ...params,
          ...(["answerCallbackQuery", "setMyCommands"].includes(method)
            ? {}
            : { chat_id: j.id }),
        };
        trace[i] = { payload, uncertain: true, method };
        save();
        await this.store.sync();
        let res: any;
        try {
          const r = await fetch(
            "https://api.telegram.org/bot" + this.env.BOT_TOKEN + "/" + method,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(4500),
            },
          );
          res = await r.json();
          if (r.status >= 500) throw new Review();
        } catch {
          if (method === "answerCallbackQuery") {
            trace[i] = { result: 0 };
            save();
            return 0;
          }
          throw new Review();
        }
        if (res.error_code === 429) {
          const seconds = res.parameters?.retry_after;
          if (!(seconds > 0)) throw new Review();
          trace[i].uncertain = false;
          trace[i].until = Date.now() + seconds * 1000;
          save();
          throw new Wait(trace[i].until);
        }
        const result = res.ok
          ? res.result.message_id || 1
          : /message is not modified/i.test(res.description)
            ? 1
            : 0;
        if (!result && method === "sendMessage") throw new Review();
        trace[i] = { result, method };
        save();
        return result;
      };
      let done = 1;
      try {
        if (owners(this.env).includes(j.id)) {
          if (j.alert) {
            const a = j.alert,
              s = await this.env.DB.prepare(
                "SELECT data FROM sites WHERE id=? AND due IS NOT NULL AND (SELECT CASE WHEN ?='Recovered' THEN recovered ELSE alerts END FROM settings)=1",
              )
                .bind(a.site, a.kind)
                .first<string>("data");
            const d: State = JSON.parse(s || "{}");
            if (
              a.kind === "Recovered"
                ? !d.down && d.recovery === a.stamp
                : d.down && d.alert === a.stamp
            ) {
              const key = "sent" + a.site;
              if (
                a.kind === "Recovered" ||
                Date.now() - ((await this.store.get<number>(key)) || 0) >=
                  3600000 ||
                a.kind === "Offline"
              ) {
                const delivered = await api("sendMessage", {
                  text: "<i>" + a.body + "</i>",
                  parse_mode: "HTML",
                  link_preview_options: { is_disabled: true },
                });
                if (!delivered) throw new Review();
                await this.store.put(
                  key,
                  a.kind === "Recovered" ? 0 : Date.now(),
                );
              }
            }
          } else {
            const session = trace.session ||
              (await this.store.get<Session>("session")) || {
                prompts: [],
                page: "home",
              };
            if (!trace.session) {
              trace.session = session;
              save();
            }
            const updated = await handle(
              this.env,
              j,
              session,
              api,
              trace,
              save,
            );
            await this.store.put("session", updated);
            if (j.text?.startsWith("/start") && updated.panel)
              await record(this.env, "reply", "panel delivered");
            if (
              /^\/start(?:@\w+)?(?:\s|$)/i.test(j.text || "") &&
              updated.panel
            ) {
              if (!(await api("setMyCommands", menu(j.id)))) throw new Review();
            }
          }
        }
      } catch (err) {
        if (err instanceof Wait) {
          await this.store.put("wait", err.at);
          await this.store.setAlarm(err.at);
          return;
        }
        if (!(err instanceof Review)) throw err;
        await this.env.DB.prepare(
          "INSERT OR IGNORE INTO review(owner,job,stamp,operation,site) VALUES(?,?,?,?,?)",
        )
          .bind(
            j.id,
            j.key,
            Date.now(),
            trace[index - 1]?.method || "Telegram",
            j.alert?.site || null,
          )
          .run();
        done = 2;
        console.warn("Telegram operation held for review", row.seq);
      }
      this.sql.exec(
        "UPDATE jobs SET done=?,body=CASE WHEN ?=1 THEN '' ELSE body END,trace=CASE WHEN ?=1 THEN '{}' ELSE trace END WHERE seq=?",
        done,
        done,
        done,
        row.seq,
      );
      this.sql.exec(
        "DELETE FROM jobs WHERE seq IN (SELECT seq FROM jobs WHERE done=1 AND stamp<? LIMIT 50)",
        Date.now() - 2 * day,
      );
      if (
        this.sql.exec("SELECT 1 FROM jobs WHERE done=0 LIMIT 1").toArray()
          .length
      )
        await this.store.setAlarm(Date.now());
      else await this.store.deleteAlarm();
    });
  }
}
export default {
  async fetch(r: Request, e: Env) {
    const ok = () => new Response(null, { status: 204 });
    if (new URL(r.url).pathname !== "/telegram" || r.method !== "POST")
      return new Response(null, { status: 404 });
    const token = r.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    const b = new TextEncoder();
    if (
      !e.BOT_TOKEN ||
      !/^\w{64}$/.test(token) ||
      !crypto.subtle.timingSafeEqual(
        b.encode(token),
        b.encode(await secret(e.BOT_TOKEN)),
      )
    )
      return new Response(null, { status: 403 });
    if (Number(r.headers.get("content-length")) > 65536)
      return new Response(null, { status: 413 });
    let u: any;
    try {
      let raw = "";
      for await (const chunk of r.body!.pipeThrough(new TextDecoderStream())) {
        raw += chunk;
        if (raw.length > 65536) throw Error();
      }
      u = JSON.parse(raw);
    } catch {
      return new Response(null, { status: 400 });
    }
    const q = u?.callback_query,
      m = q?.message || u?.message,
      id = String((q || m)?.from?.id);
    if (
      !Number.isSafeInteger(u?.update_id) ||
      m?.chat?.type !== "private" ||
      String(m.chat.id) !== id ||
      (!q && !m.text)
    )
      return ok();
    if (!owners(e).includes(id)) {
      if (m.text === "/start")
        await record(e, "excluded", "Non-owner start rejected").catch(() => {});
      return ok();
    }
    if (m.text?.startsWith("/start") && !q)
      await record(e, "start", "accepted");
    await stub(e, id).enqueue({
      key: "u" + u.update_id,
      id,
      text: q ? undefined : m.text,
      mid: m.message_id,
      cb: q?.id,
      action: q?.data,
    });
    return ok();
  },
  async scheduled(ev: ScheduledController, e: Env) {
    if (ev.cron === PROFILE_CRON) {
      if (e.BOT_TOKEN)
        await stub(e, "profile").midnightProfile(ev.scheduledTime);
      return;
    }
    if (ev.scheduledTime % day === 0)
      await e.DB.batch(
        [
          "DELETE FROM incidents WHERE ended<?",
          "DELETE FROM daily WHERE day<?",
          "DELETE FROM actions WHERE stamp<?",
        ].map((q, i) =>
          e.DB.prepare(q).bind(
            i === 1
              ? Math.floor(Date.now() / day) - 30
              : Date.now() - (i === 0 ? 30 : 2) * day,
          ),
        ),
      );
    const due = await e.DB.prepare(
      "SELECT 1 FROM sites WHERE due<=? UNION ALL SELECT 1 FROM alerts LIMIT 1",
    )
      .bind(Date.now())
      .first();
    if (due) await stub(e).wake();
    if (
      e.BOT_TOKEN &&
      owners(e).length &&
      (await e.DB.prepare(
        "SELECT 1 FROM activation WHERE id=1 AND state='pending'",
      ).first())
    )
      await stub(e, "setup").initializeBot();
  },
};
