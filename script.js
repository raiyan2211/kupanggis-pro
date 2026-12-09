/**
 * ============================================================================
 * KUPANG-GIS PRO — SAFE INIT, ISOLATED LAYERS & TURN-BY-TURN NAVIGATION (1–10)
 * ============================================================================
 */

const AppConfig = {
  defaultCenter: [-10.1772, 123.6070],
  defaultZoom: 13,
  firebase: {
    apiKey: "AIzaSyA2Q1Yb1neORAs_U-48sbZXnWIJC9BZi5w",
    authDomain: "pemetaan-realtime.firebaseapp.com",
    databaseURL: "https://pemetaan-realtime-default-rtdb.firebaseio.com",
    projectId: "pemetaan-realtime",
    storageBucket: "pemetaan-realtime.firebasestorage.app",
    messagingSenderId: "885648202378",
    appId: "1:885648202378:web:db1ea92e6d98b5ff332b73",
    measurementId: "G-2Q1NF14XTE"
  }
};

let db = null;
let refs = null;
let isFirebaseReady = false;

try {
  if (typeof firebase !== 'undefined') {
    if (!firebase.apps.length) {
      firebase.initializeApp(AppConfig.firebase);
    }
    db = firebase.database();
    refs = {
      points: db.ref('polygon_points'),
      savedPolygons: db.ref('saved_polygons'),
      drivers: db.ref('active_drivers'),
      umkm: db.ref('umkm_tenun_ntt'),
      errors: db.ref('system_errors')
    };
    isFirebaseReady = true;
  }
} catch (err) {
  console.warn("Firebase tidak aktif, beralih ke mode lokal:", err.message);
}

/* ============================================================================
 * 1. TURN-BY-TURN NAVIGATION & COMPASS HELPER
 * ============================================================================ */
const NavigationHelper = {
  getCompassDirection(bearing) {
    if (bearing === undefined || bearing === null) return '';
    const dirs = ['Utara', 'Timur Laut', 'Timur', 'Tenggara', 'Selatan', 'Barat Daya', 'Barat', 'Barat Laut'];
    const idx = Math.round(((bearing % 360) / 45)) % 8;
    return dirs[idx];
  },

  parseStep(step) {
    const type = step.maneuver?.type || '';
    const modifier = step.maneuver?.modifier || '';
    const bearingAfter = step.maneuver?.bearing_after;
    const compass = this.getCompassDirection(bearingAfter);
    const roadName = (step.name && step.name.trim() !== '') ? `ke <b>${step.name}</b>` : '';
    const dist = step.distance >= 1000
      ? `${(step.distance / 1000).toFixed(2)} km`
      : `${Math.round(step.distance)} m`;

    let actionText = `Lurus terus ke arah <b>${compass}</b> ${roadName}`;
    let icon = 'fa-arrow-up';

    if (type === 'depart') {
      actionText = `Mulai bergerak ke arah <b>${compass}</b> ${roadName}`;
      icon = 'fa-compass';
    } else if (type === 'arrive') {
      actionText = `Tiba di titik tujuan (${roadName || 'lokasi poligon'})`;
      icon = 'fa-flag-checkered';
    } else if (type === 'roundabout' || type === 'rotary') {
      const exitNum = step.maneuver?.exit ? `keluar ke-${step.maneuver.exit}` : '';
      actionText = `Masuk bundaran, ambil ${exitNum} arah <b>${compass}</b> ${roadName}`;
      icon = 'fa-arrows-spin';
    } else {
      switch (modifier) {
        case 'left':
          actionText = `Belok kiri ke arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-left';
          break;
        case 'sharp left':
          actionText = `Belok tajam ke kiri arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-left';
          break;
        case 'slight left':
          actionText = `Ambil jalur serong kiri arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-left';
          break;
        case 'right':
          actionText = `Belok kanan ke arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-right';
          break;
        case 'sharp right':
          actionText = `Belok tajam ke kanan arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-right';
          break;
        case 'slight right':
          actionText = `Ambil jalur serong kanan arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-right';
          break;
        case 'uturn':
          actionText = `Putar balik ke arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-rotate-left';
          break;
        default:
          actionText = `Lurus terus ke arah <b>${compass}</b> ${roadName}`;
          icon = 'fa-arrow-up';
      }
    }

    return {
      instruction: actionText,
      distance: dist,
      compass,
      icon,
      coord: [step.maneuver.location[1], step.maneuver.location[0]]
    };
  },

  speak(htmlText) {
    if ('speechSynthesis' in window && htmlText) {
      window.speechSynthesis.cancel();
      const plainText = htmlText.replace(/<[^>]*>?/gm, '');
      const utterance = new SpeechSynthesisUtterance(plainText);
      utterance.lang = 'id-ID';
      utterance.rate = 1.05;
      window.speechSynthesis.speak(utterance);
    }
  }
};

/* ============================================================================
 * 2. MAP CORE & ISOLATED LAYER MANAGER
 * ============================================================================ */
const MapCore = {
  map: null,
  currentBase: null,
  isSatellite: true,
  layers: {},

  layerLabels: {
    t1: 'T1_Vertex',
    t2: 'T2_Polygon',
    t3: 'T3_DeviceGPS',
    t4: 'T4_Database',
    t5: 'T5_NavToPolygon',
    t6: 'T6_LiveTracking',
    t7: 'T7_UmkmTenun',
    t8: 'T8_Puskesmas',
    t9: 'T9_GeoFM_Scan',
    t10: 'T10_WebAnalysis'
  },

  init() {
    if (typeof L === 'undefined') {
      alert("Library Leaflet gagal dimuat. Periksa koneksi internet Anda.");
      return;
    }

    this.layers = {
      t1: L.layerGroup(),
      t2: L.layerGroup(),
      t3: L.layerGroup(),
      t4: L.layerGroup(),
      t5: L.layerGroup(),
      t6: L.layerGroup(),
      t7: L.layerGroup(),
      t8: L.layerGroup(),
      t9: L.layerGroup(),
      t10: L.layerGroup()
    };

    this.basemaps = {
      satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19,
        attribution: '&copy; Esri World Imagery'
      }),
      street: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      })
    };

    this.map = L.map('map', { zoomControl: true }).setView(AppConfig.defaultCenter, AppConfig.defaultZoom);
    this.currentBase = this.basemaps.satellite.addTo(this.map);

    this.activateLayer('t1');

    this.map.on('click', (e) => {
      if (UI.activeTab === 't1') {
        PolygonModule.addPoint(e.latlng.lat, e.latlng.lng);
      } else if (UI.activeTab === 't7' && UmkmModule.isPickingLocation) {
        UmkmModule.handleMapClick(e.latlng.lat, e.latlng.lng);
      }
    });

    setTimeout(() => {
      if (this.map) this.map.invalidateSize();
    }, 250);
  },

  activateLayer(tabId) {
    if (!this.map) return;
    Object.keys(this.layers).forEach((key) => {
      if (key === tabId) {
        if (!this.map.hasLayer(this.layers[key])) this.map.addLayer(this.layers[key]);
      } else {
        if (this.map.hasLayer(this.layers[key])) this.map.removeLayer(this.layers[key]);
      }
    });

    const badge = document.getElementById('active-layer-label');
    if (badge) badge.innerText = this.layerLabels[tabId] || tabId.toUpperCase();
  },

  toggleBasemap() {
    if (!this.map) return;
    const btn = document.getElementById('btn-basemap');
    this.map.removeLayer(this.currentBase);

    if (this.isSatellite) {
      this.currentBase = this.basemaps.street.addTo(this.map);
      this.isSatellite = false;
      if (btn) btn.innerHTML = `<i class="fa-solid fa-layer-group"></i> <span>Peta Jalan</span>`;
    } else {
      this.currentBase = this.basemaps.satellite.addTo(this.map);
      this.isSatellite = true;
      if (btn) btn.innerHTML = `<i class="fa-solid fa-layer-group"></i> <span>Satelit</span>`;
    }
  },

  resetView() {
    if (this.map) this.map.flyTo(AppConfig.defaultCenter, AppConfig.defaultZoom, { duration: 0.8 });
  },

  searchAddress() {
    const input = document.getElementById('address-input');
    if (!input || !input.value.trim()) return;

    fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(input.value.trim())}`)
      .then(res => res.json())
      .then(data => {
        if (data && data.length > 0 && this.map) {
          this.map.flyTo([parseFloat(data[0].lat), parseFloat(data[0].lon)], 17);
        } else {
          alert("Alamat atau lokasi tidak ditemukan.");
        }
      })
      .catch(() => alert("Gagal mencari alamat. Periksa koneksi internet."));
  }
};

/* ============================================================================
 * 3. UI CONTROLLER
 * ============================================================================ */
const UI = {
  activeTab: 't1',

  toggleSidebar() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar) return;

    sidebar.classList.toggle('mobile-open');
    if (backdrop) backdrop.classList.toggle('show', sidebar.classList.contains('mobile-open'));
    setTimeout(() => { if (MapCore.map) MapCore.map.invalidateSize(); }, 300);
  },

  closeMobileSidebar() {
    if (window.innerWidth <= 860) {
      const sidebar = document.getElementById('app-sidebar');
      const backdrop = document.getElementById('sidebar-backdrop');
      if (sidebar) sidebar.classList.remove('mobile-open');
      if (backdrop) backdrop.classList.remove('show');
    }
  },

  switchTab(tabId, btnElement) {
    this.activeTab = tabId;

    document.querySelectorAll('.tab-pane').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mod-btn').forEach(el => el.classList.remove('active'));

    const targetPane = document.getElementById(tabId);
    if (targetPane) targetPane.classList.add('active');

    if (btnElement) {
      btnElement.classList.add('active');
      const stepBadge = document.getElementById('active-module-badge');
      if (stepBadge && btnElement.dataset.step) stepBadge.innerText = btnElement.dataset.step;
    }

    MapCore.activateLayer(tabId);

    if (tabId !== 't7' && UmkmModule.isPickingLocation) {
      UmkmModule.disableMapPick();
    }

    if (tabId === 't8' && MapCore.layers.t8 && MapCore.layers.t8.getLayers().length === 0) {
      PuskesmasModule.renderMarkers(true);
    }

    // Kontrol tampilan overlay dokumen Tugas 09 & Tugas 10
    const docStage = document.getElementById('doc-viewer-stage');
    const viewT9 = document.getElementById('stage-t9');
    const viewT10 = document.getElementById('stage-t10');
    if (docStage) {
      const isDocTab = (tabId === 't9' || tabId === 't10');
      docStage.style.display = isDocTab ? 'block' : 'none';
      if (viewT9) viewT9.style.display = (tabId === 't9') ? 'block' : 'none';
      if (viewT10) viewT10.style.display = (tabId === 't10') ? 'block' : 'none';
    }

    this.closeMobileSidebar();
    setTimeout(() => { if (MapCore.map) MapCore.map.invalidateSize(); }, 100);
  },

  logError(payload) {
    console.warn("[KupangGIS Log]:", payload);
    if (isFirebaseReady && refs && refs.errors) {
      try {
        refs.errors.push({
          ...payload,
          waktu: new Date().toLocaleString('id-ID'),
          timestamp: Date.now()
        });
      } catch (e) {}
    }
  }
};

