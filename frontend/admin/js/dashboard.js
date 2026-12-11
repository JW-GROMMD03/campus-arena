(async () => {
  await Admin.init("dashboard");
  const app = CA.$("#app"), B = Admin.base;

  function openQuickPostpone(m) {
    CA.modal(`
      <h2>Postpone match</h2>
      <p class="mut sm" style="margin:6px 0 14px">
        <b>${CA.esc(m.home?.squad_name || "TBD")}</b> vs <b>${CA.esc(m.away?.squad_name || "TBD")}</b> · ${CA.esc(m.tournament_name || "")}
      </p>
      <form id="dashPostponeForm">
        <div class="fld">
          <label>Duration (hours, 1 - 336)</label>
          <input type="number" name="duration_hours" min="1" max="336" value="24" required>
        </div>
        <div class="fld">
          <label>Reason (optional)</label>
          <input name="reason" placeholder="e.g. Player connection issue">
        </div>
        <button class="btn p" style="width:100%" type="submit">Apply postponement</button>
      </form>
    `, (modalEl, close) => {
      const f = CA.$("#dashPostponeForm", modalEl);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        const body = {
          duration_hours: Number(fd.get("duration_hours") || 24),
          reason: String(fd.get("reason") || "").trim() || null,
        };
        if (await CA.action(() => CA.api(`/admin/matches/${m.id}/postpone`, { method: "POST", body }), "Match postponed")) {
          close();
          await load();
        }
      };
    });
  }

  async function load() {
    const o = await CA.api("/admin/overview"), max = Math.max(1, ...o.universities.map((u) => u[1]));
    const tcount = Object.entries(o.tournaments);
    app.innerHTML = `<div class="head"><div><h1>Dashboard</h1><div class="mut sm">Live overview · updates in real time</div></div><a class="btn p right" href="${B}/tournaments/?new=1">+ New tournament</a></div>
      <div class="grid g4"><div class="card stat"><b>${o.users.total}</b><span>Players</span><div class="sm mut">${o.users.suspended} suspended · ${o.users.disqualified} disqualified</div></div>
      <div class="card stat"><b>${o.tournaments.ongoing}</b><span>Live tournaments</span><div class="sm mut">${o.tournaments.registration} taking registrations</div></div>
      <div class="card stat"><b>${o.matches.played}</b><span>Results entered</span><div class="sm mut">${o.matches.auto_draw} auto-draws</div></div>
      <div class="card stat" style="${o.matches.pending_results ? "border-color:var(--gold)" : ""}"><b class="${o.matches.pending_results ? "" : "win"}" ${o.matches.pending_results ? 'style="color:var(--gold)"' : ""}>${o.matches.pending_results}</b><span>Awaiting results</span><div class="sm mut">due today or earlier</div></div></div>
      <div class="grid g2" style="margin-top:22px"><div class="card"><div class="head" style="margin-bottom:12px"><h2>Today's matches</h2><span class="mut sm right">${CA.fmtDate(CA.todayStr())}</span></div>
        <div class="col">${o.today.length ? o.today.map((m) => `<div class="row sm" style="justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid var(--line)"><a href="${B}/tournament/?id=${m.tournament_id}&tab=matches" style="flex:1;min-width:0"><b>${CA.esc(m.home?.squad_name || "TBD")}</b> vs <b>${CA.esc(m.away?.squad_name || "TBD")}</b><br><span class="mut">${CA.esc(m.tournament_name)}</span></a>${["scheduled", "postponed"].includes(m.status) ? `<div class="row" style="gap:6px"><button type="button" class="btn s" data-postpone-dash="${m.id}">Postpone</button><a href="${B}/tournament/?id=${m.tournament_id}&tab=matches" class="tag t-scheduled">enter result</a></div>` : `<b>${m.home_score}-${m.away_score}</b>`}</div>`).join("") : '<div class="empty">No matches today.</div>'}</div></div>
        <div class="card"><h2 style="margin-bottom:12px">Tournaments by status</h2><div class="row">${tcount.map(([k, v]) => `<div class="card stat" style="flex:1;min-width:100px;padding:10px"><b style="font-size:1.4rem">${v}</b>${CA.badge(k)}</div>`).join("")}</div>
        <h2 style="margin:20px 0 12px">Top universities</h2><div class="bars">${o.universities.map((u) => `<div><span>${CA.esc(u[0])}</span><span class="bar"><i style="width:${u[1] / max * 100}%"></i></span><b>${u[1]}</b></div>`).join("") || '<span class="mut sm">No players yet</span>'}</div></div></div>
      <div class="grid g2" style="margin-top:22px"><div class="card"><div class="head" style="margin-bottom:8px"><h2>Newest players</h2><a class="btn s right" href="${B}/users/">All users</a></div>
        ${o.recent_users.map((u) => `<div class="row sm" style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${CA.esc(u.full_name)}</b><span class="mut">${CA.esc(u.university)}</span><span class="right mut">${CA.fmtDate(u.created_at)}</span></div>`).join("") || '<div class="empty">None yet</div>'}</div>
        <div class="card"><h2 style="margin-bottom:8px">Activity log</h2>${o.audit.map((a) => `<div class="sm" style="padding:7px 0;border-bottom:1px solid var(--line)"><b>${CA.esc(a.action.replaceAll("_", " "))}</b> <span class="mut">· ${CA.esc(a.admin_name || "system")} · ${CA.fmtDT(a.created_at)}</span></div>`).join("") || '<div class="empty">Nothing yet</div>'}</div></div>`;

    CA.$$("[data-postpone-dash]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const match = (o.today || []).find((item) => String(item.id) === String(btn.dataset.postponeDash));
        if (match) openQuickPostpone(match);
      });
    });
  }

  CA.loading(app); await load().catch((e) => CA.toast(e.message, true));
  CA.live(["*"], () => load().catch(() => {}), 800);
})();