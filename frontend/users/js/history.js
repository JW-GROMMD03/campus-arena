(async () => {
  const me = await Shell.init({ auth: true, active: "history" });
  if (!me) return;
  const app = CA.$("#app");

  async function load() {
    const h = await CA.api("/me/history");
    app.innerHTML = `<div class="head"><h1>My journey</h1><span class="mut right sm">Every tournament you've entered</span></div>` + (h.length
      ? `<div class="grid g2">${h.map((x) => {
          const t = x.tournament, r = x.row, pct = x.total ? Math.round(x.played / x.total * 100) : 0;
          return `<a class="card hov col" href="/users/tournament/?id=${encodeURIComponent(t.id)}"><div class="row">${CA.feeTag(t)}${CA.badge(t.status)}${x.placing ? `<span class="tag t-paid">🏆 ${CA.esc(x.placing)}</span>` : ""}</div><h3>${CA.esc(t.name)}</h3>
            <div class="mut sm">as <b>${CA.esc(x.registration.squad_name)}</b> · ${CA.esc(CA.FORMAT[t.format] || t.format)}${x.reached ? " · reached " + CA.esc(x.reached) : ""}</div>
            ${r ? `<div class="row sm"><span>Pos <b>${CA.esc(r.pos)}</b></span><span>${CA.esc(r.w)}W ${CA.esc(r.d)}D ${CA.esc(r.l)}L</span><span>${CA.esc(r.gf)}-${CA.esc(r.ga)}</span><b class="win">${CA.esc(r.pts)} pts</b></div>` : ""}
            <div><div class="row sm mut" style="justify-content:space-between"><span>Progress</span><span>${CA.esc(x.played)}/${CA.esc(x.total)} matches</span></div><div class="bar" style="margin-top:6px"><i style="width:${pct}%"></i></div></div></a>`;
        }).join("")}</div>`
      : '<div class="card empty">You haven\'t joined a tournament yet. <a href="/users/tournaments/" style="color:var(--acc)">Browse tournaments</a>.</div>');
  }

  CA.loading(app);
  await load().catch((e) => CA.toast(e.message, true));
  CA.live(["matches_changed", "result"], () => load().catch(() => {}));
})();