/* ============================================================================
 * 4. TUGAS 01, 02 & 04: VERTEX TITIK, POLIGON & DATABASE
 * ============================================================================ */
const PolygonModule = {
  points: [],
  pointKeys: [],
  savedCache: {},

  init() {
    this.savedCache = {
      demo_undana: {
        nama_lahan: "Kawasan Kampus Undana Penfui",
        tanggal: "02/12/2026",
        luas_m2: "48.250",
        luas_ha: "4.825",
        koordinat: [
          { titik: "V1", lat: -10.1552, lng: 123.6612 },
          { titik: "V2", lat: -10.1552, lng: 123.6645 },
          { titik: "V3", lat: -10.1578, lng: 123.6645 },
          { titik: "V4", lat: -10.1578, lng: 123.6612 }
        ]
      },
      demo_baumata: {
        nama_lahan: "Lahan Agrowisata Baumata",
        tanggal: "02/12/2026",
        luas_m2: "32.100",
        luas_ha: "3.210",
        koordinat: [
          { titik: "V1", lat: -10.1985, lng: 123.6815 },
          { titik: "V2", lat: -10.1985, lng: 123.6842 },
          { titik: "V3", lat: -10.2008, lng: 123.6842 },
          { titik: "V4", lat: -10.2008, lng: 123.6815 }
        ]
      }
    };
    this.renderSavedList();

    if (isFirebaseReady && refs) {
      this.listenActivePoints();
      this.listenSavedPolygons();
    }
  },

  listenActivePoints() {
    refs.points.on('value', (snapshot) => {
      const data = snapshot.val();
      this.points = [];
      this.pointKeys = [];
      if (data) {
        Object.keys(data).forEach((key) => {
          this.points.push([data[key].lat, data[key].lng]);
          this.pointKeys.push(key);
        });
      }
      this.redrawActivePoints();
    }, (err) => UI.logError({ tipe: "FIREBASE_READ_ERROR", pesan: err.message }));
  },

  redrawActivePoints() {
    if (!MapCore.layers.t1 || !MapCore.layers.t2) return;
    MapCore.layers.t1.clearLayers();
    MapCore.layers.t2.clearLayers();

    this.points.forEach((coord, idx) => {
      const num = idx + 1;
      const icon = L.divIcon({
        className: 'custom-vertex-icon',
        html: `<div style="background:#2563eb;color:#fff;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 5px rgba(0,0,0,0.3);">${num}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      L.marker(coord, { icon })
        .bindPopup(`<b>Vertex ${num}</b><br><span class="font-mono">${coord[0]}, ${coord[1]}</span>`)
        .addTo(MapCore.layers.t1);
    });

    this.updateGeometry();
    this.renderSidebarList();
  },

  updateGeometry() {
    if (this.points.length < 3) {
      document.getElementById('area-val').innerText = '0';
      document.getElementById('area-ha-val').innerText = '0.000';
      document.getElementById('perimeter-val').innerText = '0 m';
    }

    if (this.points.length === 2) {
      L.polyline(this.points, { color: '#f59e0b', weight: 3, dashArray: '6, 8' }).addTo(MapCore.layers.t2);
    } else if (this.points.length >= 3 && typeof turf !== 'undefined') {
      try {
        const coords = this.points.map(p => [p[1], p[0]]);
        coords.push([this.points[0][1], this.points[0][0]]);

        const geojson = turf.polygon([coords]);
        const areaM2 = turf.area(geojson);
        const perimM = turf.length(geojson, { units: 'meters' });

        document.getElementById('area-val').innerText = Math.round(areaM2).toLocaleString('id-ID');
        document.getElementById('area-ha-val').innerText = (areaM2 / 10000).toFixed(3);
        document.getElementById('perimeter-val').innerText = Math.round(perimM).toLocaleString('id-ID') + ' m';

        L.polygon(this.points, {
          color: '#2563eb',
          fillColor: '#3b82f6',
          fillOpacity: 0.35,
          weight: 2.5
        }).addTo(MapCore.layers.t2);
      } catch (err) {
        UI.logError({ tipe: "TURF_GEOMETRY_ERROR", pesan: err.message });
      }
    }
  },

  renderSidebarList() {
    const container = document.getElementById('point-list-container');
    if (!container) return;

    if (this.points.length === 0) {
      container.innerHTML = `<div class="empty-state">Belum ada titik koordinat. Klik area pada peta untuk memulai.</div>`;
      return;
    }

    container.innerHTML = '';
    this.points.forEach((pt, idx) => {
      const row = document.createElement('div');
      row.className = 'point-item';
      row.innerHTML = `
        <span class="font-mono"><b>V${idx + 1}:</b> ${pt[0]}, ${pt[1]}</span>
        <button class="btn btn-ghost-danger btn-xs" onclick="PolygonModule.removePoint(${idx})" title="Hapus Titik">
          <i class="fa-solid fa-xmark"></i>
        </button>
      `;
      container.appendChild(row);
    });
  },

  listenSavedPolygons() {
    refs.savedPolygons.on('value', (snapshot) => {
      const data = snapshot.val();
      if (data) this.savedCache = { ...this.savedCache, ...data };
      this.renderSavedList();
    });
  },

  renderSavedList() {
    const container = document.getElementById('saved-polygons-container');
    const selectT5 = document.getElementById('t5-polygon-select');
    const keys = Object.keys(this.savedCache);

    if (selectT5) {
      selectT5.innerHTML = `<option value="">-- Pilih Arsip Poligon --</option>`;
      keys.forEach(key => {
        const item = this.savedCache[key];
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = `${item.nama_lahan || 'Lahan'} (${item.luas_ha || 0} Ha)`;
        selectT5.appendChild(opt);
      });
    }

    if (!container) return;
    if (keys.length === 0) {
      container.innerHTML = `<div class="empty-state">Belum ada arsip poligon tersimpan.</div>`;
      return;
    }

    container.innerHTML = '';
    keys.reverse().forEach((key) => {
      const item = this.savedCache[key];
      const card = document.createElement('div');
      card.className = 'saved-card';
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="color:#0f172a;">${item.nama_lahan || 'Lahan Tanpa Nama'}</strong>
          <span style="font-size:0.65rem;color:#64748b;">${item.tanggal || ''}</span>
        </div>
        <div style="margin:4px 0;color:#475569;font-size:0.74rem;">
          Luas: <b>${item.luas_m2 || 0} m²</b> (${item.luas_ha || 0} Ha)
        </div>
        <div style="display:flex;gap:5px;margin-top:6px;">
          <button class="btn btn-primary btn-xs" style="flex:1;" onclick="PolygonModule.previewInT4('${key}')">
            <i class="fa-solid fa-eye"></i> Lihat
          </button>
          <button class="btn btn-sky btn-xs" style="flex:1;" onclick="NavToPolygonModule.openFromDatabase('${key}')">
            <i class="fa-solid fa-diamond-turn-right"></i> Navigasi
          </button>
          <button class="btn btn-red btn-xs" onclick="PolygonModule.deletePolygon('${key}')">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
      `;
      container.appendChild(card);
    });
  },

  previewInT4(key) {
    const item = this.savedCache[key];
    if (!item || !item.koordinat) return;

    MapCore.layers.t4.clearLayers();
    const latlngs = item.koordinat.map(c => [c.lat, c.lng]);
    const poly = L.polygon(latlngs, {
      color: '#1d4ed8',
      fillColor: '#3b82f6',
      fillOpacity: 0.4,
      weight: 3
    }).addTo(MapCore.layers.t4);

    poly.bindPopup(`<b>${item.nama_lahan}</b><br>Luas: ${item.luas_m2} m² (${item.luas_ha} Ha)`).openPopup();
    MapCore.map.fitBounds(poly.getBounds(), { padding: [45, 45], maxZoom: 17 });
  },

  addPoint(lat, lng) {
    const cleanLat = parseFloat(lat.toFixed(6));
    const cleanLng = parseFloat(lng.toFixed(6));

    if (isFirebaseReady && refs) {
      refs.points.push({ lat: cleanLat, lng: cleanLng, timestamp: Date.now() });
    } else {
      this.points.push([cleanLat, cleanLng]);
      this.pointKeys.push(`local_${Date.now()}`);
      this.redrawActivePoints();
    }
  },

  removePoint(idx) {
    const key = this.pointKeys[idx];
    if (isFirebaseReady && refs && key && !key.startsWith('local_')) {
      refs.points.child(key).remove();
    } else {
      this.points.splice(idx, 1);
      this.pointKeys.splice(idx, 1);
      this.redrawActivePoints();
    }
  },

  clearAllPoints() {
    if (!confirm("Hapus seluruh titik vertex aktif?")) return;
    if (isFirebaseReady && refs) refs.points.remove();
    this.points = [];
    this.pointKeys = [];
    this.redrawActivePoints();
  },

  startNewPolygon() {
    if (!confirm("Mulai digitasi bidang baru? Titik aktif di peta akan dibersihkan.")) return;
    if (isFirebaseReady && refs) refs.points.remove();
    this.points = [];
    this.pointKeys = [];
    this.redrawActivePoints();
  },

  savePolygon() {
    if (this.points.length < 3) {
      alert("Minimal 3 titik vertex diperlukan untuk menyimpan poligon.");
      return;
    }

    const input = document.getElementById('polygon-name-input');
    const name = (input && input.value.trim()) ? input.value.trim() : `Bidang_${Date.now()}`;
    const payload = {
      nama_lahan: name,
      tanggal: new Date().toLocaleDateString('id-ID'),
      luas_m2: document.getElementById('area-val').innerText,
      luas_ha: document.getElementById('area-ha-val').innerText,
      keliling: document.getElementById('perimeter-val').innerText,
      koordinat: this.points.map((p, i) => ({ titik: `V${i + 1}`, lat: p[0], lng: p[1] }))
    };

    if (isFirebaseReady && refs) {
      refs.savedPolygons.push(payload, (err) => {
        if (!err) {
          if (input) input.value = '';
          alert("Data poligon berhasil disimpan ke Firebase.");
        }
      });
    } else {
      this.savedCache[`local_poly_${Date.now()}`] = payload;
      this.renderSavedList();
      if (input) input.value = '';
      alert("Data poligon disimpan secara lokal.");
    }
  },

  deletePolygon(key) {
    if (!confirm("Hapus arsip poligon ini?")) return;
    if (isFirebaseReady && refs && !key.startsWith('demo_') && !key.startsWith('local_')) {
      refs.savedPolygons.child(key).remove();
    }
    delete this.savedCache[key];
    this.renderSavedList();
  },

  openInGoogleEarth() {
    if (this.points.length === 0) {
      alert("Tambahkan minimal 1 titik di Tugas 01 terlebih dahulu.");
      return;
    }
    let sumLat = 0, sumLng = 0;
    this.points.forEach(p => { sumLat += p[0]; sumLng += p[1]; });
    window.open(`https://earth.google.com/web/@${(sumLat / this.points.length).toFixed(6)},${(sumLng / this.points.length).toFixed(6)},120a,200d,35y,0h,45t,0r`, '_blank');
  },

  exportKML() {
    if (this.points.length < 3) {
      alert("Minimal 3 titik poligon aktif diperlukan untuk ekspor KML.");
      return;
    }
    const kmlCoords = this.points.map(p => `${p[1]},${p[0]},0`).join(' ') + ` ${this.points[0][1]},${this.points[0][0]},0`;
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Poligon KupangGIS</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${kmlCoords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kupanggis-poligon-${Date.now()}.kml`;
    a.click();
    URL.revokeObjectURL(url);
  }
};

/* ============================================================================
 * 5. TUGAS 03: DEVICE GPS MODULE
 * ============================================================================ */
const DeviceGpsModule = {
  capture() {
    if (!('geolocation' in navigator)) {
      alert("Browser/perangkat tidak mendukung sensor GPS.");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = parseFloat(pos.coords.latitude.toFixed(6));
        const lng = parseFloat(pos.coords.longitude.toFixed(6));

        document.getElementById('t3-lat').innerText = lat;
        document.getElementById('t3-lng').innerText = lng;

        MapCore.layers.t3.clearLayers();
        const icon = L.divIcon({
          className: 'gps-device-icon',
          html: `<div class="hp-origin-pin"><i class="fa-solid fa-mobile-screen-button"></i></div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
        });

        L.marker([lat, lng], { icon })
          .bindPopup(`<b>Posisi GPS HP</b><br><span class="font-mono">${lat}, ${lng}</span>`)
          .addTo(MapCore.layers.t3)
          .openPopup();

        MapCore.map.flyTo([lat, lng], 18);
        PolygonModule.addPoint(lat, lng);
      },
      (err) => alert("Gagal membaca GPS: " + err.message),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }
};

