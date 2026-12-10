(async () => {
  await Shell.init();
  const app = CA.$("#app") || CA.$("#landingApp");
  if (!app) return;

  const hasToken = () => Boolean(typeof Shell !== "undefined" && Shell.getToken ? Shell.getToken() : CA.store.get("token"));
  const guardHref = (href) => {
    if (hasToken()) return href;
    if (!href || href.startsWith("/login") || href.startsWith("/register")) return href;
    return `/login/?next=${encodeURIComponent(href)}`;
  };

  if (app.id === "app") {
    const authed = hasToken();
    app.innerHTML = `<section class="hero wrap"><span class="tag t-free">Season is live</span><h1 style="margin-top:14px">Your campus. <em>Your league.</em><br>Your glory.</h1>
      <p>Join university football gaming tournaments - leagues, UEFA-style group stages and knockouts. Automatic fixtures, live tables and AI-powered win odds for every match.</p>
      <div class="row" style="justify-content:center"><a class="btn p" href="${authed ? "/users/tournaments/" : "/login/?next=%2Fusers%2Ftournaments%2F"}">${authed ? "Browse tournaments" : "Log in to access"}</a><a class="btn" href="${guardHref("/users/results/")}">Search results</a></div></section>
      <div class="wrap"><div class="grid g4" id="stats"></div>
      <div class="head" style="margin-top:50px"><h2>Open &amp; live tournaments</h2><a class="btn s right" href="${guardHref("/users/tournaments/")}">View all</a></div><div id="list" class="grid g3"></div>
      <h2 style="margin:56px 0 16px">Built for fair, fast competition</h2><div class="grid g3">
        ${[["📅", "Automatic fixtures", "Home-and-away legs, two matches a day, generated the moment registration closes."], ["🏆", "UEFA-style formats", "Groups, round of 16, quarter-finals, semi-finals, final and a third-place play-off."], ["🤖", "AI win odds", "Win/draw/loss probabilities from collective strength and each squad's real match history."],
          ["⚡", "Live everything", "Scores, tables and brackets update instantly over WebSockets - no refreshing."], ["🎟️", "Free &amp; paid cups", "Clear tags show what every tournament costs before you join."], ["🛡️", "Fair play", "Verified emails, organiser-controlled results and automatic midnight draws."]]
          .map((f) => `<div class="card feat"><i>${f[0]}</i><div><h3>${f[1]}</h3><p class="mut sm">${f[2]}</p></div></div>`).join("")}</div></div><div style="height:60px"></div>`;
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    const raw = a.getAttribute("href") || "";
    if (!hasToken() && (raw.startsWith("/users/") || raw.startsWith("/tournaments") || raw.startsWith("/results") || raw.startsWith("/fixtures"))) {
      e.preventDefault();
      location.href = `/login/?next=${encodeURIComponent(raw)}`;
    }
  });

  if (!hasToken()) return;

  try {
    const s = await CA.api("/public/stats");
    const statsEl = CA.$("#stats");
    if (statsEl) {
      statsEl.innerHTML = [["Players", s.players], ["Matches played", s.matches], ["Tournaments", s.tournaments], ["Live now", s.live]]
        .map((x) => `<div class="card stat"><b>${CA.esc(x[1])}</b><span>${CA.esc(x[0])}</span></div>`).join("");
    }
    const t = (await CA.api("/tournaments?status=registration,ongoing,upcoming")).slice(0, 6);
    const listEl = CA.$("#list");
    if (listEl) {
      listEl.innerHTML = t.length
        ? t.map((x) => CA.tCard(x, "/users")).join("")
        : '<div class="card empty">No tournaments yet - check back soon.</div>';
    }
  } catch (e) {
    CA.toast(e.message, true);
  }
})();