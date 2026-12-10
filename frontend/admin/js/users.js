(async () => {
  await Admin.init("users");
  const app = CA.$("#app");
  let state = { q: "", status: "", page: 1, size: 25, total: 0, items: [] };

  app.innerHTML = `
    <div class="head">
      <div>
        <h1>Users</h1>
        <div class="mut sm">Manage players, admins, account status &amp; contact details</div>
      </div>
      <div class="row right" style="padding-right:46px">
        <button class="btn p" id="addBtn">+ Add user</button>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="f2">
        <div>
          <label for="qInp">Search</label>
          <input id="qInp" type="search" placeholder="Search name, email, phone, university..." value="${CA.esc(state.q)}">
        </div>
        <div>
          <label for="stSel">Status</label>
          <select id="stSel">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="disqualified">Disqualified</option>
          </select>
        </div>
      </div>
    </div>

    <div id="tableWrap"></div>
    <div class="row" id="pager" style="margin-top:14px;justify-content:space-between"></div>
  `;

  function renderTable() {
    const wrap = CA.$("#tableWrap");
    if (!state.items.length) {
      wrap.innerHTML = '<div class="card empty">No matching users found.</div>';
      CA.$("#pager").innerHTML = "";
      return;
    }

    wrap.innerHTML = `
      <div class="scroll card" style="padding:0">
        <table class="tbl">
          <thead>
            <tr>
              <th>User</th>
              <th>Contact</th>
              <th>University</th>
              <th>Role</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${state.items.map((u) => `
              <tr>
                <td>
                  <b>${CA.esc(u.full_name || "-")}</b>
                  <div class="mut sm">Joined ${CA.fmtDate(u.created_at)}</div>
                </td>
                <td>
                  <div>${CA.esc(u.email || "-")}</div>
                  <div class="mut sm">${CA.esc(u.phone || u.phone_number || "-")}</div>
                </td>
                <td>${CA.esc(u.university || "-")}</td>
                <td><span class="tag ${u.role === "admin" ? "t-paid" : "t-scheduled"}">${CA.esc(u.role || "player")}</span></td>
                <td>
                  ${CA.badge(u.status || "active")}
                  ${u.status_reason ? `<div class="mut sm">${CA.esc(u.status_reason)}</div>` : ""}
                </td>
                <td>
                  <div class="row" style="gap:6px">
                    <button class="btn s" data-edit="${CA.esc(u.id)}">Edit</button>
                    <button class="btn s" data-st="${CA.esc(u.id)}">Status</button>
                    <button class="btn s d" data-del="${CA.esc(u.id)}">Delete</button>
                  </div>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    const maxPage = Math.max(1, Math.ceil(state.total / state.size));
    CA.$("#pager").innerHTML = `
      <span class="mut sm">${state.total} user(s) · page ${state.page}/${maxPage}</span>
      <div class="row">
        <button class="btn s" id="prevPg" ${state.page <= 1 ? "disabled" : ""}>← Prev</button>
        <button class="btn s" id="nextPg" ${state.page >= maxPage ? "disabled" : ""}>Next →</button>
      </div>
    `;
    const prev = CA.$("#prevPg"), next = CA.$("#nextPg");
    if (prev) prev.onclick = () => { state.page = Math.max(1, state.page - 1); load(); };
    if (next) next.onclick = () => { state.page = Math.min(maxPage, state.page + 1); load(); };

    CA.$$("[data-edit]").forEach((b) => {
      const u = state.items.find((x) => x.id === b.dataset.edit);
      if (u) b.onclick = () => openEditModal(u);
    });
    CA.$$("[data-st]").forEach((b) => {
      const u = state.items.find((x) => x.id === b.dataset.st);
      if (u) b.onclick = () => openStatusModal(u);
    });
    CA.$$("[data-del]").forEach((b) => {
      const u = state.items.find((x) => x.id === b.dataset.del);
      if (u) b.onclick = () => CA.confirmBox(
        `Delete ${u.full_name} (${u.email})? This cannot be undone.`,
        async () => {
          await CA.api(`/admin/users/${u.id}`, { method: "DELETE" });
          CA.toast("User deleted");
          load();
        },
        "Delete user"
      );
    });
  }

  function openAddModal() {
    CA.modal(`
      <h2>Add user</h2>
      <form id="addUserForm">
        <div class="f2">
          <div class="fld"><label>Full name</label><input name="full_name" required minlength="3"></div>
          <div class="fld"><label>Email</label><input type="email" name="email" required></div>
        </div>
        <div class="f2">
          <div class="fld"><label>Phone</label><input name="phone" required placeholder="0700000000"></div>
          <div class="fld"><label>University</label><input name="university" required placeholder="Kirinyaga University"></div>
        </div>
        <div class="f2">
          <div class="fld"><label>Password (min 8 chars)</label><input type="password" name="password" required minlength="8"></div>
          <div class="fld"><label>Role</label><select name="role"><option value="player">Player</option><option value="admin">Admin</option></select></div>
        </div>
        <button class="btn p" style="width:100%" type="submit">Create user</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#addUserForm", m);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(f));
        if (await CA.action(() => CA.api("/admin/users", { method: "POST", body }), "User added")) {
          close();
          load();
        }
      };
    });
  }

  function openEditModal(u) {
    CA.modal(`
      <h2>Edit user</h2>
      <form id="editUserForm">
        <div class="f2">
          <div class="fld"><label>Full name</label><input name="full_name" value="${CA.esc(u.full_name || "")}" required></div>
          <div class="fld"><label>Phone</label><input name="phone" value="${CA.esc(u.phone || u.phone_number || "")}" required></div>
        </div>
        <div class="f2">
          <div class="fld"><label>University</label><input name="university" value="${CA.esc(u.university || "")}" required></div>
          <div class="fld"><label>Role</label><select name="role"><option value="player" ${u.role === "player" ? "selected" : ""}>Player</option><option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option></select></div>
        </div>
        <button class="btn p" style="width:100%" type="submit">Save changes</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#editUserForm", m);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(f));
        if (await CA.action(() => CA.api(`/admin/users/${u.id}`, { method: "PATCH", body }), "User updated")) {
          close();
          load();
        }
      };
    });
  }

  function openStatusModal(u) {
    CA.modal(`
      <h2>Update status · ${CA.esc(u.full_name)}</h2>
      <form id="stUserForm">
        <div class="fld">
          <label>Status</label>
          <select name="status">
            <option value="active" ${u.status === "active" ? "selected" : ""}>Active</option>
            <option value="suspended" ${u.status === "suspended" ? "selected" : ""}>Suspended</option>
            <option value="disqualified" ${u.status === "disqualified" ? "selected" : ""}>Disqualified</option>
          </select>
        </div>
        <div class="fld">
          <label>Reason (optional)</label>
          <input name="reason" value="${CA.esc(u.status_reason || "")}" placeholder="Reason for suspension or disqualification">
        </div>
        <button class="btn p" style="width:100%" type="submit">Update status</button>
      </form>
    `, (m, close) => {
      const f = CA.$("#stUserForm", m);
      f.onsubmit = async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(f));
        if (await CA.action(() => CA.api(`/admin/users/${u.id}/status`, { method: "POST", body }), "Status updated")) {
          close();
          load();
        }
      };
    });
  }

  async function load() {
    CA.loading(CA.$("#tableWrap"), 2);
    const params = new URLSearchParams({
      q: state.q,
      status: state.status,
      page: String(state.page),
      size: String(state.size),
    });
    const res = await CA.api(`/admin/users?${params.toString()}`);
    state.items = res.items || [];
    state.total = res.total ?? state.items.length;
    renderTable();
  }

  CA.$("#qInp").oninput = CA.debounce((e) => {
    state.q = e.target.value.trim();
    state.page = 1;
    load();
  }, 300);
  CA.$("#stSel").onchange = (e) => {
    state.status = e.target.value;
    state.page = 1;
    load();
  };
  CA.$("#addBtn").onclick = openAddModal;

  await load().catch((e) => CA.toast(e.message, true));
  CA.live(["users_changed"], () => load().catch(() => {}));
})();