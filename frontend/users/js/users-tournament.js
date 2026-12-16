(async () => {
  const me = await (typeof Shell !== "undefined" && typeof Shell.init === "function"
    ? Shell.init({ auth: true, active: "tournaments" }).catch(() => CA.store.get("profile") || null)
    : Promise.resolve(CA.store.get("profile") || null));
  if (!me) return;

  const id = CA.qs("id"), app = CA.$("#app");
  if (!id) {
    location.href = "/users/tournaments/";
    return;
  }

  const VALID_TABS = ["overview", "fixtures", "table", "bracket", "players"];
  const savedTab = CA.store.get("ttab");
  let tab = VALID_TABS.includes(savedTab) ? savedTab : "overview";
  let filter = "all", T, matches = [], tables = {}, parts = [], odds = {};

  function canRegisterNow() {
    if (!T || T.my_registration || T.eligibility_error) return false;
    if (typeof T.registration_open === "boolean") return T.registration_open;
    const regCount = Number(T.registered ?? parts.length ?? 0);
    const maxPlayers = Number(T.max_players ?? 0);
    return T.status === "registration" && (!maxPlayers || regCount < maxPlayers);
  }

  async function load() {
    const [tRes, mRes, sRes, pRes] = await Promise.all([
      CA.api(`/tournaments/${encodeURIComponent(id)}`),
      CA.api(`/tournaments/${encodeURIComponent(id)}/matches`).catch(() => []),
      CA.api(`/tournaments/${encodeURIComponent(id)}/standings`).catch(() => ({})),
      CA.api(`/tournaments/${encodeURIComponent(id)}/participants`).catch(() => [])
    ]);
    T = tRes?.tournament || tRes;
    matches = Array.isArray(mRes) ? mRes : (mRes?.matches || []);
    tables = sRes && typeof sRes === "object" && !Array.isArray(sRes) ? (sRes.standings || sRes) : {};
    parts = Array.isArray(pRes) ? pRes : (pRes?.participants || []);
    if (typeof T.registered !== "number") T.registered = parts.length;
    if (!T.my_registration && me) {
      const uid = me.id || me.user_id;
      T.my_registration = parts.find((p) => (uid && p.user_id === uid) || (me.email && p.email === me.email)) || null;
    }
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
    const r = T.my_registration, openReg = canRegisterNow();
    const firstTableRows = Object.values(tables || {})[0] || [];
    const champRow = firstTableRows.find((row) => row.is_champion) || (T.status === "completed" ? firstTableRows[0] : null);
    let cta = "";
    if (r) {
      cta = `<span class="tag t-free">✓ You're in as ${CA.esc(r.squad_name)}</span>${["upcoming", "registration"].includes(T.status) ? '<button class="btn s d" id="wd" type="button">Withdraw</button>' : ""}`;
    } else if (T.eligibility_error) {
      cta = `<span class="tag t-removed" title="${CA.esc(T.eligibility_error)}">Not eligible</span>`;
    } else if (openReg) {
      cta = `<button class="btn p" id="reg" type="button">Register your squad</button>`;
    }

    return `<div class="head"><div class="grow"><div class="row">${CA.feeTag(T)}${CA.badge(T.status)}${champRow ? `<span class="tag t-free">🏆 Winner: ${CA.esc(champRow.squad_name)}</span>` : ""}</div><h1 style="margin-top:8px">${CA.esc(T.name)}</h1><div class="mut">${CA.esc(CA.FORMAT[T.format] || T.format)} · ${CA.esc(CA.audience(T))}</div></div><div class="row">${cta}</div></div>
      ${T.eligibility_error && !r ? `<div class="card sm" style="margin-bottom:14px;border-color:var(--gold)">⚠️ ${CA.esc(T.eligibility_error)}</div>` : ""}`;
  }

  function fixtures() {
    const mine = () => (T.my_registration ? [T.my_registration.id] : []);
    let ms = matches;
    if (filter === "mine") ms = ms.filter((m) => mine().some((i) => i === m.home_reg_id || i === m.away_reg_id));
    if (!ms.length) return '<div class="card empty">Fixtures are generated automatically when registration closes.</div>';
    const byDay = {};
    ms.forEach((m) => (byDay[m.scheduled_date] ||= []).push(m));
    return `<div class="pill" style="margin-bottom:14px"><button data-f="all" type="button" class="${filter === "all" ? "on" : ""}">All</button>${T.my_registration ? `<button data-f="mine" type="button" class="${filter === "mine" ? "on" : ""}">My matches</button>` : ""}</div>` +
      Object.entries(byDay).map(([d, l]) => `<h3 style="margin:20px 0 10px" class="${d === CA.todayStr() ? "win" : ""}">${CA.fmtDate(d)}${d === CA.todayStr() ? " · Today" : ""}</h3><div class="grid g2">${l.map((m) => CA.matchCard(m, { me: mine(), odds })).join("")}</div>`).join("");
  }

  function table() {
    const names = Object.keys(tables);
    if (!names.length) return '<div class="card empty">The table appears once the tournament starts.</div>';
    const adv = T.format === "groups_knockout" ? T.advance_per_group : 0;
    return names.map((n) => `<h3 style="margin:${names.length > 1 ? "10px" : "0"} 0 10px">${n === "League" ? "" : "Group " + CA.esc(n)}</h3>${renderStandingsRows(tables[n], adv)}`).join("<br>") + (adv ? '<p class="mut sm" style="margin-top:10px">Green marker = qualifies for the knockout stage.</p>' : "");
  }

  function overview() {
    const regCount = Number(T.registered ?? parts.length ?? 0);
    const maxPlayers = Math.max(1, Number(T.max_players || 16));
    const pct = Math.min(100, Math.round((regCount / maxPlayers) * 100));
    const regAction = canRegisterNow()
      ? `<div style="margin-top:10px"><button class="btn p" id="regCardBtn" type="button">Register your squad</button></div>`
      : T.my_registration
        ? `<div class="sm win" style="margin-top:10px">✓ Registered: ${CA.esc(T.my_registration.squad_name)} (@${CA.esc(T.my_registration.whatsapp_username)})</div>`
        : "";
    return `<div class="grid g2"><div class="card col"><h3>Details</h3>
      <div class="sm"><b>Entry:</b> ${T.fee_type === "paid" ? CA.esc(T.entry_fee) : "Free"}</div><div class="sm"><b>Prize:</b> ${CA.esc(T.prize || "Bragging rights")}</div><div class="sm"><b>Format:</b> ${CA.esc(CA.FORMAT[T.format] || T.format)}${T.format === "groups_knockout" ? ` (${CA.esc(T.group_count)} groups, top ${CA.esc(T.advance_per_group)} advance${T.third_place ? ", third-place play-off" : ""})` : ""}</div>
      <div class="sm"><b>Open to:</b> ${CA.esc(CA.audience(T))}</div><div class="sm"><b>Registration:</b> ${CA.fmtDT(T.registration_opens_at)} → ${CA.fmtDT(T.registration_closes_at)}</div>
      ${T.description ? `<p class="mut sm">${CA.esc(T.description)}</p>` : ""}</div>
      <div class="card col"><h3>Squads</h3><div class="row" style="justify-content:space-between"><b style="font-size:2rem">${CA.esc(regCount)}<span class="mut" style="font-size:1rem">/${CA.esc(maxPlayers)}</span></b>${T.status === "registration" ? `<span class="mut sm">closes in ${CA.countdown(T.registration_closes_at)} or when full</span>` : ""}</div><div class="bar"><i style="width:${pct}%"></i></div>
      <p class="mut sm">Registration stops automatically when the window ends or every slot is taken. Fixtures are generated instantly - two matches per day, home and away legs. Any fixture without a result by midnight is recorded as a draw.</p>${regAction}</div></div>`;
  }

  const people = () => parts.length
    ? `<div class="scroll card" style="padding:0"><table class="tbl"><tr><th>#</th><th>Squad</th><th>WhatsApp</th><th class="n">Strength</th><th>Group</th></tr>${parts.map((p, i) => `<tr><td>${i + 1}</td><td><b>${CA.esc(p.squad_name)}</b> ${p.status !== "active" ? CA.badge(p.status) : ""}</td><td>@${CA.esc(p.whatsapp_username)}</td><td class="n">${CA.esc(p.collective_strength)}</td><td>${CA.esc(p.group_name || "-")}</td></tr>`).join("")}</table></div>`
    : '<div class="card empty">No squads registered yet. Click "Register your squad" to join first.</div>';

  const tabRenderers = {
    overview,
    fixtures,
    table,
    bracket: () => CA.bracket(matches),
    players: people
  };

  function render() {
    if (!VALID_TABS.includes(tab)) tab = "overview";
    const tabs = [["overview", "Overview"], ["fixtures", "Fixtures"], ["table", "Table"], ["bracket", "Bracket"], ["players", `Squads (${parts.length})`]];
    app.innerHTML = head() + `<div class="tabs">${tabs.map(([k, l]) => `<button data-t="${k}" type="button" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div><div id="body">${tabRenderers[tab]()}</div>`;
    CA.$$(".tabs button").forEach((b) => { b.onclick = () => { tab = b.dataset.t; CA.store.set("ttab", tab); render(); }; });
    CA.$$("[data-f]").forEach((b) => { b.onclick = () => { filter = b.dataset.f; render(); }; });
    CA.$$(".m").forEach((c) => { c.style.cursor = "pointer"; c.onclick = () => detail(c.dataset.id); });
    const reg = CA.$("#reg");
    if (reg) reg.onclick = registerModal;
    const regCardBtn = CA.$("#regCardBtn");
    if (regCardBtn) regCardBtn.onclick = registerModal;
    const wd = CA.$("#wd");
    if (wd) wd.onclick = () => CA.confirmBox("Withdraw your squad from this tournament?", async () => {
      if (typeof Shell !== "undefined" && typeof Shell.guardAction === "function") {
        const gate = Shell.guardAction("withdraw_squad", 5, 60000);
        if (gate && gate.allowed === false) return CA.toast(`Wait ${gate.retrySec || 30}s.`, true);
      }
      await CA.api(`/tournaments/${encodeURIComponent(id)}/register`, { method: "DELETE" });
      CA.toast("Withdrawn");
      await load();
    }, "Withdraw");
  }

  function registerModal() {
    const prof = CA.store.get("profile") || me || {};
    const defaultWa = String(prof.whatsapp_username || "").trim().replace(/^@+/, "");
    const defaultStr = prof.collective_strength ? Number(prof.collective_strength) : "";
    CA.modal(`<h2>Register your squad</h2>
      <div class="ca-squad-warning">
        <strong>⚠️ Account Safety:</strong> Never share your Konami ID, password, or data-link/transfer code—only your WhatsApp username, squad name, and collective strength (1000–3500).
      </div>
      <form id="rf" novalidate>
        <div class="fld"><label>WhatsApp username</label><input name="whatsapp_username" value="${CA.esc(defaultWa)}" required minlength="2" maxlength="60" placeholder="e.g. michael_efootball"></div>
        <div class="fld"><label>Squad name</label><input name="squad_name" required minlength="2" maxlength="80" placeholder="e.g. Kutus Strikers"></div>
        <div class="fld"><label>Collective strength (1000 - 3500)</label><input type="number" name="collective_strength" value="${CA.esc(defaultStr)}" min="1000" max="3500" required placeholder="e.g. 3150"></div>
        <label class="chk fld"><input type="checkbox" name="uses_smart_assist"> I use Smart Assist${T.smart_assist_filter === "yes" ? " (required)" : T.smart_assist_filter === "no" ? " (not allowed)" : ""}</label>
        ${T.fee_type === "paid" ? `<p class="sm" style="color:var(--gold)">💰 Entry fee: ${CA.esc(T.entry_fee)}. The organiser will confirm your payment on WhatsApp.</p>` : ""}
        <div class="row" style="margin-top:14px"><button class="btn p" id="regSubmitBtn" type="submit">Confirm registration</button></div>
      </form>`, (m, close) => {
      CA.$("#rf", m).onsubmit = async (e) => {
        e.preventDefault();
        if (typeof Shell !== "undefined" && typeof Shell.guardAction === "function") {
          const gate = Shell.guardAction("join_tournament", 6, 60000);
          if (gate && gate.allowed === false) return CA.toast(`Too many attempts. Wait ${gate.retrySec || 30}s.`, true);
        }

        const b = Object.fromEntries(new FormData(e.target));
        b.whatsapp_username = String(b.whatsapp_username || "").trim().replace(/^@+/, "");
        b.squad_name = String(b.squad_name || "").trim();
        b.collective_strength = Number(b.collective_strength);
        b.uses_smart_assist = Boolean(e.target.uses_smart_assist.checked);

        if (b.squad_name.length < 2 || b.whatsapp_username.length < 2 || !Number.isFinite(b.collective_strength) || b.collective_strength < 1000 || b.collective_strength > 3500) {
          return CA.toast("Enter valid squad details and collective strength between 1000 and 3500.", true);
        }

        const submitBtn = CA.$("#regSubmitBtn", m);
        if (submitBtn) submitBtn.disabled = true;
        try {
          await CA.api(`/tournaments/${encodeURIComponent(id)}/register`, { method: "POST", body: b });
          close();
          tab = "players";
          CA.store.set("ttab", "players");
          CA.toast("You're in! Good luck 🎉");
          await load();
        } catch (err) {
          CA.toast(err.message, true);
          if (submitBtn) submitBtn.disabled = false;
        }
      };
    });
  }

  async function detail(mid) {
    try {
      const m = await CA.api(`/matches/${encodeURIComponent(mid)}`), p = m.prediction;
      CA.modal(`<h2>${CA.esc(m.home?.squad_name || "TBD")} vs ${CA.esc(m.away?.squad_name || "TBD")}</h2>${CA.matchCard(m)}
        ${p ? `<h3 style="margin:18px 0 8px">🤖 AI win odds <span class="tag t-upcoming">${CA.esc(p.confidence)} confidence</span></h3><div class="odds" style="height:30px"><i class="h" style="width:${Number(p.home_win) || 0}%">${CA.esc(p.home_win)}%</i><i class="d" style="width:${Number(p.draw) || 0}%">${CA.esc(p.draw)}%</i><i class="a" style="width:${Number(p.away_win) || 0}%">${CA.esc(p.away_win)}%</i></div>
          <p class="mut sm" style="margin-top:8px">Expected goals ${p.exp_home_goals} - ${p.exp_away_goals}. ${(p.factors || []).map(CA.esc).join(". ")}.</p>` : ""}
        ${m.ai_verdict_summary ? `<h3 style="margin:18px 0 8px">🤖 AI match analysis</h3><p class="sm">${CA.esc(m.ai_verdict_summary)}</p>` : ""}
        ${m.stats?.home ? `<h3 style="margin:18px 0 8px">Match stats</h3>${CA.statsPanel(m)}` : ""}`);
    } catch (err) {
      CA.toast(err.message, true);
    }
  }

  await load().catch((e) => { app.innerHTML = `<div class="card empty">${CA.esc(e.message)}</div>`; });
  CA.live(["matches_changed", "result", "registrations_changed", "tournaments_changed"], () => load().catch(() => {}));
})();