(async () => {
  await Admin.init("tournaments");
  const app = CA.$("#app"), B = Admin.base;
  let filterTab = "available", list = [];

  function normalizeUniversity(raw) {
    const cleaned = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (!cleaned) return "";
    return cleaned
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  const STRENGTH_OPTIONS = [
    ["any", "Any strength (1,000 - 3,500)"],
    ["3000_3100", "3,000 - 3,100"],
    ["3100_3150", "3,100 - 3,150"],
    ["3150_3199", "3,150 - 3,199"],
    ["3180_plus", "3,180 and above"],
    ["3200_plus", "3,200 and above"],
    ["3220_plus", "3,220 and above"],
  ];

  app.innerHTML = `
    <div class="head">
      <div><h1>Tournaments</h1><div class="mut sm">Current live competitions, open &amp; upcoming tournaments, rules &amp; prize splits</div></div>
      <button class="btn p right" id="new">+ New tournament</button>
    </div>
    <div class="tabs" id="ftabs">
      <button data-ft="available" class="${filterTab === "available" ? "on" : ""}">Available (Open &amp; Upcoming)</button>
      <button data-ft="current" class="${filterTab === "current" ? "on" : ""}">Current (Live)</button>
      <button data-ft="all" class="${filterTab === "all" ? "on" : ""}">All Tournaments</button>
    </div>
    <div class="grid g3" id="list"></div>
  `;

  function filtered() {
    if (filterTab === "current") return list.filter((t) => t.status === "ongoing");
    if (filterTab === "available") return list.filter((t) => ["registration", "upcoming"].includes(t.status) || t.registration_open);
    return list;
  }

  function canEditSquads(t) {
    return t.status === "registration" || t.status === "upcoming" || Boolean(t.registration_open);
  }

  function renderList() {
    const items = filtered();
    CA.$("#list").innerHTML = items.length
      ? items.map((t) => {
          const fee = t.fee_type === "paid" ? Number(t.entry_fee || 0) : 0;
          const gross = fee * Number(t.registered || 0);
          const sysCut = +(gross * 0.1).toFixed(2);
          const net = +(gross - sysCut).toFixed(2);
          const p1 = +(net * 0.5).toFixed(2), p2 = +(net * 0.3).toFixed(2), p3 = +(net - p1 - p2).toFixed(2);
          const editable = canEditSquads(t);
          return `
            <div class="card hov col" onclick="location.href='${B}/tournament/?id=${t.id}'">
              <div class="row">${CA.feeTag(t)}${CA.badge(t.status)}${t.registration_open ? '<span class="tag t-free">Open</span>' : ""}${editable ? `<button type="button" class="btn s right" data-edit-max="${t.id}" onclick="event.stopPropagation()">Edit squads</button>` : ""}</div>
              <h3>${CA.esc(t.name)}</h3>
              <div class="mut sm">
                ${CA.FORMAT[t.format] || CA.esc(t.format)}<br>
                Strength: <b>${CA.esc(t.strength_bracket_label || "Any strength (1,000 - 3,500)")}</b> · ${CA.esc(CA.audience(t))}
              </div>
              <div>
                <div class="row sm mut" style="justify-content:space-between">
                  <span>${t.registered}/${t.max_players} squads</span>
                  <span>${t.status === "registration" ? "closes in " + CA.countdown(t.registration_closes_at) : t.status === "upcoming" ? "opens in " + CA.countdown(t.registration_opens_at) : ""}</span>
                </div>
                <div class="bar" style="margin-top:6px"><i style="width:${Math.min(100, Math.round((t.registered / Math.max(1, t.max_players)) * 100))}%"></i></div>
              </div>
              ${t.fee_type === "paid"
                ? `<div class="sm mut">Pool: <b>${gross.toFixed(2)}</b> · Sys 10%: <b>${sysCut.toFixed(2)}</b> · 1st/2nd/3rd: <b>${p1}/${p2}/${p3}</b></div>`
                : (t.prize ? `<div class="sm">🏆 ${CA.esc(t.prize)}</div>` : `<div class="sm mut">Free entry competition</div>`)}
            </div>
          `;
        }).join("")
      : `<div class="card empty" style="grid-column:1/-1">No tournaments in this view yet. Click <b>+ New tournament</b> to create one.</div>`;

    CA.$$("[data-edit-max]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const t = list.find((item) => String(item.id) === String(btn.dataset.editMax));
        if (t) editSquadLimitModal(t);
      };
    });
  }

  function editSquadLimitModal(t) {
    const minAllowed = Math.max(4, Number(t.registered || 0));
    CA.modal(`
      <h2>Edit squad capacity</h2>
      <p class="mut sm" style="margin:6px 0 14px">
        <b>${CA.esc(t.name)}</b> · Currently registered: <b>${Number(t.registered || 0)}</b>
      </p>
      <form id="maxForm">
        <div class="fld">
          <label>Maximum squads (increase if more join, lower if fewer join; min ${minAllowed}, max 64)</label>
          <input type="number" name="max_players" min="${minAllowed}" max="64" value="${Number(t.max_players || 16)}" required>
        </div>
        <button class="btn p" style="width:100%" type="submit">Save squad limit</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#maxForm", m);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const nextMax = Number(new FormData(f).get("max_players"));
        if (!Number.isInteger(nextMax) || nextMax < minAllowed || nextMax > 64) {
          return CA.toast(`Enter a whole number between ${minAllowed} and 64.`, true);
        }
        const payload = {
          name: t.name,
          description: t.description ?? null,
          format: t.format === "uefa_knockout" ? "groups_knockout" : "league",
          fee_type: t.fee_type || "free",
          entry_fee: t.fee_type === "paid" ? Number(t.entry_fee || 0) : 0,
          system_fee_pct: Number(t.system_fee_pct ?? 10),
          prize_first_pct: Number(t.prize_first_pct ?? 50),
          prize_second_pct: Number(t.prize_second_pct ?? 30),
          prize_third_pct: Number(t.prize_third_pct ?? 20),
          prize: t.prize ?? null,
          universities: Array.isArray(t.allowed_universities) ? t.allowed_universities : [],
          smart_assist_filter: t.assist_rule === "smart_assist_only" ? "yes" : (t.assist_rule === "non_smart_assist" ? "no" : "any"),
          strength_bracket: t.strength_bracket || "any",
          registration_opens_at: t.registration_opens_at,
          registration_closes_at: t.registration_closes_at,
          max_players: nextMax,
          start_date: t.start_date || null,
          group_count: Number(t.group_count || 4),
          advance_per_group: Number(t.advance_per_group || 2),
          third_place: t.third_place !== false,
        };
        if (await CA.action(() => CA.api(`/admin/tournaments/${t.id}`, { method: "PATCH", body: payload }), "Squad limit updated")) {
          close();
          await load();
        }
      };
    });
  }

  const load = async () => {
    list = await CA.api("/admin/tournaments");
    renderList();
  };

  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

  function form() {
    const now = new Date(), end = new Date(now.getTime() + 7 * 864e5);
    CA.modal(`
      <h2>New tournament</h2>
      <form id="f">
        <div class="fld"><label>Name</label><input name="name" required minlength="3" placeholder="e.g. Inter-Varsity Cup 2026"></div>
        <div class="f2">
          <div class="fld"><label>Format</label><select name="format"><option value="league">League - home &amp; away table (postpone w/ duration allowed)</option><option value="groups_knockout">Groups + knockout (UEFA style - no duration postpone)</option></select></div>
          <div class="fld"><label>Max squads (4-64)</label><input type="number" name="max_players" min="4" max="64" value="16" required></div>
        </div>
        <div id="gopt" class="f2" style="display:none">
          <div class="fld"><label>Number of groups</label><select name="group_count"><option>2</option><option selected>4</option><option>8</option></select></div>
          <div class="fld"><label>Advance per group</label><select name="advance_per_group"><option>1</option><option selected>2</option><option>4</option></select></div>
        </div>
        <div class="f2">
          <div class="fld"><label>Collective strength bracket</label>
            <select name="strength_bracket">
              ${STRENGTH_OPTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}
            </select>
          </div>
          <div class="fld"><label>Smart Assist rule</label>
            <select name="smart_assist_filter">
              <option value="any">Everyone (Smart Assist &amp; non-Smart Assist)</option>
              <option value="yes">Smart Assist users only</option>
              <option value="no">Non-Smart-Assist only</option>
            </select>
          </div>
        </div>
        <div class="f2">
          <div class="fld"><label>Registration opens</label><input type="datetime-local" name="registration_opens_at" value="${local(now)}" required></div>
          <div class="fld"><label>Registration closes</label><input type="datetime-local" name="registration_closes_at" value="${local(end)}" required></div>
        </div>
        <div class="f2">
          <div class="fld"><label>Entry type</label><select name="fee_type"><option value="free">Free entry</option><option value="paid">Paid entry (pay before joining)</option></select></div>
          <div class="fld" id="feew" style="display:none"><label>Entry fee per squad</label><input type="number" name="entry_fee" min="0" step="any" value="100"></div>
        </div>
        <div id="poolBox" class="pool-box" style="display:none">
          <div class="sm"><b>Prize &amp; System Split Preview</b> (based on max squads · 10% kept by system, 90% split across 1st, 2nd &amp; 3rd)</div>
          <div class="pool-grid">
            <div class="pool-cell"><b id="pvGross">0.00</b><span>Total Pool</span></div>
            <div class="pool-cell"><b id="pvSys">0.00</b><span>System (10%)</span></div>
            <div class="pool-cell"><b id="pv1">0.00</b><span>1st Place (50% of 90%)</span></div>
            <div class="pool-cell"><b id="pv2">0.00</b><span>2nd Place (30% of 90%)</span></div>
            <div class="pool-cell"><b id="pv3">0.00</b><span>3rd Place (20% of 90%)</span></div>
          </div>
        </div>
        <div class="f2">
          <div class="fld"><label>Earliest start date (optional)</label><input type="date" name="start_date"></div>
          <div class="fld"><label>Universities (comma separated - empty = all)</label><input name="universities" placeholder="Any university name, comma separated"></div>
        </div>
        <div class="fld"><label>Prize / Competition rules note</label><input name="prize" placeholder="Optional trophy / payout note"></div>
        <div class="fld"><label>Description &amp; rules</label><textarea name="description" rows="2"></textarea></div>
        <label class="chk fld" id="tp" style="display:none"><input type="checkbox" name="third_place" checked> Third-place play-off</label>
        <button class="btn p" style="width:100%">Create tournament</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#f", m);
      const calcPreview = () => {
        const isPaid = f.fee_type.value === "paid";
        CA.$("#feew", m).style.display = isPaid ? "block" : "none";
        CA.$("#poolBox", m).style.display = isPaid ? "block" : "none";
        CA.$("#gopt", m).style.display = f.format.value === "groups_knockout" ? "grid" : "none";
        CA.$("#tp", m).style.display = f.format.value === "league" ? "none" : "flex";
        if (isPaid) {
          const fee = Math.max(0, +f.entry_fee.value || 0);
          const squads = Math.max(1, +f.max_players.value || 4);
          const gross = fee * squads;
          const sys = +(gross * 0.1).toFixed(2);
          const dist = +(gross - sys).toFixed(2);
          const p1 = +(dist * 0.5).toFixed(2);
          const p2 = +(dist * 0.3).toFixed(2);
          const p3 = +(dist - p1 - p2).toFixed(2);
          CA.$("#pvGross", m).textContent = gross.toFixed(2);
          CA.$("#pvSys", m).textContent = sys.toFixed(2);
          CA.$("#pv1", m).textContent = p1.toFixed(2);
          CA.$("#pv2", m).textContent = p2.toFixed(2);
          CA.$("#pv3", m).textContent = p3.toFixed(2);
        }
      };
      f.format.onchange = f.fee_type.onchange = f.entry_fee.oninput = f.max_players.oninput = calcPreview;
      calcPreview();

      f.onsubmit = async (e) => {
        e.preventDefault();
        const rawUnis = f.universities.value.split(",").map(normalizeUniversity).filter(Boolean);
        const seen = new Set();
        const unis = rawUnis.filter((u) => {
          const k = u.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        const b = Object.fromEntries(new FormData(f));
        Object.assign(b, {
          max_players: +b.max_players,
          group_count: +b.group_count,
          advance_per_group: +b.advance_per_group,
          entry_fee: b.fee_type === "paid" ? (+b.entry_fee || 0) : 0,
          system_fee_pct: 10,
          prize_first_pct: 50,
          prize_second_pct: 30,
          prize_third_pct: 20,
          third_place: f.third_place.checked,
          universities: unis,
          registration_opens_at: new Date(b.registration_opens_at).toISOString(),
          registration_closes_at: new Date(b.registration_closes_at).toISOString(),
          start_date: b.start_date || null,
        });
        if (await CA.action(() => CA.api("/admin/tournaments", { method: "POST", body: b }), "Tournament created")) {
          close();
          load();
        }
      };
    });
  }

  CA.$$("#ftabs button").forEach((btn) => {
    btn.onclick = () => {
      filterTab = btn.dataset.ft;
      CA.$$("#ftabs button").forEach((b) => b.classList.toggle("on", b === btn));
      renderList();
    };
  });
  CA.$("#new").onclick = form;
  await load().catch((e) => CA.toast(e.message, true));
  if (CA.qs("new")) form();
  CA.live(["tournaments_changed", "registrations_changed"], () => load().catch(() => {}));
})();