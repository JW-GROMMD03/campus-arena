(async () => {
  const me = await Shell.init({ auth: true, active: "fixtures" });
  if (!me) return;
  const app = CA.$("#app");
  let fx = [], tab = "upcoming";
  const oddsCache = {};

  async function odds(list) {
    const tids = [...new Set(list.filter((m) => m.status === "scheduled" && m.home && m.away).map((m) => m.tournament_id))];
    await Promise.all(tids.map(async (t) => {
      oddsCache[t] = await CA.api(`/tournaments/${encodeURIComponent(t)}/predictions`).catch(() => ({}));
    }));
    return Object.assign({}, ...Object.values(oddsCache));
  }

  async function render() {
    const today = CA.todayStr();
    const lists = {
      upcoming: fx.filter((m) => m.status === "scheduled" && m.scheduled_date >= today),
      past: fx.filter((m) => m.status !== "scheduled").reverse(),
    };
    const mine = [...new Set(fx.map((m) => m[m.mine + "_squad_id"]))].filter(Boolean);
    const o = await odds(lists.upcoming);
    const l = lists[tab] || [];
    const byDay = {};
    l.forEach((m) => (byDay[m.scheduled_date] ||= []).push(m));

    app.innerHTML = `<div class="head"><h1>My fixtures</h1><span class="mut right sm">Two matches a day · home leg then away leg</span></div>
      <div class="tabs">${[["upcoming", "Upcoming"], ["past", "Played"]].map(([k, v]) => `<button data-t="${k}" type="button" class="${tab === k ? "on" : ""}">${v} (${CA.esc(lists[k].length)})</button>`).join("")}</div>
      ${l.length
        ? Object.entries(byDay).map(([d, ms]) => `<h3 style="margin:18px 0 10px" class="${d === today ? "win" : ""}">${CA.fmtDate(d)}${d === today ? " · Today" : ""}</h3><div class="grid g2">${ms.map((m) => CA.matchCard(m, { me: mine, odds: o })).join("")}</div>`).join("")
        : '<div class="card empty">Nothing here yet. <a href="/users/tournaments/" style="color:var(--acc)">Find a tournament</a>.</div>'}`;

    CA.$$(".tabs button").forEach((b) => { b.onclick = () => { tab = b.dataset.t; render(); }; });
  }

  const load = async () => { fx = await CA.api("/me/fixtures"); await render(); };
  CA.loading(app);
  await load().catch((e) => CA.toast(e.message, true));
  CA.live(["matches_changed", "result"], () => load().catch(() => {}));
})();