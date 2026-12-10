(async () => {
  await Admin.init("tournaments");
  const id = CA.qs("id"), app = CA.$("#app"), B = Admin.base;
  if (!id) return (location.href = B + "/tournaments/");
  let tab = CA.qs("tab") || "matches", D, mf = "pending";

  const load = async () => { D = await CA.api(`/admin/tournaments/${id}`); render(); };
  const regById = () => Object.fromEntries(D.registrations.map((r) => [r.id, r]));

  function matches() {
    const today = CA.todayStr(), ms = D.matches;
    const f = { pending: ms.filter((m) => m.status === "scheduled" && m.scheduled_date <= today && m.home && m.away), upcoming: ms.filter((m) => m.status === "scheduled" && m.scheduled_date > today), done: ms.filter((m) => !["scheduled"].includes(m.status)).reverse(), all: ms }[mf];
    const byDay = {}; f.forEach((m) => (byDay[m.scheduled_date] ||= []).push(m));
    return `<div class="pill" style="margin-bottom:14px">${[["pending", "Needs result"], ["upcoming", "Upcoming"], ["done", "Completed"], ["all", "All"]].map(([k, l]) => `<button data-mf="${k}" class="${mf === k ? "on" : ""}">${l}</button>`).join("")}</div>` +
      (f.length ? Object.entries(byDay).map(([d, l]) => `<h3 style="margin:16px 0 10px">${CA.fmtDate(d)}</h3><div class="grid g2">${l.map((m) => CA.matchCard(m, { extra: (x) => x.home && x.away && x.status !== "bye" ? `<button class="btn s p right" data-res="${x.id}">${x.status === "scheduled" ? "Enter result" : "Edit"}</button>` : "" })).join("")}</div>`).join("") : '<div class="card empty">Nothing in this view.</div>');
  }

  function players() {
    const live = ["upcoming", "registration"].includes(D.tournament.status);
    return `<div class="head"><h3>${D.registrations.filter((r) => r.status === "active").length} active squads</h3>${live ? '<button class="btn s p right" id="addp">+ Add player</button>' : ""}</div>
      <div class="scroll card" style="padding:0"><table class="tbl"><tr><th>Squad</th><th>Player</th><th>WhatsApp</th><th class="n">Str.</th><th>SA</th><th>Grp</th><th>Payment</th><th>Status</th><th></th></tr>
      ${D.registrations.map((r) => `<tr><td><b>${CA.esc(r.squad_name)}</b></td><td class="sm">${CA.esc(r.profiles?.full_name || "(deleted)")}<br><span class="mut">${CA.esc(r.profiles?.university || "")}</span></td><td>@${CA.esc(r.whatsapp_username)}</td><td class="n">${r.collective_strength}</td><td>${r.uses_smart_assist ? "✓" : "-"}</td><td>${r.group_name || "-"}</td>
      <td>${D.tournament.fee_type === "paid" ? `<select data-pay="${r.id}" style="padding:5px;width:auto">${["pending", "paid"].map((s) => `<option ${r.payment_status === s ? "selected" : ""}>${s}</option>`).join("")}</select>` : "-"}</td><td>${CA.badge(r.status)}</td>
      <td>${r.status === "active" ? `<button class="btn s d" data-rm="${r.id}">Remove / replace</button>` : ""}</td></tr>`).join("")}</table></div>`;
  }

  function table() {
    const names = Object.keys(D.standings); if (!names.length) return '<div class="card empty">Table appears when the tournament starts.</div>';
    return names.map((n) => `<h3 style="margin:10px 0">${n === "League" ? "" : "Group " + n}</h3>${CA.standingsTable(D.standings[n], D.tournament.format === "groups_knockout" ? D.tournament.advance_per_group : 0)}`).join("<br>");
  }

  function render() {
    const t = D.tournament, pend = D.matches.filter((m) => m.status === "scheduled" && m.scheduled_date <= CA.todayStr() && m.home && m.away).length;
    const played = D.matches.filter((m) => ["played", "auto_draw", "forfeit", "bye"].includes(m.status)).length, pct = D.matches.length ? Math.round(played / D.matches.length * 100) : 0;
    app.innerHTML = `<div class="head"><div class="grow"><div class="row">${CA.feeTag(t)}${CA.badge(t.status)}</div><h1 style="margin-top:6px">${CA.esc(t.name)}</h1><div class="mut sm">${CA.FORMAT[t.format]} · ${CA.esc(CA.audience(t))} · ${t.registered}/${t.max_players} squads</div></div>
      <div class="row">${["upcoming", "registration"].includes(t.status) ? '<button class="btn s p" id="go">Close registration &amp; start now</button>' : ""}${["upcoming", "registration", "ongoing"].includes(t.status) ? '<button class="btn s d" id="cx">Cancel</button>' : ""}<button class="btn s d" id="dl">Delete</button></div></div>
      <div class="card" style="margin-bottom:18px"><div class="row sm mut" style="justify-content:space-between"><span>Progress · ${played}/${D.matches.length} matches</span><span>${pend ? `<b style="color:var(--gold)">${pend} awaiting results</b>` : ""}${t.status === "registration" ? ` closes ${CA.fmtDT(t.registration_closes_at)}` : ""}</span></div><div class="bar" style="margin-top:8px"><i style="width:${pct}%"></i></div></div>
      <div class="tabs">${[["matches", "Matches"], ["players", "Players"], ["table", "Table"], ["bracket", "Bracket"]].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
      ${{ matches, players, table, bracket: () => CA.bracket(D.matches) }[tab]()}`;
    wire();
  }

  function wire() {
    CA.$$(".tabs button").forEach((b) => b.onclick = () => { tab = b.dataset.t; render(); });
    CA.$$("[data-mf]").forEach((b) => b.onclick = () => { mf = b.dataset.mf; render(); });
    CA.$$("[data-res]").forEach((b) => b.onclick = (e) => { e.stopPropagation(); resultForm(D.matches.find((m) => m.id === b.dataset.res)); });
    CA.$$("[data-rm]").forEach((b) => b.onclick = () => removeForm(b.dataset.rm));
    CA.$$("[data-pay]").forEach((s) => s.onchange = () => CA.action(() => CA.api(`/admin/registrations/${s.dataset.pay}/payment`, { method: "POST", body: { payment_status: s.value } }), "Payment updated"));
    const g = (i, fn) => CA.$(i) && (CA.$(i).onclick = fn);
    g("#go", () => CA.confirmBox("Close registration now and generate fixtures?", async () => { await CA.api(`/admin/tournaments/${id}/start`, { method: "POST" }); CA.toast("Tournament started"); load(); }, "Start"));
    g("#cx", () => CA.confirmBox("Cancel this tournament?", async () => { await CA.api(`/admin/tournaments/${id}/cancel`, { method: "POST" }); load(); }, "Cancel tournament"));
    g("#dl", () => CA.confirmBox("Delete this tournament and all its fixtures permanently?", async () => { await CA.api(`/admin/tournaments/${id}`, { method: "DELETE" }); location.href = B + "/tournaments/"; }, "Delete"));
    g("#addp", () => playerForm(null, "Add player", `/admin/tournaments/${id}/players`));
  }

  const num = (v) => (v === "" || v == null ? undefined : +v);
  function resultForm(m) {
    const s = m.stats || {}, h = s.home || {}, a = s.away || {}, ko = !["league", "group"].includes(m.stage);
    const row = (k, label, step = 1) => `<div class="fld"><label>${label} - ${CA.esc(m.home.squad_name)}</label><input type="number" step="${step}" min="0" name="h_${k}" value="${h[k] ?? ""}"></div><div class="fld"><label>${label} - ${CA.esc(m.away.squad_name)}</label><input type="number" step="${step}" min="0" name="a_${k}" value="${a[k] ?? ""}"></div>`;
    CA.modal(`<h2>${CA.esc(m.home.squad_name)} vs ${CA.esc(m.away.squad_name)}</h2><p class="mut sm" style="margin-bottom:14px">${CA.esc(m.stage_label)} · ${CA.fmtDate(m.scheduled_date)}</p><form id="f">
      <div class="f2"><div class="fld"><label>Score - ${CA.esc(m.home.squad_name)}</label><input type="number" min="0" name="hs" value="${m.home_score ?? ""}" required></div><div class="fld"><label>Score - ${CA.esc(m.away.squad_name)}</label><input type="number" min="0" name="as" value="${m.away_score ?? ""}" required></div></div>
      <div class="fld"><label>Winner ${ko ? "(required if level)" : "(optional - only used to award a level game)"}</label><select name="w"><option value="">Decide from score${ko ? "" : " (draw stays a draw)"}</option><option value="${m.home_reg_id}" ${m.winner_reg_id === m.home_reg_id ? "selected" : ""}>${CA.esc(m.home.squad_name)}</option><option value="${m.away_reg_id}" ${m.winner_reg_id === m.away_reg_id ? "selected" : ""}>${CA.esc(m.away.squad_name)}</option></select></div>
      <h3 style="margin:12px 0 8px">Match stats <span class="mut sm">(feeds the AI odds)</span></h3><div class="f2">${row("shots", "Total shots")}${row("shots_on_target", "Shots on target")}${row("possession", "Possession %", "0.1")}${row("red_cards", "Red cards")}${row("strength", "Collective strength")}</div>
      <div class="fld"><label>Notes</label><input name="notes" value="${CA.esc(m.notes || "")}"></div><button class="btn p">Save result</button></form>`, (mo, close) => {
      CA.$("#f", mo).onsubmit = async (e) => { e.preventDefault(); const f = e.target, side = (p) => Object.fromEntries(["shots", "shots_on_target", "possession", "red_cards", "strength"].map((k) => [k, num(f[p + "_" + k].value)]).filter((x) => x[1] !== undefined));
        const body = { home_score: +f.hs.value, away_score: +f.as.value, winner_reg_id: f.w.value || null, notes: f.notes.value || null, stats: { home: side("h"), away: side("a") } };
        if (await CA.action(() => CA.api(`/admin/matches/${m.id}/result`, { method: "PUT", body }), "Result saved")) { close(); load(); } };
    });
  }

  async function playerForm(reg, title, url, replacement) {
    const users = (await CA.api("/admin/users?size=100&status=active")).items;
    CA.modal(`<h2>${title}</h2><form id="f"><div class="fld"><label>Player</label><select name="user_id" required><option value="">Choose user...</option>${users.map((u) => `<option value="${u.id}">${CA.esc(u.full_name)} - ${CA.esc(u.university)}</option>`).join("")}</select></div>
      <div class="f2"><div class="fld"><label>WhatsApp username</label><input name="whatsapp_username" required></div><div class="fld"><label>Squad name</label><input name="squad_name" required></div></div>
      <div class="fld"><label>Collective strength (1000 - 3500)</label><input type="number" name="collective_strength" min="1000" max="3500" required></div><label class="chk fld"><input type="checkbox" name="uses_smart_assist"> Uses Smart Assist</label>${replacement ? replacement : ""}<button class="btn p">Save</button></form>`, (m, close) => {
      CA.$("#f", m).onsubmit = async (e) => { e.preventDefault(); const f = e.target, p = { user_id: f.user_id.value, whatsapp_username: f.whatsapp_username.value, squad_name: f.squad_name.value, collective_strength: +f.collective_strength.value, uses_smart_assist: f.uses_smart_assist.checked, payment_status: D.tournament.fee_type === "paid" ? "pending" : "free" };
        const body = reg ? { status: "removed", replacement: p, inherit_results: !!(f.inherit && f.inherit.checked) } : p;
        if (await CA.action(() => CA.api(url, { method: "POST", body }), "Saved")) { close(); load(); } };
    });
  }

  function removeForm(rid) {
    const r = regById()[rid];
    CA.modal(`<h2>Remove ${CA.esc(r.squad_name)}</h2><p class="mut sm" style="margin-bottom:16px">Remaining fixtures are forfeited 3-0 to opponents, or handed to a replacement.</p>
      <div class="col"><button class="btn" id="rp">Replace with another player...</button><button class="btn d" id="rm">Remove (forfeit remaining matches)</button><button class="btn d" id="dq">Disqualify (forfeit remaining matches)</button></div>`, (m, close) => {
      const go = (status) => () => CA.confirmBox(`${status} ${r.squad_name}?`, async () => { await CA.api(`/admin/registrations/${rid}/remove`, { method: "POST", body: { status } }); close(); CA.toast("Done"); load(); }, "Yes");
      CA.$("#rm", m).onclick = go("removed"); CA.$("#dq", m).onclick = go("disqualified");
      CA.$("#rp", m).onclick = () => { close(); playerForm(r, "Replacement player", `/admin/registrations/${rid}/remove`, '<label class="chk fld"><input type="checkbox" name="inherit"> Replacement inherits already-played results &amp; points</label>'); };
    });
  }

  await load().catch((e) => { app.innerHTML = `<div class="card empty">${CA.esc(e.message)}</div>`; });
  CA.live(["matches_changed", "result", "registrations_changed", "tournaments_changed"], () => load().catch(() => {}), 700);
})();