import { profileLink } from "./profile.ts";
import { heading, small } from "./menus.ts";
import {
  day,
  duration,
  esc,
  next,
  status,
  time,
  urlOf,
  type Site,
  type State,
  type Config,
} from "./core.ts";
import { config } from "./monitor.ts";
import { stub, type Env, type Job } from "./index.ts";
export type Session = {
  actions?: string[];
  panel?: number;
  prompts: number[];
  page: string;
};
export type Api = (
  method: string,
  payload: Record<string, unknown>,
) => Promise<number>;
const button = (label: string, callback_data: string) => ({
  text: small(label),
  callback_data,
});
const fields: Record<string, [string, number[], string]> = {
  minutes: ["Check interval", [5, 10], " min"],
  seconds: ["Wake interval", [10, 15, 20, 30], " s"],
  attempts: ["Wake attempts", [1, 2, 3, 4, 5, 6], ""],
  delay: ["Final delay", [15, 30, 60], " s"],
  timeout: ["Timeout", [5, 8, 10], " s"],
  remind: ["Reminder", [60, 120, 240], " min"],
  automatic: ["Auto wake", [0, 1], ""],
  alerts: ["Offline alerts", [0, 1], ""],
  recovered: ["Recovery alerts", [0, 1], ""],
};
const icons: Record<string, string> = {
  Online: "🟢",
  Offline: "🔴",
  Recovering: "🟠",
  Paused: "⏸",
  Pending: "⚪",
};
const names: Record<string, string> = {
  start: "home",
  services: "all",
  online: "Online",
  offline: "Offline",
  check: "check",
  add: "add",
  stats: "stats",
  history: "history",
  settings: "settings",
  help: "help",
  cancel: "home",
};
const detail = (id: number) => "site:" + id;
// Service callbacks carry their list filter and page, even if the site disappears.
const serviceList = (suffix: string) =>
  suffix === "0" ? "all" : suffix.replace("-", ":");
