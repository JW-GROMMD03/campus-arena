(async () => {
  await Shell.init();
  if (Shell.getToken()) {
    location.href = "/users/dashboard/";
    return;
  }

  function normalizeUniversity(raw) {
    const cleaned = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (!cleaned) return "";
    return cleaned
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  const app = CA.$("#app");
  let pendingEmail = "";
  let cooldownTimer = null;

  function renderForm() {
    app.innerHTML = `<div class="auth" style="max-width:540px"><div class="card">
      <h1>Create account</h1>
      <p class="mut" style="margin:6px 0 18px">Verify your email with a 6-digit OTP.</p>
      <form id="f" novalidate>
        <div class="fld"><label>Full name</label><input name="full_name" required minlength="3" maxlength="120" autocomplete="name"></div>
        <div class="f2">
          <div class="fld"><label>Email</label><input type="email" name="email" required maxlength="160" autocomplete="email"></div>
          <div class="fld"><label>Phone number</label><input name="phone" required pattern="^\\+?[0-9\\s\\-]{7,20}$" placeholder="+254712345678" autocomplete="tel"></div>
        </div>
        <div class="fld"><label>University</label><input name="university" required minlength="2" maxlength="140" placeholder="Enter your university name"></div>
        <div class="fld"><label>Password (min 8 chars)</label><input type="password" name="password" required minlength="8" maxlength="128" autocomplete="new-password"></div>
        <div class="ca-security-banner">
          <strong>Konami Security Notice</strong>
          Never enter Konami IDs, passwords, or transfer codes.
        </div>
        <button class="btn p" style="width:100%;margin-top:12px" id="go" type="submit">Send OTP</button>
      </form>
      <p class="center sm mut" style="margin-top:16px">Have an account? <a href="/login/" style="color:var(--acc)">Log in</a></p>
    </div></div>`;

    CA.$("#f").onsubmit = async (e) => {
      e.preventDefault();
      const gate = Shell.guardAction("register_submit", 4, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }

      const f = e.target;
      const b = CA.$("#go");
      const raw = Object.fromEntries(new FormData(f));
      const payload = {
        full_name: String(raw.full_name || "").trim(),
        email: String(raw.email || "").trim().toLowerCase(),
        phone: String(raw.phone || "").trim(),
        university: normalizeUniversity(raw.university),
        password: String(raw.password || ""),
        verification_channel: "email_otp",
      };

      if (payload.full_name.length < 3 || payload.password.length < 8) {
        return CA.toast("Enter valid name and password (8+ chars).", true);
      }
      if (!payload.university) {
        return CA.toast("Enter your university.", true);
      }

      b.disabled = true;
      try {
        const r = await CA.api("/auth/register", { method: "POST", body: payload });
        pendingEmail = payload.email;
        renderOtpStep(r.message || `OTP sent to ${pendingEmail}. Check inbox and spam folder.`);
      } catch (err) {
        CA.toast(err.message || "Could not register.", true);
        b.disabled = false;
      }
    };
  }

  function startResendCooldown(btn, seconds = 30) {
    if (!btn) return;
    if (cooldownTimer) clearInterval(cooldownTimer);
    let left = seconds;
    btn.disabled = true;
    btn.textContent = `Resend OTP (${left}s)`;
    cooldownTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(cooldownTimer);
        btn.disabled = false;
        btn.textContent = "Resend OTP";
      } else {
        btn.textContent = `Resend OTP (${left}s)`;
      }
    }, 1000);
  }

  function renderOtpStep(infoMessage) {
    app.innerHTML = `<div class="auth" style="max-width:460px"><div class="card">
      <h1>Verify email</h1>
      <p class="mut" style="margin:6px 0 14px">${CA.esc(infoMessage)}</p>
      <form id="otpForm" novalidate>
        <div class="fld">
          <label>6-Digit OTP</label>
          <input name="otp" inputmode="numeric" pattern="^[0-9]{4,8}$" maxlength="8" placeholder="6-digit code" required autocomplete="one-time-code">
        </div>
        <button class="btn p" style="width:100%" id="verifyOtpBtn" type="submit">Verify &amp; continue</button>
      </form>
      <div class="ca-spam-red">If you do not see it, check your spam folder.</div>
      <div class="row sm" style="margin-top:12px;justify-content:space-between">
        <button class="btn s" id="resendOtpBtn" type="button" disabled>Resend OTP (30s)</button>
        <a class="mut" href="/login/">Log in</a>
      </div>
      <div class="ca-security-banner">
        <strong>Konami Security Notice</strong>
        Only enter your Campus Arena OTP. Never share Konami credentials.
      </div>
    </div></div>`;

    const resendBtn = CA.$("#resendOtpBtn");
    startResendCooldown(resendBtn, 30);

    resendBtn.onclick = async () => {
      const gate = Shell.guardAction("register_resend_otp", 3, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }
      try {
        const res = await CA.api("/auth/register/resend-otp", {
          method: "POST",
          body: { email: pendingEmail, channel: "email_otp" },
        });
        CA.toast(res.message || "OTP sent. Check your spam folder if needed.");
        startResendCooldown(resendBtn, 30);
      } catch (err) {
        CA.toast(err.message || "Resend failed.", true);
      }
    };

    CA.$("#otpForm").onsubmit = async (e) => {
      e.preventDefault();
      const gate = Shell.guardAction("register_verify_otp", 6, 60000);
      if (!gate.allowed) {
        return CA.toast(`Wait ${gate.retrySec}s.`, true);
      }

      const btn = CA.$("#verifyOtpBtn");
      const otp = String(new FormData(e.target).get("otp") || "").trim();
      if (!/^[0-9]{4,8}$/.test(otp)) {
        return CA.toast("Enter a valid OTP.", true);
      }

      btn.disabled = true;
      try {
        const verified = await CA.api("/auth/register/verify-otp", {
          method: "POST",
          body: { email: pendingEmail, otp },
        });
        if (cooldownTimer) clearInterval(cooldownTimer);
        if (verified && verified.access_token) {
          Shell.saveSession({
            access_token: verified.access_token,
            refresh_token: verified.refresh_token,
            profile: verified.profile,
          });
          location.href = "/users/dashboard/";
          return;
        }
        app.innerHTML = `<div class="auth" style="max-width:460px"><div class="card center" style="padding:22px">
          <h1>Verified</h1>
          <p class="mut" style="margin:8px 0 18px">${CA.esc(verified?.message || "Email verified.")}</p>
          <a class="btn p" href="/login/">Log in</a>
        </div></div>`;
      } catch (err) {
        CA.toast(err.message || "Invalid OTP.", true);
        btn.disabled = false;
      }
    };
  }

  renderForm();
})();