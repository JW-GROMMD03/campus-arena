(async () => {
  const me = await Shell.init({ auth: true, active: "picks" });
  if (!me) return;
  const app = CA.$("#app");
  let selectedDate = CA.todayStr();
  let selectedTournament = "";
  let panelData = null;
  let dailySlip = null;

  const pickLabel = (p) => ({ home: "Home Win", draw: "Draw", away: "Away Win", gg: "GG (BTTS)" }[p] || p || "-");

  function renderDailySlip(slip) {
    const s = slip?.summary || { total: 0, right: 0, wrong: 0, pending: 0 };
    const items = slip?.items || [];
    return `
      <div class="card" id="dailySlipCard" style="margin-top:20px">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div>
            <h3 style="margin:0">My Picks for ${CA.esc(CA.fmtDate(selectedDate))}</h3>
            <div class="mut sm">Single daily container · shows each pick and whether it was right or wrong once results are out</div>
          </div>
          <div class="row sm">
            <span class="tag">Total: ${s.total}</span>
            <span class="tag t-free">Right: ${s.right}</span>
            <span class="tag t-paid">Wrong: ${s.wrong}</span>
            <span class="tag">Pending: ${s.pending}</span>
          </div>
        </div>
        ${
          items.length
            ? `<div class="tbl-wrap"><table>
                <thead>
                  <tr>
                    <th>Match</th>
                    <th>Your Pick</th>
                    <th>Score</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  ${items.map((it) => {
                    const m = it.match || {};
                    const hName = m.home?.squad_name || "Home";
                    const aName = m.away?.squad_name || "Away";
                    const score = (m.home_score !== null && m.home_score !== undefined && m.away_score !== null && m.away_score !== undefined)
                      ? `${m.home_score} - ${m.away_score}`
                      : "Pending";
                    const badgeHtml = it.verdict === "right"
                      ? `<span class="tag t-free">Right ✓</span>`
                      : it.verdict === "wrong"
                      ? `<span class="tag t-paid">Wrong ✕</span>`
                      : `<span class="tag">Pending</span>`;
                    return `<tr>
                      <td><b>${CA.esc(hName)}</b> vs <b>${CA.esc(aName)}</b><div class="mut sm">${CA.esc(it.tournament_name || "")}</div></td>
                      <td><b>${CA.esc(pickLabel(it.pick))}</b></td>
                      <td>${CA.esc(score)}</td>
                      <td>${badgeHtml}</td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table></div>`
            : `<div class="empty mut">No picks recorded for ${CA.esc(CA.fmtDate(selectedDate))} yet.</div>`
        }
      </div>`;
  }

  function render() {
    const matches = panelData?.matches || [];
    const tournaments = [];
    const seenT = new Set();
    matches.forEach((m) => {
      if (m.tournament && !seenT.has(m.tournament.id)) {
        seenT.add(m.tournament.id);
        tournaments.push(m.tournament);
      }
    });

    const odds = {};
    matches.forEach((m) => {
      if (m.prediction) odds[m.id] = m.prediction;
    });

    app.innerHTML = `
      <div class="head" style="flex-wrap:wrap;gap:12px">
        <div>
          <h1>Daily Picks &amp; Predictions</h1>
          <div class="mut sm">All player fixtures for the selected day · odds, form, free Home/Draw/Away/GG picks &amp; daily results slip</div>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <input type="date" id="pickDateInput" class="inp" value="${CA.esc(selectedDate)}">
          <select id="pickTourneySel" class="inp">
            <option value="">All tournaments</option>
            ${tournaments.map((t) => `<option value="${CA.esc(t.id)}" ${selectedTournament === t.id ? "selected" : ""}>${CA.esc(t.name)}</option>`).join("")}
          </select>
        </div>
      </div>

      ${renderDailySlip(dailySlip)}

      <h3 style="margin:20px 0 10px">All Fixtures (${matches.length}) · ${CA.esc(CA.fmtDate(selectedDate))}</h3>
      ${
        matches.length
          ? `<div class="grid g2" id="allDayMatches">${matches.map((m) => CA.matchCard(m, { odds })).join("")}</div>`
          : `<div class="card empty">No fixtures scheduled for ${CA.esc(CA.fmtDate(selectedDate))}.</div>`
      }
    `;

    CA.$("#pickDateInput")?.addEventListener("change", async (e) => {
      selectedDate = e.target.value || CA.todayStr();
      await loadAll();
    });
    CA.$("#pickTourneySel")?.addEventListener("change", async (e) => {
      selectedTournament = e.target.value;
      await loadAll();
    });

    CA.bindPredictions(app, async () => {
      dailySlip = await CA.api(`/me/predictions/daily?date=${encodeURIComponent(selectedDate)}`).catch(() => dailySlip);
      const slipHost = CA.$("#dailySlipCard");
      if (slipHost) {
        const tmp = document.createElement("div");
        tmp.innerHTML = renderDailySlip(dailySlip);
        slipHost.replaceWith(tmp.firstElementChild);
      }
    });
  }

  async function loadAll() {
    const qsTourney = selectedTournament ? `&tournament_id=${encodeURIComponent(selectedTournament)}` : "";
    const [pData, dSlip] = await Promise.all([
      CA.api(`/predictions/panel?date=${encodeURIComponent(selectedDate)}${qsTourney}`),
      CA.api(`/me/predictions/daily?date=${encodeURIComponent(selectedDate)}`).catch(() => ({ date: selectedDate, summary: { total: 0, right: 0, wrong: 0, pending: 0 }, items: [] })),
    ]);
    panelData = pData;
    dailySlip = dSlip;
    render();
  }

  CA.loading(app);
  await loadAll().catch((e) => CA.toast(e.message, true));
  CA.live(["matches_changed", "result"], () => loadAll().catch(() => {}));
})();