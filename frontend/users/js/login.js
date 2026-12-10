(async () => {
  await Shell.init();
  if (Shell.getToken()) {
    location.href = "/users/dashboard/";
    return;
  }

  const params = new URLSearchParams(location.search);
  const nextParam = params.get("next") || "";
  const safeNext = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/users/dashboard/";

  const app = CA.$("#app");
  let resetEmail = "";
  let cooldownTimer = null;

  function startCooldown(btn, baseLabel, seconds = 30) {
    if (!btn) return;
    if (cooldownTimer) clearInterval(cooldownTimer);
    let left = seconds;
    btn.disabled = true;
    btn.textContent = `${baseLabel} (${left}s)`;
    cooldownTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(cooldownTimer);
        btn.disabled = false;
        btn.textContent = baseLabel;
      } else {
        btn.textContent = `${baseLabel} (${left}s)`;
      }
    }, 1000);
  }

  function renderLogin() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    app.innerHTML = `<div class="auth"><div class="card">
      <h1>Log in</h1>
      <p class="mut" style="margin:6px 0 18px">Sign in to Campus Arena.</p>
      <form id="f" novalidate>
        <div class="fld"><label>Email</label><input type="email" name="email" value="${CA.esc(resetEmail)}" required autocomplete="email"></div>
        <div class="fld"><label>Password</label><input type="password" name="password" required minlength="8" autocomplete="current-password"></div>
        <button class="btn p" style="width:100%" id="go" type="submit">Log in</button>
      </form>
      <div class="auth-links-row">
        <button type="button" class="auth-link-btn" id="fg">Forgot password</button>
        <a href="/register/" class="auth-link-btn" style="color:var(--acc)">Create account</a>
      </div>
      <div class="ca-security-banner">
        <strong>Konami Security Notice</strong>
        Never enter Konami IDs, passwords, or transfer codes.
      </div>
    </div></div>`;

    const emailInput = () => String(CA.$("[name=email]")?.value || "").trim().toLowerCase();

    CA.$("#f").onsubmit = async (e) => {
      e.preventDefault();
      const gate = Shell.guardAction("login_submit", 6, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }

      const b = CA.$("#go");
      const em = emailInput();
      const pw = String(CA.$("[name=password]")?.value || "");
      if (!em || pw.length < 8) {
        return CA.toast("Enter email and password.", true);
      }

      b.disabled = true;
      try {
        const r = await CA.api("/auth/login", { method: "POST", body: { email: em, password: pw } });
        Shell.saveSession({
          access_token: r.access_token,
          refresh_token: r.refresh_token,
          profile: r.profile,
        });
        location.href = safeNext;
      } catch (err) {
        CA.toast(err.message || "Sign-in failed.", true);
        b.disabled = false;
      }
    };

    CA.$("#fg").onclick = async (e) => {
      e.preventDefault();
      const em = emailInput();
      if (!em || !em.includes("@")) return CA.toast("Enter email first.", true);
      const gate = Shell.guardAction("forgot_otp", 3, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }

      try {
        const resp = await CA.api("/auth/reset-otp", {
          method: "POST",
          body: { email: em, channel: "email_otp" },
        }).catch(() => CA.api("/auth/forgot", { method: "POST", body: { email: em, channel: "email_otp" } }));
        resetEmail = em;
        CA.toast(resp.message || "OTP sent.");
        renderResetOtpStep(em);
      } catch (err) {
        CA.toast(err.message || "Could not send OTP.", true);
      }
    };
  }

  function renderResetOtpStep(email) {
    app.innerHTML = `<div class="auth" style="max-width:460px"><div class="card">
      <h1>Reset password</h1>
      <p class="mut" style="margin:6px 0 14px">Enter the OTP sent to <b>${CA.esc(email)}</b>.</p>
      <form id="resetOtpForm" novalidate>
        <div class="fld"><label>6-Digit OTP</label><input name="otp" inputmode="numeric" pattern="^[0-9]{4,8}$" maxlength="8" required autocomplete="one-time-code"></div>
        <div class="fld"><label>New password (min 8 chars)</label><input type="password" name="new_password" required minlength="8" maxlength="128" autocomplete="new-password"></div>
        <button class="btn p" style="width:100%;margin-top:8px" id="resetGoBtn" type="submit">Update password</button>
      </form>
      <div class="ca-spam-red">If you do not see it, check your spam folder.</div>
      <div class="row sm" style="margin-top:12px;justify-content:space-between">
        <button class="btn s" id="resendResetBtn" type="button" disabled>Resend OTP (30s)</button>
        <a href="#" id="backToLogin" style="color:var(--acc)">Back to login</a>
      </div>
      <div class="ca-security-banner">
        <strong>Konami Security Notice</strong>
        Resets your Campus Arena password only.
      </div>
    </div></div>`;

    const resendResetBtn = CA.$("#resendResetBtn");
    startCooldown(resendResetBtn, "Resend OTP", 30);

    resendResetBtn.onclick = async () => {
      const gate = Shell.guardAction("forgot_otp", 3, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }
      try {
        const resp = await CA.api("/auth/reset-otp", {
          method: "POST",
          body: { email, channel: "email_otp" },
        }).catch(() => CA.api("/auth/forgot", { method: "POST", body: { email, channel: "email_otp" } }));
        CA.toast(resp.message || "OTP sent.");
        startCooldown(resendResetBtn, "Resend OTP", 30);
      } catch (err) {
        CA.toast(err.message || "Resend failed.", true);
      }
    };

    CA.$("#backToLogin").onclick = (e) => {
      e.preventDefault();
      renderLogin();
    };

    CA.$("#resetOtpForm").onsubmit = async (e) => {
      e.preventDefault();
      const gate = Shell.guardAction("reset_confirm", 5, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }

      const btn = CA.$("#resetGoBtn");
      const fd = new FormData(e.target);
      const otp = String(fd.get("otp") || "").trim();
      const new_password = String(fd.get("new_password") || "");
      if (!/^[0-9]{4,8}$/.test(otp) || new_password.length < 8) {
        return CA.toast("Enter a valid OTP and password (8+ chars).", true);
      }

      btn.disabled = true;
      try {
        const res = await CA.api("/auth/reset-password/confirm", {
          method: "POST",
          body: { email, otp, new_password },
        });
        CA.toast(res.message || "Password updated.");
        renderLogin();
      } catch (err) {
        CA.toast(err.message || "Reset failed.", true);
        btn.disabled = false;
      }
    };
  }

  renderLogin();
})();