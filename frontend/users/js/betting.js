(async () => {
  const me = await Shell.init({ auth: true, active: "betting" });
  if (!me) return;
  const app = CA.$("#app");

  let tournaments = [];
  let selectedTid = "";
  let matchDays = [];
  let selectedDay = null;
  let dayMatches = [];
  let slip = {};
  let subTab = "place";
  let historyOutcome = "all";
  let historyDate = "";

  async function loadTournaments() {
    const all = await CA.api("/tournaments");
    tournaments = Array.isArray(all) ? all : [];
    if (!selectedTid && tournaments.length) {
      selectedTid = tournaments[0].id;
    }
  }

  async function loadMatchday() {
    if (!selectedTid) return;
    const q = selectedDay
      ? `?tournament_id=${encodeURIComponent(selectedTid)}&match_day=${encodeURIComponent(selectedDay)}`
      : `?tournament_id=${encodeURIComponent(selectedTid)}`;
    const res = await CA.api(`/betting/matchday${q}`);
    matchDays = res.match_days || [];
    selectedDay = res.selected_match_day ?? null;
    dayMatches = res.matches || [];
  }

  function togglePick(fid, pick) {
    if (slip[fid] === pick) {
      delete slip[fid];
    } else {
      slip[fid] = pick;
    }
    render();
  }

  async function submitSlip() {
    const entries = Object.entries(slip);
    if (!entries.length) {
      return CA.toast("Select at least one match pick first.", true);
    }
    const legs = entries.map(([fixture_id, pick]) => ({ fixture_id, pick }));
    const res = await CA.action(
      () => CA.api("/betting/slips", {
        method: "POST",
        body: { tournament_id: selectedTid, match_day: Number(selectedDay || 1), legs },
      }),
      null
    );
    if (res?.bet?.bet_code) {
      CA.toast(`Bet submitted · ID: ${res.bet.bet_code} (${legs.length} match${legs.length === 1 ? "" : "es"})`);
    }
    slip = {};
    subTab = "current";
    await render();
  }

  function renderPlaceBet() {
    const count = Object.keys(slip).length;
    return `
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <select id="tSel" class="inp" style="width:auto">
            ${tournaments.map((t) => `<option value="${CA.esc(t.id)}" ${t.id === selectedTid ? "selected" : ""}>${CA.esc(t.name)}</option>`).join("")}
          </select>
          <select id="dSel" class="inp" style="width:auto">
            ${matchDays.map((d) => `<option value="${d}" ${Number(d) === Number(selectedDay) ? "selected" : ""}>Matchday ${d}</option>`).join("")}
          </select>
        </div>
        <div class="row" style="gap:8px">
          ${count ? `<button type="button" class="btn s" id="clearSlipBtn">Clear (${count})</button>` : ""}
          <button type="button" class="btn p" id="submitSlipBtn" ${count ? "" : "disabled"}>Submit Combined Bet (${count} match${count === 1 ? "" : "es"})</button>
        </div>
      </div>

      ${dayMatches.length ? `
        <div class="grid g2">
          ${dayMatches.map((m) => {
            const curPick = slip[m.id] || "";
            const canPick = ["scheduled", "postponed"].includes(m.status);
            const opts = [
              ["home", `Home (${CA.esc(m.home?.squad_name || "Home")})`],
              ["draw", "Draw"],
              ["away", `Away (${CA.esc(m.away?.squad_name || "Away")})`],
              ["gg", "GG (BTTS)"],
            ];
            return `
              <div class="card">
                <div class="row sm mut" style="justify-content:space-between;margin-bottom:8px">
                  <span>Matchday ${m.match_day ?? "-"} · ${CA.fmtDate(m.scheduled_date)}</span>
                  ${CA.badge(m.status)}
                </div>
                <div style="font-weight:700;margin-bottom:10px">
                  ${CA.esc(m.home?.squad_name || "TBD")} <span class="mut">vs</span> ${CA.esc(m.away?.squad_name || "TBD")}
                </div>
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  ${opts.map(([k, lbl]) => `
                    <button type="button"
                      class="btn s ${curPick === k ? "p" : ""}"
                      style="flex:1;min-width:110px"
                      data-slip-mid="${CA.esc(m.id)}"
                      data-slip-pick="${k}"
                      ${canPick ? "" : "disabled"}>
                      ${curPick === k ? "✓ " : ""}${lbl}
                    </button>
                  `).join("")}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      ` : `<div class="card empty">No matches on this matchday.</div>`}
    `;
  }

  function renderSlipCard(b) {
    const stTag = b.status === "won"
      ? `<span class="tag t-free">Won (All Correct)</span>`
      : b.status === "lost"
        ? `<span class="tag t-paid">Lost</span>`
        : `<span class="tag">Active / Pending</span>`;
    return `
      <div class="card" style="margin-bottom:12px">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">
          <div>
            <b>Bet ID: ${CA.esc(b.bet_code)}</b>
            <span class="mut sm"> · Matchday ${b.match_day} · ${CA.esc(b.bet_date || "")} · ${(b.legs || []).length} leg(s)</span>
          </div>
          ${stTag}
        </div>
        <div class="col" style="gap:6px">
          ${(b.legs || []).map((leg) => {
            const m = leg.match || {};
            const legBadge = leg.status === "won" ? "✓ Won" : leg.status === "lost" ? "✕ Lost" : "⏳ Pending";
            return `
              <div class="row sm" style="justify-content:space-between;padding:6px 10px;border:1px solid var(--line);border-radius:8px">
                <span><b>${CA.esc(m.home?.squad_name || "Home")}</b> vs <b>${CA.esc(m.away?.squad_name || "Away")}</b></span>
                <span>Pick: <b>${CA.esc(String(leg.pick || "").toUpperCase())}</b> · <b>${legBadge}</b></span>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  }

  async function renderCurrentBets() {
    const slips = await CA.api("/betting/slips?bucket=current");
    return slips.length
      ? slips.map(renderSlipCard).join("")
      : `<div class="card empty">No active bets right now. Any bet where a leg loses is moved automatically to Betting History.</div>`;
  }

  async function renderHistoryBets() {
    const qs = new URLSearchParams({ bucket: "history", outcome: historyOutcome });
    if (historyDate) qs.set("date", historyDate);
    const slips = await CA.api(`/betting/slips?${qs.toString()}`);
    return `
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:14px">
        <div class="row" style="gap:6px;flex-wrap:wrap">
          ${[["all", "All"], ["won", "Predicted Correctly (All Won)"], ["lost", "Failed (Lost)"]].map(([k, lbl]) => `
            <button type="button" class="btn s ${historyOutcome === k ? "p" : ""}" data-hist-outcome="${k}">${lbl}</button>
          `).join("")}
        </div>
        <div class="row" style="gap:8px">
          <input type="date" id="histDateInp" class="inp" style="width:auto" value="${CA.esc(historyDate)}">
          ${historyDate ? `<button type="button" class="btn s" id="clearHistDate">Reset date</button>` : ""}
        </div>
      </div>
      ${slips.length ? slips.map(renderSlipCard).join("") : `<div class="card empty">No betting history matches this filter.</div>`}
    `;
  }

  async function renderPopularity() {
    if (!selectedTid) return `<div class="card empty">Select a tournament first.</div>`;
    const res = await CA.api(`/tournaments/${encodeURIComponent(selectedTid)}/popularity-ranking`);
    const rows = res.rankings || [];
    return `
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:14px">
        <select id="popTSel" class="inp" style="width:auto">
          ${tournaments.map((t) => `<option value="${CA.esc(t.id)}" ${t.id === selectedTid ? "selected" : ""}>${CA.esc(t.name)}</option>`).join("")}
        </select>
        <span class="mut sm">Total fan backing points: <b>${Number(res.total_popularity || 0)}</b></span>
      </div>
      <div class="card" style="padding:0">
        <table class="tbl">
          <thead>
            <tr><th>Rank</th><th>Squad</th><th class="n">Backing Pts</th><th class="n">Popularity %</th></tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td><b>#${r.rank}</b></td>
                <td><b>${CA.esc(r.squad_name)}</b> <span class="mut sm">@${CA.esc(r.whatsapp_username)}</span></td>
                <td class="n">${Number(r.popularity_score || 0)}</td>
                <td class="n"><b>${Number(r.popularity_pct || 0).toFixed(1)}%</b></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  async function render() {
    let bodyHtml = "";
    if (subTab === "place") bodyHtml = renderPlaceBet();
    else if (subTab === "current") bodyHtml = await renderCurrentBets();
    else if (subTab === "history") bodyHtml = await renderHistoryBets();
    else if (subTab === "popularity") bodyHtml = await renderPopularity();

    app.innerHTML = `
      <div class="head">
        <div>
          <h1>Betting Panel</h1>
          <div class="mut sm">Combine matchday picks into a single Bet ID slip · Any lost leg ends the slip immediately</div>
        </div>
      </div>
      <div class="tabs" style="margin-bottom:16px">
        ${[
          ["place", "Place Bet (Matchday)"],
          ["current", "Current Bets"],
          ["history", "Betting History"],
          ["popularity", "Popularity & Rankings"],
        ].map(([k, lbl]) => `<button type="button" data-sub="${k}" class="${subTab === k ? "on" : ""}">${lbl}</button>`).join("")}
      </div>
      <div id="betBody">${bodyHtml}</div>
    `;

    CA.$$("[data-sub]").forEach((btn) => {
      btn.onclick = async () => {
        subTab = btn.dataset.sub;
        await render();
      };
    });

    CA.$("#tSel")?.addEventListener("change", async (e) => {
      selectedTid = e.target.value;
      selectedDay = null;
      slip = {};
      await loadMatchday();
      await render();
    });

    CA.$("#dSel")?.addEventListener("change", async (e) => {
      selectedDay = Number(e.target.value);
      slip = {};
      await loadMatchday();
      await render();
    });

    CA.$("#clearSlipBtn")?.addEventListener("click", () => {
      slip = {};
      render();
    });

    CA.$("#submitSlipBtn")?.addEventListener("click", submitSlip);

    CA.$$("[data-slip-mid]").forEach((btn) => {
      btn.onclick = () => togglePick(btn.dataset.slipMid, btn.dataset.slipPick);
    });

    CA.$$("[data-hist-outcome]").forEach((btn) => {
      btn.onclick = async () => {
        historyOutcome = btn.dataset.histOutcome;
        await render();
      };
    });

    CA.$("#histDateInp")?.addEventListener("change", async (e) => {
      historyDate = e.target.value || "";
      await render();
    });

    CA.$("#clearHistDate")?.addEventListener("click", async () => {
      historyDate = "";
      await render();
    });

    CA.$("#popTSel")?.addEventListener("change", async (e) => {
      selectedTid = e.target.value;
      await render();
    });
  }

  CA.loading(app);
  await loadTournaments();
  await loadMatchday();
  await render().catch((e) => CA.toast(e.message, true));
})();