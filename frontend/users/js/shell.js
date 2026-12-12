/* Top navigation, cross-page light/dark theme sync, and session/cookie security. */
const Shell = {
  THEME_KEY: "ca_theme",
  SESSION_KEY: "ca_session_meta",
  COOKIE_NAME: "ca_sess_active",
  IDLE_MS: 30 * 60 * 1000,
  _idleTimer: null,
  _themeBound: false,

  resolveTheme() {
    if (typeof CA !== "undefined" && typeof CA.getTheme === "function") {
      return CA.getTheme();
    }
    try {
      const saved = localStorage.getItem(this.THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (_) {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  },

  syncThemeButton(mode) {
    const isLight = mode === "light";
    const btn = document.getElementById("caThemeBtn");
    if (!btn) return;
    btn.textContent = isLight ? "🌙 Dark" : "☀️ Light";
    btn.setAttribute("aria-pressed", String(isLight));
    btn.setAttribute("aria-label", isLight ? "Switch to dark mode" : "Switch to light mode");
  },

  applyTheme(mode, { persist = false } = {}) {
    const next = mode === "light" ? "light" : "dark";
    if (typeof CA !== "undefined" && typeof CA.setTheme === "function") {
      CA.setTheme(next, persist);
    } else {
      document.documentElement.setAttribute("data-theme", next);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "light" ? "#f1f5f9" : "#080c18");
      if (persist) {
        try {
          localStorage.setItem(this.THEME_KEY, next);
        } catch (_) {}
      }
    }
    this.syncThemeButton(next);
  },

  toggleTheme() {
    if (typeof CA !== "undefined" && typeof CA.toggleTheme === "function") {
      CA.toggleTheme();
      this.syncThemeButton(this.resolveTheme());
      return;
    }
    const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    this.applyTheme(current === "light" ? "dark" : "light", { persist: true });
  },

  bindThemeSync() {
    if (typeof CA !== "undefined" && typeof CA.initTheme === "function") {
      CA.initTheme();
    }
    this.applyTheme(this.resolveTheme(), { persist: false });
    if (this._themeBound) return;
    this._themeBound = true;

    window.addEventListener("storage", (e) => {
      if (e.key === this.THEME_KEY && (e.newValue === "light" || e.newValue === "dark")) {
        this.applyTheme(e.newValue, { persist: false });
      }
    });

    document.addEventListener("click", (e) => {
      const btn = e.target.closest("#caThemeBtn");
      if (!btn) return;
      e.preventDefault();
      this.toggleTheme();
    });
  },

  setSecurityCookie(value, maxAgeSeconds = 86400) {
    try {
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${this.COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Strict${secure}`;
    } catch (_) {}
  },

  clearSecurityCookie() {
    try {
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${this.COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Strict${secure}`;
    } catch (_) {}
  },

  syncSessionBridge() {
    try {
      const token = CA.store.get("token");
      const refresh = CA.store.get("refresh");
      const profile = CA.store.get("profile");
      if (token && !sessionStorage.getItem("ca_ss_token")) sessionStorage.setItem("ca_ss_token", token);
      if (refresh && !sessionStorage.getItem("ca_ss_refresh")) sessionStorage.setItem("ca_ss_refresh", refresh);
      if (profile && !sessionStorage.getItem("ca_ss_profile")) sessionStorage.setItem("ca_ss_profile", JSON.stringify(profile));
      const activeToken = sessionStorage.getItem("ca_ss_token") || token;
      if (activeToken) {
        this.setSecurityCookie("1", 86400);
        sessionStorage.setItem(this.SESSION_KEY, JSON.stringify({ lastActive: Date.now() }));
      } else {
        this.clearSecurityCookie();
      }
    } catch (_) {}
  },

  getToken() {
    this.syncSessionBridge();
    return sessionStorage.getItem("ca_ss_token") || CA.store.get("token") || "";
  },

  getProfile() {
    this.syncSessionBridge();
    try {
      const raw = sessionStorage.getItem("ca_ss_profile");
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return CA.store.get("profile") || null;
  },

  saveSession({ access_token, refresh_token, profile } = {}) {
    if (access_token) {
      sessionStorage.setItem("ca_ss_token", access_token);
      CA.store.set("token", access_token);
      this.setSecurityCookie("1", 86400);
    }
    if (refresh_token) {
      sessionStorage.setItem("ca_ss_refresh", refresh_token);
      CA.store.set("refresh", refresh_token);
    }
    if (profile) {
      sessionStorage.setItem("ca_ss_profile", JSON.stringify(profile));
      CA.store.set("profile", profile);
    }
    sessionStorage.setItem(this.SESSION_KEY, JSON.stringify({ lastActive: Date.now() }));
  },

  clearSession() {
    try {
      sessionStorage.removeItem("ca_ss_token");
      sessionStorage.removeItem("ca_ss_refresh");
      sessionStorage.removeItem("ca_ss_profile");
      sessionStorage.removeItem(this.SESSION_KEY);
    } catch (_) {}
    this.clearSecurityCookie();
    if (CA.store && typeof CA.store.del === "function") {
      CA.store.del("token");
      CA.store.del("refresh");
      CA.store.del("profile");
    } else if (CA.store && typeof CA.store.remove === "function") {
      CA.store.remove("token");
      CA.store.remove("refresh");
      CA.store.remove("profile");
    } else if (CA.store && typeof CA.store.set === "function") {
      CA.store.set("token", "");
      CA.store.set("refresh", "");
      CA.store.set("profile", null);
    }
  },

  async logout(redirectTo = "/login/") {
    const refresh = sessionStorage.getItem("ca_ss_refresh") || CA.store.get("refresh");
    if (refresh && typeof CA.api === "function") {
      await CA.api("/auth/logout", { method: "POST", body: { refresh_token: refresh } }).catch(() => {});
    }
    this.clearSession();
    if (typeof CA.logout === "function") {
      try { CA.logout(false); } catch (_) {}
    }
    location.href = redirectTo;
  },

  redirectToLogin(nextPath = null) {
    const target = nextPath || `${location.pathname}${location.search}`;
    const safeTarget = target.startsWith("/") && !target.startsWith("//") ? target : "/users/dashboard/";
    location.href = `/login/?next=${encodeURIComponent(safeTarget)}`;
  },

  startIdleWatchdog(isAuthed) {
    if (!isAuthed || this._idleBound) return;
    this._idleBound = true;
    const touch = () => {
      sessionStorage.setItem(this.SESSION_KEY, JSON.stringify({ lastActive: Date.now() }));
      if (this._idleTimer) clearTimeout(this._idleTimer);
      this._idleTimer = setTimeout(() => {
        if (typeof CA.toast === "function") CA.toast("Session expired due to inactivity. Please sign in again.", true);
        this.logout("/login/");
      }, this.IDLE_MS);
    };
    ["click", "keydown", "scroll", "touchstart"].forEach((ev) => window.addEventListener(ev, touch, { passive: true }));
    touch();
  },

  guardAction(key, maxAttempts = 6, windowMs = 60000) {
    const now = Date.now();
    const bucketKey = `ca_rl_${key}`;
    let hits = [];
    try {
      hits = JSON.parse(sessionStorage.getItem(bucketKey) || "[]").filter((ts) => now - ts < windowMs);
    } catch (_) { hits = []; }
    if (hits.length >= maxAttempts) {
      const retrySec = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
      return { allowed: false, retrySec };
    }
    hits.push(now);
    sessionStorage.setItem(bucketKey, JSON.stringify(hits));
    return { allowed: true, retrySec: 0 };
  },

  async init({ auth = false, active = "" } = {}) {
    this.bindThemeSync();
    this.syncSessionBridge();
    const token = this.getToken();
    let me = null;

    if (auth) {
      if (!token) { this.redirectToLogin(); return null; }
      try {
        me = typeof CA.requireAuth === "function" ? await CA.requireAuth() : await CA.api("/me");
      } catch (_) {
        this.clearSession();
        this.redirectToLogin();
        return null;
      }
      if (!me) { this.redirectToLogin(); return null; }
      if (me.status && me.status !== "active") {
        this.clearSession();
        if (typeof CA.toast === "function") CA.toast(`Account status: ${me.status}. Contact organisers.`, true);
        this.redirectToLogin();
        return null;
      }
      this.saveSession({ profile: me });
    } else if (token) {
      me = this.getProfile();
    }

    const L = (href, key, label) => `<a class="l ${active === key ? "on" : ""}" href="${href}">${label}</a>`;
    const firstName = me && me.full_name ? CA.esc(String(me.full_name).trim().split(/\s+/)[0]) : "Player";
    const navEl = CA.$("#nav");
    if (navEl) {
      navEl.innerHTML = `<nav class="nav"><div class="wrap">${CA.logo}
        <div class="links row" id="links">${L("/users/dashboard/", "dashboard", "Dashboard")}${L("/users/tournaments/", "tournaments", "Tournaments")}${L("/users/fixtures/", "fixtures", "My Fixtures")}${L("/users/betting/", "betting", "Betting")}${L("/users/results/", "results", "Results")}${L("/users/history/", "history", "My Journey")}</div>
        <span class="right row">
          <button class="btn s" id="caThemeBtn" type="button">☀️ Light</button>
          <span class="live" title="Connecting..."></span>
          ${me
            ? `${L("/users/profile/", "profile", firstName)}<button class="btn s" id="out" type="button">Log out</button>`
            : `<a class="btn s" href="/login/">Log in</a><a class="btn s p" href="/register/">Join</a>`
          }
          <button class="btn s burger" id="bg" type="button" aria-label="Menu">☰</button>
        </span></div></nav>`;

      this.applyTheme(this.resolveTheme(), { persist: false });
      const bg = CA.$("#bg");
      if (bg) bg.onclick = () => CA.$("#links")?.classList.toggle("open");
      const out = CA.$("#out");
      if (out) out.onclick = () => this.logout("/login/");
      if (!me && CA.$("#links")) {
        CA.$("#links").innerHTML = L("/users/tournaments/", "tournaments", "Tournaments") + L("/users/betting/", "betting", "Betting") + L("/users/results/", "results", "Results");
      }
    }

    this.startIdleWatchdog(Boolean(me || token));
    return me;
  },
};

if (typeof document !== "undefined") {
  Shell.bindThemeSync();
}