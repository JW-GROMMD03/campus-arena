/* Campus Arena - shared client core: API, session, cookies, realtime, theme, UI helpers. */
const CA = (() => {
  const area = location.pathname.startsWith("/users") || /^\/(login|register)\b/.test(location.pathname) || location.pathname === "/" ? "u" : "a";
  const K = (k) => `ca_${area}_${k}`;
  const COOKIE_KEY = `ca_auth_${area}`;
  const THEME_KEY = "ca_theme";
  const BACKEND_URL = location.origin === "https://campus-arena-p2xr.onrender.com"
    ? ""
    : "https://campus-arena-p2xr.onrender.com";

  function setCookie(name, val, maxAge = 86400) {
    try {
      const sec = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${name}=${encodeURIComponent(String(val))}; Path=/; Max-Age=${maxAge}; SameSite=Strict${sec}`;
    } catch {}
  }

  function clearCookie(name) {
    try {
      const sec = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Strict${sec}`;
    } catch {}
  }

  function getTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function syncThemeControls(mode) {
    const isLight = mode === "light";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isLight ? "#f1f5f9" : "#080c18");
    document.querySelectorAll("#caThemeBtn, [data-theme-toggle]").forEach((btn) => {
      btn.textContent = isLight ? "🌙 Dark" : "☀️ Light";
      btn.setAttribute("aria-pressed", String(isLight));
      btn.setAttribute("title", isLight ? "Switch to dark mode" : "Switch to light mode");
    });
  }

  function setTheme(mode, persist = true) {
    const next = mode === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {}
    }
    syncThemeControls(next);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    setTheme(current === "light" ? "dark" : "light", true);
  }

  function initTheme() {
    setTheme(getTheme(), false);
    if (window.__caThemeBound) return;
    window.__caThemeBound = true;

    window.addEventListener("storage", (e) => {
      if (e.key === THEME_KEY && (e.newValue === "light" || e.newValue === "dark")) {
        setTheme(e.newValue, false);
      }
    });

    document.addEventListener("click", (e) => {
      const btn = e.target.closest("#caThemeBtn, [data-theme-toggle]");
      if (!btn) return;
      e.preventDefault();
      toggleTheme();
    });
  }

  initTheme();

  const store = {
    get: (k) => {
      try {
        const ss = sessionStorage.getItem(K(k));
        if (ss !== null) return JSON.parse(ss);
      } catch {}
      try {
        return JSON.parse(localStorage.getItem(K(k)));
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        sessionStorage.setItem(K(k), JSON.stringify(v));
      } catch {}
      try {
        if (k === "token" || k === "refresh") {
          localStorage.removeItem(K(k));
        } else {
          localStorage.setItem(K(k), JSON.stringify(v));
        }
      } catch {}
      if (k === "token") {
        if (v) setCookie(COOKIE_KEY, "1", 86400);
        else clearCookie(COOKIE_KEY);
      }
    },
    del: (k) => {
      try {
        sessionStorage.removeItem(K(k));
      } catch {}
      try {
        localStorage.removeItem(K(k));
      } catch {}
      if (k === "token") clearCookie(COOKIE_KEY);
    }
  };

  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ADMIN_BASE = "/" + location.pathname.split("/")[1];

  async function api(path, { method = "GET", body, retry = true } = {}) {
    const tok = store.get("token");
    const res = await fetch(`${BACKEND_URL}/api` + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(tok ? { Authorization: "Bearer " + tok } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401 && retry && store.get("refresh")) {
      const r = await fetch(`${BACKEND_URL}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: store.get("refresh") })
      });
      if (r.ok) {
        const j = await r.json();
        store.set("token", j.access_token);
        if (j.refresh_token) store.set("refresh", j.refresh_token);
        return api(path, { method, body, retry: false });
      }
      logout(false);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = data.detail;
      throw new Error(Array.isArray(d) ? d.map((x) => x.msg.replace("Value error, ", "")).join(", ") : d || "Something went wrong");
    }
    return data;
  }

  const loginPath = () => (area === "a" ? ADMIN_BASE + "/" : "/login/");

  function logout(go = true) {
    store.del("token");
    store.del("refresh");
    store.del("profile");
    clearCookie(COOKIE_KEY);
    if (go) location.href = loginPath();
  }

  async function requireAuth(admin = false) {
    if (!store.get("token")) {
      const next = encodeURIComponent(location.pathname + location.search);
      location.href = area === "a" ? ADMIN_BASE + "/" : `/login/?next=${next}`;
      throw new Error("auth");
    }
    try {
      const me = await api("/me");
      store.set("profile", me);
      if (admin && me.role !== "admin") {
        logout();
        throw new Error("auth");
      }
      return me;
    } catch (e) {
      if (e.message !== "auth") logout();
      throw e;
    }
  }

  const handlers = new Set();
  let sock, backoff = 1000, pingT;
  function connect() {
    const tok = store.get("token");
    const wsBase = BACKEND_URL
      ? BACKEND_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:")
      : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
    sock = new WebSocket(`${wsBase}/ws${tok ? "?token=" + encodeURIComponent(tok) : ""}`);
    sock.onopen = () => {
      backoff = 1000;
      setLive(true);
      clearInterval(pingT);
      pingT = setInterval(() => sock.readyState === 1 && sock.send("ping"), 25000);
    };
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.event !== "pong") handlers.forEach((h) => h(m));
    };
    sock.onclose = () => {
      setLive(false);
      clearInterval(pingT);
      setTimeout(connect, backoff = Math.min(backoff * 2, 15000));
    };
  }
  const setLive = (on) => $$(".live").forEach((d) => {
    d.classList.toggle("ok", on);
    d.title = on ? "Live updates connected" : "Reconnecting...";
  });
  function live(events, fn, wait = 400) {
    let t;
    if (!sock) connect();
    handlers.add((m) => {
      if (events.includes(m.event) || events.includes("*")) {
        clearTimeout(t);
        t = setTimeout(() => fn(m), wait);
      }
    });
  }

  function toast(msg, err) {
    let box = $(".toasts") || document.body.appendChild(Object.assign(document.createElement("div"), { className: "toasts" }));
    const t = Object.assign(document.createElement("div"), { className: "toast" + (err ? " err" : ""), textContent: msg });
    box.appendChild(t);
    setTimeout(() => t.remove(), 4200);
  }
  function modal(html, onMount) {
    const ov = Object.assign(document.createElement("div"), { className: "ov", innerHTML: `<div class="modal">${html}</div>` });
    const close = () => ov.remove();
    ov.addEventListener("mousedown", (e) => e.target === ov && close());
    document.body.appendChild(ov);
    onMount && onMount(ov.firstElementChild, close);
    return close;
  }
  const confirmBox = (msg, fn, label = "Confirm") => modal(
    `<h2>Are you sure?</h2><p class="mut" style="margin-bottom:18px">${esc(msg)}</p><div class="row"><button class="btn d" id="yes">${label}</button><button class="btn" id="no">Cancel</button></div>`,
    (m, close) => {
      $("#no", m).onclick = close;
      $("#yes", m).onclick = async () => {
        close();
        try {
          await fn();
        } catch (e) {
          toast(e.message, true);
        }
      };
    }
  );
  const action = async (fn, ok) => {
    try {
      const r = await fn();
      ok && toast(ok);
      return r;
    } catch (e) {
      toast(e.message, true);
    }
  };
  const fmtDate = (d, o = { weekday: "short", day: "numeric", month: "short" }) => d ? new Date(d.length === 10 ? d + "T00:00:00" : d).toLocaleDateString(undefined, o) : "-";
  const fmtDT = (d) => d ? new Date(d).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "-";
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const feeTag = (t) => t.fee_type === "paid" ? `<span class="tag t-paid">Paid · ${esc(t.entry_fee)}</span>` : `<span class="tag t-free">Free</span>`;
  const badge = (s) => `<span class="tag t-${s}">${esc(String(s).replace("_", " "))}</span>`;
  const FORMAT = { league: "League (home & away)", groups_knockout: "Groups + Knockout", knockout: "Knockout" };
  const STAGES = { league: "League", group: "Group stage", R64: "Round of 64", R32: "Round of 32", R16: "Round of 16", QF: "Quarter-finals", SF: "Semi-finals", third: "Third-place play-off", final: "Final" };
  const audience = (t) => [
    t.universities?.length ? t.universities.join(", ") : "All universities",
    { any: "Smart Assist & non-Smart Assist", yes: "Smart Assist only", no: "Non-Smart Assist only" }[t.smart_assist_filter]
  ].join(" · ");
  const countdown = (iso) => {
    const s = (new Date(iso) - Date.now()) / 1000;
    if (s <= 0) return "now";
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  };

  const formBadges = (form) => {
    const list = Array.isArray(form) ? form.slice(-5) : [];
    if (!list.length) return `<span class="mut sm">No form</span>`;
    return `<span class="form">${list.map((f) => `<b class="${esc(f)}">${esc(f)}</b>`).join("")}</span>`;
  };

  function predictionBar(m) {
    if (!["scheduled", "postponed"].includes(m.status) || !m.home || !m.away) return "";
    const fp = m.fan_predictions || {};
    const myPick = fp.my_pick || "";
    const total = Number(fp.total_picks || 0);
    const homePop = Number(m.home.popularity_score || 0);
    const awayPop = Number(m.away.popularity_score || 0);
    return `<div class="pred-box" data-pred-match="${esc(m.id)}" style="grid-column:1/-1;margin-top:6px;padding-top:8px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:8px">
      <div class="row sm" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span class="mut">Free Fan Pick (Zero Money · +5 Squad Popularity)</span>
        <span class="mut" data-pred-stats>${total} pick${total === 1 ? "" : "s"} · Pop: ${esc(m.home.squad_name)} (${homePop}) vs ${esc(m.away.squad_name)} (${awayPop})</span>
      </div>
      <div class="row sm" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
        <span><b>${esc(m.home.squad_name)}</b> form: ${formBadges(m.home.form)}</span>
        <span><b>${esc(m.away.squad_name)}</b> form: ${formBadges(m.away.form)}</span>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <button type="button" class="btn s ${myPick === "home" ? "p" : ""}" style="flex:1;min-width:110px" data-pick="home" data-mid="${esc(m.id)}">${myPick === "home" ? "✓ " : ""}Home Win</button>
        <button type="button" class="btn s ${myPick === "draw" ? "p" : ""}" style="flex:1;min-width:80px" data-pick="draw" data-mid="${esc(m.id)}">${myPick === "draw" ? "✓ " : ""}Draw</button>
        <button type="button" class="btn s ${myPick === "away" ? "p" : ""}" style="flex:1;min-width:110px" data-pick="away" data-mid="${esc(m.id)}">${myPick === "away" ? "✓ " : ""}Away Win</button>
        <button type="button" class="btn s ${myPick === "gg" ? "p" : ""}" style="flex:1;min-width:95px" data-pick="gg" data-mid="${esc(m.id)}">${myPick === "gg" ? "✓ " : ""}GG (BTTS)</button>
      </div>
    </div>`;
  }

  function _paintPredictionBox(box, fp) {
    if (!fp) return;
    const labels = { home: "Home Win", draw: "Draw", away: "Away Win", gg: "GG (BTTS)" };
    $$("[data-pick]", box).forEach((b) => {
      const k = b.dataset.pick;
      const active = k === fp.my_pick;
      b.classList.toggle("p", active);
      b.textContent = `${active ? "✓ " : ""}${labels[k] || k}`;
    });
    const statEl = $("[data-pred-stats]", box);
    if (statEl) {
      statEl.textContent = `${fp.total_picks} pick${fp.total_picks === 1 ? "" : "s"} · H ${fp.home_pct}% · D ${fp.draw_pct}% · A ${fp.away_pct}% · GG ${fp.gg_pct ?? 0}%`;
    }
  }

  function bindPredictions(root = document, onUpdated = null) {
    $$("[data-pred-match]", root).forEach((box) => {
      const mid = box.dataset.predMatch;
      api(`/matches/${mid}/predictions`)
        .then((fp) => _paintPredictionBox(box, fp))
        .catch(() => {});

      $$("[data-pick]", box).forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const pick = btn.dataset.pick;
          try {
            const fp = await api(`/matches/${mid}/predictions`, {
              method: "POST",
              body: { pick },
            });
            _paintPredictionBox(box, fp);
            toast(pick === "home" || pick === "away" ? "Free pick saved! +5 Squad Popularity added." : "Free pick saved!");
            if (typeof onUpdated === "function") onUpdated(mid, fp);
          } catch (err) {
            toast(err.message || "Sign in to place a free pick", true);
          }
        });
      });
    });
  }

  const tCard = (t, base) => {
    const pct = Math.round(t.registered / t.max_players * 100);
    return `<a class="card hov col" href="${base}/tournament/?id=${t.id}"><div class="row">${feeTag(t)}${badge(t.status)}${t.registration_open ? '<span class="tag t-free">Open</span>' : ""}</div>
      <h3>${esc(t.name)}</h3><div class="mut sm">${FORMAT[t.format]}<br>${esc(audience(t))}</div>
      <div><div class="row sm mut" style="justify-content:space-between"><span>${t.registered}/${t.max_players} squads</span><span>${t.status === "registration" ? "closes in " + countdown(t.registration_closes_at) : t.status === "upcoming" ? "opens in " + countdown(t.registration_opens_at) : ""}</span></div><div class="bar" style="margin-top:6px"><i style="width:${pct}%"></i></div></div>
      ${t.prize ? `<div class="sm">🏆 ${esc(t.prize)}</div>` : ""}</a>`;
  };

  function matchCard(m, o = {}) {
    const done = ["played", "completed", "admin_overridden", "auto_draw", "auto_draw_midnight", "forfeit"].includes(m.status), h = m.home, a = m.away;
    const homeId = m.home_squad_id ?? m.home_reg_id;
    const awayId = m.away_squad_id ?? m.away_reg_id;
    const winnerId = m.winner_squad_id ?? m.winner_reg_id;
    const slotNum = m.slot_in_day ?? m.slot;
    const nm = (r, tbd) => r
      ? `<span>${esc(r.squad_name)}</span><small>@${esc(r.whatsapp_username)} · ${r.collective_strength}</small>`
      : `<span class="mut">${tbd}</span>`;
    const mine = (id) => o.me && id && o.me.includes(id) ? " win" : "";
    const pr = o.odds && o.odds[m.id];
    return `<div class="card m" data-id="${m.id}"><div class="tm${mine(homeId)}">${nm(h, "TBD")}</div>
      <div class="sc ${done ? "" : "vs"}">${done ? `${m.home_score} - ${m.away_score}` : m.status === "bye" ? "BYE" : "VS"}</div>
      <div class="tm a${mine(awayId)}">${nm(a, m.status === "bye" ? "Bye" : "TBD")}</div>
      ${pr ? `<div class="odds" title="AI win probability"><i class="h" style="width:${pr.home_win}%">${Math.round(pr.home_win)}%</i><i class="d" style="width:${pr.draw}%">${Math.round(pr.draw)}%</i><i class="a" style="width:${pr.away_win}%">${Math.round(pr.away_win)}%</i></div>` : ""}
      <div class="meta">${badge(m.status)}<span>${fmtDate(m.scheduled_date)}${slotNum ? " · Match " + slotNum : ""}</span><span>${esc(m.stage_label || STAGES[m.stage])}${m.group_name ? " " + m.group_name : ""}${m.leg && (m.stage === "league" || m.stage === "group") ? " · Leg " + m.leg : ""}</span>
      ${m.tournament ? `<span>${esc(m.tournament.name)}</span>` : ""}${m.decided_by === "system" ? "<span>Auto draw (no result)</span>" : m.decided_by === "system_strength" ? "<span>Advanced on strength</span>" : ""}
      ${done && winnerId ? `<span class="win">Winner: ${esc((winnerId === homeId ? h : a)?.squad_name)}</span>` : ""}${o.extra ? o.extra(m) : ""}</div>
      ${predictionBar(m)}</div>`;
  }

  function standingsTable(rows, adv) {
    return `<div class="scroll card" style="padding:0"><table class="tbl"><tr><th>#</th><th>Squad</th><th class="n">P</th><th class="n">W</th><th class="n">D</th><th class="n">L</th><th class="n">GF</th><th class="n">GA</th><th class="n">GD</th><th class="n">Pts</th><th>Form</th></tr>
    ${rows.map((r) => `<tr class="${adv && r.pos <= adv ? "q" : ""}"><td>${r.pos}</td><td><b>${esc(r.squad_name)}</b>${r.status !== "active" ? " " + badge(r.status) : ""}<div class="mut sm">@${esc(r.whatsapp_username)}</div></td>
    <td class="n">${r.p}</td><td class="n">${r.w}</td><td class="n">${r.d}</td><td class="n">${r.l}</td><td class="n">${r.gf}</td><td class="n">${r.ga}</td><td class="n">${r.gd > 0 ? "+" : ""}${r.gd}</td><td class="n"><b>${r.pts}</b></td>
    <td><span class="form">${r.form.map((f) => `<b class="${f}">${f}</b>`).join("")}</span></td></tr>`).join("")}</table></div>`;
  }

  function bracket(ms) {
    const ko = ms.filter((m) => !["league", "group"].includes(m.stage) && m.stage !== "third");
    const order = ["R64", "R32", "R16", "QF", "SF", "final"], cols = order.filter((s) => ko.some((m) => m.stage === s));
    if (!cols.length) return '<div class="empty card">The knockout bracket appears once the group stage is complete.</div>';
    const side = (r, m) => {
      const homeId = m.home_squad_id ?? m.home_reg_id;
      const winnerId = m.winner_squad_id ?? m.winner_reg_id;
      const done = ["played", "completed", "admin_overridden", "auto_draw", "auto_draw_midnight", "forfeit"].includes(m.status);
      return `<div class="${winnerId && winnerId === r?.id ? "w" : ""}"><span>${r ? esc(r.squad_name) : "TBD"}</span><b>${done ? (r?.id === homeId ? m.home_score : m.away_score) : ""}</b></div>`;
    };
    const card = (m) => `<div class="bm">${side(m.home, m)}${m.status === "bye" ? '<div><span class="mut">Bye</span></div>' : side(m.away, m)}</div>`;
    let html = cols.map((s) => `<div class="bcol"><h4>${STAGES[s]}</h4>${ko.filter((m) => m.stage === s).sort((a, b) => a.bracket_pos - b.bracket_pos).map(card).join("")}</div>`).join("");
    const third = ms.filter((m) => m.stage === "third");
    if (third.length) html += `<div class="bcol" style="justify-content:flex-end"><h4>${STAGES.third}</h4>${third.map(card).join("")}</div>`;
    return `<div class="bracket">${html}</div>`;
  }

  const statsPanel = (m) => {
    if (!m.stats || !m.stats.home) return "";
    const h = m.stats.home, a = m.stats.away, acc = (s) => s.shots ? Math.round((s.shots_on_target || 0) / s.shots * 100) + "%" : "-";
    const rows = [
      ["Shots", h.shots, a.shots],
      ["On target", h.shots_on_target, a.shots_on_target],
      ["Shot accuracy", acc(h), acc(a)],
      ["Possession", h.possession != null ? h.possession + "%" : "-", a.possession != null ? a.possession + "%" : "-"],
      ["Pass accuracy", h.pass_accuracy != null ? h.pass_accuracy + "%" : "-", a.pass_accuracy != null ? a.pass_accuracy + "%" : "-"],
      ["Red cards", h.red_cards, a.red_cards],
      ["Strength", h.strength, a.strength]
    ];
    return `<div class="cmp">${rows.map((r) => `<div>${r[1] ?? "-"}</div><div class="k">${r[0]}</div><div>${r[2] ?? "-"}</div>`).join("")}</div>`;
  };

  const loading = (el, n = 3) => { el.innerHTML = `<div class="grid g3">${'<div class="skel"></div>'.repeat(n)}</div>`; };
  const qs = (k) => new URLSearchParams(location.search).get(k);
  const debounce = (fn, ms = 350) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const logo = '<a class="brand" href="/"><i>⚽</i>Campus Arena</a>';
  return {
    api, store, $, $$, esc, logout, requireAuth, live, toast, modal, confirmBox, action,
    fmtDate, fmtDT, todayStr, feeTag, badge, tCard, matchCard, standingsTable, bracket, statsPanel,
    formBadges, predictionBar, bindPredictions,
    loading, qs, debounce, FORMAT, STAGES, audience, countdown, ADMIN_BASE, logo,
    getTheme, setTheme, toggleTheme, initTheme
  };
})();