/* ============================================================================
 * 6. TUGAS 05: NAVIGASI HP KE POLIGON + TURN-BY-TURN
 * ============================================================================ */
const NavToPolygonModule = {
  hpCoord: null,
  lastSpokenInstruction: '',

  openFromDatabase(key) {
    const tabBtn = document.querySelector(`.mod-btn[onclick*="'t5'"]`);
    UI.switchTab('t5', tabBtn);

    const select = document.getElementById('t5-polygon-select');
    if (select) {
      select.value = key;
      this.previewSelectedPolygon();
    }
  },

  previewSelectedPolygon() {
    const key = document.getElementById('t5-polygon-select')?.value;
    const item = PolygonModule.savedCache[key];
    MapCore.layers.t5.clearLayers();

    if (!item || !item.koordinat) return;

    const latlngs = item.koordinat.map(c => [c.lat, c.lng]);
    const poly = L.polygon(latlngs, {
      color: '#0284c7',
      fillColor: '#38bdf8',
      fillOpacity: 0.35,
      weight: 3
    }).addTo(MapCore.layers.t5);

    const center = poly.getBounds().getCenter();
    L.marker(center)
      .bindPopup(`<b>Tujuan Poligon: ${item.nama_lahan}</b>`)
      .addTo(MapCore.layers.t5);

    MapCore.map.fitBounds(poly.getBounds(), { padding: [50, 50], maxZoom: 16 });
  },

  useRealGPS() {
    if (!('geolocation' in navigator)) {
      alert("Perangkat tidak mendukung GPS.");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.setHpOrigin(pos.coords.latitude, pos.coords.longitude, 'Lokasi GPS HP Asli');
      },
      (err) => alert("Gagal mengambil lokasi HP: " + err.message),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  },

  useMockHP() {
    this.setHpOrigin(-10.1772, 123.6070, 'Simulasi HP (Pusat Kota Kupang)');
  },

  setHpOrigin(lat, lng, label) {
    this.hpCoord = [parseFloat(lat.toFixed(6)), parseFloat(lng.toFixed(6))];
    document.getElementById('t5-hp-lat').value = this.hpCoord[0];
    document.getElementById('t5-hp-lng').value = this.hpCoord[1];

    this.previewSelectedPolygon();

    const hpIcon = L.divIcon({
      className: 'hp-start-marker',
      html: `<div class="hp-origin-pin"><i class="fa-solid fa-mobile-screen"></i></div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });

    L.marker(this.hpCoord, { icon: hpIcon })
      .bindPopup(`<b>Titik Awal: ${label}</b><br><span class="font-mono">${this.hpCoord[0]}, ${this.hpCoord[1]}</span>`)
      .addTo(MapCore.layers.t5)
      .openPopup();

    MapCore.map.flyTo(this.hpCoord, 15);
  },

  calculateRoute() {
    const key = document.getElementById('t5-polygon-select')?.value;
    const item = PolygonModule.savedCache[key];

    if (!item || !item.koordinat) {
      alert("Pilih arsip poligon tujuan terlebih dahulu.");
      return;
    }
    if (!this.hpCoord) {
      alert("Tentukan titik awal HP terlebih dahulu (klik 'GPS HP Asli' atau 'Simulasi HP Kupang').");
      return;
    }

    let sumLat = 0, sumLng = 0;
    item.koordinat.forEach(pt => { sumLat += pt.lat; sumLng += pt.lng; });
    const targetLat = sumLat / item.koordinat.length;
    const targetLng = sumLng / item.koordinat.length;

    const url = `https://router.project-osrm.org/route/v1/driving/${this.hpCoord[1]},${this.hpCoord[0]};${targetLng},${targetLat}?overview=full&geometries=geojson&steps=true`;

    fetch(url)
      .then(res => res.json())
      .then(data => {
        if (data.code !== 'Ok' || !data.routes.length) {
          alert("Rute jalan tidak ditemukan menuju poligon tersebut.");
          return;
        }

        const route = data.routes[0];
        const routeCoords = route.geometry.coordinates.map(c => [c[1], c[0]]);

        this.previewSelectedPolygon();

        const hpIcon = L.divIcon({
          className: 'hp-start-marker',
          html: `<div class="hp-origin-pin"><i class="fa-solid fa-mobile-screen"></i></div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
        });
        L.marker(this.hpCoord, { icon: hpIcon }).bindPopup("<b>Lokasi HP Anda</b>").addTo(MapCore.layers.t5);

        const polyline = L.polyline(routeCoords, {
          color: '#0284c7',
          weight: 5,
          opacity: 0.9
        }).addTo(MapCore.layers.t5);

        MapCore.map.fitBounds(polyline.getBounds(), { padding: [45, 45] });

        const distKm = (route.distance / 1000).toFixed(2);
        const mins = Math.max(1, Math.round(route.duration / 60));
        document.getElementById('t5-route-summary').style.display = 'block';
        document.getElementById('t5-dist-val').innerText = `${distKm} km`;
        document.getElementById('t5-dur-val').innerText = `±${mins} mnt`;

        this.renderTurnSteps(route);
      })
      .catch(err => {
        alert("Gagal menghitung rute navigasi: " + err.message);
        UI.logError({ tipe: "OSRM_ROUTE_ERROR", pesan: err.message });
      });
  },

  renderTurnSteps(route) {
    const rawSteps = route.legs?.[0]?.steps || [];
    const banner = document.getElementById('t5-next-turn-banner');
    const listEl = document.getElementById('t5-steps-container');

    if (!rawSteps.length || !listEl) return;

    const parsed = rawSteps.map(s => NavigationHelper.parseStep(s));

    const first = parsed[0];
    banner.style.display = 'flex';
    document.getElementById('t5-turn-icon').innerHTML = `<i class="fa-solid ${first.icon}"></i>`;
    document.getElementById('t5-turn-dist').innerText = first.distance;
    document.getElementById('t5-turn-text').innerHTML = first.instruction;

    this.lastSpokenInstruction = first.instruction;
    NavigationHelper.speak(first.instruction);

    listEl.style.display = 'flex';
    listEl.innerHTML = '';

    parsed.forEach((step, idx) => {
      const row = document.createElement('div');
      row.className = 'turn-step-item';
      row.onclick = () => {
        MapCore.map.flyTo(step.coord, 18, { duration: 0.6 });
        L.popup()
          .setLatLng(step.coord)
          .setContent(`<b>Langkah ${idx + 1}</b><br>${step.instruction}<br><small>Jarak segmen: ${step.distance}</small>`)
          .openOn(MapCore.map);
        NavigationHelper.speak(step.instruction);
      };

      row.innerHTML = `
        <div class="step-icon-mini"><i class="fa-solid ${step.icon}"></i></div>
        <div class="step-body">
          <div class="step-instr">${step.instruction}</div>
          <div class="step-meta font-mono">Arah ${step.compass} &bull; ${step.distance}</div>
        </div>
      `;
      listEl.appendChild(row);
    });
  },

  repeatVoice() {
    if (this.lastSpokenInstruction) NavigationHelper.speak(this.lastSpokenInstruction);
  },

  clearRoute() {
    MapCore.layers.t5.clearLayers();
    this.hpCoord = null;
    document.getElementById('t5-hp-lat').value = '';
    document.getElementById('t5-hp-lng').value = '';
    document.getElementById('t5-route-summary').style.display = 'none';
    document.getElementById('t5-next-turn-banner').style.display = 'none';
    document.getElementById('t5-steps-container').style.display = 'none';
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
};

/* ============================================================================
 * 7. TUGAS 06: REALTIME FLEET & LIVE TRACKING
 * ============================================================================ */
const TrackingModule = {
  target: null,
  watchId: null,
  isTracking: false,
  simInterval: null,
  isSimulating: false,
  routeLine: null,
  driverMarker: null,

  setCustomTarget(nama, lat, lng) {
    this.target = { nama, lat, lng };
    document.getElementById('live-target-title').innerText = nama;
    document.getElementById('live-target-info').innerText = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

    const tabBtn = document.querySelector(`.mod-btn[onclick*="'t6'"]`);
    UI.switchTab('t6', tabBtn);

    MapCore.layers.t6.clearLayers();
    this.driverMarker = null;
    L.marker([lat, lng]).bindPopup(`<b>Tujuan: ${nama}</b>`).addTo(MapCore.layers.t6).openPopup();
    MapCore.map.flyTo([lat, lng], 16);
  },

  toggleLiveTracking() {
    if (!this.target) {
      alert("Pilih destinasi terlebih dahulu dari Tugas 08 (Puskesmas) atau jalankan simulasi.");
      return;
    }

    const btn = document.getElementById('btn-toggle-live-tracking');
    const driverId = document.getElementById('driver-id-input')?.value.trim() || 'surveyor_01';

    if (!this.isTracking) {
      if (!('geolocation' in navigator)) {
        alert("Perangkat tidak mendukung Geolocation.");
        return;
      }

      this.isTracking = true;
      btn.className = "btn btn-red btn-block";
      btn.innerHTML = `<i class="fa-solid fa-stop"></i> Hentikan Live Tracking`;

      this.watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const { latitude, longitude, heading, speed } = pos.coords;
          const speedKmh = speed ? Math.round(speed * 3.6) : 0;

          if (isFirebaseReady && refs) {
            refs.drivers.child(driverId).set({
              driverId,
              lat: parseFloat(latitude.toFixed(6)),
              lng: parseFloat(longitude.toFixed(6)),
              heading: Math.round(heading || 0),
              speed: speedKmh,
              targetName: this.target.nama,
              lastUpdated: Date.now()
            });
          }

          this.updateRouteAndMarker(latitude, longitude, this.target.lat, this.target.lng, heading || 0, speedKmh);
        },
        (err) => {
          alert("Sensor GPS terganggu: " + err.message);
          UI.logError({ tipe: "GPS_TRACK_ERROR", pesan: err.message });
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
      );
    } else {
      if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
      if (isFirebaseReady && refs) refs.drivers.child(driverId).remove();
      this.isTracking = false;

      MapCore.layers.t6.clearLayers();
      this.driverMarker = null;
      document.getElementById('t6-live-turn-banner').style.display = 'none';

      btn.className = "btn btn-emerald btn-block";
      btn.innerHTML = `<i class="fa-solid fa-satellite-dish"></i> Mulai Live Tracking GPS`;
    }
  },

  updateRouteAndMarker(startLat, startLng, endLat, endLng, heading, speed) {
    const url = `https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?overview=full&geometries=geojson&steps=true`;

    fetch(url)
      .then(res => res.json())
      .then(data => {
        if (data.code === 'Ok' && data.routes.length > 0) {
          const route = data.routes[0];
          const coords = route.geometry.coordinates.map(c => [c[1], c[0]]);

          if (this.routeLine) MapCore.layers.t6.removeLayer(this.routeLine);
          this.routeLine = L.polyline(coords, { color: '#2563eb', weight: 5, opacity: 0.85 }).addTo(MapCore.layers.t6);

          const pos = [startLat, startLng];
          MapCore.map.setView(pos, 16);

          if (!this.driverMarker) {
            const icon = L.divIcon({
              className: 'driver-live-marker',
              html: `<div class="driver-icon-inner" style="transform: rotate(${heading}deg);"><i class="fa-solid fa-location-arrow"></i></div>`,
              iconSize: [38, 38],
              iconAnchor: [19, 19]
            });
            this.driverMarker = L.marker(pos, { icon }).addTo(MapCore.layers.t6);
          } else {
            this.driverMarker.setLatLng(pos);
          }

          const steps = route.legs?.[0]?.steps || [];
          if (steps.length > 0) {
            const nextStep = NavigationHelper.parseStep(steps.length > 1 ? steps[1] : steps[0]);
            const liveBanner = document.getElementById('t6-live-turn-banner');
            if (liveBanner) {
              liveBanner.style.display = 'flex';
              document.getElementById('t6-turn-icon').innerHTML = `<i class="fa-solid ${nextStep.icon}"></i>`;
              document.getElementById('t6-turn-dist').innerText = `Dalam ${nextStep.distance}`;
              document.getElementById('t6-turn-text').innerHTML = nextStep.instruction;
            }
          }

          const distKm = (route.distance / 1000).toFixed(2);
          const mins = Math.round(route.duration / 60);
          this.driverMarker.bindPopup(`
            <b>Unit Surveyor Aktif</b><br>
            Tujuan: ${this.target ? this.target.nama : '-'}<br>
            Jarak Tersisa: <b>${distKm} km</b> (±${mins} mnt)<br>
            Kecepatan: <b>${speed} km/jam</b>
          `).openPopup();
        }
      });
  },

  toggleSimulation() {
    const driverId = document.getElementById('driver-id-input')?.value.trim() || 'sim_unit_01';
    if (!this.isSimulating) {
      const start = AppConfig.defaultCenter;
      const end = this.target ? [this.target.lat, this.target.lng] : [-10.1585, 123.5910];
      const url = `https://router.project-osrm.org/route/v1/driving/${start[1]},${start[0]};${end[1]},${end[0]}?overview=full&geometries=geojson`;

      fetch(url)
        .then(res => res.json())
        .then(data => {
          if (data.code === 'Ok' && data.routes.length > 0) {
            const coords = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
            this.runSimLoop(driverId, coords);
          }
        });
    } else {
      this.stopSimulation(driverId);
    }
  },

  runSimLoop(driverId, coords) {
    let idx = 0;
    const btn = document.getElementById('btn-toggle-simulation');
    this.isSimulating = true;

    if (btn) {
      btn.className = "btn btn-red btn-block";
      btn.innerHTML = `<i class="fa-solid fa-stop"></i> Hentikan Simulasi`;
    }

    this.simInterval = setInterval(() => {
      if (idx >= coords.length) {
        alert("Simulasi rute perjalanan selesai.");
        this.stopSimulation(driverId);
        return;
      }

      const curr = coords[idx];
      const next = coords[idx + 1] || curr;
      const heading = this.calcBearing(curr[0], curr[1], next[0], next[1]);

      if (isFirebaseReady && refs) {
        refs.drivers.child(driverId).set({
          driverId,
          lat: curr[0],
          lng: curr[1],
          heading: Math.round(heading),
          speed: 35,
          lastUpdated: Date.now()
        });
      }

      const dest = this.target || { lat: coords[coords.length - 1][0], lng: coords[coords.length - 1][1], nama: 'Puskesmas Pasir Panjang' };
      if (!this.target) this.target = dest;
      this.updateRouteAndMarker(curr[0], curr[1], dest.lat, dest.lng, heading, 35);
      idx++;
    }, 1500);
  },

  stopSimulation(driverId) {
    if (this.simInterval) clearInterval(this.simInterval);
    this.simInterval = null;
    this.isSimulating = false;
    if (isFirebaseReady && refs) refs.drivers.child(driverId).remove();

    const btn = document.getElementById('btn-toggle-simulation');
    if (btn) {
      btn.className = "btn btn-outline-warning btn-block";
      btn.innerHTML = `<i class="fa-solid fa-route"></i> Jalankan Simulasi Rute Jalan`;
    }
  },

  calcBearing(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const dLon = (lon2 - lon1) * rad;
    const y = Math.sin(dLon) * Math.cos(lat2 * rad);
    const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dLon);
    return ((Math.atan2(y, x) * (180 / Math.PI)) + 360) % 360;
  }
};

/* ============================================================================
 * 8. TUGAS 07: SURVEI UMKM TENUN IKAT NTT
 * ============================================================================ */
const UmkmModule = {
  isPickingLocation: false,
  localCache: {},

  init() {
    this.localCache = {
      umkm_demo_1: {
        nama_umkm: "Sanggar Tenun Ina Ndao",
        pengrajin: "Ibu Maria Lomi",
        kabupaten: "Kota Kupang",
        jenis_motif: "Tenun Ikat Rote & Sabu",
        kontak: "0812-3890-1122",
        lat: -10.1685,
        lng: 123.6025,
        keterangan: "Pewarna alam nila & mengkudu, Rp 650rb - Rp 2,5jt"
      }
    };
    this.renderData();

    if (isFirebaseReady && refs) {
      refs.umkm.on('value', (snap) => {
        const data = snap.val();
        if (data) this.localCache = { ...this.localCache, ...data };
        this.renderData();
      });
    }
  },

  captureGPS() {
    if (!('geolocation' in navigator)) {
      alert("Perangkat tidak mendukung sensor GPS.");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        document.getElementById('umkm-lat').value = lat;
        document.getElementById('umkm-lng').value = lng;
        MapCore.map.flyTo([parseFloat(lat), parseFloat(lng)], 18);
      },
      (err) => alert("Gagal membaca GPS: " + err.message),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  },

  enableMapPick() {
    this.isPickingLocation = true;
    const status = document.getElementById('umkm-pick-status');
    if (status) status.style.display = 'block';
    UI.closeMobileSidebar();
  },

  disableMapPick() {
    this.isPickingLocation = false;
    const status = document.getElementById('umkm-pick-status');
    if (status) status.style.display = 'none';
  },

  handleMapClick(lat, lng) {
    document.getElementById('umkm-lat').value = lat.toFixed(6);
    document.getElementById('umkm-lng').value = lng.toFixed(6);
    this.disableMapPick();
    alert(`Titik lokasi UMKM ditandai:\n${lat.toFixed(6)}, ${lng.toFixed(6)}`);
  },

  saveSurvey() {
    const nama = document.getElementById('umkm-nama').value.trim();
    const pengrajin = document.getElementById('umkm-pengrajin').value.trim();
    const kabupaten = document.getElementById('umkm-kabupaten').value;
    const motif = document.getElementById('umkm-motif').value.trim();
    const kontak = document.getElementById('umkm-kontak').value.trim();
    const lat = parseFloat(document.getElementById('umkm-lat').value);
    const lng = parseFloat(document.getElementById('umkm-lng').value);
    const keterangan = document.getElementById('umkm-ket').value.trim();

    if (!nama || !pengrajin || !motif || isNaN(lat) || isNaN(lng)) {
      alert("Lengkapi kolom bertanda bintang (*) dan pastikan koordinat lokasi sudah terisi.");
      return;
    }

    const payload = {
      nama_umkm: nama,
      pengrajin,
      kabupaten,
      jenis_motif: motif,
      kontak: kontak || '-',
      lat,
      lng,
      keterangan: keterangan || '-',
      waktu_survei: new Date().toLocaleDateString('id-ID'),
      timestamp: Date.now()
    };

    if (isFirebaseReady && refs) {
      refs.umkm.push(payload, (err) => {
        if (err) alert("Gagal menyimpan data: " + err.message);
        else {
          this.resetForm();
          alert("Data survei UMKM Tenun Ikat berhasil disimpan.");
        }
      });
    } else {
      this.localCache[`local_umkm_${Date.now()}`] = payload;
      this.renderData();
      this.resetForm();
      alert("Data survei UMKM disimpan secara lokal.");
    }
  },

  resetForm() {
    ['umkm-nama', 'umkm-pengrajin', 'umkm-motif', 'umkm-kontak', 'umkm-lat', 'umkm-lng', 'umkm-ket'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
  },

  renderData() {
    const container = document.getElementById('umkm-list-container');
    const countBadge = document.getElementById('umkm-count');

    if (MapCore.layers.t7) MapCore.layers.t7.clearLayers();

    const keys = Object.keys(this.localCache);
    if (countBadge) countBadge.innerText = keys.length;

    if (keys.length === 0) {
      if (container) container.innerHTML = `<div class="empty-state">Belum ada data survei UMKM Tenun Ikat.</div>`;
      return;
    }

    if (container) container.innerHTML = '';

    keys.reverse().forEach((key) => {
      const item = this.localCache[key];

      if (item.lat && item.lng && MapCore.layers.t7) {
        const icon = L.divIcon({
          className: 'custom-umkm-pin',
          html: `<div class="umkm-tenun-marker"><i class="fa-solid fa-store"></i></div>`,
          iconSize: [32, 32],
          iconAnchor: [16, 16]
        });
        L.marker([item.lat, item.lng], { icon })
          .bindPopup(`
            <div style="min-width:190px;font-size:0.78rem;">
              <span style="background:#f3e8ff;color:#6d28d9;padding:2px 6px;border-radius:4px;font-size:0.66rem;font-weight:700;">UMKM Tenun NTT</span>
              <h4 style="margin:5px 0 3px;color:#0f172a;">${item.nama_umkm}</h4>
              <div><b>Pengrajin:</b> ${item.pengrajin}</div>
              <div><b>Wilayah:</b> ${item.kabupaten}</div>
              <div><b>Motif:</b> ${item.jenis_motif}</div>
              <div><b>Kontak:</b> ${item.kontak}</div>
              <div style="color:#64748b;margin-top:4px;font-size:0.72rem;">${item.keterangan}</div>
            </div>
          `)
          .addTo(MapCore.layers.t7);
      }

      if (container) {
        const card = document.createElement('div');
        card.className = 'umkm-card';
        card.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
            <strong style="color:#4c1d95;">${item.nama_umkm}</strong>
            <span style="font-size:0.65rem;background:#f3e8ff;color:#6d28d9;padding:2px 6px;border-radius:4px;white-space:nowrap;">${item.kabupaten}</span>
          </div>
          <div style="color:#334155;font-size:0.74rem;margin-top:3px;">
            ${item.pengrajin} &bull; <b>Motif:</b> ${item.jenis_motif}
          </div>
          <div class="font-mono" style="color:#64748b;font-size:0.69rem;margin-top:2px;">
            ${item.lat}, ${item.lng}
          </div>
          <div style="display:flex;gap:5px;margin-top:6px;">
            <button class="btn btn-purple btn-xs" style="flex:1;" onclick="UmkmModule.focusLocation(${item.lat}, ${item.lng})">
              <i class="fa-solid fa-crosshairs"></i> Peta
            </button>
            <button class="btn btn-red btn-xs" onclick="UmkmModule.deleteSurvey('${key}')">
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
        `;
        container.appendChild(card);
      }
    });
  },

  focusLocation(lat, lng) {
    MapCore.map.flyTo([lat, lng], 18);
    UI.closeMobileSidebar();
  },

  deleteSurvey(key) {
    if (!confirm("Hapus data survei UMKM ini?")) return;
    if (isFirebaseReady && refs && !key.startsWith('umkm_demo') && !key.startsWith('local_')) {
      refs.umkm.child(key).remove();
    }
    delete this.localCache[key];
    this.renderData();
  }
};

/* ============================================================================
 * 9. TUGAS 08: PUSKESMAS KOTA KUPANG & SDSS MODULE
 * ============================================================================ */
const PuskesmasModule = {
  dataset: [
    { id: 1, name: 'Puskesmas Oebobo', kecamatan: 'Oebobo', lat: -10.1715, lng: 123.6095, status: 'Rawat Jalan', desc: 'Jl. W.J. Lalamentik, Kec. Oebobo.' },
    { id: 2, name: 'Puskesmas Bakunase', kecamatan: 'Kota Raja', lat: -10.1840, lng: 123.6015, status: 'Rawat Inap', desc: 'Kel. Bakunase, Kec. Kota Raja.' },
    { id: 3, name: 'Puskesmas Oepoi', kecamatan: 'Oebobo', lat: -10.1748, lng: 123.6162, status: 'Rawat Jalan', desc: 'Melayani wilayah Oepoi, Kayu Putih & Liliba.' },
    { id: 4, name: 'Puskesmas Sikumana', kecamatan: 'Maulafa', lat: -10.1945, lng: 123.6150, status: 'Rawat Inap', desc: 'Puskesmas induk Kec. Maulafa.' },
    { id: 5, name: 'Puskesmas Naioni', kecamatan: 'Alak', lat: -10.2210, lng: 123.5880, status: 'Rawat Jalan', desc: 'Wilayah selatan Kota Kupang (Kel. Naioni).' },
    { id: 6, name: 'Puskesmas Alak', kecamatan: 'Alak', lat: -10.1920, lng: 123.5620, status: 'Rawat Inap', desc: 'Kawasan pesisir & pelabuhan Kec. Alak.' },
    { id: 7, name: 'Puskesmas Manutapen', kecamatan: 'Alak', lat: -10.1795, lng: 123.5755, status: 'Rawat Jalan', desc: 'Melayani Manutapen, Nunbaun Delha & Batuplat.' },
    { id: 8, name: 'Puskesmas Pasir Panjang', kecamatan: 'Kota Lama', lat: -10.1585, lng: 123.5910, status: 'Rawat Jalan', desc: 'Wilayah pesisir Kec. Kota Lama.' },
    { id: 9, name: 'Puskesmas Kupang Kota', kecamatan: 'Kota Lama', lat: -10.1655, lng: 123.5825, status: 'Rawat Jalan', desc: 'Melayani pusat kota lama, LLBK & Fatubesi.' },
    { id: 10, name: 'Puskesmas Oesapa', kecamatan: 'Kelapa Lima', lat: -10.1515, lng: 123.6350, status: 'Rawat Inap', desc: 'Wilayah timur Kec. Kelapa Lima & Lasiana.' },
    { id: 11, name: 'Puskesmas Penfui', kecamatan: 'Maulafa', lat: -10.1765, lng: 123.6580, status: 'Rawat Jalan', desc: 'Kawasan Penfui, Naimata & sekitar Bandara.' }
  ],

  init() {
    const totalEl = document.getElementById('puskesmas-total-val');
    if (totalEl) totalEl.innerText = this.dataset.length;
    this.renderList(this.dataset);
    this.recalculateSDSS();
  },

  renderList(items) {
    const container = document.getElementById('puskesmas-list-container');
    if (!container) return;

    if (!items || items.length === 0) {
      container.innerHTML = `<div class="empty-state">Unit Puskesmas tidak ditemukan.</div>`;
      return;
    }

    container.innerHTML = '';
    items.forEach(p => {
      const card = document.createElement('div');
      card.className = 'puskesmas-card';
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
          <strong style="color:#991b1b;">${p.name}</strong>
          <span style="font-size:0.65rem;background:#fee2e2;color:#b91c1c;padding:2px 6px;border-radius:4px;white-space:nowrap;">Kec. ${p.kecamatan}</span>
        </div>
        <div style="color:#475569;font-size:0.73rem;margin-top:3px;">${p.desc}</div>
        <div style="color:#059669;font-size:0.7rem;font-weight:600;margin-top:2px;">
          <i class="fa-solid fa-circle-check"></i> Aktif (${p.status})
        </div>
        <div style="display:flex;gap:5px;margin-top:6px;">
          <button class="btn btn-red btn-xs" style="flex:1;" onclick="PuskesmasModule.focusLocation(${p.id})">
            <i class="fa-solid fa-location-dot"></i> Peta
          </button>
          <button class="btn btn-emerald btn-xs" style="flex:1;" onclick="TrackingModule.setCustomTarget('${p.name}', ${p.lat}, ${p.lng})">
            <i class="fa-solid fa-route"></i> Rute
          </button>
        </div>
      `;
      container.appendChild(card);
    });
  },

  filterList() {
    const q = (document.getElementById('puskesmas-search')?.value || '').toLowerCase().trim();
    const filtered = this.dataset.filter(p =>
      p.name.toLowerCase().includes(q) || p.kecamatan.toLowerCase().includes(q)
    );
    this.renderList(filtered);
  },

  renderMarkers(fitBounds = false) {
    this.clearMarkers();
    const bounds = [];

    this.dataset.forEach(p => {
      const icon = L.divIcon({
        className: 'custom-puskesmas-pin',
        html: `<div class="puskesmas-marker-pin"><i class="fa-solid fa-house-medical"></i></div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      const marker = L.marker([p.lat, p.lng], { icon }).addTo(MapCore.layers.t8);
      marker.bindPopup(`
        <div style="min-width:195px;font-size:0.78rem;">
          <span style="background:#fee2e2;color:#b91c1c;padding:2px 6px;border-radius:4px;font-size:0.66rem;font-weight:700;">Puskesmas Kota Kupang</span>
          <h4 style="margin:5px 0 3px;color:#0f172a;">${p.name}</h4>
          <div><b>Kecamatan:</b> ${p.kecamatan}</div>
          <div><b>Layanan:</b> ${p.status}</div>
          <div style="color:#64748b;margin-top:4px;font-size:0.72rem;">${p.desc}</div>
          <button onclick="TrackingModule.setCustomTarget('${p.name}', ${p.lat}, ${p.lng})" style="margin-top:7px;width:100%;background:#059669;color:#fff;border:none;padding:5px;border-radius:4px;font-size:0.72rem;cursor:pointer;font-weight:600;">
            Navigasi Ke Lokasi Ini
          </button>
        </div>
      `);
      bounds.push([p.lat, p.lng]);
    });

    if (fitBounds && bounds.length > 0 && MapCore.map) {
      MapCore.map.fitBounds(bounds, { padding: [45, 45], maxZoom: 14 });
    }
  },

  clearMarkers() {
    if (MapCore.layers.t8) MapCore.layers.t8.clearLayers();
  },

  focusLocation(id) {
    if (MapCore.layers.t8 && MapCore.layers.t8.getLayers().length === 0) this.renderMarkers(false);
    const p = this.dataset.find(item => item.id === id);
    if (p && MapCore.map) {
      MapCore.map.flyTo([p.lat, p.lng], 17, { duration: 0.8 });
      UI.closeMobileSidebar();
    }
  },

  loadPreset() {
    const val = document.getElementById('sdss-kandidat')?.value;
    const presets = {
      naioni: [4, 5, 4, 3, 4],
      lasiana: [4, 4, 5, 4, 3],
      bello: [3, 4, 3, 3, 4]
    };
    const scores = presets[val] || [4, 5, 4, 3, 4];
    document.querySelectorAll('.sdss-score-input').forEach((inp, i) => {
      if (scores[i] !== undefined) inp.value = scores[i];
    });
    this.recalculateSDSS();
  },

  recalculateSDSS() {
    let total = 0;
    document.querySelectorAll('#sdss-tbody tr').forEach(row => {
      const inp = row.querySelector('.sdss-score-input');
      const cell = row.querySelector('.sdss-val');
      if (inp && cell) {
        const w = parseFloat(inp.dataset.weight) || 0;
        const s = Math.min(5, Math.max(1, parseFloat(inp.value) || 1));
        const val = w * s;
        cell.innerText = val.toFixed(2);
        total += val;
      }
    });

    const totalEl = document.getElementById('sdss-total-score');
    const box = document.getElementById('sdss-verdict-box');
    if (totalEl) totalEl.innerText = total.toFixed(2);

    if (box) {
      if (total >= 3.8) {
        box.className = 'verdict-card verdict-high mt-2';
        box.innerHTML = `<i class="fa-solid fa-circle-check"></i><div><strong>Prioritas Tinggi (${total.toFixed(2)})</strong><p>Sangat direkomendasikan sebagai lokasi pembangunan unit Puskesmas baru.</p></div>`;
      } else if (total >= 2.8) {
        box.className = 'verdict-card verdict-mid mt-2';
        box.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i><div><strong>Prioritas Sedang (${total.toFixed(2)})</strong><p>Layak dipertimbangkan sebagai lokasi alternatif pengembangan layanan.</p></div>`;
      } else {
        box.className = 'verdict-card verdict-low mt-2';
        box.innerHTML = `<i class="fa-solid fa-circle-xmark"></i><div><strong>Prioritas Rendah (${total.toFixed(2)})</strong><p>Kurang direkomendasikan karena skor parameter spasial rendah.</p></div>`;
      }
    }
  }
};

/* ============================================================================
 * 10. TUGAS 09 & 10: SCAN TULIS TANGAN (GEOFM) & ANALISIS WEB SIG
 * ============================================================================ */
const DocViewerModule = {
  rotations: { 1: 0, 2: 0 },
  zoomed: { 1: false, 2: false },

  rotateScan(pageNum) {
    this.rotations[pageNum] = (this.rotations[pageNum] + 90) % 360;
    this.applyTransform(pageNum);
  },

  rotateAll() {
    this.rotateScan(1);
    this.rotateScan(2);
  },

  toggleZoom(pageNum) {
    this.zoomed[pageNum] = !this.zoomed[pageNum];
    this.applyTransform(pageNum);
  },

  applyTransform(pageNum) {
    const img = document.getElementById(`scan-img-${pageNum}`);
    if (!img) return;
    const deg = this.rotations[pageNum];
    const scale = this.zoomed[pageNum] ? 1.45 : 1;
    img.style.transform = `rotate(${deg}deg) scale(${scale})`;
    img.style.cursor = this.zoomed[pageNum] ? 'zoom-out' : 'zoom-in';
  },

  closeViewer() {
    const firstBtn = document.querySelector(`.mod-btn[onclick*="'t1'"]`);
    UI.switchTab('t1', firstBtn);
  }
};

/* ============================================================================
 * APPLICATION BOOTSTRAP (DOMContentLoaded)
 * ============================================================================ */
document.addEventListener('DOMContentLoaded', () => {
  MapCore.init();
  PolygonModule.init();
  UmkmModule.init();
  PuskesmasModule.init();
});