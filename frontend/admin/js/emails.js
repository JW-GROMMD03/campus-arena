(async () => {
  await Admin.init("emails");
  const app = CA.$("#app");

  async function loadLogs() {
    const logs = await CA.api("/admin/emails/logs").catch(() => []);
    const box = CA.$("#logsBox");
    if (!box) return;
    box.innerHTML = logs.length
      ? `<div class="scroll card" style="padding:0"><table class="tbl"><tr><th>Subject</th><th>Recipients</th><th>Sent By</th><th>When</th></tr>${logs.map((l) => `
          <tr>
            <td><b>${CA.esc(l.subject)}</b><div class="mut sm">${CA.esc(l.body_preview || "")}</div></td>
            <td>${l.recipient_count} (${CA.esc(l.recipient_mode)})</td>
            <td class="sm">${CA.esc(l.admin_name || "Admin")}</td>
            <td class="sm">${CA.fmtDT(l.created_at)}</td>
          </tr>`).join("")}</table></div>`
      : '<div class="card empty">No emails sent yet.</div>';
  }

  app.innerHTML = `
    <div class="head">
      <div><h1>Send Emails to Users</h1><div class="mut sm">Broadcast tournament updates, reminders, or notices to players</div></div>
    </div>

    <div class="card" style="max-width:740px">
      <form id="mailForm">
        <div class="fld">
          <label for="modeSel">Audience</label>
          <select id="modeSel" name="recipient_mode">
            <option value="all_active">All active users</option>
            <option value="specific">Specific email address(es)</option>
          </select>
        </div>

        <div class="fld" id="specificWrap" style="display:none">
          <label for="emailsInp">Recipient emails (comma separated)</label>
          <input id="emailsInp" name="emails_raw" placeholder="player1@example.com, player2@example.com">
        </div>

        <div class="fld">
          <label for="subjInp">Subject</label>
          <input id="subjInp" name="subject" required maxlength="200" placeholder="e.g. Matchday Fixtures & Collective Strength Rules">
        </div>

        <div class="fld">
          <label for="msgInp">Message</label>
          <textarea id="msgInp" name="message" rows="5" required maxlength="5000" placeholder="Write your message to players..."></textarea>
        </div>

        <button class="btn p" id="sendBtn" type="submit">Send email</button>
      </form>
    </div>

    <h2 style="margin:24px 0 12px">Recent Email History</h2>
    <div id="logsBox"></div>
  `;

  const modeSel = CA.$("#modeSel");
  modeSel.onchange = () => {
    CA.$("#specificWrap").style.display = modeSel.value === "specific" ? "block" : "none";
  };

  CA.$("#mailForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = CA.$("#sendBtn");
    btn.disabled = true;
    try {
      const emails = modeSel.value === "specific"
        ? CA.$("#emailsInp").value.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
      const res = await CA.api("/admin/emails/send", {
        method: "POST",
        body: {
          recipient_mode: modeSel.value,
          emails,
          subject: CA.$("#subjInp").value.trim(),
          message: CA.$("#msgInp").value.trim(),
        },
      });
      CA.toast(`Dispatched to ${res.sent_count} recipient(s)`);
      CA.$("#mailForm").reset();
      modeSel.onchange();
      loadLogs();
    } catch (err) {
      CA.toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  };

  await loadLogs();
})();