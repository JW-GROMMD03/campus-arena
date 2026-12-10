(() => {
  const B = CA.ADMIN_BASE || "/admin";
  const THEME_KEY = "ca_theme";

  function getTheme() {
    if (typeof CA.getTheme === "function") return CA.getTheme();
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (_) {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function syncThemeBtn(mode) {
    const btn = document.getElementById("caThemeBtn");
    if (!btn) return;
    const isLight = mode === "light";
    btn.textContent = isLight ? "🌙 Dark" : "☀️ Light";
    btn.setAttribute("aria-pressed", String(isLight));
    btn.setAttribute("aria-label", isLight ? "Switch to dark mode" : "Switch to light mode");
  }

  function applyTheme(mode, persist = false) {
    const next = mode === "light" ? "light" : "dark";
    if (typeof CA.setTheme === "function") {
      CA.setTheme(next, persist);
    } else {
      document.documentElement.setAttribute("data-theme", next);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "light" ? "#f1f5f9" : "#080c18");
      if (persist) {
        try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      }
    }
    syncThemeBtn(next);
  }

  if (typeof CA.initTheme === "function") {
    CA.initTheme();
  }
  applyTheme(getTheme(), false);

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("#caThemeBtn");
    if (!btn) return;
    e.preventDefault();
    if (typeof CA.toggleTheme === "function") {
      CA.toggleTheme();
      syncThemeBtn(getTheme());
    } else {
      const cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
      applyTheme(cur === "light" ? "dark" : "light", true);
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY && (e.newValue === "light" || e.newValue === "dark")) {
      applyTheme(e.newValue, false);
    }
  });

  if (CA.store.get("token")) {
    CA.api("/me")
      .then((m) => {
        if (m && m.role === "admin") location.href = B + "/dashboard/";
      })
      .catch(() => {});
  }

  CA.$("#app").innerHTML = `
    <div class="card auth-card">
      <div class="brand" style="margin-bottom:14px"><i>🛡️</i>Control Room</div>
      <h2>Organiser sign in</h2>
      <p class="auth-sub">Sign in with your authorised administrator credentials.</p>

      <form id="f" style="margin-top:20px" novalidate>
        <div id="errBox" class="auth-err" role="alert" aria-live="polite"></div>

        <div class="fld">
          <label for="emailInput">Email</label>
          <input id="emailInput" type="email" name="email" placeholder="you@example.com" required autocomplete="username" autofocus>
        </div>

        <div class="fld">
          <label for="pwInput">Password</label>
          <div class="pw-box">
            <input id="pwInput" type="password" name="password" placeholder="Enter your password" required autocomplete="current-password">
            <button type="button" class="pw-toggle" id="togglePw" aria-label="Show password" aria-pressed="false" title="Show password">
              <svg id="eyeIcon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
            </button>
          </div>
        </div>

        <button class="btn p" id="submitBtn" type="submit" style="width:100%;margin-top:6px">Sign in</button>
      </form>

      <div class="auth-foot">
        <span>Campus Arena · Organiser Access</span>
        <a href="/">← Back to site</a>
      </div>
    </div>
  `;

  const form = CA.$("#f");
  const pwInput = CA.$("#pwInput");
  const toggleBtn = CA.$("#togglePw");
  const eyeIcon = CA.$("#eyeIcon");
  const errBox = CA.$("#errBox");
  const submitBtn = CA.$("#submitBtn");

  function setError(msg) {
    if (!msg) {
      errBox.textContent = "";
      errBox.classList.remove("show");
      return;
    }
    errBox.textContent = msg;
    errBox.classList.add("show");
  }

  toggleBtn.addEventListener("click", () => {
    const isHidden = pwInput.type === "password";
    pwInput.type = isHidden ? "text" : "password";
    toggleBtn.setAttribute("aria-pressed", String(isHidden));
    toggleBtn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
    toggleBtn.setAttribute("title", isHidden ? "Hide password" : "Show password");
    eyeIcon.innerHTML = isHidden
      ? `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line>`
      : `<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>`;
    pwInput.focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setError("");

    const email = form.email.value.trim();
    const password = form.password.value;
    if (!email || !password) {
      setError("Please enter both email and password.");
      return;
    }

    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = "Signing in...";

    try {
      const r = await CA.api("/auth/login", {
        method: "POST",
        body: { email, password },
      });
      if (!r || !r.profile || r.profile.role !== "admin") {
        throw new Error("Incorrect email or password");
      }
      CA.store.set("token", r.access_token);
      CA.store.set("refresh", r.refresh_token);
      CA.store.set("profile", r.profile);
      location.href = B + "/dashboard/";
    } catch (err) {
      const msg = (err && err.message) || "Incorrect email or password";
      setError(msg);
      if (typeof CA.toast === "function") CA.toast(msg, true);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });
})();