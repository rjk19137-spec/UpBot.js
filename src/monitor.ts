import {
  advance,
  day,
  duration,
  esc,
  owners,
  probe,
  time,
  type Config,
  type Site,
  type State,
} from "./core.ts";
import { stub, type Env } from "./index.ts";
export const config = (db: D1Database) =>
  db.prepare("SELECT * FROM settings").first<Config>() as Promise<Config>;
export async function cycle(e: Env) {
  const db = e.DB,
    sql = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  const batch = (
    await sql(
      "SELECT * FROM sites WHERE due<=? ORDER BY due LIMIT 5",
      Date.now(),
    ).all<Site>()
  ).results;
  if (batch.length) {
    const c = await config(db);
    const changes = await Promise.all(
      batch.map(async (s) => {
        const start = Date.now(),
          old: State = JSON.parse(s.data),
          p = await probe(s.url, c.timeout),
          now = Date.now();
        const { d, due, event } = advance(old, p, c, start, now);
        const guard =
          " WHERE EXISTS(SELECT 1 FROM sites WHERE id=? AND rev=? AND due IS NOT NULL)";
        const guarded = (q: string, ...a: unknown[]) =>
          sql(q + guard, ...a, s.id, s.rev);
        const ops: D1PreparedStatement[] = [];
        // The daily counters and all incident changes use the same version as the probe.
        ops[0] = sql(
          "INSERT INTO daily SELECT ?,?,?,?,?" +
            guard +
            " ON CONFLICT(site,day) DO UPDATE SET ok=ok+excluded.ok,bad=bad+excluded.bad,ms=ms+excluded.ms",
          s.id,
          Math.floor(now / day),
          +!p.error,
          +!!p.error,
          p.ms,
          s.id,
          s.rev,
        );
        if (event) {
          if (event === "Offline")
            ops.push(
              guarded(
                "INSERT OR IGNORE INTO incidents(site,started,reason) SELECT ?,?,?",
                s.id,
                d.since,
                d.error,
              ),
            );
          if (event === "Recovered")
            ops.push(
              sql(
                "UPDATE incidents SET ended=? WHERE site=? AND ended IS NULL AND EXISTS(SELECT 1 FROM sites WHERE id=? AND rev=?)",
                now,
                s.id,
                s.id,
                s.rev,
              ),
            );
          ops.push(
            sql(
              "DELETE FROM alerts WHERE site=? AND EXISTS(SELECT 1 FROM sites WHERE id=? AND rev=?)",
              s.id,
              s.id,
              s.rev,
            ),
          );
          if (event === "Recovered" ? c.recovered : c.alerts) {
            const body = [
              event === "Recovered"
                ? "✨ 🟢 Service recovered"
                : "🔴 Service offline" +
                  (event === "Reminder" ? " · Reminder" : ""),
              esc(s.name),
              esc(s.url),
              esc(d.error || "HTTP " + p.code) + " · " + p.ms + " ms",
              "Last online — " + time(d.online),
              "Failure began — " + time(old.since || d.since),
              "Last check — " + time(now),
              "Downtime — " + duration(now - (old.since || d.since || now)),
            ].join("\n");
            ops.push(
              guarded(
                "INSERT INTO alerts(site,kind,stamp,body,recipients) SELECT ?,?,?,?,?",
                s.id,
                event,
                now,
                body,
                JSON.stringify(owners(e)),
              ),
            );
          }
        }
        ops.push(
          sql(
            "UPDATE sites SET data=?,due=?,rev=rev+1 WHERE id=? AND rev=?",
            JSON.stringify(d),
            due,
            s.id,
            s.rev,
          ),
        );
        return ops;
      }),
    );
    await db.batch(changes.flat());
  }
  const a = await db.prepare("SELECT * FROM alerts ORDER BY id LIMIT 1").first<{
    id: number;
    site: number;
    kind: string;
    stamp: number;
    body: string;
    recipients: string;
  }>();
  if (a) {
    const list: string[] = JSON.parse(a.recipients);
    await Promise.all(
      list
        .slice(0, 5)
        .map((id) =>
          stub(e, id).enqueue({
            key: "a" + a.id,
            id,
            alert: { site: a.site, kind: a.kind, stamp: a.stamp, body: a.body },
          }),
        ),
    );
    if (list.length > 5)
      await sql(
        "UPDATE alerts SET recipients=? WHERE id=?",
        JSON.stringify(list.slice(5)),
        a.id,
      ).run();
    else await sql("DELETE FROM alerts WHERE id=?", a.id).run();
  }
  if (a || batch.length === 5) return Date.now();
  return (
    (await db
      .prepare(
        "SELECT due FROM sites WHERE due IS NOT NULL ORDER BY due LIMIT 1",
      )
      .first<number>("due")) || null
  );
}
