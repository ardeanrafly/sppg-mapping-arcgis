/* global require */
(() => {
  "use strict";

  const SESSION_KEY = "sppg_session_v1";
  const FEATURES_API = "/api/features";
  const GEOJSON_CANDIDATES = [
    "../data/processed/titik_pm_sppg.geojson",
    "/data/processed/titik_pm_sppg.geojson",
    "./data/processed/titik_pm_sppg.geojson",
  ];

  // Hanya untuk kenyamanan tombol isi-cepat pada mode pengujian lokal
  const LOCAL_TEST_PASSWORDS = {
    superadmin: "SuperAdmin#2026",
    "kepala.sppg": "KepalaSppg#2026",
    lapangan: "Lapangan#2026",
    viewer: "Viewer#2026",
  };

  const ROLE_UI = {
    superadmin: {
      badge: "SUPERADMIN",
      mapPill: "Superadmin · Full Access",
      subtitle: "Panel Kontrol Penuh · Kesamben",
    },
    admin1: {
      badge: "KEPALA SPPG",
      mapPill: "Kepala SPPG · Validasi",
      subtitle: "Dashboard Validasi SPPG Binaan",
    },
    admin2: {
      badge: "MODE LAPANGAN",
      mapPill: "Asisten Lapangan · Input PM",
      subtitle: "Input Data PM & Survey Lapangan",
    },
    user: {
      badge: "READ-ONLY",
      mapPill: "Read-Only · Pantau",
      subtitle: "Mode Pantau Menyeluruh (Baca-Saja)",
    },
  };

  const CATEGORY_META = {
    SPPG: {
      key: "SPPG",
      label: "SPPG",
      color: [220, 38, 38, 0.95],
      hex: "#dc2626",
      outline: [255, 255, 255, 1],
      style: "diamond",
      size: 13,
      badgeClass: "popup-badge--sppg",
      minLabelScale: 45000,
    },
    "Satuan Pendidikan": {
      key: "Satuan Pendidikan",
      label: "Satuan Pendidikan",
      color: [37, 99, 235, 0.92],
      hex: "#2563eb",
      outline: [255, 255, 255, 1],
      style: "circle",
      size: 9,
      badgeClass: "popup-badge--edu",
      minLabelScale: 18000,
    },
    Posyandu: {
      key: "Posyandu",
      label: "Posyandu",
      color: [5, 150, 105, 0.92],
      hex: "#059669",
      outline: [255, 255, 255, 1],
      style: "circle",
      size: 10,
      badgeClass: "popup-badge--posyandu",
      minLabelScale: 24000,
    },
    Lainnya: {
      key: "Lainnya",
      label: "Lainnya (Perlu Review)",
      color: [217, 119, 6, 0.96],
      hex: "#d97706",
      outline: [120, 53, 15, 1],
      style: "triangle",
      size: 12,
      badgeClass: "popup-badge--lainnya",
      minLabelScale: 45000,
    },
  };

  const CATEGORY_ORDER = ["SPPG", "Satuan Pendidikan", "Posyandu", "Lainnya"];

  // Global state untuk sesi aktif
  let activeSession = null; // { token, user_id, username, email, nama, role, role_label, scope_sppg, issued_at, expires_at }
  let mapReadyPromise = null;
  let toastTimer = null;

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message, type = "info") {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.className = "toast" + (type === "error" ? " toast--error" : type === "success" ? " toast--success" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
  }

  function parseValidPmNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "boolean") return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.floor(num);
  }

  function getPmSummary(props = {}) {
    const balita = parseValidPmNumber(props.balita);
    const bumil = parseValidPmNumber(props.bumil);
    const busui = parseValidPmNumber(props.busui);
    const hasAny = balita !== null || bumil !== null || busui !== null;
    const totalPm = hasAny ? (balita ?? 0) + (bumil ?? 0) + (busui ?? 0) : null;
    return {
      balita,
      bumil,
      busui,
      totalPm,
      hasValidPm: hasAny,
      isCompletePm: balita !== null && bumil !== null && busui !== null,
    };
  }

  function formatNumber(n) {
    const num = Number(n);
    return new Intl.NumberFormat("id-ID").format(Number.isFinite(num) ? num : 0);
  }

  function showError(message) {
    const el = document.getElementById("mapError");
    document.getElementById("mapErrorText").textContent = message;
    el.classList.remove("hidden");
  }

  function hideLoading() {
    const el = document.getElementById("mapLoading");
    if (el) el.classList.add("hidden");
  }

  // ============ Session Storage Helpers ============
  function saveSession(token, sessionObj) {
    const stored = { token, ...sessionObj };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(stored));
    activeSession = stored;
  }

  function loadStoredSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.token || !parsed.role || !parsed.expires_at) return null;
      if (Date.now() > Date.parse(parsed.expires_at)) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return parsed;
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    activeSession = null;
  }

  function authHeaders(extra = {}) {
    const headers = { ...extra };
    if (activeSession && activeSession.token) {
      headers.Authorization = `Bearer ${activeSession.token}`;
    }
    return headers;
  }

  async function apiFetchJson(url, options = {}) {
    const res = await fetch(url, {
      cache: "no-store",
      ...options,
      headers: authHeaders({
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      }),
    });
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const msg = (payload && payload.error) || `Permintaan gagal (HTTP ${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return payload;
  }

  function canEditFeature(props) {
    if (!activeSession) return false;
    const role = activeSession.role;
    if (role === "superadmin" || role === "admin2") return true;
    if (role === "user") return false;
    if (role === "admin1") {
      const scope = Array.isArray(activeSession.scope_sppg) ? activeSession.scope_sppg : [];
      if (scope.includes("ALL")) return true;
      const candidates = [props.nama, props.assigned_sppg, props.nearest_sppg]
        .filter(Boolean)
        .map((s) => String(s).toLowerCase());
      return scope.some((s) => candidates.includes(String(s).toLowerCase()));
    }
    return false;
  }

  function isInAdmin1Scope(props) {
    if (!activeSession || activeSession.role !== "admin1") return true;
    return canEditFeature(props);
  }

  function applyRoleTheme() {
    const role = activeSession ? activeSession.role : "user";
    const meta = ROLE_UI[role] || ROLE_UI.user;

    document.body.classList.remove(
      "role-superadmin",
      "role-admin1",
      "role-admin2",
      "role-user"
    );
    document.body.classList.add(`role-${role}`);

    const badgeEl = document.getElementById("sessionRoleBadge");
    badgeEl.textContent = meta.badge;
    badgeEl.className = `role-badge role-badge--${role}`;

    document.getElementById("mapRolePill").textContent = meta.mapPill;
    document.getElementById("roleSubtitle").textContent = meta.subtitle;

    if (activeSession) {
      document.getElementById("sessionUserName").textContent = activeSession.nama;
      const expDate = new Date(activeSession.expires_at);
      document.getElementById("sessionExpiry").textContent = `Sesi s.d. ${expDate.toLocaleTimeString(
        "id-ID",
        { hour: "2-digit", minute: "2-digit" }
      )}`;
    }

    document.getElementById("rolePanelSuperadmin").classList.toggle("hidden", role !== "superadmin");
    document.getElementById("rolePanelAdmin1").classList.toggle("hidden", role !== "admin1");
    document.getElementById("rolePanelAdmin2").classList.toggle("hidden", role !== "admin2");
    document.getElementById("rolePanelUser").classList.toggle("hidden", role !== "user");
  }

  function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
  }

  function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
  }

  // ============ GeoJSON Loader (API first, static fallback) ============
  async function loadGeoJsonData() {
    if (window.location.protocol === "file:") {
      throw new Error(
        "Aplikasi dibuka melalui file:// sehingga browser memblokir pembacaan GeoJSON. " +
          "Jalankan server lokal (scripts/serve.ps1) lalu buka http://127.0.0.1:8081/app/."
      );
    }

    // 1. Coba endpoint merged /api/features (memuat base + overrides lokal)
    const urls = [FEATURES_API, ...GEOJSON_CANDIDATES];
    const errors = [];
    for (const url of urls) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await fetch(url, { cache: "no-store", headers: authHeaders() });
          if (!res.ok) {
            const detail = `${url} -> HTTP ${res.status}`;
            errors.push(detail);
            if (url === FEATURES_API) {
              const err = new Error(`Gagal memuat data peta: ${detail}`);
              err.status = res.status;
              throw err;
            }
            break;
          }
          const data = await res.json();
          if (!data || data.type !== "FeatureCollection" || !Array.isArray(data.features)) {
            errors.push(`${url} -> format tidak valid`);
            break;
          }
          return { data, url };
        } catch (err) {
          if (url === FEATURES_API && err && err.status) throw err;
          errors.push(`${url} (${attempt}) -> ${err.message || err}`);
          if (attempt < 2) await new Promise((r) => setTimeout(r, 200));
        }
      }
    }
    throw new Error(
      `Gagal memuat data GeoJSON. Pastikan scripts/serve.ps1 berjalan. Detail: ${errors.join(" | ")}`
    );
  }

  // ============ Login Gate Initialization ============
  function setupLoginUI() {
    const gate = document.getElementById("loginGate");
    const shell = document.getElementById("appShell");
    const form = document.getElementById("loginForm");
    const idInput = document.getElementById("loginIdentifier");
    const pwInput = document.getElementById("loginPassword");
    const errEl = document.getElementById("loginError");
    const submitBtn = document.getElementById("loginSubmitBtn");

    document.getElementById("togglePasswordBtn").addEventListener("click", () => {
      pwInput.type = pwInput.type === "password" ? "text" : "password";
    });

    document.querySelectorAll("[data-seed-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const u = btn.getAttribute("data-seed-user");
        idInput.value = u;
        pwInput.value = LOCAL_TEST_PASSWORDS[u] || "";
        errEl.classList.add("hidden");
      });
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errEl.classList.add("hidden");
      const identifier = idInput.value.trim();
      const password = pwInput.value;
      if (!identifier || !password) {
        errEl.textContent = "Username/email dan password wajib diisi.";
        errEl.classList.remove("hidden");
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Memverifikasi...";
      try {
        const payload = await apiFetchJson("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ identifier, password }),
        });
        saveSession(payload.token, payload.session);
        gate.classList.add("hidden");
        shell.classList.remove("is-locked");
        applyRoleTheme();
        pwInput.value = "";
        showToast(`Selamat datang, ${payload.session.nama} (${payload.session.role_label})`, "success");
        await enterMapApp();
      } catch (err) {
        if (activeSession) {
          showError(err && err.message ? err.message : "Gagal memuat data peta.");
        } else {
          errEl.textContent =
            err.status === 404
              ? "Endpoint /api/auth/login tidak tersedia. Pastikan memakai scripts/serve.ps1 versi terbaru."
              : err.message || "Gagal login.";
          errEl.classList.remove("hidden");
        }
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Masuk ke Peta";
      }
    });

    document.getElementById("logoutBtn").addEventListener("click", async () => {
      try {
        await apiFetchJson("/api/auth/logout", { method: "POST" });
      } catch {
        // Tetap hapus sesi lokal meskipun server tidak merespons
      }
      clearSession();
      shell.classList.add("is-locked");
      gate.classList.remove("hidden");
      errEl.classList.add("hidden");
      if (window.__SPPG_VIEW__) {
        window.__SPPG_VIEW__.closePopup();
      }
      showToast("Anda telah logout dari sesi.", "info");
    });

    document.getElementById("mapRetryBtn").addEventListener("click", async () => {
      document.getElementById("mapError").classList.add("hidden");
      document.getElementById("mapLoading").classList.remove("hidden");
      try {
        if (mapController) {
          await mapController.refreshData();
        } else {
          mapReadyPromise = null;
          await enterMapApp();
        }
      } catch (err) {
        showError(err && err.message ? err.message : "Gagal memuat ulang data peta.");
      } finally {
        hideLoading();
      }
    });

    document.getElementById("mapReloginBtn").addEventListener("click", () => {
      clearSession();
      shell.classList.add("is-locked");
      gate.classList.remove("hidden");
      document.getElementById("mapError").classList.add("hidden");
    });

    // Tutup modal lewat tombol close, backdrop, atau Escape
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.classList.add("hidden");
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((m) => m.classList.add("hidden"));
      }
    });
  }

  async function restoreSessionOrShowLogin() {
    const gate = document.getElementById("loginGate");
    const shell = document.getElementById("appShell");
    const stored = loadStoredSession();
    if (!stored) {
      shell.classList.add("is-locked");
      gate.classList.remove("hidden");
      return;
    }

    activeSession = stored;
    try {
      const payload = await apiFetchJson("/api/auth/me");
      saveSession(stored.token, payload.session);
      gate.classList.add("hidden");
      shell.classList.remove("is-locked");
      applyRoleTheme();
      await enterMapApp();
    } catch {
      clearSession();
      shell.classList.add("is-locked");
      gate.classList.remove("hidden");
    }
  }

  // ============ ArcGIS Map Controller ============
  let mapController = null;

  function enterMapApp() {
    if (mapController) {
      mapController.onRoleChanged();
      return mapController.refreshData();
    }
    if (mapReadyPromise) return mapReadyPromise;

    mapReadyPromise = new Promise((resolve) => {
      const rawEnv = window.__APP_ENV__ || {};
      const apiKey =
        typeof rawEnv.ARCGIS_API_KEY === "string" ? rawEnv.ARCGIS_API_KEY.trim() : "";
      const hasApiKey = Boolean(apiKey);

      require([
        "esri/config",
        "esri/Map",
        "esri/Basemap",
        "esri/layers/TileLayer",
        "esri/layers/FeatureLayer",
        "esri/Graphic",
        "esri/geometry/Point",
        "esri/views/MapView",
        "esri/geometry/Extent",
        "esri/widgets/Home",
        "esri/widgets/ScaleBar",
        "esri/widgets/Legend",
        "esri/widgets/Expand",
      ], async (
        esriConfig,
        Map,
        Basemap,
        TileLayer,
        FeatureLayer,
        Graphic,
        Point,
        MapView,
        Extent,
        Home,
        ScaleBar,
        Legend,
        Expand
      ) => {
        try {
        const envBadge = document.getElementById("envBadge");
        if (hasApiKey) {
          esriConfig.apiKey = apiKey;
          envBadge.textContent = "ArcGIS API Key Aktif";
          envBadge.className = "status-pill status-pill--key";
        } else {
          envBadge.textContent = "Fallback Basemap (Tanpa Key)";
          envBadge.className = "status-pill status-pill--fallback";
        }

        const basemaps = hasApiKey
          ? {
              streets: "streets-navigation-vector",
              satellite: "satellite",
            }
          : {
              streets: "osm",
              satellite: new Basemap({
                title: "Citra Satelit (World Imagery)",
                baseLayers: [
                  new TileLayer({
                    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer",
                  }),
                ],
                referenceLayers: [
                  new TileLayer({
                    url: "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer",
                  }),
                ],
              }),
            };

        const map = new Map({ basemap: basemaps.streets });
        const view = new MapView({
          container: "viewDiv",
          map,
          center: [112.33, -7.468],
          zoom: 13,
          popup: {
            dockEnabled: false,
            dockOptions: { breakpoint: false },
            collapseEnabled: false,
          },
          constraints: { minZoom: 5, maxZoom: 20 },
        });
        window.__SPPG_VIEW__ = view;

        const homeWidget = new Home({ view });
        view.ui.add(homeWidget, "top-left");
        view.ui.add(new ScaleBar({ view, unit: "metric" }), "bottom-left");
        view.ui.add(
          new Expand({
            view,
            content: new Legend({ view, style: "card" }),
            expandIcon: "legend",
            expandTooltip: "Legenda Peta",
            expanded: window.innerWidth > 900,
          }),
          "bottom-right"
        );

        let allFeatures = [];
        let layersByCategory = {};
        const activeCategories = new Set(CATEGORY_ORDER);
        let activeStatus = "all";
        let admin1ScopeMode = "assigned"; // "assigned" | "all"
        let searchQuery = "";
        let fullExtent = null;

        function buildPopupContent(feature) {
          const a = feature.graphic.attributes || {};
          const catMeta = CATEGORY_META[a.kategori] || CATEGORY_META.Lainnya;
          const pm = getPmSummary(a);
          const role = activeSession ? activeSession.role : "user";
          const allowedEdit = canEditFeature(a);

          const badges = [
            `<span class="popup-badge ${catMeta.badgeClass}">${escapeHtml(a.kategori || "Lainnya")}</span>`,
          ];
          if (a.needs_review_num === 1) {
            badges.push('<span class="popup-badge popup-badge--warn">Perlu Review</span>');
          }
          if (!pm.hasValidPm) {
            badges.push('<span class="popup-badge popup-badge--missing">Belum Ada Data PM</span>');
          } else if (a.data_belum_update_num === 1) {
            badges.push('<span class="popup-badge popup-badge--danger">PM Belum Update</span>');
          } else {
            badges.push('<span class="popup-badge popup-badge--ok">PM Terupdate</span>');
          }
          if (a.verification_status === "verified") {
            badges.push('<span class="popup-badge popup-badge--verified">Terverifikasi</span>');
          } else if (a.verification_status === "rejected") {
            badges.push('<span class="popup-badge popup-badge--danger">Perlu Perbaikan</span>');
          }

          const latStr = Number.isFinite(a.latitude) ? Number(a.latitude).toFixed(6) : "-";
          const lonStr = Number.isFinite(a.longitude) ? Number(a.longitude).toFixed(6) : "-";
          const coordStr = `${latStr}, ${lonStr}`;
          const akurasiStr =
            a.akurasi_m !== null && a.akurasi_m !== undefined && Number.isFinite(Number(a.akurasi_m))
              ? `${a.akurasi_m} m`
              : "Tidak tercatat";

          const pmSection = pm.hasValidPm
            ? `
              <div class="popup-pm-box">
                <p class="popup-pm-title">Rincian Penerima Manfaat${
                  a.pm_date_note ? ` — ${escapeHtml(a.pm_date_note)}` : ""
                }</p>
                <div class="popup-pm-grid">
                  <div class="popup-pm-cell"><span>Balita</span><strong>${pm.balita !== null ? formatNumber(pm.balita) : "-"}</strong></div>
                  <div class="popup-pm-cell"><span>Bumil</span><strong>${pm.bumil !== null ? formatNumber(pm.bumil) : "-"}</strong></div>
                  <div class="popup-pm-cell"><span>Busui</span><strong>${pm.busui !== null ? formatNumber(pm.busui) : "-"}</strong></div>
                  <div class="popup-pm-cell popup-pm-cell--total"><span>Total</span><strong>${pm.totalPm !== null ? formatNumber(pm.totalPm) : "-"}</strong></div>
                </div>
              </div>
            `
            : `
              <div class="popup-alert-box">
                <strong>Belum Ada Data PM:</strong> Rincian angka penerima manfaat belum tersedia pada sumber data.${
                  a.description_text
                    ? `<br/><span style="opacity:.88">Catatan sumber: ${escapeHtml(a.description_text)}</span>`
                    : ""
                }
              </div>
            `;

          const extraRows = [];
          if (a.assigned_sppg) {
            extraRows.push(`<tr><td>SPPG Binaan</td><td>${escapeHtml(a.assigned_sppg)}</td></tr>`);
          }
          if (a.catatan_lapangan) {
            extraRows.push(`<tr><td>Catatan Lap.</td><td>${escapeHtml(a.catatan_lapangan)}</td></tr>`);
          }
          if (a.verification_note) {
            extraRows.push(`<tr><td>Verifikasi</td><td>${escapeHtml(a.verification_note)}</td></tr>`);
          }
          if (a.foto_url) {
            const safeUrl = /^https?:\/\//i.test(a.foto_url)
              ? `<a href="${escapeHtml(a.foto_url)}" target="_blank" rel="noopener noreferrer">Lihat Dokumentasi</a>`
              : escapeHtml(a.foto_url);
            extraRows.push(`<tr><td>Foto</td><td>${safeUrl}</td></tr>`);
          }
          if (a.gx_mid) extraRows.push(`<tr><td>gx:mid</td><td><code>${escapeHtml(a.gx_mid)}</code></td></tr>`);
          if (a.kml_id) extraRows.push(`<tr><td>ID KML</td><td><code>${escapeHtml(a.kml_id)}</code></td></tr>`);

          const reviewAlert =
            a.needs_review_num === 1 && a.review_reason
              ? `<div class="popup-alert-box"><strong>Catatan Review:</strong> ${escapeHtml(a.review_reason)}</div>`
              : "";

          const actionButtons = [];
          if (allowedEdit) {
            const editLabel =
              role === "superadmin"
                ? "Edit Data"
                : role === "admin1"
                  ? "Validasi / Edit PM"
                  : "Input / Update PM";
            actionButtons.push(
              `<button type="button" class="popup-link-btn popup-link-btn--role" onclick="window.__SPPG_ACTIONS__.openEdit(${Number(a.id)})">${editLabel}</button>`
            );
          }
          if (role === "admin2") {
            actionButtons.push(
              `<button type="button" class="popup-link-btn" onclick="window.__SPPG_ACTIONS__.quickFlagReview(${Number(a.id)})">${a.needs_review_num === 1 ? "Hapus Tanda Review" : "Tandai Review"}</button>`
            );
          }
          if (role === "superadmin") {
            actionButtons.push(
              `<button type="button" class="popup-link-btn popup-link-btn--danger" onclick="window.__SPPG_ACTIONS__.deletePoint(${Number(a.id)})">Hapus Titik</button>`
            );
          }

          const gmapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${latStr},${lonStr}`)}`;
          actionButtons.push(
            `<button type="button" class="popup-link-btn" onclick="navigator.clipboard && navigator.clipboard.writeText('${escapeHtml(coordStr)}').then(() => { this.textContent = 'Tersalin!'; setTimeout(() => { this.textContent = 'Salin Koordinat'; }, 1300); })">Salin Koordinat</button>`
          );
          actionButtons.push(
            `<a class="popup-link-btn popup-link-btn--primary" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer">Google Maps</a>`
          );

          const scopeNote =
            role === "admin1" && !allowedEdit
              ? '<div class="popup-scope-note">Titik ini berada di luar wilayah SPPG binaan Anda (hanya baca).</div>'
              : "";

          return `
            <div class="popup-card">
              <div class="popup-badges">${badges.join("")}</div>
              ${reviewAlert}
              <table class="popup-meta-table">
                <tr><td>Koordinat</td><td>${escapeHtml(coordStr)}</td></tr>
                <tr><td>Akurasi GPS</td><td>${escapeHtml(akurasiStr)}</td></tr>
                ${extraRows.join("")}
              </table>
              ${pmSection}
              ${scopeNote}
              <div class="popup-actions">${actionButtons.join("")}</div>
            </div>
          `;
        }

        function buildGraphics(rawFeatures) {
          return rawFeatures
            .filter((f) => {
              const coords = f && f.geometry && f.geometry.coordinates;
              return (
                Array.isArray(coords) &&
                coords.length >= 2 &&
                Number.isFinite(Number(coords[0])) &&
                Number.isFinite(Number(coords[1]))
              );
            })
            .map((f) => {
              const [lon, lat] = f.geometry.coordinates;
              const p = f.properties || {};
              const pm = getPmSummary(p);
              const elevNum = Number(p.elevation_m);
              const akurasiNum = Number(p.akurasi_m);
              return new Graphic({
                geometry: new Point({
                  longitude: Number(lon),
                  latitude: Number(lat),
                  spatialReference: { wkid: 4326 },
                }),
                attributes: {
                  id: Number(p.id) || 0,
                  kml_id: p.kml_id || "",
                  nama: p.nama || "Tanpa Nama",
                  kategori: p.kategori || "Lainnya",
                  latitude: Number.isFinite(Number(p.latitude)) ? Number(p.latitude) : Number(lat),
                  longitude: Number.isFinite(Number(p.longitude)) ? Number(p.longitude) : Number(lon),
                  elevation_m: p.elevation_m !== null && p.elevation_m !== undefined && Number.isFinite(elevNum) ? elevNum : null,
                  akurasi_m: p.akurasi_m !== null && p.akurasi_m !== undefined && Number.isFinite(akurasiNum) ? akurasiNum : null,
                  balita: pm.balita,
                  bumil: pm.bumil,
                  busui: pm.busui,
                  total_pm: pm.totalPm,
                  pm_date_note: p.pm_date_note || null,
                  description_text: p.description_text || null,
                  review_reason: p.review_reason || null,
                  assigned_sppg: p.assigned_sppg || p.nearest_sppg || null,
                  nearest_sppg: p.nearest_sppg || null,
                  catatan_lapangan: p.catatan_lapangan || null,
                  foto_url: p.foto_url || null,
                  verification_status: p.verification_status || "pending",
                  verification_note: p.verification_note || null,
                  gx_mid: p.gx_mid || null,
                  gx_fid: p.gx_fid || null,
                  has_pm_values_num: pm.hasValidPm ? 1 : 0,
                  data_belum_update_num: p.data_belum_update ? 1 : 0,
                  needs_review_num: p.needs_review ? 1 : 0,
                  is_unnamed_num: p.is_unnamed ? 1 : 0,
                },
              });
            });
        }

        function buildLayerForCategory(category, rawFeatures) {
          const meta = CATEGORY_META[category];
          return new FeatureLayer({
            source: buildGraphics(rawFeatures),
            title: meta.label,
            objectIdField: "id",
            geometryType: "point",
            spatialReference: { wkid: 4326 },
            outFields: ["*"],
            fields: [
              { name: "id", type: "oid" },
              { name: "kml_id", type: "string" },
              { name: "nama", type: "string" },
              { name: "kategori", type: "string" },
              { name: "latitude", type: "double" },
              { name: "longitude", type: "double" },
              { name: "elevation_m", type: "double" },
              { name: "akurasi_m", type: "double" },
              { name: "balita", type: "integer" },
              { name: "bumil", type: "integer" },
              { name: "busui", type: "integer" },
              { name: "total_pm", type: "integer" },
              { name: "pm_date_note", type: "string" },
              { name: "description_text", type: "string" },
              { name: "review_reason", type: "string" },
              { name: "assigned_sppg", type: "string" },
              { name: "nearest_sppg", type: "string" },
              { name: "catatan_lapangan", type: "string" },
              { name: "foto_url", type: "string" },
              { name: "verification_status", type: "string" },
              { name: "verification_note", type: "string" },
              { name: "gx_mid", type: "string" },
              { name: "gx_fid", type: "string" },
              { name: "has_pm_values_num", type: "integer" },
              { name: "data_belum_update_num", type: "integer" },
              { name: "needs_review_num", type: "integer" },
              { name: "is_unnamed_num", type: "integer" },
            ],
            renderer: {
              type: "simple",
              symbol: {
                type: "simple-marker",
                style: meta.style,
                size: meta.size,
                color: meta.color,
                outline: { color: meta.outline, width: 1.5 },
              },
            },
            labelingInfo: [
              {
                symbol: {
                  type: "text",
                  color: "#0f172a",
                  haloColor: "rgba(255,255,255,0.92)",
                  haloSize: 1.6,
                  font: {
                    family: "Inter, Arial, sans-serif",
                    size: category === "SPPG" ? 10 : 8.5,
                    weight: category === "SPPG" ? "bold" : "normal",
                  },
                },
                labelPlacement: "above-center",
                minScale: meta.minLabelScale,
                labelExpressionInfo: { expression: "$feature.nama" },
              },
            ],
            popupTemplate: {
              title: "{nama}",
              content: buildPopupContent,
            },
          });
        }

        function rebuildLayers() {
          const oldLayers = Object.values(layersByCategory);
          if (oldLayers.length > 0) map.removeMany(oldLayers);
          layersByCategory = {};

          const layerOrderBottomUp = ["Satuan Pendidikan", "Posyandu", "Lainnya", "SPPG"];
          const grouped = { SPPG: [], "Satuan Pendidikan": [], Posyandu: [], Lainnya: [] };
          for (const f of allFeatures) {
            const cat = f.properties && Object.prototype.hasOwnProperty.call(grouped, f.properties.kategori)
              ? f.properties.kategori
              : "Lainnya";
            grouped[cat].push(f);
          }
          const created = [];
          for (const cat of layerOrderBottomUp) {
            const layer = buildLayerForCategory(cat, grouped[cat]);
            layersByCategory[cat] = layer;
            created.push(layer);
          }
          map.addMany(created);
        }

        function getStatusClause() {
          const parts = [];
          if (activeStatus === "has_pm") parts.push("has_pm_values_num = 1");
          else if (activeStatus === "belum_update") parts.push("data_belum_update_num = 1");
          else if (activeStatus === "needs_review") parts.push("needs_review_num = 1");
          else if (activeStatus === "empty_pm") parts.push("has_pm_values_num = 0");

          if (activeSession && activeSession.role === "admin1" && admin1ScopeMode === "assigned") {
            const scope = Array.isArray(activeSession.scope_sppg) ? activeSession.scope_sppg : [];
            if (!scope.includes("ALL") && scope.length > 0) {
              const escaped = scope.map((s) => `'${String(s).replace(/'/g, "''")}'`).join(",");
              parts.push(`(assigned_sppg IN (${escaped}) OR nearest_sppg IN (${escaped}) OR nama IN (${escaped}))`);
            }
          }
          return parts.length > 0 ? parts.join(" AND ") : null;
        }

        function matchesFilters(props) {
          if (!activeCategories.has(props.kategori)) return false;
          const pm = getPmSummary(props);
          if (activeStatus === "has_pm" && !pm.hasValidPm) return false;
          if (activeStatus === "belum_update" && !props.data_belum_update) return false;
          if (activeStatus === "needs_review" && !props.needs_review) return false;
          if (activeStatus === "empty_pm" && pm.hasValidPm) return false;
          if (activeSession && activeSession.role === "admin1" && admin1ScopeMode === "assigned") {
            if (!isInAdmin1Scope(props)) return false;
          }
          const q = searchQuery.trim().toLowerCase();
          if (q) {
            const hay = [props.nama, props.kategori, props.kml_id, props.gx_mid, props.assigned_sppg]
              .filter(Boolean)
              .join(" ")
              .toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        }

        function updateDashboardStats() {
          const total = allFeatures.length;
          const counts = { SPPG: 0, "Satuan Pendidikan": 0, Posyandu: 0, Lainnya: 0 };
          let balita = 0;
          let bumil = 0;
          let busui = 0;
          let withPm = 0;
          let emptyPm = 0;
          let needsReview = 0;
          let belumUpdate = 0;
          let verified = 0;
          let pending = 0;

          for (const f of allFeatures) {
            const p = f.properties || {};
            if (Object.prototype.hasOwnProperty.call(counts, p.kategori)) counts[p.kategori]++;
            const pm = getPmSummary(p);
            if (pm.hasValidPm) {
              withPm++;
              if (pm.balita !== null) balita += pm.balita;
              if (pm.bumil !== null) bumil += pm.bumil;
              if (pm.busui !== null) busui += pm.busui;
            } else {
              emptyPm++;
            }
            if (p.needs_review) needsReview++;
            if (p.data_belum_update) belumUpdate++;
            if (p.verification_status === "verified") verified++;
            else pending++;
          }

          document.getElementById("totalPointsLabel").textContent = `Total: ${formatNumber(total)}`;
          document.getElementById("countSppg").textContent = formatNumber(counts.SPPG);
          document.getElementById("countEdu").textContent = formatNumber(counts["Satuan Pendidikan"]);
          document.getElementById("countPosyandu").textContent = formatNumber(counts.Posyandu);
          document.getElementById("countLainnya").textContent = formatNumber(counts.Lainnya);

          document.getElementById("toggleCountSppg").textContent = formatNumber(counts.SPPG);
          document.getElementById("toggleCountEdu").textContent = formatNumber(counts["Satuan Pendidikan"]);
          document.getElementById("toggleCountPosyandu").textContent = formatNumber(counts.Posyandu);
          document.getElementById("toggleCountLainnya").textContent = formatNumber(counts.Lainnya);

          document.getElementById("sumBalita").textContent = formatNumber(balita);
          document.getElementById("sumBumil").textContent = formatNumber(bumil);
          document.getElementById("sumBusui").textContent = formatNumber(busui);
          document.getElementById("sumTotalPm").textContent = formatNumber(balita + bumil + busui);

          document.getElementById("pmCoverageLabel").textContent = `${withPm}/${total} valid`;
          document.getElementById("pmProgressBar").style.width = `${total > 0 ? Math.round((withPm / total) * 100) : 0}%`;
          document.getElementById("pmNote").textContent = `Hanya menjumlahkan ${withPm} titik dengan angka PM valid (${emptyPm} titik belum ada data PM).`;

          document.getElementById("countNeedsReview").textContent = formatNumber(needsReview);
          document.getElementById("countEmptyPm").textContent = formatNumber(emptyPm);
          document.getElementById("countBelumUpdate").textContent = formatNumber(belumUpdate);

          document.getElementById("a2EmptyCount").textContent = formatNumber(emptyPm);
          document.getElementById("a1VerifiedCount").textContent = formatNumber(verified);
          document.getElementById("a1PendingCount").textContent = formatNumber(pending);
        }

        function renderLocationList(filtered) {
          const listEl = document.getElementById("locationList");
          document.getElementById("listCountLabel").textContent = `${filtered.length} item`;
          document.getElementById("visibleCountBadge").textContent = `${filtered.length} / ${allFeatures.length} titik`;

          if (filtered.length === 0) {
            listEl.innerHTML = '<li class="location-empty">Tidak ada titik yang sesuai dengan filter.</li>';
            return;
          }
          const sorted = [...filtered].sort((a, b) => {
            const d = CATEGORY_ORDER.indexOf(a.properties.kategori) - CATEGORY_ORDER.indexOf(b.properties.kategori);
            return d !== 0 ? d : String(a.properties.nama).localeCompare(String(b.properties.nama), "id");
          });

          listEl.innerHTML = sorted
            .slice(0, 150)
            .map((f) => {
              const p = f.properties || {};
              const meta = CATEGORY_META[p.kategori] || CATEGORY_META.Lainnya;
              const pm = getPmSummary(p);
              const badges = [];
              if (p.needs_review) badges.push('<span class="mini-badge mini-badge--review">Perlu Review</span>');
              if (pm.hasValidPm && pm.totalPm !== null) {
                badges.push(`<span class="mini-badge mini-badge--pm">PM: ${formatNumber(pm.totalPm)}</span>`);
              } else {
                badges.push('<span class="mini-badge mini-badge--missing">Belum Ada Data PM</span>');
              }
              if (p.verification_status === "verified") {
                badges.push('<span class="mini-badge mini-badge--verified">Terverifikasi</span>');
              } else if (p.has_belum_update_note) {
                badges.push('<span class="mini-badge mini-badge--stale">Belum Update</span>');
              }
              return `
                <li>
                  <button type="button" class="location-item" data-feature-id="${p.id}">
                    <span class="location-item-dot" style="background:${meta.hex}"></span>
                    <div class="location-item-body">
                      <div class="location-item-name">${escapeHtml(p.nama)}</div>
                      <div class="location-item-meta">
                        <span>${escapeHtml(p.kategori)}</span>
                        ${badges.join("")}
                      </div>
                    </div>
                  </button>
                </li>
              `;
            })
            .join("");

          listEl.querySelectorAll("[data-feature-id]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const id = Number(btn.getAttribute("data-feature-id"));
              const feat = allFeatures.find((item) => Number(item.properties.id) === id);
              if (feat) zoomToFeature(feat);
            });
          });
        }

        function applyFilters() {
          const clause = getStatusClause();
          for (const cat of CATEGORY_ORDER) {
            const layer = layersByCategory[cat];
            if (!layer) continue;
            layer.visible = activeCategories.has(cat);
            layer.definitionExpression = clause;
          }
          document.querySelectorAll("[data-card-cat]").forEach((card) => {
            const cat = card.getAttribute("data-card-cat");
            card.classList.toggle("is-solo", activeCategories.size === 1 && activeCategories.has(cat));
          });
          renderLocationList(allFeatures.filter((f) => matchesFilters(f.properties || {})));
        }

        async function zoomToFeature(geojsonFeature) {
          const p = geojsonFeature.properties;
          const [lon, lat] = geojsonFeature.geometry.coordinates;
          if (!activeCategories.has(p.kategori)) {
            activeCategories.add(p.kategori);
            const cb = document.querySelector(`#categoryToggles input[value="${CSS.escape(p.kategori)}"]`);
            if (cb) cb.checked = true;
          }
          if (activeSession && activeSession.role === "admin1" && !isInAdmin1Scope(p)) {
            admin1ScopeMode = "all";
            document.querySelectorAll("[data-scope-mode]").forEach((b) => {
              b.classList.toggle("is-active", b.getAttribute("data-scope-mode") === "all");
            });
          }
          if (activeStatus !== "all") {
            setStatusFilter("all");
          } else {
            applyFilters();
          }

          document.getElementById("sidebar").classList.remove("is-open");
          const layer = layersByCategory[p.kategori];
          if (!layer) return;

          try {
            await view.goTo({ target: [Number(lon), Number(lat)], zoom: 17 }, { duration: 550 });
            const result = await layer.queryFeatures({
              where: `id = ${Number(p.id)}`,
              outFields: ["*"],
              returnGeometry: true,
            });
            if (result.features.length > 0) {
              view.openPopup({ features: [result.features[0]], location: result.features[0].geometry });
            }
          } catch (err) {
            console.error("Gagal zoom ke titik:", err);
          }
        }

        function setStatusFilter(status) {
          activeStatus = status;
          document.querySelectorAll("#statusFilters .filter-chip").forEach((c) => {
            c.classList.toggle("is-active", c.getAttribute("data-status") === status);
          });
          applyFilters();
        }

        function populateEditDropdowns(selectedId) {
          const pointSel = document.getElementById("editPointSelect");
          const sppgSel = document.getElementById("editAssignedSppg");

          const sppgNames = [...new Set(
            allFeatures
              .filter((f) => f.properties.kategori === "SPPG")
              .map((f) => f.properties.nama)
          )].sort((a, b) => a.localeCompare(b, "id"));

          sppgSel.innerHTML =
            '<option value="">(Otomatis terdekat)</option>' +
            sppgNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");

          const editable = allFeatures
            .filter((f) => canEditFeature(f.properties))
            .sort((a, b) => String(a.properties.nama).localeCompare(String(b.properties.nama), "id"));

          pointSel.innerHTML = editable
            .map((f) => `<option value="${f.properties.id}">#${f.properties.id} — ${escapeHtml(f.properties.nama)} (${escapeHtml(f.properties.kategori)})</option>`)
            .join("");
          if (selectedId) pointSel.value = String(selectedId);
        }

        function fillEditFormFromFeature(feat) {
          const p = feat.properties || {};
          document.getElementById("editFeatureId").value = p.id;
          document.getElementById("editNama").value = p.nama || "";
          document.getElementById("editKategori").value = p.kategori || "Lainnya";
          document.getElementById("editAssignedSppg").value = p.assigned_sppg || p.nearest_sppg || "";
          document.getElementById("editLat").value = p.latitude ?? "";
          document.getElementById("editLon").value = p.longitude ?? "";
          document.getElementById("editBalita").value = p.balita ?? "";
          document.getElementById("editBumil").value = p.bumil ?? "";
          document.getElementById("editBusui").value = p.busui ?? "";
          document.getElementById("editAkurasi").value = p.akurasi_m ?? "";
          document.getElementById("editPmDateNote").value = p.pm_date_note || "";
          document.getElementById("editCatatanLapangan").value = p.catatan_lapangan || "";
          document.getElementById("editFotoUrl").value = p.foto_url || "";
          document.getElementById("editVerificationStatus").value = p.verification_status || "pending";
          document.getElementById("editVerificationNote").value = p.verification_note || "";
          document.getElementById("editDataBelumUpdate").checked = Boolean(p.data_belum_update);
          document.getElementById("editNeedsReview").checked = Boolean(p.needs_review);
          document.getElementById("editReviewReason").value = p.review_reason || "";
        }

        function configureEditModalForRole(mode) {
          const role = activeSession ? activeSession.role : "user";
          const isCreate = mode === "create";
          document.getElementById("editMode").value = mode;
          document.getElementById("editFormError").classList.add("hidden");

          document.getElementById("editSelectWrap").classList.toggle("hidden", isCreate);
          document.getElementById("groupMasterFields").classList.toggle("hidden", role !== "superadmin");
          document.getElementById("groupAkurasi").classList.toggle("hidden", role === "admin1");
          document.getElementById("groupFotoUrl").classList.toggle("hidden", role === "admin1");
          document.getElementById("groupVerification").classList.toggle("hidden", role === "admin2");

          document.getElementById("editModalTitle").textContent = isCreate
            ? "Tambah Titik Baru (Superadmin)"
            : role === "superadmin"
              ? "Edit Data Lengkap (Superadmin)"
              : role === "admin1"
                ? "Validasi & Edit Data PM (Kepala SPPG)"
                : "Input Data PM & Catatan Lapangan";

          document.getElementById("editSaveBtn").textContent = isCreate
            ? "Tambahkan Titik"
            : "Simpan Perubahan";
        }

        async function refreshDataFromServer() {
          const { data } = await loadGeoJsonData();
          allFeatures = Array.isArray(data.features) ? data.features : [];
          rebuildLayers();
          updateDashboardStats();
          applyFilters();
          document.getElementById("mapError").classList.add("hidden");
        }

        // Expose actions untuk popup HTML
        window.__SPPG_ACTIONS__ = {
          openEdit(featureId) {
            if (!activeSession || activeSession.role === "user") return;
            const feat = allFeatures.find((f) => Number(f.properties.id) === Number(featureId));
            if (feat && !canEditFeature(feat.properties)) {
              showToast("Titik ini di luar wilayah SPPG binaan Anda.", "error");
              return;
            }
            populateEditDropdowns(featureId);
            configureEditModalForRole("update");
            if (feat) fillEditFormFromFeature(feat);
            else if (allFeatures.length > 0) {
              const firstId = Number(document.getElementById("editPointSelect").value);
              const f2 = allFeatures.find((f) => Number(f.properties.id) === firstId);
              if (f2) fillEditFormFromFeature(f2);
            }
            openModal("editModal");
          },
          async quickFlagReview(featureId) {
            if (!activeSession || !["superadmin", "admin2"].includes(activeSession.role)) return;
            const feat = allFeatures.find((f) => Number(f.properties.id) === Number(featureId));
            if (!feat) return;
            const nextFlag = !feat.properties.needs_review;
            try {
              await apiFetchJson("/api/features/update", {
                method: "POST",
                body: JSON.stringify({
                  id: Number(featureId),
                  updates: {
                    needs_review: nextFlag,
                    review_reason: nextFlag ? "Ditandai perlu review dari Mode Lapangan" : "",
                  },
                }),
              });
              showToast(nextFlag ? "Titik ditandai perlu review." : "Tanda review dihapus.", "success");
              view.closePopup();
              await refreshDataFromServer();
            } catch (err) {
              showToast(err.message, "error");
            }
          },
          async deletePoint(featureId) {
            if (!activeSession || activeSession.role !== "superadmin") return;
            const feat = allFeatures.find((f) => Number(f.properties.id) === Number(featureId));
            const label = feat ? feat.properties.nama : `#${featureId}`;
            if (!window.confirm(`Hapus titik "${label}" dari peta aktif?\n(Data mentah KML tetap aman.)`)) return;
            try {
              await apiFetchJson("/api/features/delete", {
                method: "POST",
                body: JSON.stringify({ id: Number(featureId) }),
              });
              showToast(`Titik "${label}" berhasil dihapus.`, "success");
              view.closePopup();
              await refreshDataFromServer();
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        };

        async function handleExportGeoJson() {
          try {
            const res = await fetch("/api/export", { headers: authHeaders(), cache: "no-store" });
            if (!res.ok) {
              const p = await res.json().catch(() => ({}));
              throw new Error(p.error || `Gagal ekspor (HTTP ${res.status})`);
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "titik_pm_sppg_export.geojson";
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            showToast("Ekspor GeoJSON berhasil diunduh.", "success");
          } catch (err) {
            showToast(err.message, "error");
          }
        }

        async function openAuditModal() {
          const wrap = document.getElementById("auditTableWrap");
          wrap.innerHTML = '<p style="padding:12px;font-size:12px">Memuat audit log...</p>';
          openModal("auditModal");
          try {
            const payload = await apiFetchJson("/api/audit");
            const items = Array.isArray(payload.items) ? payload.items : [];
            if (items.length === 0) {
              wrap.innerHTML = '<p style="padding:12px;font-size:12px">Belum ada aktivitas tercatat.</p>';
              return;
            }
            wrap.innerHTML = `
              <table class="audit-table">
                <thead>
                  <tr><th>Waktu</th><th>Pengguna</th><th>Role</th><th>Aksi</th><th>Titik</th><th>Field / Detail</th></tr>
                </thead>
                <tbody>
                  ${items
                    .slice(0, 100)
                    .map(
                      (row) => `
                    <tr>
                      <td>${escapeHtml(new Date(row.timestamp).toLocaleString("id-ID"))}</td>
                      <td>${escapeHtml(row.nama)}</td>
                      <td><code>${escapeHtml(row.role)}</code></td>
                      <td><strong>${escapeHtml(row.action)}</strong></td>
                      <td>${row.feature_id ? `#${escapeHtml(row.feature_id)} ${escapeHtml(row.feature_name || "")}` : escapeHtml(row.feature_name || "-")}</td>
                      <td>${escapeHtml(row.details || (row.changed_fields || []).join(", "))}</td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            `;
          } catch (err) {
            wrap.innerHTML = `<p style="padding:12px;color:#991b1b;font-size:12px">${escapeHtml(err.message)}</p>`;
          }
        }

        async function openUsersModal() {
          const wrap = document.getElementById("usersListWrap");
          wrap.innerHTML = '<p style="font-size:12px">Memuat daftar akun...</p>';
          openModal("usersModal");
          try {
            const payload = await apiFetchJson("/api/users");
            const users = Array.isArray(payload.users) ? payload.users : [];
            wrap.innerHTML = users
              .map(
                (u) => `
              <div class="user-row-card" data-uid="${escapeHtml(u.user_id)}">
                <div class="user-row-top">
                  <div>
                    <strong>${escapeHtml(u.nama)}</strong>
                    <span style="font-size:11px;color:#64748b"> (${escapeHtml(u.username)} · ${escapeHtml(u.email)})</span>
                  </div>
                  <span class="role-badge role-badge--${escapeHtml(u.role)}">${escapeHtml(u.role)}</span>
                </div>
                <div class="user-row-controls">
                  <input type="text" class="user-scope-input" value="${escapeHtml((u.scope_sppg || []).join(", "))}" placeholder="SPPG Binaan (koma) atau ALL" />
                  <label style="font-size:11.5px;display:flex;align-items:center;gap:5px;white-space:nowrap">
                    <input type="checkbox" class="user-active-input" ${u.active ? "checked" : ""} ${u.user_id === activeSession.user_id ? "disabled" : ""} /> Aktif
                  </label>
                  <button type="button" class="btn btn--primary btn--sm user-save-btn">Simpan</button>
                </div>
              </div>`
              )
              .join("");

            wrap.querySelectorAll(".user-save-btn").forEach((btn) => {
              btn.addEventListener("click", async () => {
                const card = btn.closest("[data-uid]");
                const user_id = card.getAttribute("data-uid");
                const scope_sppg = card
                  .querySelector(".user-scope-input")
                  .value.split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                const active = card.querySelector(".user-active-input").checked;
                try {
                  await apiFetchJson("/api/users/update", {
                    method: "POST",
                    body: JSON.stringify({ user_id, scope_sppg, active }),
                  });
                  showToast("Pengaturan akun disimpan.", "success");
                  if (user_id === activeSession.user_id) {
                    activeSession.scope_sppg = scope_sppg;
                  }
                } catch (err) {
                  showToast(err.message, "error");
                }
              });
            });
          } catch (err) {
            wrap.innerHTML = `<p style="color:#991b1b;font-size:12px">${escapeHtml(err.message)}</p>`;
          }
        }

        function renderSearchDropdown() {
          const resultsEl = document.getElementById("searchResults");
          const clearBtn = document.getElementById("searchClearBtn");
          const q = searchQuery.trim().toLowerCase();
          clearBtn.classList.toggle("hidden", !q);
          if (!q) {
            resultsEl.classList.add("hidden");
            resultsEl.innerHTML = "";
            return;
          }
          const matches = allFeatures
            .filter((f) => {
              const p = f.properties || {};
              return [p.nama, p.kategori, p.kml_id, p.gx_mid, p.assigned_sppg]
                .filter(Boolean)
                .join(" ")
                .toLowerCase()
                .includes(q);
            })
            .slice(0, 12);

          resultsEl.innerHTML =
            matches.length === 0
              ? '<div class="search-empty">Lokasi tidak ditemukan</div>'
              : matches
                  .map((f) => {
                    const p = f.properties || {};
                    const meta = CATEGORY_META[p.kategori] || CATEGORY_META.Lainnya;
                    const pm = getPmSummary(p);
                    const pmText = pm.hasValidPm && pm.totalPm !== null ? `PM: ${formatNumber(pm.totalPm)}` : "Belum Ada Data PM";
                    return `
                      <div class="search-result-item" role="option" data-search-id="${p.id}">
                        <div class="search-result-title">${escapeHtml(p.nama)}</div>
                        <div class="search-result-sub">
                          <span style="color:${meta.hex};font-weight:700">${escapeHtml(p.kategori)}</span>
                          <span>&bull; ${pmText}</span>
                          ${p.needs_review ? "<span>&bull; Perlu review</span>" : ""}
                        </div>
                      </div>`;
                  })
                  .join("");

          resultsEl.querySelectorAll("[data-search-id]").forEach((el) => {
            el.addEventListener("click", () => {
              const id = Number(el.getAttribute("data-search-id"));
              const feat = allFeatures.find((item) => Number(item.properties.id) === id);
              if (feat) {
                document.getElementById("searchInput").value = feat.properties.nama;
                resultsEl.classList.add("hidden");
                zoomToFeature(feat);
              }
            });
          });
          resultsEl.classList.remove("hidden");
        }

        function bindEvents() {
          // Basemap switcher
          document.querySelectorAll(".basemap-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              map.basemap = basemaps[btn.getAttribute("data-basemap")];
              document.querySelectorAll(".basemap-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
            });
          });

          // Category checkboxes
          document.querySelectorAll('#categoryToggles input[type="checkbox"]').forEach((cb) => {
            cb.addEventListener("change", () => {
              if (cb.checked) activeCategories.add(cb.value);
              else activeCategories.delete(cb.value);
              applyFilters();
            });
          });

          // KPI solo filter
          document.querySelectorAll("[data-card-cat]").forEach((card) => {
            card.addEventListener("click", () => {
              const cat = card.getAttribute("data-card-cat");
              const isSolo = activeCategories.size === 1 && activeCategories.has(cat);
              activeCategories.clear();
              if (isSolo) CATEGORY_ORDER.forEach((c) => activeCategories.add(c));
              else activeCategories.add(cat);
              document.querySelectorAll('#categoryToggles input[type="checkbox"]').forEach((cb) => {
                cb.checked = activeCategories.has(cb.value);
              });
              applyFilters();
            });
          });

          // Status chips
          document.querySelectorAll("#statusFilters .filter-chip").forEach((chip) => {
            chip.addEventListener("click", () => setStatusFilter(chip.getAttribute("data-status")));
          });

          // Alert shortcuts
          document.getElementById("jumpReviewBtn").addEventListener("click", () => setStatusFilter("needs_review"));
          document.getElementById("jumpEmptyPmBtn").addEventListener("click", () => setStatusFilter("empty_pm"));
          document.getElementById("jumpUpdateBtn").addEventListener("click", () => setStatusFilter("belum_update"));

          // Reset
          document.getElementById("resetFiltersBtn").addEventListener("click", () => {
            activeCategories.clear();
            CATEGORY_ORDER.forEach((c) => activeCategories.add(c));
            document.querySelectorAll('#categoryToggles input[type="checkbox"]').forEach((cb) => {
              cb.checked = true;
            });
            searchQuery = "";
            document.getElementById("searchInput").value = "";
            admin1ScopeMode = "all";
            document.querySelectorAll("[data-scope-mode]").forEach((b) => {
              b.classList.toggle("is-active", b.getAttribute("data-scope-mode") === "all");
            });
            renderSearchDropdown();
            setStatusFilter("all");
            if (fullExtent) view.goTo(fullExtent.expand(1.15), { duration: 450 });
          });

          // Search
          const searchInput = document.getElementById("searchInput");
          searchInput.addEventListener("input", () => {
            searchQuery = searchInput.value;
            renderSearchDropdown();
            renderLocationList(allFeatures.filter((f) => matchesFilters(f.properties || {})));
          });
          searchInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              const matches = allFeatures.filter((f) => matchesFilters(f.properties || {}));
              if (matches.length > 0) {
                document.getElementById("searchResults").classList.add("hidden");
                zoomToFeature(matches[0]);
              }
            }
          });
          document.getElementById("searchClearBtn").addEventListener("click", () => {
            searchQuery = "";
            searchInput.value = "";
            renderSearchDropdown();
            renderLocationList(allFeatures.filter((f) => matchesFilters(f.properties || {})));
            searchInput.focus();
          });
          document.addEventListener("click", (e) => {
            if (!e.target.closest(".search-box")) document.getElementById("searchResults").classList.add("hidden");
          });

          // Mobile drawer
          document.getElementById("sidebarToggleBtn").addEventListener("click", () => {
            document.getElementById("sidebar").classList.add("is-open");
          });
          document.getElementById("sidebarCloseBtn").addEventListener("click", () => {
            document.getElementById("sidebar").classList.remove("is-open");
          });

          // Role Panel: Superadmin
          document.getElementById("saAddPointBtn").addEventListener("click", () => {
            populateEditDropdowns(null);
            configureEditModalForRole("create");
            document.getElementById("editForm").reset();
            document.getElementById("editLat").value = "-7.465000";
            document.getElementById("editLon").value = "112.332000";
            openModal("editModal");
          });
          document.getElementById("saReviewBtn").addEventListener("click", () => setStatusFilter("needs_review"));
          document.getElementById("saExportBtn").addEventListener("click", handleExportGeoJson);
          document.getElementById("saUsersBtn").addEventListener("click", openUsersModal);
          document.getElementById("saAuditBtn").addEventListener("click", openAuditModal);

          // Role Panel: Admin1
          document.querySelectorAll("[data-scope-mode]").forEach((btn) => {
            btn.addEventListener("click", () => {
              admin1ScopeMode = btn.getAttribute("data-scope-mode");
              document.querySelectorAll("[data-scope-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
              applyFilters();
            });
          });
          document.getElementById("a1ExportBtn").addEventListener("click", handleExportGeoJson);
          document.getElementById("a1AuditBtn").addEventListener("click", openAuditModal);

          // Role Panel: Admin2
          document.getElementById("a2QueueBtn").addEventListener("click", () => setStatusFilter("empty_pm"));
          document.getElementById("a2QuickEditBtn").addEventListener("click", () => {
            const firstEmpty = allFeatures.find((f) => !getPmSummary(f.properties).hasValidPm);
            window.__SPPG_ACTIONS__.openEdit(firstEmpty ? firstEmpty.properties.id : allFeatures[0].properties.id);
          });
          document.getElementById("a2ReviewBtn").addEventListener("click", () => setStatusFilter("needs_review"));

          // Switch titik di dropdown modal Edit
          document.getElementById("editPointSelect").addEventListener("change", (e) => {
            const id = Number(e.target.value);
            const feat = allFeatures.find((f) => Number(f.properties.id) === id);
            if (feat) fillEditFormFromFeature(feat);
          });

          // Submit modal Edit / Create
          document.getElementById("editForm").addEventListener("submit", async (e) => {
            e.preventDefault();
            const errEl = document.getElementById("editFormError");
            errEl.classList.add("hidden");
            const mode = document.getElementById("editMode").value;
            const role = activeSession ? activeSession.role : "user";
            const saveBtn = document.getElementById("editSaveBtn");

            const valOrNull = (id) => {
              const v = document.getElementById(id).value.trim();
              return v === "" ? null : v;
            };

            saveBtn.disabled = true;
            try {
              if (mode === "create") {
                await apiFetchJson("/api/features/create", {
                  method: "POST",
                  body: JSON.stringify({
                    nama: document.getElementById("editNama").value.trim(),
                    kategori: document.getElementById("editKategori").value,
                    assigned_sppg: document.getElementById("editAssignedSppg").value || null,
                    latitude: valOrNull("editLat"),
                    longitude: valOrNull("editLon"),
                    balita: valOrNull("editBalita"),
                    bumil: valOrNull("editBumil"),
                    busui: valOrNull("editBusui"),
                    akurasi_m: valOrNull("editAkurasi"),
                    pm_date_note: valOrNull("editPmDateNote"),
                    catatan_lapangan: valOrNull("editCatatanLapangan"),
                    foto_url: valOrNull("editFotoUrl"),
                    needs_review: document.getElementById("editNeedsReview").checked,
                    review_reason: valOrNull("editReviewReason"),
                  }),
                });
                showToast("Titik baru berhasil ditambahkan.", "success");
              } else {
                const id = Number(document.getElementById("editFeatureId").value);
                let updates = {};
                if (role === "superadmin") {
                  updates = {
                    nama: document.getElementById("editNama").value.trim(),
                    kategori: document.getElementById("editKategori").value,
                    assigned_sppg: document.getElementById("editAssignedSppg").value || null,
                    latitude: valOrNull("editLat"),
                    longitude: valOrNull("editLon"),
                    balita: valOrNull("editBalita"),
                    bumil: valOrNull("editBumil"),
                    busui: valOrNull("editBusui"),
                    akurasi_m: valOrNull("editAkurasi"),
                    pm_date_note: valOrNull("editPmDateNote"),
                    catatan_lapangan: valOrNull("editCatatanLapangan"),
                    foto_url: valOrNull("editFotoUrl"),
                    verification_status: document.getElementById("editVerificationStatus").value,
                    verification_note: valOrNull("editVerificationNote"),
                    data_belum_update: document.getElementById("editDataBelumUpdate").checked,
                    needs_review: document.getElementById("editNeedsReview").checked,
                    review_reason: valOrNull("editReviewReason"),
                  };
                } else if (role === "admin1") {
                  updates = {
                    balita: valOrNull("editBalita"),
                    bumil: valOrNull("editBumil"),
                    busui: valOrNull("editBusui"),
                    pm_date_note: valOrNull("editPmDateNote"),
                    catatan_lapangan: valOrNull("editCatatanLapangan"),
                    verification_status: document.getElementById("editVerificationStatus").value,
                    verification_note: valOrNull("editVerificationNote"),
                    data_belum_update: document.getElementById("editDataBelumUpdate").checked,
                    needs_review: document.getElementById("editNeedsReview").checked,
                    review_reason: valOrNull("editReviewReason"),
                  };
                } else if (role === "admin2") {
                  updates = {
                    balita: valOrNull("editBalita"),
                    bumil: valOrNull("editBumil"),
                    busui: valOrNull("editBusui"),
                    akurasi_m: valOrNull("editAkurasi"),
                    pm_date_note: valOrNull("editPmDateNote"),
                    catatan_lapangan: valOrNull("editCatatanLapangan"),
                    foto_url: valOrNull("editFotoUrl"),
                    needs_review: document.getElementById("editNeedsReview").checked,
                    review_reason: valOrNull("editReviewReason"),
                  };
                }

                await apiFetchJson("/api/features/update", {
                  method: "POST",
                  body: JSON.stringify({ id, updates }),
                });
                showToast("Perubahan berhasil disimpan & tercatat di Audit Log.", "success");
              }

              closeModal("editModal");
              view.closePopup();
              await refreshDataFromServer();
            } catch (err) {
              errEl.textContent = err.message || "Gagal menyimpan perubahan.";
              errEl.classList.remove("hidden");
            } finally {
              saveBtn.disabled = false;
            }
          });
        }

        function onRoleChanged() {
          applyRoleTheme();
          if (activeSession && activeSession.role === "admin1") {
            admin1ScopeMode = "assigned";
            document.querySelectorAll("[data-scope-mode]").forEach((b) => {
              b.classList.toggle("is-active", b.getAttribute("data-scope-mode") === "assigned");
            });
          } else {
            admin1ScopeMode = "all";
          }
          view.closePopup();
          applyFilters();
        }

        try {
          const { data: geojson } = await loadGeoJsonData();
          allFeatures = Array.isArray(geojson.features) ? geojson.features : [];
          if (allFeatures.length === 0) {
            throw new Error("File GeoJSON kosong atau tidak memiliki fitur Point.");
          }

          rebuildLayers();

          let xmin = Infinity;
          let ymin = Infinity;
          let xmax = -Infinity;
          let ymax = -Infinity;
          for (const f of allFeatures) {
            const coords = f.geometry && f.geometry.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) continue;
            const lon = Number(coords[0]);
            const lat = Number(coords[1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
            if (lon < xmin) xmin = lon;
            if (lon > xmax) xmax = lon;
            if (lat < ymin) ymin = lat;
            if (lat > ymax) ymax = lat;
          }
          if (Number.isFinite(xmin)) {
            fullExtent = new Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 4326 } });
          }

          await view.when();
          if (fullExtent) {
            await view.goTo(fullExtent.expand(1.18), { animate: false });
            homeWidget.viewpoint = view.viewpoint.clone();
          }

          updateDashboardStats();
          bindEvents();
          applyRoleTheme();
          if (activeSession && activeSession.role === "admin1") {
            admin1ScopeMode = "assigned";
          }
          applyFilters();

          mapController = { onRoleChanged, refreshData: refreshDataFromServer };
          resolve();
        } catch (err) {
          console.error(err);
          showError(err && err.message ? err.message : "Terjadi kesalahan saat memuat peta ArcGIS.");
          resolve();
        }
        } catch (err) {
          console.error(err);
          showError(err && err.message ? err.message : "Terjadi kesalahan saat menyiapkan peta ArcGIS.");
          resolve();
        } finally {
          hideLoading();
        }
      }, (err) => {
        try {
          showError(err && err.message ? err.message : "Modul ArcGIS gagal dimuat.");
        } finally {
          hideLoading();
          resolve();
        }
      });
    });
    return mapReadyPromise;
  }

  // Boot
  setupLoginUI();
  restoreSessionOrShowLogin();
})();
