(async () => {
  await Admin.init("finances");
  const app = CA.$("#app");

  async function load() {
    const data = await CA.api("/admin/finances");
    const s = data.summary || { total_generated: 0, total_system_retained: 0, total_awarded: 0 };
    const ts = data.tournaments || [];
    const ps = data.payouts || [];

    app.innerHTML = `
      <div class="head">
        <div><h1>Finances &amp; Winner Receipts</h1><div class="mut sm">Funds generated, 10% system retention, rewards issued &amp; winner receipts</div></div>
      </div>

      <div class="grid g3">
        <div class="card stat"><b>${Number(s.total_generated).toFixed(2)}</b><span>Total Funds Generated</span><div class="sm mut">Across all paid tournament pools</div></div>
        <div class="card stat"><b>${Number(s.total_system_retained).toFixed(2)}</b><span>System Retained (10%)</span><div class="sm mut">Platform share accumulated</div></div>
        <div class="card stat"><b class="win">${Number(s.total_awarded).toFixed(2)}</b><span>Rewards Issued to Winners</span><div class="sm mut">1st, 2nd &amp; 3rd place payouts</div></div>
      </div>

      <h2 style="margin:24px 0 12px">Tournament Pools &amp; Splits</h2>
      <div class="scroll card" style="padding:0">
        <table class="tbl">
          <tr><th>Tournament</th><th>Type / Fee</th><th>Strength</th><th>Squads</th><th>Gross Pool</th><th>System (10%)</th><th>1st / 2nd / 3rd</th><th>Status</th></tr>
          ${ts.map((t) => `
            <tr>
              <td><b>${CA.esc(t.title)}</b><div class="mut sm">${CA.esc(CA.FORMAT[t.format] || t.format)}</div></td>
              <td>${t.entry_type === "paid" ? `<span class="tag t-paid">Paid · ${Number(t.entry_fee).toFixed(2)}</span>` : `<span class="tag t-free">Free</span>`}</td>
              <td class="sm">${CA.esc(t.strength_bracket)}</td>
              <td class="n">${t.paid_squads}</td>
              <td><b>${Number(t.gross_pool).toFixed(2)}</b></td>
              <td>${Number(t.system_retained).toFixed(2)}</td>
              <td class="sm">${Number(t.first_place).toFixed(2)} / ${Number(t.second_place).toFixed(2)} / ${Number(t.third_place).toFixed(2)}</td>
              <td>${CA.badge(t.status)}</td>
            </tr>
          `).join("") || '<tr><td colspan="8" class="empty">No tournaments recorded yet.</td></tr>'}
        </table>
      </div>

      <h2 style="margin:24px 0 12px">Winner Receipts (Who Won What &amp; In Which Competition)</h2>
      <div class="scroll card" style="padding:0">
        <table class="tbl">
          <tr><th>Winner &amp; Squad</th><th>Tournament / League</th><th>Place</th><th>Awarded</th><th>Status</th><th>Action</th></tr>
          ${ps.map((p) => `
            <tr>
              <td><b>${CA.esc(p.recipient_name)}</b><div class="mut sm">${CA.esc(p.squad_name)}${p.recipient_email ? " · " + CA.esc(p.recipient_email) : ""}</div></td>
              <td><b>${CA.esc(p.tournament_title)}</b><div class="mut sm">${CA.esc(CA.FORMAT[p.tournament_format] || p.tournament_format)}</div></td>
              <td><span class="tag t-active">#${p.placement}</span></td>
              <td><b>${Number(p.awarded_amount).toFixed(2)}</b></td>
              <td>${p.payout_status === "paid" ? '<span class="tag t-free">Paid</span>' : '<span class="tag t-paid">Recorded</span>'}</td>
              <td>${p.payout_status !== "paid" ? `<button class="btn s p" data-paid="${p.id}">Mark paid</button>` : '<span class="mut sm">Settled</span>'}</td>
            </tr>
          `).join("") || '<tr><td colspan="6" class="empty">Winner receipts appear here as paid tournaments complete.</td></tr>'}
        </table>
      </div>
    `;

    CA.$$("[data-paid]").forEach((btn) => {
      btn.onclick = () => CA.action(async () => {
        await CA.api(`/admin/finances/payouts/${btn.dataset.paid}/mark-paid`, { method: "POST" });
        load();
      }, "Receipt marked as paid");
    });
  }

  CA.loading(app);
  await load().catch((e) => CA.toast(e.message, true));
})();