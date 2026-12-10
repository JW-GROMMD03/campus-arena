(async () => {
  const me = await Shell.init({ auth: true, active: "dashboard" });
  if (!me) return;
  const app = CA.$("#app");

  async function load() {
    const [fx, hist, open] = await Promise.all([
      CA.api("/me/fixtures"),
      CA.api("/me/history"),
      CA.api("/tournaments?status=registration,upcoming"),
    ]);
    const today = CA.todayStr(), mineIds = hist.map((h) => h.registration?.id).filter(Boolean);
    const next = fx.filter((m) => m.status === "scheduled" && m.scheduled_date >= today && m.home && m.away).slice(0, 4);
    const recent = fx.filter((m) => ["played", "auto_draw", "forfeit"].includes(m.status)).slice(-3).reverse();
    const sum = hist.reduce((a, h) => {
      if (h.row) { a.w += Number(h.row.w || 0); a.d += Number(h.row.d || 0); a.l += Number(h.row.l || 0); }
      if (h.placing === "Champion") a.t++;
      return a;
    }, { w: 0, d: 0, l: 0, t: 0 });
    const live = hist.filter((h) => h.tournament?.status === "ongoing");
    const first = CA.esc(String(me.full_name || "Player").trim().split(/\s+/)[0]);

    app.innerHTML = `<div class="head"><div><h1>Hey ${first} 👋</h1><div class="mut">${CA.esc(me.university || "")}</div></div></div>
      <div class="grid g4"><div class="card stat"><b>${CA.esc(hist.length)}</b><span>Tournaments</span></div><div class="card stat"><b>${CA.esc(`${sum.w}-${sum.d}-${sum.l}`)}</b><span>W - D - L</span></div><div class="card stat"><b>${CA.esc(sum.t)}</b><span>Titles</span></div><div class="card stat"><b>${CA.esc(live.length)}</b><span>Live now</span></div></div>
      <div class="grid g2" style="margin-top:26px"><div><div class="head"><h2>Next fixtures</h2><a class="btn s right" href="/users/fixtures/">All fixtures</a></div><div class="col">${next.length ? next.map((m) => CA.matchCard(m, { me: mineIds })).join("") : '<div class="card empty">No upcoming fixtures. Join a tournament below!</div>'}</div></div>
      <div><div class="head"><h2>Latest results</h2></div><div class="col">${recent.length ? recent.map((m) => CA.matchCard(m, { me: mineIds })).join("") : '<div class="card empty">Results will show here.</div>'}</div></div></div>
      <div class="head" style="margin-top:30px"><h2>Registration open</h2><a class="btn s right" href="/users/tournaments/">Browse all</a></div>
      <div class="grid g3">${open.length ? open.slice(0, 3).map((t) => CA.tCard(t, "/users")).join("") : '<div class="card empty">No tournaments are open for registration right now.</div>'}</div>`;
  }

  await load().catch((e) => CA.toast(e.message, true));
  CA.live(["matches_changed", "result", "tournaments_changed", "registrations_changed"], () => load().catch(() => {}));
})();