(async () => {
  await Admin.init("tournaments");
  const app = CA.$("#app"), B = Admin.base;
  const tid = CA.qs("id");

  if (!tid) {
    app.innerHTML = `<div class="card empty">Missing tournament ID. <a href="${B}/tournaments/">Back to tournaments</a></div>`;
    return;
  }

  let data = null;
  let allUsers = [];
  let stageFilter = "ALL";
  let statusFilter = "ALL";

  const KONAMI_STAT_FIELDS = [
    ["possession", "Possession %", 50, "0.1"],
    ["shots", "Shots", 0, "1"],
    ["shots_on_target", "Shots on Target", 0, "1"],
    ["fouls", "Fouls", 0, "1"],
    ["offsides", "Offsides", 0, "1"],
    ["corners", "Corners", 0, "1"],
    ["free_kicks", "Free Kicks", 0, "1"],
    ["passes", "Passes", 0, "1"],
    ["successful_passes", "Successful Passes", 0, "1"],
    ["crosses", "Crosses", 0, "1"],
    ["interceptions", "Interceptions", 0, "1"],
    ["tackles", "Tackles", 0, "1"],
    ["saves", "Saves", 0, "1"],
    ["red_cards", "Red Cards", 0, "1"],
  ];

  async function loadUsers() {
    if (allUsers.length) return allUsers;
    try {
      const res = await CA.api("/admin/users?page=1&size=100");
      allUsers = Array.isArray(res?.items) ? res.items : [];
    } catch (_) {
      allUsers = [];
    }
    return allUsers;
  }

  function hasAnyResult(matches) {
    return (matches || []).some((m) =>
      ["completed", "admin_overridden", "auto_draw_midnight", "forfeit"].includes(m.status) ||
      (m.home_score !== null && m.home_score !== undefined) ||
      (m.away_score !== null && m.away_score !== undefined)
    );
  }

  function hasPlayedKnockouts(matches) {
    return (matches || []).some((m) =>
      !["LEAGUE", "GROUP"].includes(String(m.stage || "").toUpperCase()) &&
      (["completed", "admin_overridden", "auto_draw_midnight", "forfeit"].includes(m.status) ||
        (m.home_score !== null && m.home_score !== undefined) ||
        (m.away_score !== null && m.away_score !== undefined))
    );
  }

  function hasKnockoutFixtures(matches) {
    return (matches || []).some((m) => !["LEAGUE", "GROUP"].includes(String(m.stage || "").toUpperCase()));
  }

  function isNotStarted(t, matches) {
    return !["in_progress", "completed", "cancelled"].includes(t.status) && !hasAnyResult(matches);
  }

  function canEndLeague(t) {
    return Boolean(t) && !["completed", "cancelled"].includes(String(t.status || "").toLowerCase());
  }

  function openEndLeagueModal(t) {
    const choices = [
      { value: "none", label: "None — End now & award #1 winner badge" },
      { value: "2", label: "Top 2 — Single game (2 matches/day)" },
      { value: "4", label: "Top 4 — Single round-robin (2 matches/day, #4 stays #4)" },
      { value: "6", label: "Top 6 — Single round-robin (2 matches/day, #6 stays #6)" },
      { value: "8", label: "Top 8 — Single round-robin (2 matches/day, #8 stays #8)" },
    ];

    CA.modal(`
      <h2>End league: ${CA.esc(t.name || t.title || "")}</h2>
      <p class="mut sm" style="margin:6px 0 14px">
        Remaining unplayed fixtures not in the draw will be cancelled so non-selected squads stay where they are. Selected squads continue with their current points at 2 matches per day (single leg).
      </p>
      <form id="endLeagueForm">
        <div class="fld">
          <label for="endLeagueDrawSize">How many teams to put on a draw?</label>
          <select id="endLeagueDrawSize" name="draw_size">
            ${choices.map((c) => `<option value="${c.value}">${CA.esc(c.label)}</option>`).join("")}
          </select>
        </div>
        <button class="btn p" style="width:100%" type="submit">Apply End League</button>
      </form>
    `, (modalEl, close) => {
      const f = CA.$("#endLeagueForm", modalEl);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const raw = CA.$("#endLeagueDrawSize", modalEl).value;
        const payload = { draw_size: raw === "none" ? "none" : Number(raw) };
        const toastMsg = raw === "none" ? "League ended & winner crowned" : `End-league draw set for top ${raw}`;
        if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/end-league`, { method: "POST", body: payload }), toastMsg)) {
          close();
          await load();
        }
      };
    });
  }

  function matchLabel(m, regsById) {
    const h = m.home?.squad_name || m.home_squad_name || regsById[m.home_squad_id]?.squad_name || m.home_squad_id || "TBD";
    const a = m.away?.squad_name || m.away_squad_name || regsById[m.away_squad_id]?.squad_name || m.away_squad_id || "TBD";
    return `${h} vs ${a}`;
  }

  function parsePostponedUntil(m) {
    if (m.postponed_until) {
      const dt = new Date(m.postponed_until);
      if (!Number.isNaN(dt.getTime())) return dt;
    }
    const notes = String(m.notes || "");
    const marker = "[POSTPONED_UNTIL=";
    const idx = notes.indexOf(marker);
    if (idx === -1) return null;
    const end = notes.indexOf("]", idx + marker.length);
    if (end === -1) return null;
    const dt = new Date(notes.slice(idx + marker.length, end).trim());
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function daysBetweenTodayAnd(dateStr) {
    if (!dateStr) return 0;
    const todayParts = CA.todayStr().split("-").map(Number);
    const matchParts = String(dateStr).slice(0, 10).split("-").map(Number);
    const tUtc = Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2]);
    const mUtc = Date.UTC(matchParts[0], matchParts[1] - 1, matchParts[2]);
    return Math.round((tUtc - mUtc) / 86400000);
  }

  function canAdminEnterOrEditResult(m, matches) {
    const isSettled = ["completed", "admin_overridden", "auto_draw_midnight", "forfeit"].includes(m.status);
    const isKo = !["LEAGUE", "GROUP"].includes(String(m.stage || "").toUpperCase());
    if (!isKo && hasPlayedKnockouts(matches)) {
      return { allowed: false, reason: "Knockouts already played" };
    }
    return { allowed: true, label: isSettled ? "Edit / Inject result" : "Enter result" };
  }

  function openAddPlayerModal(t) {
    CA.modal(`
      <h2>Add player to tournament</h2>
      <p class="mut sm" style="margin:6px 0 14px">
        Adding a player before start keeps registration flexible even after the deadline closes. If fixtures already exist, they will regenerate automatically.
      </p>
      <form id="addPlayerForm">
        <div class="fld">
          <label>User ID (or pick from loaded users)</label>
          <input name="user_id" list="caAdminUserIds" required placeholder="Paste user UUID or select">
          <datalist id="caAdminUserIds">
            ${allUsers.map((u) => `<option value="${CA.esc(u.id)}">${CA.esc(u.full_name || "")} (${CA.esc(u.email || "")})</option>`).join("")}
          </datalist>
        </div>
        <div class="f2">
          <div class="fld">
            <label>Squad name</label>
            <input name="squad_name" required minlength="2" maxlength="80" placeholder="e.g. Kutus United">
          </div>
          <div class="fld">
            <label>WhatsApp username / handle</label>
            <input name="whatsapp_username" required minlength="2" maxlength="80" placeholder="e.g. @squad_leader">
          </div>
        </div>
        <div class="f2">
          <div class="fld">
            <label>Collective strength (1,000 - 3,500)</label>
            <input type="number" name="collective_strength" min="1000" max="3500" value="3100" required>
          </div>
          <div class="fld">
            <label>Payment status</label>
            <select name="payment_status">
              <option value="${t.fee_type === "paid" ? "paid" : "free"}" selected>${t.fee_type === "paid" ? "Paid" : "Free"}</option>
              <option value="pending">Pending</option>
              <option value="paid">Paid</option>
              <option value="free">Free</option>
            </select>
          </div>
        </div>
        <label class="chk fld">
          <input type="checkbox" name="uses_smart_assist"> Uses Smart Assist
        </label>
        <button class="btn p" style="width:100%" type="submit">Add player</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#addPlayerForm", m);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        const payload = {
          user_id: String(fd.get("user_id") || "").trim(),
          squad_name: String(fd.get("squad_name") || "").trim(),
          whatsapp_username: String(fd.get("whatsapp_username") || "").trim(),
          collective_strength: Number(fd.get("collective_strength") || 3100),
          payment_status: String(fd.get("payment_status") || (t.fee_type === "paid" ? "paid" : "free")),
          uses_smart_assist: Boolean(f.uses_smart_assist.checked),
        };
        if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/players`, { method: "POST", body: payload }), "Player added")) {
          close();
          await load();
        }
      };
    });
  }

  function openResultModal(m, regsById) {
    const hName = m.home?.squad_name || m.home_squad_name || regsById[m.home_squad_id]?.squad_name || "Home";
    const aName = m.away?.squad_name || m.away_squad_name || regsById[m.away_squad_id]?.squad_name || "Away";
    CA.modal(`
      <h2>Enter match result &amp; Konami stats</h2>
      <p class="mut sm" style="margin:6px 0 14px"><b>${CA.esc(hName)}</b> vs <b>${CA.esc(aName)}</b></p>
      <form id="resForm">
        <div class="f2">
          <div class="fld">
            <label>${CA.esc(hName)} score</label>
            <input type="number" name="home_score" min="0" value="${m.home_score ?? 0}" required>
          </div>
          <div class="fld">
            <label>${CA.esc(aName)} score</label>
            <input type="number" name="away_score" min="0" value="${m.away_score ?? 0}" required>
          </div>
        </div>
        <div class="fld">
          <label>Winner override (optional — required if knockout draw)</label>
          <select name="winner_reg_id">
            <option value="">Auto by score</option>
            ${m.home_squad_id ? `<option value="${m.home_squad_id}" ${m.winner_squad_id === m.home_squad_id ? "selected" : ""}>${CA.esc(hName)}</option>` : ""}
            ${m.away_squad_id ? `<option value="${m.away_squad_id}" ${m.winner_squad_id === m.away_squad_id ? "selected" : ""}>${CA.esc(aName)}</option>` : ""}
          </select>
        </div>
        <div class="card" style="padding:10px;margin-bottom:12px">
          <div class="sm" style="font-weight:700;margin-bottom:8px">Konami Match Stats (Home / Away)</div>
          ${KONAMI_STAT_FIELDS.map(([k, lbl, defVal, step]) => `
            <div class="f2" style="gap:8px;margin-bottom:6px">
              <div class="fld" style="margin:0">
                <label class="sm">${CA.esc(hName)} · ${CA.esc(lbl)}</label>
                <input type="number" step="${step}" min="0" name="h_${k}" value="${m[`home_${k}`] ?? defVal}">
              </div>
              <div class="fld" style="margin:0">
                <label class="sm">${CA.esc(aName)} · ${CA.esc(lbl)}</label>
                <input type="number" step="${step}" min="0" name="a_${k}" value="${m[`away_${k}`] ?? defVal}">
              </div>
            </div>
          `).join("")}
        </div>
        <div class="fld">
          <label>Match notes (optional)</label>
          <input name="notes" value="${CA.esc(m.notes || "")}" placeholder="Optional match note">
        </div>
        <button class="btn p" style="width:100%" type="submit">Save result &amp; stats</button>
      </form>
    `, (modalEl, close) => {
      const f = CA.$("#resForm", modalEl);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        const buildSide = (prefix) => {
          const obj = {};
          KONAMI_STAT_FIELDS.forEach(([k]) => {
            const raw = fd.get(`${prefix}_${k}`);
            if (raw !== null && String(raw).trim() !== "") {
              obj[k] = k === "possession" ? Number(raw) : parseInt(raw, 10);
            }
          });
          return obj;
        };
        const payload = {
          home_score: Number(fd.get("home_score")),
          away_score: Number(fd.get("away_score")),
          winner_reg_id: String(fd.get("winner_reg_id") || "").trim() || null,
          notes: String(fd.get("notes") || "").trim() || null,
          stats: {
            home: buildSide("h"),
            away: buildSide("a"),
          },
        };
        if (await CA.action(() => CA.api(`/admin/matches/${m.id}/result`, { method: "PUT", body: payload }), "Result & Konami stats saved")) {
          close();
          await load();
        }
      };
    });
  }

  function openPostponeModal(m, regsById) {
    CA.modal(`
      <h2>Postpone league match</h2>
      <p class="mut sm" style="margin:6px 0 14px">
        <b>${CA.esc(matchLabel(m, regsById))}</b> · Current date: <b>${CA.esc(m.scheduled_date || "-")}</b>
      </p>
      <form id="postponeForm">
        <div class="fld">
          <label>Duration (hours, 1 - 336)</label>
          <input type="number" name="duration_hours" min="1" max="336" value="24" required>
        </div>
        <div class="fld">
          <label>Reason (optional)</label>
          <input name="reason" placeholder="e.g. Player connection issue">
        </div>
        <button class="btn p" style="width:100%" type="submit">Apply postponement</button>
      </form>
    `, (modalEl, close) => {
      const f = CA.$("#postponeForm", modalEl);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        const payload = {
          duration_hours: Number(fd.get("duration_hours")),
          reason: String(fd.get("reason") || "").trim() || null,
        };
        if (await CA.action(() => CA.api(`/admin/matches/${m.id}/postpone`, { method: "POST", body: payload }), "Match postponed")) {
          close();
          await load();
        }
      };
    });
  }

  function renderStandings(standingsObj) {
    const groups = Object.entries(standingsObj || {});
    if (!groups.length) {
      return `<div class="card empty">No standings table available yet.</div>`;
    }
    return groups.map(([groupName, rows]) => `
      <div class="card" style="margin-bottom:14px">
        <h3 style="margin-bottom:10px">${CA.esc(groupName)} Standings</h3>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Squad</th>
                <th>P</th>
                <th>W</th>
                <th>D</th>
                <th>L</th>
                <th>GF</th>
                <th>GA</th>
                <th>GD</th>
                <th>Pts</th>
              </tr>
            </thead>
            <tbody>
              ${(rows || []).map((r) => `
                <tr>
                  <td>${r.pos ?? "-"}</td>
                  <td>
                    <b>${CA.esc(r.squad_name || "")}</b>
                    ${r.is_champion ? ' <span class="tag t-free">🏆 Winner</span>' : ""}
                    <span class="mut sm">(${CA.esc(r.status || "active")})</span>
                  </td>
                  <td>${r.p ?? 0}</td>
                  <td>${r.w ?? 0}</td>
                  <td>${r.d ?? 0}</td>
                  <td>${r.l ?? 0}</td>
                  <td>${r.gf ?? 0}</td>
                  <td>${r.ga ?? 0}</td>
                  <td>${r.gd ?? 0}</td>
                  <td><b>${r.pts ?? 0}</b></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `).join("");
  }

  function renderFixtures(t, matches, regsById) {
    const all = matches || [];
    const stages = ["ALL", ...Array.from(new Set(all.map((m) => m.stage).filter(Boolean)))];
    const filtered = all.filter((m) => {
      if (stageFilter !== "ALL" && m.stage !== stageFilter) return false;
      if (statusFilter === "scheduled") return ["scheduled", "postponed"].includes(m.status);
      if (statusFilter === "postponed") return m.status === "postponed";
      if (statusFilter === "played") return ["completed", "admin_overridden", "auto_draw_midnight", "forfeit"].includes(m.status);
      return true;
    });

    const isLeagueFormat = ["league_double_leg", "league"].includes(String(t.format || "").toLowerCase());

    return `
      <div class="card">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div>
            <h3 style="margin:0">Fixtures (${filtered.length} / ${all.length})</h3>
            <div class="mut sm">Admin can inject/edit results anytime (including auto-draws) until knockouts are played; hold knockouts to verify standings first</div>
          </div>
          <div class="row" style="flex-wrap:wrap;gap:8px">
            <select id="stageSel" class="inp" style="width:auto">
              ${stages.map((s) => `<option value="${CA.esc(s)}" ${stageFilter === s ? "selected" : ""}>Stage: ${CA.esc(s)}</option>`).join("")}
            </select>
            <select id="statusSel" class="inp" style="width:auto">
              <option value="ALL" ${statusFilter === "ALL" ? "selected" : ""}>All statuses</option>
              <option value="scheduled" ${statusFilter === "scheduled" ? "selected" : ""}>Scheduled &amp; Postponed</option>
              <option value="postponed" ${statusFilter === "postponed" ? "selected" : ""}>Postponed only</option>
              <option value="played" ${statusFilter === "played" ? "selected" : ""}>Completed / Settled</option>
            </select>
          </div>
        </div>
        ${filtered.length ? `
          <div class="tbl-wrap">
            <table>
              <thead>
                <tr>
                  <th>Day / Slot</th>
                  <th>Stage</th>
                  <th>Match</th>
                  <th>Score</th>
                  <th>Status</th>
                  <th>Date</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((m) => {
                  const scoreText = (m.home_score !== null && m.home_score !== undefined && m.away_score !== null && m.away_score !== undefined)
                    ? `${m.home_score} - ${m.away_score}`
                    : "vs";
                  const hasPlayers = m.status !== "bye" && Boolean(m.home_squad_id) && Boolean(m.away_squad_id);
                  const resRule = hasPlayers ? canAdminEnterOrEditResult(m, all) : { allowed: false, reason: "" };
                  const isLeagueStage = String(m.stage || "").toLowerCase() === "league";
                  const canPostpone = hasPlayers && ["scheduled", "postponed"].includes(m.status) && isLeagueFormat && isLeagueStage;
                  return `
                    <tr>
                      <td>D${m.match_day ?? "-"} · S${m.slot_in_day ?? "-"}</td>
                      <td>${CA.esc(m.stage || "MATCH")}</td>
                      <td><b>${CA.esc(matchLabel(m, regsById))}</b>${m.notes ? `<div class="mut sm">${CA.esc(m.notes)}</div>` : ""}</td>
                      <td><b>${CA.esc(scoreText)}</b></td>
                      <td>${CA.badge ? CA.badge(m.status) : CA.esc(m.status)}</td>
                      <td>${CA.esc(m.scheduled_date || "-")}</td>
                      <td>
                        <div class="row" style="gap:6px;flex-wrap:wrap">
                          ${hasPlayers ? (
                            resRule.allowed
                              ? `<button type="button" class="btn p s" data-result-id="${m.id}">${CA.esc(resRule.label)}</button>`
                              : `<span class="mut sm">${CA.esc(resRule.reason)}</span>`
                          ) : ""}
                          ${canPostpone ? `<button type="button" class="btn s" data-postpone-id="${m.id}">Postpone</button>` : ""}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty mut">No fixtures generated yet or none match the selected filter.</div>`}
      </div>
    `;
  }

  function renderSquads(t, regs) {
    const listRegs = regs || [];
    return `
      <div class="card">
        <h3 style="margin-bottom:10px">Registered Squads (${listRegs.length})</h3>
        ${listRegs.length ? `
          <div class="tbl-wrap">
            <table>
              <thead>
                <tr>
                  <th>Squad</th>
                  <th>Player</th>
                  <th>Strength</th>
                  <th>Popularity</th>
                  <th>Assist</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${listRegs.map((r) => {
                  const p = r.profiles || {};
                  const canRemove = r.status === "active" && t.status !== "completed" && t.status !== "cancelled";
                  return `
                    <tr>
                      <td><b>${CA.esc(r.squad_name || "")}</b><div class="mut sm">${CA.esc(r.whatsapp_username || "")}</div></td>
                      <td>${CA.esc(p.full_name || r.user_id || "")}<div class="mut sm">${CA.esc(p.university || "")}</div></td>
                      <td>${r.collective_strength ?? "-"}</td>
                      <td><b>${Number(r.popularity_score || 0)}</b></td>
                      <td>${r.uses_smart_assist ? "Smart Assist" : "Standard"}</td>
                      <td>${CA.esc(r.payment_status || "free")}</td>
                      <td>${CA.esc(r.status || "active")}</td>
                      <td>
                        ${canRemove ? `<button type="button" class="btn d s" data-remove-reg="${r.id}">Remove</button>` : "-"}
                      </td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty mut">No squads registered yet.</div>`}
      </div>
    `;
  }

  function renderPage() {
    const t = data.tournament;
    const regs = data.registrations || [];
    const matches = data.matches || [];
    const standingsObj = data.standings || {};
    const regsById = Object.fromEntries(regs.map((r) => [r.id, r]));
    const notStarted = isNotStarted(t, matches);
    const canStart = notStarted && regs.length >= 2;
    const showEndLeague = canEndLeague(t);
    const isGroupFormat = String(t.format || "").toLowerCase() === "uefa_knockout";
    const groupVerified = t.group_results_verified !== false;
    const koHasResults = hasPlayedKnockouts(matches);
    const koExists = hasKnockoutFixtures(matches);

    app.innerHTML = `
      <div class="head" style="flex-wrap:wrap;gap:12px">
        <div>
          <div class="row" style="gap:8px;margin-bottom:6px">
            <a class="btn s" href="${B}/tournaments/">← All tournaments</a>
            ${CA.feeTag ? CA.feeTag(t) : ""}
            ${CA.badge ? CA.badge(t.status) : `<span class="tag">${CA.esc(t.status)}</span>`}
            ${isGroupFormat ? `<span class="tag ${groupVerified ? "t-free" : ""}">${groupVerified ? "Group results verified" : "Group hold (unverified)"}</span>` : ""}
          </div>
          <h1 style="margin:0">${CA.esc(t.name)}</h1>
          <div class="mut sm">
            ${CA.FORMAT?.[t.format] || CA.esc(t.format)} ·
            Squads: <b>${regs.length}/${t.max_players}</b> ·
            Strength: <b>${CA.esc(t.strength_bracket_label || t.strength_bracket || "Any")}</b> ·
            ${CA.esc(CA.audience ? CA.audience(t) : "")}
          </div>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          ${notStarted ? `<button type="button" class="btn p" id="btnAddPlayer">+ Add player</button>` : ""}
          ${canStart ? `<button type="button" class="btn p" id="btnStartNow">Start &amp; generate fixtures</button>` : ""}
          ${isGroupFormat && t.status !== "cancelled" && !koHasResults ? (
            (koExists || groupVerified)
              ? `<button type="button" class="btn s" id="btnHoldGroup">🔓 Hold &amp; unlock group results</button>`
              : `<button type="button" class="btn p" id="btnVerifyGroup">✅ Verify &amp; proceed to knockouts</button>`
          ) : ""}
          ${showEndLeague ? `<button type="button" class="btn s" id="btnEndLeague">🏁 End League</button>` : ""}
          ${t.status !== "cancelled" && t.status !== "completed" ? `<button type="button" class="btn s" id="btnCancelTourney">Cancel</button>` : ""}
          <button type="button" class="btn d" id="btnDeleteTourney">Delete</button>
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <h3 style="margin-bottom:8px">Competition Details</h3>
        <div class="grid g3 sm">
          <div><span class="mut">Format:</span> <b>${CA.esc(CA.FORMAT?.[t.format] || t.format)}</b></div>
          <div><span class="mut">Entry:</span> <b>${t.fee_type === "paid" ? `Paid (${t.entry_fee})` : "Free"}</b></div>
          <div><span class="mut">Start date:</span> <b>${CA.esc(t.start_date || "Auto (next day)")}</b></div>
          <div><span class="mut">Registration opens:</span> <b>${CA.esc(t.registration_opens_at || "-")}</b></div>
          <div><span class="mut">Registration closes:</span> <b>${CA.esc(t.registration_closes_at || "-")}</b></div>
          <div><span class="mut">Fixtures generated:</span> <b>${t.fixtures_generated || matches.length ? "Yes" : "No"}</b></div>
        </div>
        ${t.prize ? `<div class="sm" style="margin-top:10px">🏆 <b>Prize:</b> ${CA.esc(t.prize)}</div>` : ""}
        ${t.description ? `<p class="mut sm" style="margin-top:8px">${CA.esc(t.description)}</p>` : ""}
      </div>

      ${renderFixtures(t, matches, regsById)}

      <div style="margin-top:14px">
        ${renderStandings(standingsObj)}
      </div>

      <div style="margin-top:14px">
        ${renderSquads(t, regs)}
      </div>
    `;

    CA.$("#btnAddPlayer")?.addEventListener("click", async () => {
      await loadUsers();
      openAddPlayerModal(t);
    });

    CA.$("#btnStartNow")?.addEventListener("click", async () => {
      if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/start`, { method: "POST" }), "Tournament started & fixtures generated")) {
        await load();
      }
    });

    CA.$("#btnHoldGroup")?.addEventListener("click", async () => {
      if (!confirm("Remove unplayed knockout fixtures and hold progression so you can inject/edit group results?")) return;
      if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/verify-group-results`, {
        method: "POST",
        body: { verified: false },
      }), "Group results unlocked for editing")) {
        await load();
      }
    });

    CA.$("#btnVerifyGroup")?.addEventListener("click", async () => {
      if (!confirm("Confirm group results & standings are final and generate the knockout bracket?")) return;
      if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/verify-group-results`, {
        method: "POST",
        body: { verified: true },
      }), "Group results verified & knockouts generated")) {
        await load();
      }
    });

    CA.$("#btnEndLeague")?.addEventListener("click", () => {
      openEndLeagueModal(t);
    });

    CA.$("#btnCancelTourney")?.addEventListener("click", async () => {
      if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}/cancel`, { method: "POST" }), "Tournament cancelled")) {
        await load();
      }
    });

    CA.$("#btnDeleteTourney")?.addEventListener("click", async () => {
      if (!confirm("Delete this tournament permanently?")) return;
      if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}`, { method: "DELETE" }), "Tournament deleted")) {
        location.href = `${B}/tournaments/`;
      }
    });

    CA.$("#stageSel")?.addEventListener("change", (e) => {
      stageFilter = e.target.value;
      renderPage();
    });

    CA.$("#statusSel")?.addEventListener("change", (e) => {
      statusFilter = e.target.value;
      renderPage();
    });

    CA.$$("[data-result-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = matches.find((item) => String(item.id) === String(btn.dataset.resultId));
        if (m) openResultModal(m, regsById);
      });
    });

    CA.$$("[data-postpone-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = matches.find((item) => String(item.id) === String(btn.dataset.postponeId));
        if (m) openPostponeModal(m, regsById);
      });
    });

    CA.$$("[data-remove-reg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Remove this squad from the tournament?")) return;
        if (await CA.action(() => CA.api(`/admin/registrations/${btn.dataset.removeReg}/remove`, {
          method: "POST",
          body: { status: "removed", replacement: null, inherit_results: false },
        }), "Squad removed")) {
          await load();
        }
      });
    });
  }

  async function load() {
    data = await CA.api(`/admin/tournaments/${tid}`);
    renderPage();
  }

  await load().catch((e) => {
    app.innerHTML = `<div class="card empty">Failed to load tournament: ${CA.esc(e.message || "")}</div>`;
  });

  CA.live(["tournaments_changed", "registrations_changed", "matches_changed", "result"], () => {
    load().catch(() => {});
  });
})();