export async function render(db: D1Database, page: string) {
  let [kind, arg = "0", suffix = "0"] = page.split(":"),
    id = Number(arg);
  const c = await config(db);
  let bot = "",
    title = "UpBot",
    body = "",
    parent = "home";
  const rows: ReturnType<typeof button>[][] = [],
    row = (...b: ReturnType<typeof button>[]) => rows.push(b);
  const b = button;
  const query = (q: string, ...v: unknown[]) => db.prepare(q).bind(...v);
  if (kind === "home") {
    const counts = (
      await query(`SELECT CASE WHEN due IS NULL THEN 'Paused'
 WHEN json_extract(data,'$.down') THEN 'Offline'
 WHEN json_extract(data,'$.since') THEN 'Recovering'
 WHEN json_extract(data,'$.online') THEN 'Online'
 ELSE 'Pending' END AS label,count(*) n,max(json_extract(data,'$.last')) last FROM sites GROUP BY label`).all<{
        label: string;
        n: number;
        last: number;
      }>()
    ).results;
    const total = counts.reduce((n, r) => n + r.n, 0),
      active = total - (counts.find((r) => r.label === "Paused")?.n || 0);
    const estimate = (active * 1440) / c.minutes;
    body =
      "Monitor your services and manage automatic health checks.\n\n" +
      Object.keys(icons)
        .map(
          (k) =>
            icons[k] +
            " " +
            k +
            " — " +
            (counts.find((r) => r.label === k)?.n || 0),
        )
        .join("\n") +
      "\nTotal — " +
      total +
      "\nInterval — " +
      c.minutes +
      " minutes\nLast check — " +
      time(Math.max(0, ...counts.map((r) => r.last || 0))) +
      "\nScheduled checks per day — " +
      estimate +
      (estimate >= 20000 ? "\nHigh volume. Review your D1 write budget." : "");
    row(b("🟢 Online", "Online"), b("🔴 Offline", "Offline"));
    row(b("Services", "all"), b("✚ Add service", "add"));
    row(b("Check all", "check"), b("Statistics", "stats"));
    row(b("History", "history"), b("Settings", "settings"));
    row(b("Help", "help"), b("Refresh", "home"));
    const summary = await query(
      "SELECT count(*) AS n,(SELECT detail FROM diagnostics WHERE event='profile') AS profile FROM review",
    ).first<{ n: number; profile: string }>();
    bot = profileLink(summary?.profile);
    if (summary?.n) row(b("Delivery review · " + summary.n, "review"));
  } else if (kind === "review") {
    title = "Delivery review";
    body =
      "Check these unresolved Telegram operations before repeating them manually. No automatic resend will occur.";
    for (const r of (
      await query("SELECT * FROM review ORDER BY stamp DESC LIMIT 8").all<any>()
    ).results)
      body +=
        "\n\n" +
        time(r.stamp) +
        " · " +
        esc(r.operation) +
        "\nOwner " +
        esc(r.owner) +
        " · " +
        esc(r.job) +
        (r.site ? " · Service " + r.site : "");
  } else if (["all", "Online", "Offline"].includes(kind)) {
    title = kind === "all" ? "Services" : kind + " services";
    const filter =
      kind === "all"
        ? ""
        : kind === "Offline"
          ? " WHERE due IS NOT NULL AND json_extract(data,'$.down')"
          : " WHERE due IS NOT NULL AND json_extract(data,'$.online') AND json_extract(data,'$.since') IS NULL";
    const total =
      (await query("SELECT count(*) FROM sites" + filter).first<number>(
        "count(*)",
      )) || 0;
    const n = Math.min(id, Math.max(0, Math.ceil(total / 8) - 1));
    body =
      "Select a service to review its status or change monitoring.\n\nServices — " +
      total +
      " · Page " +
      (n + 1);
    const all = (
      await query(
        "SELECT * FROM sites" + filter + " ORDER BY name,id LIMIT 8 OFFSET ?",
        n * 8,
      ).all<Site>()
    ).results;
    for (const s of all)
      row(
        b(icons[status(s)] + " " + s.name, detail(s.id) + ":" + kind + "-" + n),
      );
    const nav = [];
    if (n) nav.push(b("Previous", kind + ":" + (n - 1)));
    if ((n + 1) * 8 < total) nav.push(b("Next", kind + ":" + (n + 1)));
    if (nav.length) row(...nav);
    row(b("Refresh", page));
  } else if (kind === "settings") {
    title = "Settings";
    body = "These settings apply to all services and all owners.";
    for (const [k, [label, values, unit]] of Object.entries(fields)) {
      const val = c[k as keyof Config];
      row(
        b(
          label + " · " + (values[0] === 0 ? (val ? "On" : "Off") : val + unit),
          "set:" + k,
        ),
      );
    }
  } else if (kind === "set") {
    parent = "settings";
    const [label, values, unit] = fields[arg];
    title = label;
    body =
      "Choose a value for “" + label + "” to apply to all monitored services.";
    for (let i = 0; i < values.length; i += 3)
      row(
        ...values
          .slice(i, i + 3)
          .map((v) =>
            b(
              (v === c[arg as keyof Config] ? "✓ " : "") +
                (values[0] === 0 ? (v ? "On" : "Off") : v + unit),
              "save:" + arg + ":" + v,
            ),
          ),
      );
  } else if (kind === "add") {
    title = "Add services";
    body =
      "Send one public HTTPS health URL per line. You can add a name after each URL.\n\nhttps://example.onrender.com/health Anime Bot\n\nUse endpoints you control. Do not include secrets or query parameters.";
  } else if (kind === "help") {
    title = "Help";
    body =
      "Use /add to register services and /services to manage them. Use /check for an immediate check or /offline to see failed services.\n\nOpen /settings to adjust recovery and alerts. Check times are shown in IST. Statistics use UTC calendar days. Only HTTP 2xx responses count as online.";
  } else if (kind === "stats" || kind === "history") {
    parent = id ? detail(id) + ":" + suffix : "home";
    const filter = id ? " WHERE site=?" : "",
      args = id ? [id] : [];
    if (kind === "history") {
      title = "Incident history";
      body = "Review the most recent outages and their recovery times.\n";
      const offset = Number(page.split(":")[3] || 0);
      const list = (
        await query(
          "SELECT name,started,ended,reason FROM incidents JOIN sites ON sites.id=site" +
            filter +
            " ORDER BY started DESC LIMIT 7 OFFSET ?",
          ...args,
          offset,
        ).all<any>()
      ).results;
      for (const x of list.slice(0, 6))
        body +=
          "\n" +
          esc(x.name) +
          " · " +
          esc(x.reason) +
          "\n" +
          time(x.started) +
          " → " +
          (x.ended ? time(x.ended) : "Offline") +
          "\n";
      if (!list.length) body += "\nNo incidents recorded.";
      if (offset)
        row(b("Previous", "history:" + id + ":" + suffix + ":" + (offset - 6)));
      if (list.length > 6)
        row(b("Next", "history:" + id + ":" + suffix + ":" + (offset + 6)));
    } else {
      title = "Statistics";
      body =
        "Availability is the percentage of checks that passed. Each day starts at midnight UTC.\n";
      for (const days of [1, 7, 30]) {
        const x = await query(
          "SELECT sum(ok) ok,sum(bad) bad,sum(ms) ms FROM daily WHERE day>=?" +
            (id ? " AND site=?" : ""),
          Math.floor(Date.now() / day) - days + 1,
          ...args,
        ).first<any>();
        const n = x.ok + x.bad;
        body +=
          "\n" +
          (days === 1 ? "Today" : days + " days") +
          " — " +
          (n
            ? ((100 * x.ok) / n).toFixed(2) +
              "% · " +
              Math.round(x.ms / n) +
              " ms average\n" +
              x.ok +
              " passed · " +
              x.bad +
              " failed"
            : "No checks") +
          "\n";
      }
      const total = await query(
        "SELECT count(*) n,sum(coalesce(ended,?)-started) t FROM incidents" +
          filter,
        Date.now(),
        ...args,
      ).first<any>();
      body +=
        "\nRecorded incidents — " +
        total.n +
        "\nCombined downtime — " +
        duration(total.t || 0);
    }
  } else {
    const s = await query("SELECT * FROM sites WHERE id=?", id).first<Site>();
    if (!s) return renderMissing(suffix);
    const d: State = JSON.parse(s.data),
      key = ":" + id + ":" + suffix;
    parent = "site" + key;
    if (kind === "replace" || kind === "rename") {
      title = kind === "replace" ? "Replace URL" : "Rename service";
      body =
        (kind === "replace"
          ? "Send a new public HTTPS health URL for this service. Replacing it resets its statistics."
          : "Send a new display name for this service using up to 40 characters.") +
        "\n\n" +
        esc(s.name) +
        "\n" +
        esc(s.url);
    } else if (kind === "delete") {
      title = "Delete service";
      body =
        "Deleting this service permanently removes its checks and incident history.\n\n" +
        esc(s.name) +
        "\n" +
        esc(s.url);
      row(b("Confirm deletion", "remove" + key));
    } else {
      parent = serviceList(suffix);
      title = "Service details";
      body =
        "Review the latest health check and manage this service.\n\n" +
        esc(s.name) +
        "\n" +
        esc(s.url) +
        "\n" +
        icons[status(s)] +
        " " +
        status(s) +
        "\nResult — " +
        esc(d.error || d.code || "—") +
        " · " +
        (d.ms ?? "—") +
        " ms\nLast online — " +
        time(d.online) +
        "\nLast check — " +
        time(d.last) +
        "\nNext check — " +
        time(s.due || 0) +
        "\nLast recovery — " +
        time(d.recovery) +
        (d.since
          ? "\nFailure began — " +
            time(d.since) +
            "\nDowntime — " +
            duration(Date.now() - d.since)
          : "");
      if (s.due !== null)
        row(b("Check now", "now" + key), b("Wake now", "wake" + key));
      row(b("Rename", "rename" + key), b("Replace URL", "replace" + key));
      row(b("Statistics", "stats" + key), b("History", "history" + key));
      row(
        s.due === null
          ? b("Resume", "resume" + key)
          : b("Pause", "pause" + key),
        b("Delete", "delete" + key),
      );
      row(b("Refresh", "site" + key));
    }
  }
  if (kind !== "home") row(b("❮❮ Back", parent));
  return panel(title, body, rows, bot);
}
function panel(
  title: string,
  body: string,
  rows: ReturnType<typeof button>[][],
  bot = "",
) {
  return {
    text:
      "<b><u>" + heading(title) + "</u>" + bot + "</b>\n\n<i>" + body + "</i>",
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows },
  };
}
function renderMissing(suffix: string) {
  return panel(
    "Unavailable",
    "This service has been removed. Return to the service list to continue.",
    [[button("❮❮ Back", serviceList(suffix))]],
  );
}
async function plan(e: Env, j: Job, s: Session) {
  const db = e.DB,
    q = (sql: string, ...v: unknown[]) => db.prepare(sql).bind(...v);
  const input = j.text?.trim() || "",
    fresh = input.startsWith("/") || !s.panel;
  let page =
    j.action ||
    (fresh
      ? names[
          input
            .split(/[ @\n]/)[0]
            .slice(1)
            .toLowerCase()
        ] || "help"
      : s.page);
  let note = "",
    wake = false;
  const now = Date.now();
  const [kind, key, suffix = "0"] = page.split(":"),
    id = Number(key);
  const ops: D1PreparedStatement[] = [];
  if (
    j.cb &&
    [
      "rename",
      "replace",
      "pause",
      "resume",
      "now",
      "wake",
      "remove",
      "delete",
    ].includes(kind)
  ) {
    const site = await q("SELECT due FROM sites WHERE id=?", id).first<{
      due: number | null;
    }>();
    if (
      !site ||
      (["pause", "wake", "now"].includes(kind) && site.due === null) ||
      (kind === "resume" && site.due !== null)
    ) {
      page = site ? "site:" + id + ":" + suffix : serviceList(suffix);
      return {
        page,
        note: "The service has changed. Review its current status.",
        fresh,
        panel: await render(db, page),
      };
    }
  }
  if (kind === "save" && fields[key]?.[1].includes(+suffix)) {
    ops.push(q("UPDATE settings SET " + key + "=?", +suffix));
    if (key === "minutes")
      ops.push(
        q(
          "UPDATE sites SET due=max(?,coalesce(json_extract(data,'$.retryAt'),0)),rev=rev+1 WHERE due IS NOT NULL AND json_extract(data,'$.step') IS NULL",
          next(now, +suffix),
        ),
      );
    if (key === "automatic" && !+suffix)
      ops.push(
        q(
          "UPDATE sites SET due=max(?,coalesce(json_extract(data,'$.retryAt'),0)),rev=rev+1 WHERE json_extract(data,'$.step') IS NOT NULL AND due IS NOT NULL",
          now,
        ),
      );
    page = "settings";
    note = "✨ Settings updated.";
  } else if (kind === "check") {
    ops.push(
      q(
        "UPDATE sites SET due=?,rev=rev+1 WHERE due IS NOT NULL AND json_extract(data,'$.step') IS NULL AND coalesce(json_extract(data,'$.retryAt'),0)<=?",
        now,
        now,
      ),
    );
    page = "home";
    note = "✨ Active checks requested. Refresh to see the latest results.";
  } else if (["pause", "resume", "wake", "now", "remove"].includes(kind)) {
    page = "site:" + id + ":" + suffix;
    if (kind === "remove") {
      ops.push(q("DELETE FROM sites WHERE id=?", id));
      page = serviceList(suffix);
      note = "✨ Service deleted.";
    } else if (kind === "pause") {
      ops.push(
        q(
          "UPDATE sites SET due=NULL,rev=rev+1,data=json_remove(data,'$.step','$.manual','$.down','$.since','$.alert','$.recovery') WHERE id=?",
          id,
        ),
        q("DELETE FROM alerts WHERE site=?", id),
        q(
          "UPDATE incidents SET ended=? WHERE site=? AND ended IS NULL",
          now,
          id,
        ),
      );
      note = "✨ Monitoring paused.";
    } else {
      const d = await q("SELECT data FROM sites WHERE id=?", id).first<string>(
        "data",
      );
      const state: State = JSON.parse(d || "{}");
      if (kind === "wake" && !(await config(db)).automatic)
        note =
          "Enable automatic recovery in Settings to start a wake sequence.";
      else if (state.step) note = "Recovery is already in progress.";
      else if ((state.retryAt || 0) > now && kind !== "resume")
        note =
          "The service requested a delay until " + time(state.retryAt) + ".";
      else {
        ops.push(
          q(
            "UPDATE sites SET due=max(?,coalesce(json_extract(data,'$.retryAt'),0)),rev=rev+1,data=json_set(data,'$.manual',?) WHERE id=? AND due IS " +
              (kind === "resume" ? "" : "NOT ") +
              "NULL AND json_extract(data,'$.step') IS NULL",
            now,
            +(kind === "wake"),
            id,
          ),
        );
        note =
          kind === "resume"
            ? "✨ Monitoring resumed."
            : "✨ Check queued. Refresh to see the result.";
      }
    }
  } else if (!fresh && !j.cb) {
    if (
      kind === "rename" &&
      input &&
      input.length <= 40 &&
      !/[\x00-\x1f]/.test(input)
    ) {
      ops.push(q("UPDATE sites SET name=? WHERE id=?", input, id));
      page = "site:" + id + ":" + suffix;
      note = "✨ Service renamed.";
    } else if (kind === "add" || kind === "replace") {
      try {
        const lines = input.split(/\n+/);
        if (lines.length > 20 || (kind === "replace" && lines.length !== 1))
          throw Error();
        for (const line of lines) {
          const [raw, ...rest] = line.trim().split(/\s+/),
            url = urlOf(raw),
            name = rest.join(" ") || new URL(url).hostname.slice(0, 40);
          if (name.length > 40 || (kind === "replace" && rest.length))
            throw Error();
          if (kind === "add")
            ops.push(
              q(
                "INSERT INTO sites(name,url,due) VALUES(?,?,?)",
                name,
                url,
                now,
              ),
            );
          else {
            ops.push(
              q(
                "UPDATE sites SET url=?,rev=rev+1,data='{}',due=CASE WHEN due IS NULL THEN NULL ELSE ? END WHERE id=?",
                url,
                now,
                id,
              ),
            );
            for (const table of ["daily", "incidents", "alerts"])
              ops.push(q("DELETE FROM " + table + " WHERE site=?", id));
          }
        }
        page = kind === "add" ? "all" : "site:" + id + ":" + suffix;
        note =
          kind === "add"
            ? lines.length === 1
              ? "✨ Service added."
              : "✨ Added " + lines.length + " services."
            : "✨ Service URL updated.";
      } catch {
        ops.length = 0;
        note =
          kind === "replace"
            ? "Send one public HTTPS URL without a name, query parameters or credentials."
            : "Send up to 20 public HTTPS URLs, one per line, without query parameters or credentials. Optional names can have up to 40 characters.";
      }
    } else
      note =
        kind === "rename"
          ? "Use a name of 1 to 40 characters."
          : "Choose an option on the panel or send /start.";
  }
  if (ops.length) {
    const action = j.id + "-" + j.key;
    try {
      await db.batch([
        ...ops,
        q("INSERT INTO actions VALUES(?,?)", action, now),
      ]);
    } catch (err) {
      if (!(await q("SELECT 1 FROM actions WHERE id=?", action).first())) {
        if (!/UNIQUE constraint failed: sites.url/i.test(String(err)))
          throw err;
        page = s.page;
        note = "This URL is already registered. No changes were made.";
      }
    }
    wake = true;
  }
  if (wake) await stub(e).wake();
  return { page, note, fresh, panel: await render(db, page) };
}
export async function handle(
  e: Env,
  j: Job,
  s: Session,
  api: Api,
  trace: any,
  save: () => void,
) {
  if (j.cb) {
    await api("answerCallbackQuery", { callback_query_id: j.cb });
    if (j.mid !== s.panel || !j.action) return s;
    if (!trace.plan && !trace.validated) {
      const visible =
        s.actions ||
        (await render(e.DB, s.page)).reply_markup.inline_keyboard
          .flat()
          .map((b) => b.callback_data);
      if (!visible.includes(j.action)) return s;
      trace.validated = true;
      save();
    }
  }
  if (!trace.plan) {
    trace.plan = await plan(e, j, s);
    save();
  }
  const { page, note, fresh, panel } = trace.plan;
  let mid = s.panel;
  if (fresh) {
    mid = await api("sendMessage", panel);
    if (!mid) return s;
  } else if (!(await api("editMessageText", { ...panel, message_id: mid }))) {
    const warning = await api("sendMessage", {
      text: "<i>Open /start to restore the control panel.</i>",
      parse_mode: "HTML",
    });
    return { ...s, prompts: warning ? [...s.prompts, warning] : s.prompts };
  }
  const retain = !fresh && page === s.page;
  const cleanup = [
    ...(fresh && s.panel ? [s.panel] : []),
    ...(retain ? [] : s.prompts),
    ...(!j.cb && j.mid ? [j.mid] : []),
  ];
  for (let i = 0; i < cleanup.length; i += 100)
    await api("deleteMessages", { message_ids: cleanup.slice(i, i + 100) });
  const prompts: number[] = retain ? [...s.prompts] : [];
  if (note) {
    const n = await api("sendMessage", {
      text: "<i>" + esc(note) + "</i>",
      parse_mode: "HTML",
    });
    if (n) prompts.push(n);
  }
  return {
    page,
    panel: mid,
    prompts,
    actions: panel.reply_markup.inline_keyboard
      .flat()
      .map((b: { callback_data: string }) => b.callback_data),
  };
}
