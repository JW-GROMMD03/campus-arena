(function () {
  const SAMPLE_TOURNAMENTS = [
    {
      id: "sample-league-1",
      title: "Kirinyaga Campus eFootball™ League",
      format: "league_double_leg",
      entry_type: "free",
      entry_fee: 0,
      assist_rule: "non_smart_assist",
      allowed_universities: ["Kirinyaga University"],
      max_players: 16,
      registered_count: 14,
      status: "registration_open",
      reg_closes_at: new Date(Date.now() + 86400000 * 2).toISOString(),
      _isSample: true
    },
    {
      id: "sample-uefa-2",
      title: "Inter-Varsity UEFA Champions Cup",
      format: "uefa_knockout",
      entry_type: "paid",
      entry_fee: 200,
      assist_rule: "both",
      allowed_universities: ["ALL"],
      max_players: 16,
      registered_count: 12,
      status: "registration_open",
      reg_closes_at: new Date(Date.now() + 86400000 * 3).toISOString(),
      _isSample: true
    },
    {
      id: "sample-assist-3",
      title: "Smart Assist Showdown Series",
      format: "league_double_leg",
      entry_type: "free",
      entry_fee: 0,
      assist_rule: "smart_assist_only",
      allowed_universities: ["ALL"],
      max_players: 12,
      registered_count: 8,
      status: "registration_open",
      reg_closes_at: new Date(Date.now() + 86400000 * 4).toISOString(),
      _isSample: true
    }
  ];

  const gridEl = document.getElementById("landingTournamentsGrid");
  const tickerEl = document.getElementById("liveEventTicker");
  const activeCountEl = document.getElementById("statActiveTournaments");
  const squadsCountEl = document.getElementById("statRegisteredSquads");
  const filterBtns = document.querySelectorAll("#tournamentFilters .ca-filter");

  let allTournaments = SAMPLE_TOURNAMENTS;
  let usingSampleData = true;
  let activeFilter = "all";

  function getBackendOrigin() {
    if (window.location.origin === "https://campus-arena-p2xr.onrender.com") return "";
    if (window.location.port === "5500") return "http://localhost:8000";
    return "https://campus-arena-p2xr.onrender.com";
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatAssistRule(rule) {
    if (rule === "smart_assist_only") return "Smart Assist Only";
    if (rule === "non_smart_assist") return "No Smart Assist";
    return "Smart & Non-Smart Assist";
  }

  function formatTournamentType(fmt) {
    return fmt === "uefa_knockout"
      ? "UEFA Groups & Knockout"
      : "Double-Leg Table (2/Day)";
  }

  function updateStats(list) {
    if (activeCountEl) activeCountEl.textContent = String(list.length);
    if (squadsCountEl) {
      const totalSquads = list.reduce(
        (sum, t) => sum + Number(t.registered_count ?? t.squad_count ?? 0),
        0
      );
      squadsCountEl.textContent = String(totalSquads);
    }
  }

  function renderTournaments() {
    if (!gridEl) return;

    const filtered = allTournaments.filter((t) => {
      if (activeFilter === "all") return true;
      if (activeFilter === "free") return t.entry_type === "free";
      if (activeFilter === "paid") return t.entry_type === "paid";
      if (activeFilter === "uefa_knockout") return t.format === "uefa_knockout";
      return true;
    });

    if (!filtered.length) {
      gridEl.innerHTML = `
        <div class="ca-t-card">
          <div>
            <h3>No Tournaments Match This Filter</h3>
            <p style="color:#94a3b8; font-size:0.9rem; margin-top:0.4rem;">
              Switch filters or check back when the next eFootball registration window opens.
            </p>
          </div>
        </div>
      `;
      return;
    }

    gridEl.innerHTML = filtered
      .map((t) => {
        const registered = Number(t.registered_count ?? t.squad_count ?? 0);
        const maxPlayers = Math.max(1, Number(t.max_players || 16));
        const pct = Math.min(100, Math.round((registered / maxPlayers) * 100));
        const isOpen = t.status === "registration_open" && registered < maxPlayers;
        const entryTag =
          t.entry_type === "paid"
            ? `<span class="ca-badge ca-tag-paid">PAID${t.entry_fee ? ` · KES ${escapeHtml(t.entry_fee)}` : ""}</span>`
            : `<span class="ca-badge ca-tag-free">FREE ENTRY</span>`;

        const sampleTag = t._isSample
          ? `<span class="ca-badge ca-badge-tag">SAMPLE</span>`
          : "";

        const universities = Array.isArray(t.allowed_universities)
          ? t.allowed_universities.join(", ")
          : t.university_scope || "All Universities";

        const closesText = t.reg_closes_at
          ? new Date(t.reg_closes_at).toLocaleString()
          : "Until slots fill";

        const href = t._isSample
          ? "/users/tournaments/"
          : `/users/tournament/?id=${encodeURIComponent(t.id)}`;

        return `
          <article class="ca-t-card">
            <div>
              <div style="display:flex; flex-wrap:gap:0.4rem; margin-bottom:0.75rem;">
                ${entryTag}
                <span class="ca-badge ca-badge-tag">${escapeHtml(formatTournamentType(t.format))}</span>
                ${sampleTag}
              </div>
              <h3 style="font-size:1.15rem; margin-bottom:0.35rem;">${escapeHtml(t.title)}</h3>
              <p style="color:#94a3b8; font-size:0.84rem;">
                Controls: <strong>${escapeHtml(formatAssistRule(t.assist_rule))}</strong>
              </p>
              <p style="color:#94a3b8; font-size:0.84rem; margin-top:0.2rem;">
                Eligibility: ${escapeHtml(universities)}
              </p>
              <div style="margin-top:0.85rem;">
                <div style="display:flex; justify-content:space-between; font-size:0.8rem; color:#cbd5e1;">
                  <span>Squads Registered</span>
                  <strong>${registered} / ${maxPlayers}</strong>
                </div>
                <div class="ca-progress-track">
                  <div class="ca-progress-fill" style="width:${pct}%"></div>
                </div>
                <div style="font-size:0.78rem; color:#94a3b8;">
                  Closes: ${escapeHtml(closesText)}
                </div>
              </div>
            </div>

            <div style="display:flex; gap:0.6rem; margin-top:1.1rem;">
              <a href="${href}" class="ca-btn ${isOpen ? "ca-btn-primary" : "ca-btn-secondary"}" style="flex:1;">
                ${t._isSample ? "Explore Tournaments" : isOpen ? "Enter Tournament" : "View Standings"}
              </a>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function applyLiveTournaments(liveList, statusMessage) {
    if (!Array.isArray(liveList) || !liveList.length) return;
    usingSampleData = false;
    allTournaments = liveList.map((t) => ({ ...t, _isSample: false }));
    updateStats(allTournaments);
    if (tickerEl && statusMessage) {
      tickerEl.textContent = statusMessage;
    }
    renderTournaments();
  }

  async function fetchTournaments() {
    const apiBase = getBackendOrigin();
    const endpoint = `${apiBase}/api/tournaments`;

    try {
      const fetcher = window.apiFetch
        ? (url) => window.apiFetch(url)
        : async (url) => {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          };

      const data = await fetcher(endpoint);
      const liveList = Array.isArray(data) ? data : data?.tournaments || [];

      if (liveList.length > 0) {
        applyLiveTournaments(liveList, "Live Campus Arena tournament feed active.");
      } else if (!usingSampleData) {
        allTournaments = [];
        updateStats([]);
        renderTournaments();
      } else {
        updateStats(SAMPLE_TOURNAMENTS);
        renderTournaments();
      }
    } catch (_) {
      if (usingSampleData) {
        updateStats(SAMPLE_TOURNAMENTS);
        renderTournaments();
      }
    }
  }

  function connectLiveTelemetry() {
    const base = getBackendOrigin() || window.location.origin;
    const wsUrl = `${base.replace(/^https:/, "wss:").replace(/^http:/, "ws:")}/ws`;
    try {
      const ws = new WebSocket(wsUrl);
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (Array.isArray(msg.tournaments) && msg.tournaments.length > 0) {
            applyLiveTournaments(
              msg.tournaments,
              `LIVE [${msg.event || msg.type || "ARENA"}]: Standings & fixtures updated`
            );
            return;
          }
          if (tickerEl && (msg.event || msg.type)) {
            tickerEl.textContent = `LIVE [${msg.event || msg.type}]: ${
              msg.data?.title || msg.title || msg.data?.squad_name || "Standings & fixtures updated"
            }`;
          }
          fetchTournaments();
        } catch (_) {}
      };
      ws.onclose = () => setTimeout(connectLiveTelemetry, 4000);
    } catch (_) {}
  }

  filterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      filterBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.filter || "all";
      renderTournaments();
    });
  });

  updateStats(SAMPLE_TOURNAMENTS);
  renderTournaments();
  fetchTournaments();
  connectLiveTelemetry();
})();