/* ============================================================
   Almacenamiento compartido + respaldo local
   Adaptadores: localStorage, Firebase Firestore, Supabase REST.
   Estrategia: documento único compartido, fusión por IDs y
   marcas de eliminación (tombstones), con timeout y reintentos.
   ============================================================ */
(function (global) {
  'use strict';

  const CFG = global.APP_CONFIG;
  const KEY = CFG.storage.key;
  const SYNC = CFG.sync;

  let state = null;
  let initPromise = null;
  let cloud = null;
  let cloudUnsub = null;
  let pollTimer = null;
  let writeTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  let writing = false;
  let pendingWrite = false;
  let localOk = true;

  const stateListeners = [];
  const statusListeners = [];

  let status = {
    provider: CFG.storage.provider,
    mode: CFG.storage.provider === 'local' ? 'local' : 'connecting',
    online: CFG.storage.provider === 'local',
    syncing: false,
    pending: false,
    hard: false,
    error: null,
    lastSync: null,
    retrying: false,
    retryIn: 0
  };

  /* ---------------- utilidades ---------------- */

  function pad(n) { return String(n).padStart(2, '0'); }
  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function isFecha(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')); }
  function dateFromTs(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function num(n) { return Number(n) || 0; }
  function versionOf(x) { return num(x && (x.rev || x.upd || x.ts || x.cerradoEn)); }

  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map(function (k) {
        return JSON.stringify(k) + ':' + stable(v[k]);
      }).join(',') + '}';
    }
    return JSON.stringify(v);
  }

  function clone(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }

  function dedupe(list, keyFn) {
    const map = new Map();
    (list || []).forEach(function (item) {
      const key = keyFn(item);
      if (!key) return;
      const prev = map.get(key);
      if (!prev || versionOf(item) >= versionOf(prev)) map.set(key, item);
    });
    return Array.from(map.values());
  }

  function seedPlates() {
    return (CFG.placasIniciales || []).map(function (p) {
      return {
        placa: p.placa,
        empresa: p.empresa || 'Particular',
        color: p.color || '',
        vol: num(p.vol),
        modo: p.modo === 'contado' ? 'contado' : 'credito',
        sugerido: p.sugerido == null ? null : num(p.sugerido),
        rev: 1
      };
    });
  }

  function normalizePlate(p) {
    if (!p || !p.placa) return null;
    const placa = global.SCMeter.normPlate(p.placa);
    if (!placa) return null;
    return {
      placa: placa,
      empresa: p.empresa || 'Particular',
      color: p.color || '',
      vol: num(p.vol),
      modo: p.modo === 'contado' ? 'contado' : 'credito',
      sugerido: p.sugerido == null || p.sugerido === '' ? null : num(p.sugerido),
      rev: num(p.rev) || num(p.ts) || 1
    };
  }

  function normalizeDispatch(d) {
    if (!d) return null;
    const ts = num(d.ts) || Date.now();
    const ini = num(d.ini);
    const fin = num(d.fin);
    const m3 = d.m3 != null ? num(d.m3) : (fin > ini ? fin - ini : 0);
    const credito = /^cr[eé]dito$/i.test(String(d.modo || ''));
    return {
      id: String(d.id || ('D' + ts.toString(36) + Math.random().toString(36).slice(2, 6))),
      ts: ts,
      fecha: isFecha(d.fecha) ? d.fecha : dateFromTs(ts),
      turnoId: d.turnoId || null,
      placa: global.SCMeter.normPlate(d.placa),
      ec: d.ec || d.emp || 'Particular',
      emp: d.emp || d.ec || 'Particular',
      vale: d.vale || '',
      auth: !!d.auth,
      ini: ini,
      fin: fin,
      m3: m3,
      modo: credito ? 'Crédito' : 'Contado',
      medio: credito ? 'N/A - Crédito abierto' : (d.medio === 'Transferencia' ? 'Transferencia' : 'Efectivo'),
      valor: num(d.valor),
      operador: d.operador || 'Sin registrar',
      editadoPor: d.editadoPor || null,
      rev: num(d.rev) || ts
    };
  }

  function normalizeGasto(g) {
    if (!g) return null;
    const ts = num(g.ts) || Date.now();
    return {
      id: String(g.id || ('G' + ts.toString(36) + Math.random().toString(36).slice(2, 5))),
      ts: ts,
      fecha: isFecha(g.fecha) ? g.fecha : dateFromTs(ts),
      turnoId: g.turnoId || null,
      desc: g.desc || 'Gasto',
      valor: num(g.valor),
      operador: g.operador || 'Sin registrar',
      rev: num(g.rev) || ts
    };
  }

  function normalizeCierre(c) {
    if (!c) return null;
    const ts = num(c.cerradoEn) || num(c.ts) || Date.now();
    const out = Object.assign({}, c);
    out.id = String(c.id || ('C' + ts.toString(36)));
    out.turnoId = c.turnoId || null;
    out.fecha = isFecha(c.fecha) ? c.fecha : dateFromTs(ts);
    out.cerradoEn = ts;
    out.operador = c.operador || 'Sin registrar';
    out.rev = num(c.rev) || ts;
    return out;
  }

  function normalizeUsuario(u) {
    if (!u || typeof u !== 'object') return null;
    const usuario = String(u.usuario || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!usuario) return null;
    return {
      usuario: usuario,
      nombre: String(u.nombre || '').trim() || usuario,
      rol: u.rol === 'Administrador' ? 'Administrador' : 'Operador',
      telefono: u.telefono ? global.SCAuth.normalizePhone(u.telefono) : '',
      passwordHash: u.passwordHash ? String(u.passwordHash) : '',
      salt: u.salt ? String(u.salt) : '',
      creadoPor: u.creadoPor ? String(u.creadoPor) : null,
      creadoEn: num(u.creadoEn) || 0,
      rev: num(u.rev) || num(u.creadoEn) || 1
    };
  }

  function normalizeTarifas(t) {
    const c = CFG.tarifas || {};
    function value(field, fallback) {
      if (t && t[field] != null && t[field] !== '') return num(t[field]);
      return num(fallback);
    }
    return {
      umbralM3: Math.max(1, Math.round(value('umbralM3', c.umbralM3 || 4))),
      tarifaMenor: Math.max(0, Math.round(value('tarifaMenor', c.tarifaMenor || 0))),
      tarifaMayor: Math.max(0, Math.round(value('tarifaMayor', c.tarifaMayor || 0))),
      upd: num(t && t.upd)
    };
  }

  function normalizePrefs(p) {
    const c = CFG.preferencias || {};
    const allowed = ['recordar', 'Efectivo', 'Transferencia'];
    const medio = p && allowed.indexOf(p.defaultMedio) >= 0 ? p.defaultMedio : (allowed.indexOf(c.defaultMedio) >= 0 ? c.defaultMedio : 'recordar');
    return {
      defaultMedio: medio,
      highContrast: !!(p && p.highContrast),
      upd: num(p && p.upd)
    };
  }

  function normalizeTurno(t) {
    const now = Date.now();
    if (!t) {
      return {
        id: 'T' + now.toString(36) + Math.random().toString(36).slice(2, 5),
        fecha: todayStr(),
        ini: null,
        end: null,
        abiertoEn: now,
        operador: null,
        upd: now
      };
    }
    return {
      id: String(t.id || ('T' + now.toString(36))),
      fecha: isFecha(t.fecha) ? t.fecha : todayStr(),
      ini: t.ini == null || t.ini === '' ? null : num(t.ini),
      end: t.end == null || t.end === '' ? null : num(t.end),
      abiertoEn: num(t.abiertoEn) || now,
      operador: t.operador || null,
      upd: num(t.upd) || num(t.abiertoEn) || now
    };
  }

  function unwrap(input) {
    if (!input || typeof input !== 'object') return null;
    if (input.data && typeof input.data === 'object' &&
        (input.data.disp || input.data.plates || input.data.turno || input.data.usuarios)) {
      return input.data;
    }
    return input;
  }

  function normalizeState(input) {
    input = unwrap(input);
    if (!input || typeof input !== 'object') return null;
    const now = Date.now();

    const s = {
      version: 2,
      plates: Array.isArray(input.plates) ? input.plates : [],
      disp: Array.isArray(input.disp) ? input.disp : [],
      gastos: Array.isArray(input.gastos) ? input.gastos : [],
      cierres: Array.isArray(input.cierres) ? input.cierres : [],
      usuarios: Array.isArray(input.usuarios) ? input.usuarios : [],
      nombres: input.nombres && typeof input.nombres === 'object' ? Object.assign({}, input.nombres) : {},
      tarifas: normalizeTarifas(input.tarifas),
      prefs: normalizePrefs(input.prefs),
      tombstones: { disp: {}, gastos: {}, plates: {}, usuarios: {} },
      turno: input.turno,
      upd: num(input.upd)
    };

    const tomb = input.tombstones || {};
    ['disp', 'gastos', 'plates', 'usuarios'].forEach(function (kind) {
      const src = tomb[kind] && typeof tomb[kind] === 'object' ? tomb[kind] : {};
      Object.keys(src).forEach(function (k) { s.tombstones[kind][k] = num(src[k]) || now; });
    });
    (Array.isArray(input.del) ? input.del : []).forEach(function (id) {
      if (!s.tombstones.disp[id]) s.tombstones.disp[id] = now;
    });
    (Array.isArray(input.delP) ? input.delP : []).forEach(function (p) {
      if (!s.tombstones.plates[p]) s.tombstones.plates[p] = now;
    });

    s.plates = dedupe(
      s.plates.map(normalizePlate).filter(Boolean),
      function (p) { return p.placa; }
    ).sort(function (a, b) { return a.placa.localeCompare(b.placa); });
    if (input.plates === undefined && !s.plates.length) s.plates = seedPlates();

    s.disp = dedupe(
      s.disp.map(normalizeDispatch).filter(Boolean),
      function (d) { return d.id; }
    ).filter(function (d) { return !s.tombstones.disp[d.id]; })
      .sort(function (a, b) { return a.ts - b.ts; });

    s.gastos = dedupe(
      s.gastos.map(normalizeGasto).filter(Boolean),
      function (g) { return g.id; }
    ).filter(function (g) { return !s.tombstones.gastos[g.id]; })
      .sort(function (a, b) { return a.ts - b.ts; });

    s.cierres = dedupe(
      s.cierres.map(normalizeCierre).filter(Boolean),
      function (c) { return c.id; }
    ).sort(function (a, b) { return a.cerradoEn - b.cerradoEn; });

    s.usuarios = dedupe(
      s.usuarios.map(normalizeUsuario).filter(Boolean),
      function (u) { return u.usuario; }
    ).filter(function (u) { return !s.tombstones.usuarios[u.usuario]; })
      .sort(function (a, b) { return a.usuario.localeCompare(b.usuario); });

    s.plates = s.plates.filter(function (p) { return !s.tombstones.plates[p.placa]; });
    s.turno = normalizeTurno(s.turno);
    s.upd = s.upd || now;
    return s;
  }

  function defaults() {
    const now = Date.now();
    return normalizeState({
      version: 2,
      plates: seedPlates(),
      disp: [],
      gastos: [],
      cierres: [],
      usuarios: [],
      nombres: {},
      tombstones: { disp: {}, gastos: {}, plates: {}, usuarios: {} },
      turno: null,
      upd: now
    });
  }

  function mergeState(a, b) {
    a = normalizeState(a);
    b = normalizeState(b);
    if (!a) return b;
    if (!b) return a;

    const tombstones = { disp: {}, gastos: {}, plates: {}, usuarios: {} };
    ['disp', 'gastos', 'plates', 'usuarios'].forEach(function (kind) {
      const ta = a.tombstones[kind] || {};
      const tb = b.tombstones[kind] || {};
      Object.keys(ta).forEach(function (k) { tombstones[kind][k] = num(ta[k]); });
      Object.keys(tb).forEach(function (k) {
        tombstones[kind][k] = Math.max(num(tombstones[kind][k]), num(tb[k]));
      });
    });

    const disp = dedupe(a.disp.concat(b.disp), function (d) { return d.id; })
      .filter(function (d) { return !tombstones.disp[d.id]; })
      .sort(function (x, y) { return x.ts - y.ts; });
    const gastos = dedupe(a.gastos.concat(b.gastos), function (g) { return g.id; })
      .filter(function (g) { return !tombstones.gastos[g.id]; })
      .sort(function (x, y) { return x.ts - y.ts; });
    const plates = dedupe(a.plates.concat(b.plates), function (p) { return p.placa; })
      .filter(function (p) { return !tombstones.plates[p.placa]; })
      .sort(function (x, y) { return x.placa.localeCompare(y.placa); });
    const cierres = dedupe(a.cierres.concat(b.cierres), function (c) { return c.id; })
      .sort(function (x, y) { return x.cerradoEn - y.cerradoEn; });

    const usuarios = dedupe(a.usuarios.concat(b.usuarios), function (u) { return u.usuario; })
      .filter(function (u) { return !tombstones.usuarios[u.usuario]; })
      .sort(function (x, y) { return x.usuario.localeCompare(y.usuario); });

    /* Fusión segura del turno: si los dos estados son del mismo turno, una
       actualización parcial (por ejemplo, solo la lectura inicial) no debe
       borrar una lectura final válida que el otro operador ya registró. */
    let turno;
    if (String(a.turno.id) === String(b.turno.id)) {
      const newer = num(b.turno.upd) >= num(a.turno.upd) ? b.turno : a.turno;
      const older = newer === b.turno ? a.turno : b.turno;
      turno = Object.assign({}, older, newer);
      /* Una lectura solo se pierde si ambos operadores la tienen en null.
         Si el estado más nuevo llega con null (actualización parcial) pero el
         otro ya registró la lectura, se conserva el valor no nulo. */
      turno.ini = newer.ini != null ? newer.ini : (older.ini != null ? older.ini : null);
      turno.end = newer.end != null ? newer.end : (older.end != null ? older.end : null);
      if (!turno.operador) turno.operador = older.operador || newer.operador || null;
      if (!turno.fecha) turno.fecha = older.fecha || newer.fecha;
      if (!turno.abiertoEn) turno.abiertoEn = older.abiertoEn || newer.abiertoEn;
      turno.upd = Math.max(num(a.turno.upd), num(b.turno.upd));
    } else {
      turno = num(b.turno.upd) > num(a.turno.upd) ? b.turno : a.turno;
    }

    /* Tarifas y preferencias se guardan con su propio `upd`: así una simple
       edición de despachos no pisa un cambio de tarifas hecho por el admin. */
    const tarifas = num(b.tarifas && b.tarifas.upd) > num(a.tarifas && a.tarifas.upd) ? b.tarifas : a.tarifas;
    const prefs = num(b.prefs && b.prefs.upd) > num(a.prefs && a.prefs.upd) ? b.prefs : a.prefs;

    return {
      version: 2,
      plates: plates,
      disp: disp,
      gastos: gastos,
      cierres: cierres,
      usuarios: usuarios,
      nombres: Object.assign({}, a.nombres, b.nombres),
      tarifas: normalizeTarifas(tarifas),
      prefs: normalizePrefs(prefs),
      tombstones: tombstones,
      turno: normalizeTurno(turno),
      upd: Math.max(num(a.upd), num(b.upd))
    };
  }

  function purge(s) {
    const now = Date.now();
    const retention = num(SYNC.retencionDias) * 86400000;
    const tombRetention = num(SYNC.purgaTombstonesDias) * 86400000;

    if (retention > 0) {
      s.disp = s.disp.filter(function (d) { return !d.ts || d.ts >= now - retention; });
      s.gastos = s.gastos.filter(function (g) { return !g.ts || g.ts >= now - retention; });
      s.cierres = s.cierres.filter(function (c) { return !c.cerradoEn || c.cerradoEn >= now - retention; });
    }
    if (tombRetention > 0) {
      ['disp', 'gastos', 'plates', 'usuarios'].forEach(function (kind) {
        const map = s.tombstones[kind] || {};
        Object.keys(map).forEach(function (k) {
          if (num(map[k]) < now - tombRetention) delete map[k];
        });
      });
    }
  }

  /* ---------------- estado local y eventos ---------------- */

  function persistLocal() {
    if (!state) return;
    try {
      global.localStorage.setItem(KEY, JSON.stringify(state));
      localOk = true;
    } catch (e) {
      localOk = false;
      setStatus({
        error: 'No se pudo guardar en este dispositivo (almacenamiento lleno o bloqueado).',
        hard: true,
        mode: 'error'
      });
      console.error('[Servicom] Error de localStorage:', e);
    }
  }

  function readLocal() {
    try {
      const raw = global.localStorage.getItem(KEY);
      if (!raw) return null;
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      console.warn('[Servicom] Respaldo local ilegible:', e);
      return null;
    }
  }

  function emitState() {
    stateListeners.slice().forEach(function (fn) {
      try { fn(state); } catch (e) { console.error(e); }
    });
  }

  function emitStatus() {
    const snapshot = getStatus();
    statusListeners.slice().forEach(function (fn) {
      try { fn(snapshot); } catch (e) { console.error(e); }
    });
  }

  function setStatus(patch) {
    status = Object.assign({}, status, patch);
    emitStatus();
  }

  function getStatus() {
    return Object.assign({}, status, { localOk: localOk });
  }

  /* ---------------- adaptadores de nube ---------------- */

  function configError(message) {
    const e = new Error(message);
    e.code = 'config';
    return e;
  }
  function networkError(message) {
    const e = new Error(message);
    e.code = 'network';
    return e;
  }

  function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(networkError((label || 'Operación') + ': tiempo de espera agotado'));
      }, ms);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(function () {
      clearTimeout(timer);
    });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      const existing = document.querySelector('script[data-servicom-src="' + src + '"]');
      if (existing) {
        if (existing.dataset.loaded === '1') resolve();
        else {
          existing.addEventListener('load', function () { resolve(); });
          existing.addEventListener('error', function () { reject(networkError('No se pudo cargar ' + src)); });
        }
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.dataset.servicomSrc = src;
      s.onload = function () { s.dataset.loaded = '1'; resolve(); };
      s.onerror = function () { reject(networkError('No se pudo cargar ' + src)); };
      document.head.appendChild(s);
    });
  }

  function firebaseAdapter() {
    const c = CFG.storage.firebase;
    if (!c.apiKey || !c.projectId || !c.appId) {
      throw configError('Firebase no está configurado (apiKey/projectId/appId).');
    }
    return loadScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js')
      .then(function () {
        if (c.usarAuthAnonimo) {
          return loadScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js');
        }
      })
      .then(function () {
        return loadScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js');
      })
      .then(function () {
        if (!global.firebase) throw configError('Firebase no cargó correctamente.');
        const appName = 'servicom-agua';
        const app = (global.firebase.apps || []).find(function (a) { return a.name === appName; }) ||
          global.firebase.initializeApp({
            apiKey: c.apiKey,
            authDomain: c.authDomain || undefined,
            projectId: c.projectId,
            storageBucket: c.storageBucket || undefined,
            messagingSenderId: c.messagingSenderId || undefined,
            appId: c.appId
          }, appName);

        const authReady = c.usarAuthAnonimo && app.auth
          ? withTimeout((app.auth().currentUser ? Promise.resolve() : app.auth().signInAnonymously()), SYNC.timeoutMs, 'Autenticación Firebase')
          : Promise.resolve();

        return authReady.then(function () {
          const db = app.firestore();
          const ref = db.collection(c.collection || 'servicom').doc(c.docId || 'agua_compartida');
          return {
            name: 'firebase',
            pull: function () {
              return ref.get().then(function (snap) {
                if (!snap.exists) return null;
                const d = snap.data() || {};
                if (d.json) {
                  try { return JSON.parse(d.json); } catch (e) { return null; }
                }
                return d.payload || null;
              });
            },
            push: function (s) {
              return ref.set({
                json: JSON.stringify(s),
                upd: s.upd,
                updated_ms: s.upd,
                updated_at: global.firebase.firestore.FieldValue.serverTimestamp()
              });
            },
            subscribe: function (ok, fail) {
              let unsub = function () {};
              try {
                unsub = ref.onSnapshot(function (snap) {
                  if (!snap.exists) return;
                  if (snap.metadata && snap.metadata.hasPendingWrites) return;
                  const d = snap.data() || {};
                  let raw = d.payload || null;
                  if (d.json) {
                    try { raw = JSON.parse(d.json); } catch (e) { raw = null; }
                  }
                  if (raw) ok(raw);
                }, function (e) { fail(e); });
              } catch (e) { fail(e); }
              return function () { try { unsub(); } catch (e) {} };
            }
          };
        });
      });
  }

  function supabaseAdapter() {
    const c = CFG.storage.supabase;
    if (!c.url || !c.anonKey) throw configError('Supabase no está configurado (url/anonKey).');
    const base = c.url.replace(/\/+$/, '') + '/rest/v1/' + encodeURIComponent(c.table || 'agua_servicom');
    const id = c.id || 'agua_compartida';
    const headers = {
      apikey: c.anonKey,
      Authorization: 'Bearer ' + c.anonKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };

    function request(url, options) {
      return fetch(url, options).then(function (r) {
        if (r.ok) return r;
        return r.text().then(function (text) {
          const e = new Error('HTTP ' + r.status + (text ? ' · ' + text.slice(0, 180) : ''));
          e.status = r.status;
          throw e;
        });
      }, function () {
        throw networkError('No se pudo conectar con Supabase.');
      });
    }

    return Promise.resolve({
      name: 'supabase',
      pull: function () {
        return request(base + '?id=eq.' + encodeURIComponent(id) + '&select=payload,updated_ms&limit=1', {
          headers: headers
        }).then(function (r) { return r.json(); }).then(function (rows) {
          if (!rows || !rows.length) return null;
          let payload = rows[0].payload;
          if (typeof payload === 'string') {
            try { payload = JSON.parse(payload); } catch (e) { payload = null; }
          }
          return payload;
        });
      },
      push: function (s) {
        return request(base + '?on_conflict=id', {
          method: 'POST',
          headers: Object.assign({}, headers, {
            Prefer: 'resolution=merge-duplicates,return=minimal'
          }),
          body: JSON.stringify([{ id: id, payload: s, updated_ms: s.upd }])
        });
      },
      subscribe: function (ok, fail) {
        const tick = function () {
          if (document.hidden || writing) return;
          withTimeout(this.pull(), SYNC.timeoutMs, 'Lectura Supabase')
            .then(function (raw) { if (raw) ok(raw); })
            .catch(function (e) {
              if (classifyError(e) === 'config') fail(e);
              else setStatus({
                mode: 'offline',
                online: false,
                error: 'Sin conexión con Supabase. Los datos siguen guardándose en este dispositivo.'
              });
            });
        }.bind(this);
        clearInterval(pollTimer);
        pollTimer = setInterval(tick, num(SYNC.pollMs) || 15000);
        return function () { clearInterval(pollTimer); pollTimer = null; };
      }
    });
  }

  function createAdapter() {
    const provider = String(CFG.storage.provider || 'local').toLowerCase();
    if (provider === 'firebase') return firebaseAdapter();
    if (provider === 'supabase') return supabaseAdapter();
    if (provider === 'local') return Promise.resolve(null);
    return Promise.reject(configError('Proveedor de almacenamiento desconocido: ' + provider));
  }

  /* ---------------- errores y reintentos ---------------- */

  function classifyError(e) {
    const code = String((e && (e.code || e.status)) || '').toLowerCase();
    const msg = String((e && e.message) || e || '').toLowerCase();
    const text = code + ' ' + msg;
    if (/permission-denied|unauthenticated|failed-precondition|invalid-argument|invalid-api-key|api key|api-key|project|appid|not configured|operation-not-allowed|admin-restricted|unauthorized-domain|401|403|404|does not exist|relation .*does not exist|jwt/.test(text)) {
      return 'config';
    }
    return 'network';
  }

  function friendlyError(kind) {
    if (kind === 'config') {
      return 'No se pudo conectar a la base compartida. Revisa las credenciales y permisos en js/config.js. Los datos se guardan solo en este dispositivo.';
    }
    return 'Sin conexión con la nube. Los cambios se guardan en este dispositivo y se reintentará la sincronización automáticamente.';
  }

  function handleCloudError(e) {
    const kind = classifyError(e);
    if (kind === 'config') {
      if (cloudUnsub) { try { cloudUnsub(); } catch (x) {} cloudUnsub = null; }
      clearTimeout(writeTimer);
      writing = false;
      setStatus({
        mode: 'error',
        online: false,
        syncing: false,
        hard: true,
        pending: true,
        retrying: false,
        error: friendlyError('config')
      });
      console.error('[Servicom] Error de configuración/permisos en la nube:', e);
    } else {
      setStatus({
        mode: 'offline',
        online: false,
        syncing: false,
        hard: false,
        pending: true,
        error: friendlyError('network')
      });
      console.warn('[Servicom] Sin conexión con la nube:', e);
      scheduleRetry();
    }
  }

  function scheduleRetry() {
    if (!cloud || status.hard) return;
    if (retryCount >= num(SYNC.maxReintentos)) {
      setStatus({
        retrying: false,
        retryIn: 0,
        error: friendlyError('network') + ' Puedes reintentar manualmente desde el indicador de sincronización.'
      });
      return;
    }
    retryCount += 1;
    const delay = Math.min(
      num(SYNC.retryBaseMs) * Math.pow(2, retryCount - 1),
      num(SYNC.retryMaxMs)
    );
    clearTimeout(retryTimer);
    setStatus({ retrying: true, retryIn: delay, mode: 'offline' });
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (status.hard) return;
      if (!cloudUnsub) connectCloud(!!readLocal());
      else pushNow(false);
    }, delay);
  }

  function schedulePush(delay) {
    if (!cloud || status.hard) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(function () {
      writeTimer = null;
      pushNow(false);
    }, delay == null ? 450 : delay);
  }

  async function pushNow(skipPull) {
    if (!cloud || status.hard) return;
    if (writing) { pendingWrite = true; return; }
    writing = true;
    pendingWrite = false;
    setStatus({ syncing: true, pending: true });

    try {
      if (!skipPull) {
        const raw = await withTimeout(cloud.pull(), SYNC.timeoutMs, 'Lectura en la nube');
        if (raw) {
          const remote = normalizeState(raw);
          if (remote) {
            const merged = mergeState(state, remote);
            if (stable(merged) !== stable(state)) {
              state = merged;
              purge(state);
              persistLocal();
              emitState();
            }
          }
        }
      }

      state.upd = Date.now();
      persistLocal();
      await withTimeout(cloud.push(state), SYNC.timeoutMs, 'Escritura en la nube');

      retryCount = 0;
      setStatus({
        mode: 'cloud',
        online: true,
        syncing: false,
        pending: false,
        hard: false,
        error: null,
        retrying: false,
        retryIn: 0,
        lastSync: Date.now()
      });
      emitState();
    } catch (e) {
      handleCloudError(e);
    } finally {
      writing = false;
      if (pendingWrite) {
        pendingWrite = false;
        schedulePush(180);
      }
    }
  }

  function applyRemote(raw) {
    const incoming = normalizeState(raw);
    if (!incoming) return;
    const merged = mergeState(state, incoming);
    if (stable(merged) === stable(state)) return;

    const mergedSignature = stable(merged);
    const incomingSignature = stable(incoming);
    state = merged;
    purge(state);
    persistLocal();
    emitState();

    if (mergedSignature !== incomingSignature) schedulePush(250);
  }

  async function connectCloud(hadLocal) {
    setStatus({
      mode: 'connecting',
      provider: CFG.storage.provider,
      online: false,
      syncing: true,
      error: null,
      hard: false
    });

    try {
      cloud = await withTimeout(createAdapter(), SYNC.timeoutMs, 'Conexión inicial');
      if (!cloud) {
        setStatus({ mode: 'local', online: true, syncing: false });
        return;
      }

      const raw = await withTimeout(cloud.pull(), SYNC.timeoutMs, 'Carga inicial');
      const remote = raw ? normalizeState(raw) : null;

      if (remote) {
        const before = state;
        state = hadLocal ? mergeState(state, remote) : remote;
        purge(state);
        persistLocal();
        if (stable(state) !== stable(before)) emitState();
      }

      retryCount = 0;
      setStatus({
        mode: 'cloud',
        online: true,
        syncing: false,
        pending: !remote,
        hard: false,
        error: null,
        lastSync: remote ? Date.now() : null
      });

      cloudUnsub = cloud.subscribe(applyRemote, handleCloudError);

      if (!remote || (hadLocal && num(state.upd) > num(remote.upd))) {
        await pushNow(true);
      }
    } catch (e) {
      handleCloudError(e);
    }
  }

  /* ---------------- API pública ---------------- */

  function init() {
    if (initPromise) return initPromise;
    initPromise = (async function () {
      const local = readLocal();
      const hadLocal = !!local;
      state = local || defaults();
      purge(state);
      persistLocal();

      if (String(CFG.storage.provider || 'local').toLowerCase() === 'local') {
        setStatus({
          provider: 'local',
          mode: 'local',
          online: true,
          syncing: false,
          pending: false,
          hard: false,
          error: null
        });
        hookBrowserEvents();
        return state;
      }

      await connectCloud(hadLocal);
      hookBrowserEvents();
      return state;
    })();
    return initPromise;
  }

  function update(mutator) {
    if (!state) state = defaults();
    if (typeof mutator === 'function') mutator(state);
    state.upd = Date.now();
    purge(state);
    persistLocal();
    emitState();
    schedulePush();
    return state;
  }

  function replaceState(payload) {
    const next = normalizeState(payload);
    if (!next) throw new Error('El respaldo no contiene datos válidos.');
    state = next;
    state.upd = Date.now();
    purge(state);
    persistLocal();
    emitState();
    schedulePush(100);
    return state;
  }

  function mergeExternal(payload) {
    const incoming = normalizeState(payload);
    if (!incoming) throw new Error('El respaldo no contiene datos válidos.');
    state = mergeState(state || defaults(), incoming);
    state.upd = Date.now();
    purge(state);
    persistLocal();
    emitState();
    schedulePush(100);
    return state;
  }

  function get() { return state; }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    stateListeners.push(fn);
    return function () {
      const i = stateListeners.indexOf(fn);
      if (i >= 0) stateListeners.splice(i, 1);
    };
  }

  function onStatus(fn) {
    if (typeof fn !== 'function') return function () {};
    statusListeners.push(fn);
    fn(getStatus());
    return function () {
      const i = statusListeners.indexOf(fn);
      if (i >= 0) statusListeners.splice(i, 1);
    };
  }

  async function retry() {
    if (String(CFG.storage.provider || 'local').toLowerCase() === 'local') {
      setStatus({ mode: 'local', error: null, hard: false, online: true });
      return;
    }
    retryCount = 0;
    clearTimeout(retryTimer);
    retryTimer = null;
    if (status.hard) setStatus({ hard: false, error: null });
    if (!cloud || !cloudUnsub) {
      cloud = null;
      cloudUnsub = null;
      await connectCloud(!!readLocal());
    } else {
      await pushNow(false);
    }
  }

  async function flush() {
    if (!cloud) return;
    clearTimeout(writeTimer);
    writeTimer = null;
    await pushNow(false);
  }

  function backupObject(userName) {
    return {
      meta: {
        app: CFG.app.nombre,
        empresa: CFG.app.empresa,
        version: CFG.app.version,
        exportedAt: new Date().toISOString(),
        exportedBy: userName || 'Sin sesión'
      },
      data: clone(state || defaults())
    };
  }

  function downloadBlob(content, filename, mime) {
    const blob = content instanceof global.Blob ? content : new global.Blob([content], { type: mime || 'application/octet-stream' });
    const url = global.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { global.URL.revokeObjectURL(url); }, 1500);
  }

  function downloadBackup(userName) {
    const obj = backupObject(userName);
    downloadBlob(
      JSON.stringify(obj, null, 2),
      'Respaldo_Servicom_Agua_' + todayStr() + '.json',
      'application/json'
    );
  }

  function hookBrowserEvents() {
    if (hookBrowserEvents.done) return;
    hookBrowserEvents.done = true;

    global.addEventListener('storage', function (e) {
      if (e.key !== KEY || !e.newValue) return;
      try {
        const incoming = normalizeState(JSON.parse(e.newValue));
        if (!incoming) return;
        const merged = mergeState(state, incoming);
        if (stable(merged) !== stable(state)) {
          state = merged;
          purge(state);
          emitState();
        }
      } catch (x) { /* ignora escrituras externas inválidas */ }
    });

    global.addEventListener('online', function () {
      if (status.mode === 'offline' && cloud && !status.hard) {
        retryCount = 0;
        pushNow(false);
      }
    });

    global.addEventListener('offline', function () {
      if (cloud && !status.hard) {
        setStatus({
          mode: 'offline',
          online: false,
          error: friendlyError('network')
        });
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (!cloud || status.hard) return;
      if (document.hidden) {
        if (!writing) pushNow(false);
      } else if (status.mode === 'offline') {
        retryCount = 0;
        pushNow(false);
      }
    });
  }

  global.SCStorage = {
    init: init,
    get: get,
    update: update,
    replaceState: replaceState,
    mergeExternal: mergeExternal,
    subscribe: subscribe,
    onStatus: onStatus,
    getStatus: getStatus,
    retry: retry,
    flush: flush,
    backupObject: backupObject,
    downloadBackup: downloadBackup,
    todayStr: todayStr
  };
})(window);
