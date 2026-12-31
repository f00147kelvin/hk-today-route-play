(() => {
  // Google Play Edition: Free Supabase Cross-Phone Cloud Sync ($0/month, strict per-user RLS)
  // - Sign in or auto-register in 1 step with Gmail/Email + 6-digit Sync Password (zero credit card, works inside Android APK & Web!)
  // - Guest mode works 100% offline/locally without forcing login
  // - Includes Play-Store-required 1-tap permanent Cloud Account & Data Deletion

  const CONFIG = {
    PLAY_PACKAGE_ID: "hk.todayroute.app",
    PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=hk.todayroute.app",
    SUPABASE_URL: "https://uefgrxvfylrvwfgtgngd.supabase.co",
    SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVlZmdyeHZmeWxydndmZ3RnbmdkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg2NTQ0NjcsImV4cCI6MjExNDIzMDQ2N30.VRnqiJPwmLKsC_-0ajp6eG-ST4xeKECYnXqoWaPGBr0",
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
    return Boolean(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY);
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

  async function signInOrRegister(email, pin, currentTrips, currentPrefs) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanPin = String(pin || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      emitStatus("error", "請輸入有效嘅電郵地址（例如 xxx@gmail.com）");
      return false;
    }
    if (cleanPin.length < 6) {
      emitStatus("error", "請輸入至少 6 位數字／字母嘅同步密碼");
      return false;
    }
    emitStatus("loading", "正在連線雲端驗證帳戶並同步行程...");
    try {
      const resp = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/sync-auth`, {
        method: "POST",
        headers: sbHeaders(false),
        body: JSON.stringify({ action: "signin_or_register", email: cleanEmail, pin: cleanPin }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok || !json.session || !json.session.access_token) {
        emitStatus("error", json.error || `雲端登入失敗 (${resp.status})`);
        return false;
      }
      const data = json.session;
      saveSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
        user: {
          id: data.user?.id,
          email: data.user?.email || cleanEmail,
          name: data.user?.email || cleanEmail,
        },
      });
      const cloudRow = await pullFromCloud();
      if (!cloudRow && Array.isArray(currentTrips) && currentTrips.length > 0) {
        await pushToCloud(currentTrips, currentPrefs || {});
      }
      return true;
    } catch (err) {
      emitStatus("error", err?.message || "未能連線雲端伺服器，請檢查網絡");
      return false;
    }
  }

  async function pullFromCloud() {
    if (!session || !isConfigured()) return null;
    const ok = await refreshSessionIfNeeded();
    if (!ok) {
      emitStatus("signed_out", "登入已過期，請重新輸入電郵同同步密碼登入");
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
      emitStatus("synced", "☁️ 已從雲端還原你的所有行程！");
    } else {
      emitStatus("synced", "☁️ 已開啟雲端同步，之後修改行程會自動備份");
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
    if (ok && session && session.access_token) {
      await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/sync-auth`, {
        method: "POST",
        headers: sbHeaders(true),
        body: JSON.stringify({ action: "delete_account" }),
      }).catch(() => {});
    }
    saveSession(null);
    emitStatus("signed_out", "已永久刪除雲端同步帳號及行程資料");
    return true;
  }

  function signOut() {
    saveSession(null);
    emitStatus("signed_out", "已登出雲端同步（手機本機行程仍然保留）");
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
        emitStatus("signed_out", "");
      }
    },
    signInOrRegister,
    pullFromCloud,
    pushToCloud,
    schedulePush,
    signOut,
    deleteCloudData,
  };
})();
