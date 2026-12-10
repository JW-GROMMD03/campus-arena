/* Admin shell: auth guard + sidebar. Pages call Admin.init(active). */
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
};