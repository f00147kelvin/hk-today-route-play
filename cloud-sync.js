(() => {
  // Google Play Edition: Native Google One Tap (Gmail Account Picker) + Free Supabase Cloud Sync
  // - Zero password typing: calls Google Identity Services native account selector on Android/Web
  // - Guest mode works 100% offline/locally without forcing login
  // - Includes Play-Store-required 1-tap Cloud Account & Data Deletion

  const CONFIG = {
    PLAY_PACKAGE_ID: "hk.todayroute.app",
    PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=hk.todayroute.app",
    // Fill these 2 values once you create your free Google OAuth Web Client ID + free Supabase project:
    GOOGLE_CLIENT_ID: "",
    SUPABASE_URL: "",
    SUPABASE_ANON_KEY: "",
  };

  const SESSION_KEY = "hk_play_cloud_session_v1";
  let session = loadSession();
  let pushTimer = null;
  let onRestoreCb = null;
  let onStatusCb = null;

  function loadSession() {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
      if (s && s.access_token && s.user && s.user.id) return s;
    } catch {}
    return null;
  }

  function saveSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function isConfigured() {
    return Boolean(CONFIG.GOOGLE_CLIENT_ID && CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY);
  }

  function emitStatus(state, msg) {
    if (typeof onStatusCb === "function") onStatusCb({ state, msg, session, configured: isConfigured() });
  }

  function sbHeaders(withAuth = true) {
    const h = {
      apikey: CONFIG.SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
    };
    if (withAuth && session && session.access_token) {
      h.Authorization = `Bearer ${session.access_token}`;
    }
    return h;
  }

  async function refreshSessionIfNeeded() {
    if (!session || !session.refresh_token || !isConfigured()) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at && session.expires_at - nowSec > 90) return true;
    try {
      const resp = await fetch(`${CONFIG.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: sbHeaders(false),
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      if (!resp.ok) {
        saveSession(null);
        return false;
      }
      const data = await resp.json();
      saveSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token || session.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
        user: data.user || session.user,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function exchangeGoogleIdToken(idToken) {
    emitStatus("loading", "正在驗證 Google 帳戶並還原雲端行程...");
    const resp = await fetch(`${CONFIG.SUPABASE_URL}/auth/v1/token?grant_type=id_token`, {
      method: "POST",
      headers: sbHeaders(false),
      body: JSON.stringify({ provider: "google", id_token: idToken }),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`Google 登入失敗 (${resp.status})${txt ? ": " + txt.slice(0, 60) : ""}`);
    }
    const data = await resp.json();
    saveSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
      user: {
        id: data.user?.id,
        email: data.user?.email || "",
        name: data.user?.user_metadata?.full_name || data.user?.email || "Google 用戶",
        avatar: data.user?.user_metadata?.avatar_url || "",
      },
    });
    await pullFromCloud();
  }

  async function pullFromCloud() {
    if (!session || !isConfigured()) return null;
    const ok = await refreshSessionIfNeeded();
    if (!ok) {
      emitStatus("signed_out", "登入已過期，請重新一鍵登入 Google");
      return null;
    }
    emitStatus("syncing", "正在從雲端同步行程...");
    const uid = encodeURIComponent(session.user.id);
    const resp = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/user_sync_state?user_id=eq.${uid}&select=trips,prefs,updated_at`, {
      headers: sbHeaders(true),
    });
    if (!resp.ok) throw new Error(`讀取雲端資料失敗 (${resp.status})`);
    const rows = await resp.json();
    const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (row && Array.isArray(row.trips) && row.trips.length > 0 && typeof onRestoreCb === "function") {
      onRestoreCb(row.trips, row.prefs || null);
      emitStatus("synced", "已從雲端還原你的所有行程！");
    } else {
      emitStatus("synced", "已登入 Google，之後修改行程會自動備份到雲端");
    }
    return row;
  }

  async function pushToCloud(trips, prefs) {
    if (!session || !isConfigured()) return false;
    const ok = await refreshSessionIfNeeded();
    if (!ok) return false;
    const payload = {
      user_id: session.user.id,
      trips: Array.isArray(trips) ? trips : [],
      prefs: prefs && typeof prefs === "object" ? prefs : {},
      updated_at: new Date().toISOString(),
    };
    const resp = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/user_sync_state`, {
      method: "POST",
      headers: {
        ...sbHeaders(true),
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      const hm = new Date().toTimeString().slice(0, 5);
      emitStatus("synced", `☁️ 已自動同步至雲端（${hm}）`);
      return true;
    }
    return false;
  }

  function schedulePush(trips, prefs) {
    if (!session || !isConfigured()) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushToCloud(trips, prefs).catch(() => {});
    }, 1500);
  }

  async function deleteCloudData() {
    if (!session || !isConfigured()) {
      saveSession(null);
      emitStatus("signed_out", "已清除本機登入狀態");
      return true;
    }
    const ok = await refreshSessionIfNeeded();
    if (ok) {
      const uid = encodeURIComponent(session.user.id);
      await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/user_sync_state?user_id=eq.${uid}`, {
        method: "DELETE",
        headers: sbHeaders(true),
      }).catch(() => {});
    }
    saveSession(null);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    emitStatus("signed_out", "已永久刪除雲端同步行程並登出");
    return true;
  }

  function signOut() {
    saveSession(null);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
    emitStatus("signed_out", "已登出 Google 帳戶（本機行程仍然保留）");
  }

  function loadGisScript() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("未能載入 Google 登入服務，請檢查網絡連線"));
      document.head.appendChild(s);
    });
  }

  async function promptGoogleOneTap(btnContainerEl) {
    if (!isConfigured()) {
      emitStatus("unconfigured", "尚未綁定 Google OAuth Client ID（完成設定後即可一鍵選取 Gmail 帳戶同步）");
      return;
    }
    try {
      await loadGisScript();
      window.google.accounts.id.initialize({
        client_id: CONFIG.GOOGLE_CLIENT_ID,
        callback: async (res) => {
          if (!res || !res.credential) return;
          try {
            await exchangeGoogleIdToken(res.credential);
          } catch (err) {
            emitStatus("error", err.message || "Google 登入失敗");
          }
        },
        auto_select: false,
        cancel_on_tap_outside: true,
        use_fedcm_for_prompt: true,
      });
      if (btnContainerEl) {
        btnContainerEl.innerHTML = "";
        window.google.accounts.id.renderButton(btnContainerEl, {
          theme: "filled_blue",
          size: "large",
          shape: "pill",
          text: "signin_with",
          locale: "zh_HK",
          width: 260,
        });
      }
      window.google.accounts.id.prompt();
    } catch (err) {
      emitStatus("error", err.message || "無法開啟 Google 帳戶選擇器");
    }
  }

  window.HKCloudSync = {
    CONFIG,
    isConfigured,
    getSession: () => session,
    init(opts = {}) {
      onRestoreCb = opts.onRestore || null;
      onStatusCb = opts.onStatus || null;
      if (session && isConfigured()) {
        emitStatus("synced", `已登入 ${session.user?.email || ""}`);
        pullFromCloud().catch(() => {});
      } else {
        emitStatus(isConfigured() ? "signed_out" : "unconfigured", "");
      }
    },
    promptGoogleOneTap,
    pullFromCloud,
    pushToCloud,
    schedulePush,
    signOut,
    deleteCloudData,
  };
})();
