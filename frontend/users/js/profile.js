(async () => {
  const me = await Shell.init({ auth: true, active: "profile" });
  if (!me) return;

  CA.$("#app").innerHTML = `<div class="head"><h1>My profile</h1></div><div class="grid g2"><form class="card" id="f" novalidate><h3 style="margin-bottom:14px">Details</h3>
    <div class="fld"><label>Full name</label><input name="full_name" value="${CA.esc(me.full_name)}" required minlength="3" maxlength="120"></div><div class="fld"><label>University</label><input name="university" value="${CA.esc(me.university)}" required minlength="2" maxlength="140"></div>
    <button class="btn p" type="submit">Save changes</button></form>
    <div class="card col"><h3>Account</h3><div class="sm"><span class="mut">Email</span><br>${CA.esc(me.email)} <span class="tag t-free">${me.email_verified ? "verified" : "unverified"}</span></div><div class="sm"><span class="mut">Phone</span><br>${CA.esc(me.phone)}</div>
    <div class="sm"><span class="mut">Status</span><br>${CA.badge(me.status)}</div><div class="sm"><span class="mut">Member since</span><br>${CA.fmtDate(me.created_at, { year: "numeric", month: "long", day: "numeric" })}</div>
    <p class="mut sm">Email and phone are locked for fairness - contact the organisers to change them.</p><button class="btn d" id="out" type="button" style="align-self:flex-start">Log out</button></div></div>`;

  CA.$("#out").onclick = () => Shell.logout("/login/");
  CA.$("#f").onsubmit = async (e) => {
    e.preventDefault();
    const gate = Shell.guardAction("profile_update", 8, 60000);
    if (!gate.allowed) return CA.toast(`Wait ${gate.retrySec}s before saving again.`, true);
    const f = e.target;
    const full_name = String(f.full_name.value || "").trim();
    const university = String(f.university.value || "").trim();
    if (full_name.length < 3 || university.length < 2) {
      return CA.toast("Enter a valid name and university.", true);
    }
    const p = await CA.action(() => CA.api("/me", { method: "PATCH", body: { full_name, university } }), "Profile updated");
    if (p) Shell.saveSession({ profile: p });
  };
})();