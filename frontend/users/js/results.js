(async () => {
  await Shell.init({ auth: true, active: "results" });
  const app = CA.$("#app");
  let page = 1, q = "", tid = "";

  const ts = await CA.api("/tournaments").catch(() => []);
  app.innerHTML = `
    <div class="head">
      <div>
        <h1>Results archive</h1>
        <p class="mut sm" id="countMeta">Loading results...</p>
      </div>
    </div>
    <div class="filter-bar">
      <input id="q" maxlength="100" placeholder="Search any squad or WhatsApp username...">
      <select id="t" aria-label="Filter by tournament">
        <option value="">All tournaments</option>
        ${ts.map((t) => `<option value="${CA.esc(t.id)}">${CA.esc(t.name)}</option>`).join("")}
      </select>
    </div>
    <div id="out"></div>
  `;

  async function load() {
    const gate = Shell.guardAction("results_query", 25, 60000);
    if (!gate.allowed) {
      return CA.toast(`Slow down search requests (${gate.retrySec}s).`, true);
    }
    const cleanQ = String(q || "").trim().slice(0, 80);
    const r = await CA.api(`/results?q=${encodeURIComponent(cleanQ)}&tournament_id=${encodeURIComponent(tid)}&page=${page}&size=20`);
    const pages = Math.max(1, Math.ceil((r.total || 0) / 20));
    const countEl = CA.$("#countMeta");
    if (countEl) {
      countEl.textContent = `${r.total || 0} result${r.total === 1 ? "" : "s"}`;
    }

    CA.$("#out").innerHTML = r.items.length
      ? `<div class="grid g2">${r.items.map((m) => CA.matchCard(m)).join("")}</div>
         <div class="row" style="justify-content:center;margin-top:22px;gap:12px">
           <button class="btn s" id="pv" type="button" ${page <= 1 ? "disabled" : ""}>← Prev</button>
           <span class="mut sm">Page ${page} of ${pages}</span>
           <button class="btn s" id="nx" type="button" ${page >= pages ? "disabled" : ""}>Next →</button>
         </div>`
      : '<div class="card empty">No results found.</div>';

    CA.$$(".m").forEach((c) => {
      c.style.cursor = "pointer";
      c.onclick = async () => {
        try {
          const m = await CA.api(`/matches/${encodeURIComponent(c.dataset.id)}`);
          CA.modal(`<h2>Match details</h2>${CA.matchCard(m)}${m.stats?.home ? `<h3 style="margin:18px 0 8px">Match stats</h3>${CA.statsPanel(m)}` : '<p class="mut sm" style="margin-top:14px">No detailed stats recorded.</p>'}`);
        } catch (err) {
          CA.toast(err.message, true);
        }
      };
    });

    const pv = CA.$("#pv"), nx = CA.$("#nx");
    if (pv) pv.onclick = () => { if (page > 1) { page--; load(); } };
    if (nx) nx.onclick = () => { if (page < pages) { page++; load(); } };
  }

  CA.$("#q").oninput = CA.debounce((e) => { q = e.target.value; page = 1; load(); }, 250);
  CA.$("#t").onchange = (e) => { tid = e.target.value; page = 1; load(); };
  await load().catch((e) => CA.toast(e.message, true));
  CA.live(["result"], () => load().catch(() => {}));
})();