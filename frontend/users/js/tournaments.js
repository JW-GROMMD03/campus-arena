(async () => {
  const me = await Shell.init({ auth: false, active: "tournaments" });
  const id = CA.qs("id"), app = CA.$("#app");

  if (!id) {
    async function loadList() {
      app.innerHTML = '<div class="card empty">Loading tournaments...</div>';
      try {
        const list = await CA.api("/tournaments");
        const items = Array.isArray(list) ? list : (list?.tournaments || []);
        if (!items.length) {
          app.innerHTML = '<div class="head"><h1 class="grow">Tournaments</h1></div><div class="card empty">No tournaments available yet.</div>';
          return;
        }
        app.innerHTML = `<div class="head"><h1 class="grow">Tournaments</h1></div><div class="grid g3">${items.map((x) => CA.tCard(x, "/users")).join("")}</div>`;
      } catch (err) {
        app.innerHTML = `<div class="head"><h1 class="grow">Tournaments</h1></div><div class="card empty">${CA.esc(err.message || "Could not load tournaments.")}</div>`;
      }
    }
    await loadList();
    CA.live(["tournaments_changed", "registrations_changed"], () => loadList().catch(() => {}));
    return;
  }

  let tab = CA.store.get("ttab") || "overview", filter = "all", T, matches = [], tables = {}, parts = [], odds = {};

  async function load() {
    [T, matches, tables, parts] = await Promise.all([
      CA.api(`/tournaments/${encodeURIComponent(id)}`),
      CA.api(`/tournaments/${encodeURIComponent(id)}/matches`),
      CA.api(`/tournaments/${encodeURIComponent(id)}/standings`),
      CA.api(`/tournaments/${encodeURIComponent(id)}/participants`)
    ]);
    if (matches.some((m) => m.status === "scheduled" && m.home && m.away)) {
      odds = await CA.api(`/tournaments/${encodeURIComponent(id)}/predictions`).catch(() => ({}));
    }
    render();
  }

  function winnerTag(row, idx) {
    const isChamp = Boolean(row?.is_champion) || (T?.status === "completed" && (row?.pos === 1 || idx === 0));
    return isChamp ? ' <span class="tag t-free">🏆 Winner</span>' : "";
  }

  function renderStandingsRows(rows, adv) {
    return `<div class="scroll card" style="padding:0"><table class="tbl"><tr><th>#</th><th>Squad</th><th class="n">P</th><th class="n">W</th><th class="n">D</th><th class="n">L</th><th class="n">GF</th><th class="n">GA</th><th class="n">GD</th><th class="n">Pts</th></tr>${rows.map((r, i) => `<tr class="${adv && i < adv ? "qual" : ""}"><td class="n">${CA.esc(r.pos ?? i + 1)}</td><td><b>${CA.esc(r.squad_name)}</b>${winnerTag(r, i)}</td><td class="n">${CA.esc(r.p)}</td><td class="n">${CA.esc(r.w)}</td><td class="n">${CA.esc(r.d)}</td><td class="n">${CA.esc(r.l)}</td><td class="n">${CA.esc(r.gf)}</td><td class="n">${CA.esc(r.ga)}</td><td class="n">${CA.esc(r.gd)}</td><td class="n"><b>${CA.esc(r.pts)}</b></td></tr>`).join("")}</table></div>`;
  }

  function head() {
    const r = T.my_registration, canReg = T.registration_open && !r;
    const nextUrl = encodeURIComponent(`/users/tournament/?id=${id}`);
    const firstTableRows = Object.values(tables || {})[0] || [];
    const champRow = firstTableRows.find((row) => row.is_champion) || (T.status === "completed" ? firstTableRows[0] : null);
    let cta = "";
    if (!me) cta = T.registration_open ? `<a class="btn p" href="/login/?next=${nextUrl}">Log in to register</a>` : "";
    else if (r) cta = `<span class="tag t-free">✓ You're in as ${CA.esc(r.squad_name)}</span>${["upcoming", "registration"].includes(T.status) ? '<button class="btn s d" id="wd">Withdraw</button>' : ""}`;
    else if (canReg) cta = T.eligibility_error ? `<span class="tag t-removed" title="${CA.esc(T.eligibility_error)}">Not eligible</span>` : `<button class="btn p" id="reg">Register your squad</button>`;

    return `<div class="head"><div class="grow"><div class="row">${CA.feeTag(T)}${CA.badge(T.status)}${champRow ? `<span class="tag t-free">🏆 Winner: ${CA.esc(champRow.squad_name)}</span>` : ""}</div><h1 style="margin-top:8px">${CA.esc(T.name)}</h1><div class="mut">${CA.FORMAT[T.format]} · ${CA.esc(CA.audience(T))}</div></div><div class="row">${cta}</div></div>
      ${T.eligibility_error && me && !r ? `<div class="card sm" style="margin-bottom:14px;border-color:var(--gold)">⚠️ ${CA.esc(T.eligibility_error)}</div>` : ""}`;
  }

  function fixtures() {
    const mine = () => me && T.my_registration ? [T.my_registration.id] : [];
    let ms = matches;
    if (filter === "mine") ms = ms.filter((m) => mine().some((i) => i === m.home_reg_id || i === m.away_reg_id));
    if (!ms.length) return '<div class="card empty">Fixtures are generated automatically when registration closes.</div>';
    const byDay = {};
    ms.forEach((m) => (byDay[m.scheduled_date] ||= []).push(m));
    return `<div class="pill" style="margin-bottom:14px"><button data-f="all" class="${filter === "all" ? "on" : ""}">All</button>${T.my_registration ? `<button data-f="mine" class="${filter === "mine" ? "on" : ""}">My matches</button>` : ""}</div>` +
      Object.entries(byDay).map(([d, l]) => `<h3 style="margin:20px 0 10px" class="${d === CA.todayStr() ? "win" : ""}">${CA.fmtDate(d)}${d === CA.todayStr() ? " · Today" : ""}</h3><div class="grid g2">${l.map((m) => CA.matchCard(m, { me: mine(), odds })).join("")}</div>`).join("");
  }

  function table() {
    const names = Object.keys(tables);
    if (!names.length) return '<div class="card empty">The table appears once the tournament starts.</div>';
    const adv = T.format === "groups_knockout" ? T.advance_per_group : 0;
    return names.map((n) => `<h3 style="margin:${names.length > 1 ? "10px" : "0"} 0 10px">${n === "League" ? "" : "Group " + n}</h3>${renderStandingsRows(tables[n], adv)}`).join("<br>") + (adv ? '<p class="mut sm" style="margin-top:10px">Green marker = qualifies for the knockout stage.</p>' : "");
  }

  function overview() {
    const pct = Math.round(T.registered / T.max_players * 100);
    return `<div class="grid g2"><div class="card col"><h3>Details</h3>
      <div class="sm"><b>Entry:</b> ${T.fee_type === "paid" ? T.entry_fee : "Free"}</div><div class="sm"><b>Prize:</b> ${CA.esc(T.prize || "Bragging rights")}</div><div class="sm"><b>Format:</b> ${CA.FORMAT[T.format]}${T.format === "groups_knockout" ? ` (${T.group_count} groups, top ${T.advance_per_group} advance${T.third_place ? ", third-place play-off" : ""})` : ""}</div>
      <div class="sm"><b>Open to:</b> ${CA.esc(CA.audience(T))}</div><div class="sm"><b>Registration:</b> ${CA.fmtDT(T.registration_opens_at)} → ${CA.fmtDT(T.registration_closes_at)}</div>
      ${T.description ? `<p class="mut sm">${CA.esc(T.description)}</p>` : ""}</div>
      <div class="card col"><h3>Squads</h3><div class="row" style="justify-content:space-between"><b style="font-size:2rem">${T.registered}<span class="mut" style="font-size:1rem">/${T.max_players}</span></b>${T.status === "registration" ? `<span class="mut sm">closes in ${CA.countdown(T.registration_closes_at)} or when full</span>` : ""}</div><div class="bar"><i style="width:${pct}%"></i></div>
      <p class="mut sm">Registration stops automatically when the window ends or every slot is taken. Fixtures are generated instantly - two matches per day, home and away legs. Any fixture without a result by midnight is recorded as a draw.</p></div></div>`;
  }

  const people = () => `<div class="scroll card" style="padding:0"><table class="tbl"><tr><th>#</th><th>Squad</th><th>WhatsApp</th><th class="n">Strength</th><th>Group</th></tr>${parts.map((p, i) => `<tr><td>${i + 1}</td><td><b>${CA.esc(p.squad_name)}</b> ${p.status !== "active" ? CA.badge(p.status) : ""}</td><td>@${CA.esc(p.whatsapp_username)}</td><td class="n">${p.collective_strength}</td><td>${p.group_name || "-"}</td></tr>`).join("")}</table></div>`;

  function render() {
    const tabs = [["overview", "Overview"], ["fixtures", "Fixtures"], ["table", "Table"], ["bracket", "Bracket"], ["players", `Squads (${parts.length})`]];
    app.innerHTML = head() + `<div class="tabs">${tabs.map(([k, l]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div><div id="body">${{ overview, fixtures, table, bracket: () => CA.bracket(matches), players: people }[tab]()}</div>`;
    CA.$$(".tabs button").forEach((b) => { b.onclick = () => { tab = b.dataset.t; CA.store.set("ttab", tab); render(); }; });
    CA.$$("[data-f]").forEach((b) => { b.onclick = () => { filter = b.dataset.f; render(); }; });
    CA.$$(".m").forEach((c) => { c.style.cursor = "pointer"; c.onclick = () => detail(c.dataset.id); });
    const reg = CA.$("#reg");
    if (reg) reg.onclick = registerModal;
    const wd = CA.$("#wd");
    if (wd) wd.onclick = () => CA.confirmBox("Withdraw your squad from this tournament?", async () => {
      await CA.api(`/tournaments/${encodeURIComponent(id)}/register`, { method: "DELETE" });
      CA.toast("Withdrawn");
      load();
    }, "Withdraw");
  }

  function registerModal() {
    CA.modal(
      `<h2>Register your squad</h2>
       <div class="ca-squad-warning">
         <strong>⚠️ Never Share Konami Account Data</strong>
         Do not enter your Konami ID, Konami password, data-link/transfer codes, or any private account details. Only enter your squad name, WhatsApp handle, and collective strength (1000–3500).
       </div>
       <form id="rf">
         <div class="fld"><label>WhatsApp username</label><input name="whatsapp_username" required maxlength="60"></div>
         <div class="fld"><label>Squad name</label><input name="squad_name" required maxlength="80"></div>
         <div class="fld"><label>Collective strength (1000 - 3500)</label><input type="number" name="collective_strength" min="1000" max="3500" required></div>
         <label class="chk fld"><input type="checkbox" name="uses_smart_assist"> I use Smart Assist${T.smart_assist_filter === "yes" ? " (required)" : T.smart_assist_filter === "no" ? " (not allowed)" : ""}</label>
         ${T.fee_type === "paid" ? `<p class="sm" style="color:var(--gold)">💰 Entry fee: ${CA.esc(T.entry_fee)}. The organiser will confirm your payment on WhatsApp.</p>` : ""}
         <div class="row" style="margin-top:14px"><button class="btn p" id="regConfirmBtn" type="submit">Confirm registration</button></div>
       </form>`,
      (m, close) => {
        CA.$("#rf", m).onsubmit = async (e) => {
          e.preventDefault();
          const gate = Shell.guardAction("squad_reg", 5, 60000);
          if (!gate.allowed) return CA.toast(`Too many attempts. Wait ${gate.retrySec}s.`, true);

          const b = Object.fromEntries(new FormData(e.target));
          b.whatsapp_username = String(b.whatsapp_username || "").trim().replace(/^@+/, "");
          b.squad_name = String(b.squad_name || "").trim();
          b.collective_strength = Number(b.collective_strength);
          b.uses_smart_assist = Boolean(e.target.uses_smart_assist.checked);

          if (!b.whatsapp_username || !b.squad_name || b.collective_strength < 1000 || b.collective_strength > 3500) {
            return CA.toast("Check your squad name, WhatsApp username, and strength (1000–3500).", true);
          }

          const btn = CA.$("#regConfirmBtn", m);
          btn.disabled = true;
          try {
            await CA.api(`/tournaments/${encodeURIComponent(id)}/register`, { method: "POST", body: b });
            close();
            CA.toast("You're in! Good luck 🎉");
            load();
          } catch (err) {
            CA.toast(err.message, true);
            btn.disabled = false;
          }
        };
      }
    );
  }

  async function detail(mid) {
    const m = await CA.api(`/matches/${encodeURIComponent(mid)}`), p = m.prediction;
    CA.modal(`<h2>${CA.esc(m.home?.squad_name || "TBD")} vs ${CA.esc(m.away?.squad_name || "TBD")}</h2>${CA.matchCard(m)}
      ${p ? `<h3 style="margin:18px 0 8px">🤖 AI win odds <span class="tag t-upcoming">${p.confidence} confidence</span></h3><div class="odds" style="height:30px"><i class="h" style="width:${p.home_win}%">${p.home_win}%</i><i class="d" style="width:${p.draw}%">${p.draw}%</i><i class="a" style="width:${p.away_win}%">${p.away_win}%</i></div>
        <p class="mut sm" style="margin-top:8px">Expected goals ${p.exp_home_goals} - ${p.exp_away_goals}. ${p.factors.map(CA.esc).join(". ")}.</p>` : ""}
      ${m.ai_verdict_summary ? `<h3 style="margin:18px 0 8px">🤖 AI match analysis</h3><p class="sm">${CA.esc(m.ai_verdict_summary)}</p>` : ""}
      ${m.stats?.home ? `<h3 style="margin:18px 0 8px">Match stats</h3>${CA.statsPanel(m)}` : ""}`);
  }

  await load().catch((e) => { app.innerHTML = `<div class="card empty">${CA.esc(e.message)}</div>`; });
  CA.live(["matches_changed", "result", "registrations_changed", "tournaments_changed"], () => load().catch(() => {}));
})();