/* Admin shell: auth guard, sidebar, and End League with Draw modal. Pages call Admin.init(active). */
const Admin = {
  base: CA.ADMIN_BASE,
  async init(active) {
    const me = await CA.requireAuth(true), B = this.base;
    const L = (p, k, i, l) => `<a href="${B}/${p}/" class="${active === k ? "on" : ""}">${i}&nbsp; ${l}</a>`;
    CA.$("#side").innerHTML = `
      <div class="brand" style="padding:6px 10px 18px"><i>🛡️</i>Control Room</div>
      ${L("dashboard", "dashboard", "📊", "Dashboard")}
      ${L("tournaments", "tournaments", "🏆", "Tournaments")}
      ${L("finances", "finances", "💰", "Finances &amp; Receipts")}
      ${L("emails", "emails", "✉️", "Emails")}
      ${L("users", "users", "👥", "Users")}
      <div class="grow"></div>
      <div class="row sm mut" style="padding:8px 12px"><span class="live"></span>${CA.esc(me.full_name)}</div>
      <a href="#" id="out">⎋&nbsp; Sign out</a>
    `;
    CA.$("#out").onclick = (e) => { e.preventDefault(); CA.logout(); };
    if (!CA.$("#mb")) {
      document.body.insertAdjacentHTML("beforeend", '<button class="btn burger" id="mb" style="position:fixed;top:10px;right:10px;z-index:55" aria-label="Toggle menu">☰</button>');
    }
    CA.$("#mb").onclick = () => CA.$("#side").classList.toggle("open");
    CA.live(["__none__"], () => {});
    return me;
  },

  endLeagueButton(t, extraAttrs = "") {
    if (!t || !["registration", "ongoing", "in_progress", "registration_open", "registration_closed"].includes(t.status)) {
      return "";
    }
    return `<button class="btn s" data-end-league="${CA.esc(t.id)}" type="button" ${extraAttrs}>🏁 End League</button>`;
  },

  openEndLeagueModal(t, onDone) {
    const title = t.name || t.title || "League";
    const options = [
      { value: "none", label: "None — End now & award #1 winner badge" },
      { value: "2", label: "Top 2 — Single game (2 matches/day)" },
      { value: "4", label: "Top 4 — Single round-robin (2 matches/day, #4 stays #4)" },
      { value: "6", label: "Top 6 — Single round-robin (2 matches/day, #6 stays #6)" },
      { value: "8", label: "Top 8 — Single round-robin (2 matches/day, #8 stays #8)" },
    ];
    CA.modal(
      `<h2>End league: ${CA.esc(title)}</h2>
       <p class="mut sm">Remaining non-draw fixtures are cancelled so non-selected squads stay where they are. Selected squads continue with their current points.</p>
       <form id="endLeagueForm" style="margin-top:12px">
         <div class="fld">
           <label for="endLeagueDrawSize">How many teams to put on a draw?</label>
           <select id="endLeagueDrawSize" name="draw_size">
             ${options.map((o) => `<option value="${o.value}">${CA.esc(o.label)}</option>`).join("")}
           </select>
         </div>
         <div class="row" style="margin-top:14px;gap:10px">
           <button class="btn p" id="endLeagueSubmit" type="submit">Apply End League</button>
         </div>
       </form>`,
      (modalEl, close) => {
        const form = CA.$("#endLeagueForm", modalEl);
        form.onsubmit = async (e) => {
          e.preventDefault();
          const chosen = CA.$("#endLeagueDrawSize", modalEl).value;
          const payload = { draw_size: chosen === "none" ? "none" : Number(chosen) };
          const btn = CA.$("#endLeagueSubmit", modalEl);
          if (btn) btn.disabled = true;
          try {
            await CA.api(`/admin/tournaments/${encodeURIComponent(t.id)}/end-league`, {
              method: "POST",
              body: payload,
            });
            close();
            CA.toast(chosen === "none" ? "League ended & winner crowned" : `End-league draw created for top ${chosen}`);
            if (typeof onDone === "function") await onDone();
          } catch (err) {
            CA.toast(err.message, true);
            if (btn) btn.disabled = false;
          }
        };
      }
    );
  },
};