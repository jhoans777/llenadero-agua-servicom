/* ============================================================
   Controlador de interfaz · flujo de 3 pasos
   ============================================================ */
(function (global) {
  'use strict';

  const CFG = global.APP_CONFIG;
  const M = global.SCMeter;
  const A = global.SCAuth;
  const ST = global.SCStorage;
  const R = global.SCReports;
  const $ = function (id) { return document.getElementById(id); };

  let user = null;
  let toastTimer = null;
  let dialogResolve = null;
  let noticeDismissed = false;
  let reportDefaultsSet = false;
  let origPlate = null;
  let profileEdit = null;
  let passTarget = null;
  let passOtp = { user: null, token: null };
  let recoverOtp = { user: null, token: null };
  let storageReady = null;
  let cierresExpanded = false;

  /* Campos del formulario que no deben perderse cuando llega una
     actualización remota mientras el operador los está editando. */
  const FORM_FIELDS = [
    'placa', 'ini', 'fin', 'm3in', 'valor', 'emp', 'vale',
    'gDesc', 'gVal', 'tIni', 'cIni', 'tEnd'
  ];
  const dirtyFields = Object.create(null);

  const ui = {
    mode: null,
    medio: 'Efectivo',
    editId: null,
    finAuto: '',
    finM: 0,
    lastAuto: '',
    iniManual: false,
    filter: 'all',
    repMode: 'dia',
    tab: 0
  };

  /* ---------------- arranque y sesión ---------------- */

  function ensureStorage() {
    /* ST.init() ya es idempotente, pero además reutilizamos esta promesa
       para que boot() y enterApp() nunca lo disparen dos veces. */
    if (storageReady) return storageReady;
    if (ST.get()) return Promise.resolve(ST.get());
    storageReady = Promise.resolve()
      .then(function () { return ST.init(); })
      .then(function (s) { return s || ST.get(); })
      .catch(function (e) {
        console.error('[Servicom] Error al iniciar el almacenamiento:', e);
        storageReady = null;
        return ST.get();
      });
    return storageReady;
  }

  function boot() {
    bindEvents();
    M.setTarifaProvider(function () {
      const s = ST.get();
      return s && s.tarifas ? s.tarifas : CFG.tarifas;
    });
    const versionEl = $('appVersion');
    if (versionEl) versionEl.textContent = 'Versión ' + (CFG.app.version || '');
    console.info('[Servicom] Versión ' + (CFG.app.version || '') + ' cargada.');
    $('bootMsg').textContent = 'Cargando perfiles y datos…';
    ensureStorage().then(function () {
      syncAuthUsers();
      applyHighContrastPref();
      const session = A.current();
      if (session) enterApp(session);
      else showLogin();
    });
  }

  function syncAuthUsers() {
    const s = ST.get();
    A.setExtraUsers(s && Array.isArray(s.usuarios) ? s.usuarios : []);
  }

  function currentPrefs() {
    const s = ST.get();
    return (s && s.prefs) || CFG.preferencias || { defaultMedio: 'recordar', highContrast: false };
  }

  function applyHighContrastPref() {
    const on = !!currentPrefs().highContrast;
    if (document.body) document.body.classList.toggle('high-contrast', on);
  }

  function applyDefaultMedio() {
    const pref = currentPrefs().defaultMedio;
    if (pref === 'Efectivo' || pref === 'Transferencia') ui.medio = pref;
  }

  function applyEnterPreferences() {
    applyHighContrastPref();
    applyDefaultMedio();
  }

  function showLogin() {
    $('bootScreen').classList.add('hidden');
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('loginError').classList.add('hidden');
    $('loginPass').value = '';
    setTimeout(function () { $('loginUser').focus(); }, 80);
  }

  async function enterApp(session) {
    user = session;
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    $('bootScreen').classList.remove('hidden');
    $('bootMsg').textContent = 'Conectando datos compartidos…';
    $('sessionName').textContent = session.nombre;

    syncAuthUsers();
    applyRoleVisibility();

    ensureReportDefaults();
    ST.onStatus(renderSyncStatus);
    ST.subscribe(function () {
      if ($('appView').classList.contains('hidden')) return;
      syncAuthUsers();
      const live = A.current();
      if (!live) { A.logout(); global.location.reload(); return; }
      user = live;
      $('sessionName').textContent = user.nombre;
      applyRoleVisibility();
      applyHighContrastPref();
      renderAll();
      renderSettingsCloud();
    });

    try {
      await ensureStorage();
    } catch (e) {
      console.error('[Servicom] Error al iniciar el almacenamiento:', e);
    }

    syncAuthUsers();
    const live = A.current();
    if (!live) { showLogin(); return; }
    user = live;
    $('sessionName').textContent = user.nombre;
    applyRoleVisibility();
    applyEnterPreferences();

    $('bootScreen').classList.add('hidden');
    renderAll();
  }

  function isAdmin() {
    return !!(user && user.rol === 'Administrador');
  }

  function applyRoleVisibility() {
    const admin = isAdmin();
    if ($('n3')) $('n3').classList.toggle('hidden', !admin);
    if ($('s3')) $('s3').classList.toggle('hidden', !admin);
    if ($('setManageProfiles')) $('setManageProfiles').classList.toggle('hidden', !admin);
    if (!admin && ui.tab === 3) showTab(0);
  }

  function onLoginSubmit(e) {
    e.preventDefault();
    const res = A.login($('loginUser').value, $('loginPass').value);
    if (!res.ok) {
      $('loginError').textContent = res.error;
      $('loginError').classList.remove('hidden');
      $('loginPass').value = '';
      $('loginPass').focus();
      return;
    }
    $('loginError').classList.add('hidden');
    enterApp(res.user);
  }

  async function logout() {
    const ok = await ask('¿Cerrar la sesión de ' + (user ? user.nombre : 'este operador') + '?', 'Cerrar sesión');
    if (!ok) return;
    try {
      await Promise.race([
        ST.flush(),
        new Promise(function (resolve) { setTimeout(resolve, 2500); })
      ]);
    } catch (e) { /* el respaldo local ya está guardado */ }
    A.logout();
    global.location.reload();
  }

  /* ---------------- campos sin guardar ---------------- */

  function markDirty(id) { if (id) dirtyFields[id] = true; }
  function clearDirty() { Object.keys(dirtyFields).forEach(function (k) { delete dirtyFields[k]; }); }

  function snapshotForm() {
    const snap = {};
    FORM_FIELDS.forEach(function (id) {
      const el = $(id);
      if (!el) return;
      const focused = document.activeElement === el;
      if (!focused && !dirtyFields[id]) return;
      let start = null, end = null;
      try { start = el.selectionStart; end = el.selectionEnd; } catch (e) { /* noop */ }
      snap[id] = { value: el.value, focused: focused, start: start, end: end };
    });
    return snap;
  }

  function restoreForm(snap) {
    Object.keys(snap).forEach(function (id) {
      const el = $(id);
      if (!el) return;
      const item = snap[id];
      if (el.value !== item.value) el.value = item.value;
      if (item.focused) {
        if (document.activeElement !== el) { try { el.focus(); } catch (e) { /* noop */ } }
        try { el.setSelectionRange(item.start, item.end); } catch (e) { /* noop */ }
      }
    });
  }

  /* ---------------- render general ---------------- */

  function renderAll() {
    const s = ST.get();
    if (!s) return;
    const keep = snapshotForm();
    renderHeader(s);
    renderDispatch(s);
    renderCierre(s);
    renderHistory(s);
    renderPlates(s);
    if (isAdmin()) {
      renderAdminProfiles(s);
    }
    renderReportCompanies(s);
    renderReportPanel();
    renderReportPreview(s);
    renderSyncStatus(ST.getStatus());
    restoreForm(keep);
  }

  function renderHeader(s) {
    const st = M.stats(s, s.turno.id);
    $('aLast').textContent = st.last != null ? M.num(st.last) : '—';
    $('aDif').textContent = M.num(st.dif);
    $('aReg').textContent = M.num(st.reg);
    $('aDesc').textContent = M.signed(st.desc);
    $('aDescBox').title = 'Diferencia entre el consumo del medidor y los m³ registrados';
    $('aDescBox').classList.toggle('pending', !st.hasEnd);
    $('aDescBox').classList.toggle('good', st.hasEnd && st.desc === 0);
    $('aDescBox').classList.toggle('bad', st.hasEnd && st.desc !== 0);

    const tIni = $('tIni');
    tIni.placeholder = st.ti != null ? String(st.ti) : 'auto';
    if (document.activeElement !== tIni) {
      tIni.value = s.turno.ini != null ? s.turno.ini : '';
    }
    $('turnoLabel').textContent = s.turno && s.turno.fecha ? 'Turno ' + s.turno.fecha : '';

    syncIniFromTurn(s.turno.ini);
  }

  function syncIniFromTurn(value) {
    if (ui.iniManual) return;
    const ini = $('ini');
    if (!ini || document.activeElement === ini) return;
    const list = currentTurnList();
    if (list.length) return;
    if (!M.isInt(value)) return;
    const next = String(Number(value));
    if (ini.value === next) return;
    ini.value = next;
    delete dirtyFields.ini;
    pre();
  }

  /* ---------------- nuevo despacho ---------------- */

  function plateOf(placa, s) {
    s = s || ST.get();
    return (s.plates || []).find(function (p) { return p.placa === placa; }) || null;
  }

  function plateChars(placa) {
    return String(placa == null ? '' : placa).toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  /* La placa habilita el paso 2 si está autorizada o si ya tiene al menos
     5 caracteres alfanuméricos. Así no se bloquean formatos especiales ni
     placas cortas, pero se conserva el formato ABC-123 al completar 6. */
  function plateReady(placa, p) {
    return !!p || plateChars(placa).length >= 5;
  }

  function currentTurnList(s) {
    s = s || ST.get();
    return M.currentTurnDispatches(s, s.turno.id);
  }

  function calc() {
    const i = $('ini').value;
    const f = $('fin').value;
    const m = M.calcularM3(i, f);
    const auto = m ? M.tarifa(m) : 0;
    const manual = $('valor').value;
    const val = manual !== '' && M.isInt(manual) ? Number(manual) : auto;
    return { p: plateOf($('placa').value), m: m, auto: auto, val: val, ini: i, fin: f };
  }

  function prevFin(s) {
    const list = currentTurnList(s);
    if (ui.editId) {
      const idx = list.findIndex(function (d) { return d.id === ui.editId; });
      return idx > 0 ? list[idx - 1].fin : null;
    }
    return list.length ? list[list.length - 1].fin : null;
  }

  function renderDispatch(s) {
    s = s || ST.get();
    if (!s) return;
    const placa = $('placa').value;
    const c = calc();
    const p = c.p;
    const okPlate = plateReady(placa, p);
    const canCredit = !!p && p.modo === 'credito';

    /* Vehículo de solo contado (o aún no autorizado): la modalidad queda
       fija en Contado. Si la placa no está lista, no borramos un Contado
       ya elegido; solo descartamos un Crédito que ya no aplica. */
    if (!canCredit) {
      if (okPlate) ui.mode = 'Contado';
      else if (ui.mode === 'Crédito') ui.mode = null;
    }

    $('st2').classList.toggle('locked', !okPlate);
    $('st3').classList.toggle('locked', !(c.m > 0));

    let authHtml = '';
    if (p) {
      authHtml = '<div class="alert ' + (canCredit ? 'a-cr' : 'a-ok') + '">' +
        (canCredit ? 'AUTORIZADO · CRÉDITO ABIERTO' : 'AUTORIZADO · SOLO CONTADO') +
        '<br>' + M.esc(p.empresa) + (p.color ? ' (' + M.esc(p.color) + ')' : '') +
        (p.vol ? ' — Lleva normalmente ' + p.vol + ' m³' : '') + '</div>';
    } else if (okPlate) {
      authHtml = '<div class="alert a-b">NO AUTORIZADO PARA CRÉDITO · PAGO OBLIGATORIO DE CONTADO</div>';
    }
    $('auth').innerHTML = authHtml;

    const nm = (s.nombres && s.nombres[placa]) || (p ? p.empresa : '');
    const empEl = $('emp');
    if (!dirtyFields.emp && document.activeElement !== empEl && (empEl.value === '' || empEl.value === ui.lastAuto)) {
      if (empEl.value !== nm) empEl.value = nm;
      ui.lastAuto = nm;
    }

    const repeated = currentTurnList(s).filter(function (d) {
      return d.placa === placa && d.id !== ui.editId;
    });
    $('rep').innerHTML = repeated.length
      ? '<div class="alert a-w">Este vehículo ya cargó en el turno ' + repeated.length +
        ' vez/veces. Último: ' + M.nowTime(repeated[repeated.length - 1].ts) +
        ' — ' + repeated[repeated.length - 1].m3 + ' m³ (' + repeated[repeated.length - 1].modo + ')</div>'
      : '';

    let warn = '';
    const i = $('ini').value;
    const f = $('fin').value;
    if (M.isInt(i) && M.isInt(f) && Number(f) <= Number(i)) {
      warn += '<div class="alert a-b">La lectura final debe ser mayor que la inicial: el medidor sube al despachar.</div>';
    }
    const pf = prevFin(s);
    if (M.isInt(i) && pf != null) {
      if (Number(i) > pf) {
        warn += '<div class="alert a-w">Aviso: el medidor subió entre carros sin registrar. Faltan ' + (Number(i) - pf) + ' m³ (el carro anterior terminó en ' + pf + ').</div>';
      } else if (Number(i) < pf) {
        warn += '<div class="alert a-w">Aviso: la lectura inicial (' + i + ') bajó respecto a la final anterior (' + pf + ').</div>';
      }
    }
    $('warn').innerHTML = warn;
    $('m3').textContent = c.m ? c.m + ' m³' : '— m³';

    $('rec').innerHTML = p && p.vol > 0 && M.isInt(i)
      ? '<button type="button" class="btn ghost sm" id="useRecBtn">Cargar ' + p.vol + ' m³ habituales</button>'
      : '';
    $('var').innerHTML = p && c.m && p.vol && c.m !== Number(p.vol)
      ? '<div class="alert a-w">Aviso: este carro lleva normalmente ' + p.vol + ' m³ (hoy registra ' + c.m + ' m³).</div>'
      : '';

    $('bCr').style.display = canCredit ? '' : 'none';
    $('bCr').classList.toggle('sel', ui.mode === 'Crédito');
    $('bCo').classList.toggle('sel', ui.mode === 'Contado');
    $('payBox').classList.toggle('hidden', ui.mode !== 'Contado');
    $('mEf').classList.toggle('sel', ui.medio === 'Efectivo');
    $('mTr').classList.toggle('sel', ui.medio === 'Transferencia');

    $('tot').innerHTML = c.m > 0 && ui.mode
      ? (ui.mode === 'Contado'
        ? 'TOTAL CONTADO: <span>' + M.money(c.val) + '</span><small>Pagado ahora en ' + M.esc(ui.medio) + ' · entra al recaudo del turno</small>'
        : 'CRÉDITO ABIERTO: <span>' + M.money(c.val) + '</span><small>Pendiente por cobrar (cuenta corriente) · no entra al efectivo del turno</small>')
      : '';

    const sugerido = p && p.sugerido ? Number(p.sugerido) : 0;
    $('valRef').innerHTML = c.m > 0
      ? '<div class="alert a-w">Cálculo por m³: ' + M.money(c.auto) +
        (sugerido ? ' · Valor sugerido para esta placa: ' + M.money(sugerido) : '') +
        (ui.mode === 'Crédito' ? '<br>Este valor se suma a la cartera a crédito (pendiente por cobrar).' : '') +
        '</div>'
      : '';
    let btns = '';
    if (c.m > 0) {
      if (c.val !== c.auto) btns += '<button type="button" class="btn ghost sm" id="useCalcBtn">Usar cálculo por m³ (' + M.money(c.auto) + ')</button>';
      if (sugerido && c.val !== sugerido) btns += '<button type="button" class="btn ghost sm" id="useSugBtn">Usar sugerido (' + M.money(sugerido) + ')</button>';
    }
    $('valBtns').innerHTML = btns;

    $('editBan').innerHTML = ui.editId
      ? '<div class="alert a-w">Editando un despacho. <button type="button" class="btn ghost xs" id="cancelEditBtn">Cancelar edición</button></div>'
      : '';
  }

  function updateSuggestions(s) {
    s = s || ST.get();
    if (!s) return;
    const v = $('placa').value;
    const matches = plateOf(v, s) ? [] : (s.plates || []).filter(function (p) {
      return p.placa.indexOf(v) >= 0;
    }).slice(0, 8);
    $('sug').innerHTML = matches.map(function (p) {
      return '<button type="button" data-placa="' + M.esc(p.placa) + '">' + M.esc(p.placa) + '</button>';
    }).join('');
  }

  function onPlateInput() {
    const el = $('placa');
    const norm = M.normPlate(el.value);
    if (el.value !== norm) el.value = norm;
    $('valor').value = '';
    delete dirtyFields.valor;
    ui.mode = null;
    ui.finM = 0;
    ui.lastAuto = '';
    const s = ST.get();
    updateSuggestions(s);
    renderDispatch(s);
  }

  function pickPlate(placa) {
    $('placa').value = placa;
    onPlateInput();
    $('ini').focus();
  }

  function pre() {
    const i = $('ini').value;
    const f = $('fin').value;
    if (f === '' || f === ui.finAuto) {
      const prefix = M.isInt(i) && i.length > 2 ? i.slice(0, -2) : '';
      $('fin').value = prefix;
      delete dirtyFields.fin;
      ui.finAuto = prefix;
    }
  }

  function onNum(el) {
    const clean = el.value.replace(/\D/g, '');
    if (el.value !== clean) el.value = clean;
    if (el.id === 'ini') ui.iniManual = true;
    if (el.id !== 'valor') {
      $('valor').value = '';
      delete dirtyFields.valor;
    }

    if (el.id === 'fin') {
      /* Edición libre de la lectura final: no se recorta a 2 dígitos. */
      ui.finM = 0;
      $('m3in').value = '';
      delete dirtyFields.m3in;
    } else if (el.id === 'ini') {
      if (ui.finM && M.isInt(el.value)) {
        $('fin').value = String(Number(el.value) + ui.finM);
        delete dirtyFields.fin;
        ui.finAuto = '';
      } else {
        pre();
      }
    }
    renderDispatch(ST.get());
  }

  function onValueInput() {
    const el = $('valor');
    const clean = el.value.replace(/\D/g, '');
    if (el.value !== clean) el.value = clean;
    renderDispatch(ST.get());
  }

  async function onM3Input() {
    const el = $('m3in');
    const clean = el.value.replace(/\D/g, '');
    if (el.value !== clean) el.value = clean;
    $('valor').value = '';
    delete dirtyFields.valor;

    if (el.value === '' || Number(el.value) === 0) {
      const ini = $('ini').value;
      const fin = $('fin').value;
      /* Solo borramos la lectura final si era el cálculo automático.
         Si el operador escribió una lectura manual, se conserva. */
      const prevAuto = ui.finM && M.isInt(ini) ? String(Number(ini) + ui.finM) : '';
      const matchesAuto = fin !== '' && (fin === prevAuto || fin === ui.finAuto);
      ui.finM = 0;
      if (matchesAuto) {
        $('fin').value = '';
        delete dirtyFields.fin;
        ui.finAuto = '';
        pre();
      }
      renderDispatch(ST.get());
      return;
    }
    if (!M.isInt($('ini').value)) {
      el.value = '';
      delete dirtyFields.m3in;
      await say('Escribe primero la lectura inicial.');
      return;
    }
    ui.finM = Number(el.value);
    $('fin').value = String(Number($('ini').value) + ui.finM);
    delete dirtyFields.fin;
    ui.finAuto = '';
    renderDispatch(ST.get());
  }

  function useRec() {
    const p = plateOf($('placa').value);
    if (!p || !(Number(p.vol) > 0)) return;
    $('m3in').value = p.vol;
    $('valor').value = '';
    delete dirtyFields.m3in;
    delete dirtyFields.valor;
    if (M.isInt($('ini').value)) {
      ui.finM = Number(p.vol);
      $('fin').value = String(Number($('ini').value) + ui.finM);
      delete dirtyFields.fin;
      ui.finAuto = '';
    }
    renderDispatch(ST.get());
  }

  function useCalc() {
    $('valor').value = '';
    delete dirtyFields.valor;
    renderDispatch(ST.get());
  }

  function useSug() {
    const p = plateOf($('placa').value);
    if (p && p.sugerido) {
      $('valor').value = p.sugerido;
      delete dirtyFields.valor;
      renderDispatch(ST.get());
    }
  }

  function resetForm() {
    ui.editId = null;
    ui.mode = null;
    /* Si el administrador fijó un medio predeterminado en ⚙, se aplica al
       iniciar el siguiente despacho. Con "Recordar último usado" se conserva
       el medio del despacho anterior. */
    applyDefaultMedio();
    ui.finAuto = '';
    ui.finM = 0;
    ui.lastAuto = '';
    ui.iniManual = false;
    $('placa').value = '';
    $('ini').value = '';
    $('fin').value = '';
    $('m3in').value = '';
    $('valor').value = '';
    $('emp').value = '';
    $('vale').value = '';
    clearDirty();

    const s = ST.get();
    if (s) {
      const ini = M.suggestInitial(s);
      if (ini != null) $('ini').value = String(ini);
      pre();
      updateSuggestions(s);
      renderDispatch(s);
    }
  }

  async function saveDispatch() {
    const s = ST.get();
    const c = calc();
    const placa = $('placa').value;
    const i = $('ini').value;
    const f = $('fin').value;
    const p = c.p;

    if (!plateReady(placa, p)) return say('Escribe la placa: mínimo 5 caracteres alfanuméricos (ej. ABC-123).');
    if (!M.isInt(i) || !M.isInt(f)) return say('Las lecturas deben ser números enteros.');
    if (Number(f) <= Number(i)) return say('La lectura final debe ser mayor que la inicial porque el medidor sube al despachar.');
    if (!ui.mode) return say('Elige Crédito Abierto o Contado.');
    if (!p && ui.mode === 'Crédito') return say('Vehículo no autorizado: el pago debe ser de contado.');

    const old = ui.editId ? s.disp.find(function (d) { return d.id === ui.editId; }) : null;
    const empInput = $('emp').value.trim();
    const valeInput = $('vale').value.trim();
    const empName = p ? p.empresa : (empInput || 'Particular');
    const record = {
      id: ui.editId || newId('D'),
      ts: old ? old.ts : Date.now(),
      fecha: old ? old.fecha : M.todayStr(),
      turnoId: old ? old.turnoId : s.turno.id,
      placa: placa,
      ec: empInput || empName,
      emp: empName,
      vale: valeInput,
      auth: !!p,
      ini: Number(i),
      fin: Number(f),
      m3: c.m,
      modo: ui.mode,
      medio: ui.mode === 'Contado' ? ui.medio : 'N/A - Crédito abierto',
      valor: c.val,
      operador: old ? old.operador : user.nombre,
      editadoPor: old ? user.nombre : null,
      rev: Date.now()
    };

    ST.update(function (next) {
      const idx = next.disp.findIndex(function (d) { return d.id === record.id; });
      if (idx >= 0) next.disp[idx] = record;
      else next.disp.push(record);
      if (empInput && empInput !== 'Particular' && !(p && empInput === p.empresa)) {
        next.nombres[placa] = empInput;
      }
      if (!next.turno.operador) {
        next.turno.operador = user.nombre;
        next.turno.upd = Date.now();
      }
    });

    toast('Despacho guardado: ' + c.m + ' m³', 'ok');
    resetForm();
    renderAll();
    try { global.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { global.scrollTo(0, 0); }
  }

  function editDispatch(id) {
    const s = ST.get();
    const d = s.disp.find(function (x) { return x.id === id; });
    if (!d) return;
    ui.editId = id;
    $('placa').value = d.placa;
    $('ini').value = d.ini;
    $('fin').value = d.fin;
    ui.finAuto = '';
    ui.finM = 0;
    $('m3in').value = '';
    $('emp').value = d.ec;
    $('vale').value = d.vale || '';
    ui.lastAuto = d.ec;
    ui.iniManual = true;
    ui.mode = d.modo;
    /* Si el despacho editado fue contado, su medio pasa a ser el último
       medio recordado; si era crédito, se conserva el anterior. */
    if (d.modo === 'Contado') ui.medio = d.medio === 'Transferencia' ? 'Transferencia' : 'Efectivo';
    $('valor').value = d.modo === 'Contado' ? d.valor : '';
    clearDirty();
    showTab(0);
    renderDispatch(s);
    $('placa').focus();
  }

  async function deleteDispatch(id) {
    const ok = await ask('¿Eliminar este despacho? Esta acción se sincroniza para todos los operadores.', 'Eliminar');
    if (!ok) return;
    ST.update(function (s) {
      s.tombstones.disp[id] = Date.now();
      s.disp = s.disp.filter(function (d) { return d.id !== id; });
    });
    if (ui.editId === id) resetForm();
    renderAll();
    toast('Despacho eliminado', 'warn');
  }

  /* ---------------- cierre del turno y gastos ---------------- */

  function renderCierre(s) {
    s = s || ST.get();
    const st = M.stats(s, s.turno.id);

    $('turnoResumen').innerHTML =
      '<b>Turno del ' + M.esc(M.dateLabel(s.turno.fecha)) + '</b> · ' + st.count + ' despacho(s)' +
      ' · Abierto por ' + M.esc(s.turno.operador || 'sin registrar') +
      (s.turno.ini != null ? ' · Inicial ' + s.turno.ini : '');

    $('sum').innerHTML = [
      ['Total m³ registrados', M.num(st.reg) + ' (Créd. ' + M.num(st.cr) + ' / Cont. ' + M.num(st.co) + ')'],
      ['Cartera a crédito', M.money(st.cartera)],
      ['Efectivo cobrado', M.money(st.ef)],
      ['Gastos ($)', M.money(st.gas)],
      ['Efectivo neto en caja', M.money(st.efn)],
      ['Transferencias', M.money(st.tr)],
      ['Total recaudado', M.money(st.total)]
    ].map(function (a) {
      return '<div class="card">' + M.esc(a[0]) + '<b>' + M.esc(a[1]) + '</b></div>';
    }).join('');

    const cIni = $('cIni');
    const tEnd = $('tEnd');
    cIni.placeholder = st.ti != null ? String(st.ti) : 'auto';
    tEnd.placeholder = st.last != null ? String(st.last) : 'auto';
    if (document.activeElement !== cIni) cIni.value = s.turno.ini != null ? s.turno.ini : '';
    if (document.activeElement !== tEnd) tEnd.value = s.turno.end != null ? s.turno.end : '';

    if (st.ti != null && st.last != null) {
      const cls = !st.hasEnd ? 'a-w' : (st.desc === 0 ? 'a-ok' : 'a-b');
      $('cierre').innerHTML = '<div class="alert ' + cls + '">' +
        'Consumo del medidor (m³): <b>' + M.num(st.dif) + ' m³</b> (' + st.ti + ' → ' + (st.hasEnd ? st.last : 'última registrada ' + st.last) + ')<br>' +
        (st.hasEnd ? 'Lectura final real: ' + st.last + '<br>' : '') +
        'Total registrado en despachos: ' + st.reg + ' m³ (contado ' + st.co + ' · crédito abierto ' + st.cr + ')<br>' +
        'Descuadre: ' + M.signed(st.desc) + ' m³</div>';
    } else {
      $('cierre').innerHTML = '<div class="alert a-w">Registra despachos o escribe las lecturas del turno para ver el cierre.</div>';
    }
    $('cierreExplica').innerHTML = M.explain(st).map(function (p) {
      return '<p>' + M.esc(p) + '</p>';
    }).join('');

    const gastos = s.gastos.filter(function (g) { return g.turnoId === s.turno.id; });
    $('gList').innerHTML = gastos.length
      ? gastos.map(function (g) {
        return '<div class="history-item" style="border-left-color:var(--red);margin-top:8px">' +
          '<div class="hi-top"><b>' + M.nowTime(g.ts) + ' · ' + M.esc(g.desc) + '</b><span>' + M.money(g.valor) + '</span></div>' +
          '<div class="hi-meta">Operador: ' + M.esc(g.operador) + '</div>' +
          '<div class="hi-actions"><button type="button" class="btn ghost sm" data-del-gasto="' + M.esc(g.id) + '">Eliminar</button></div></div>';
      }).join('')
      : '<p class="muted">Sin gastos en este turno.</p>';

    const empresas = Object.keys(st.by || {});
    const byVal = st.byVal || {};
    $('cart').innerHTML = empresas.length
      ? empresas.map(function (emp) {
        const total = Object.keys(st.by[emp]).reduce(function (a, p) { return a + st.by[emp][p]; }, 0);
        const totalVal = Object.keys(byVal[emp] || {}).reduce(function (a, p) { return a + (byVal[emp][p] || 0); }, 0);
        return '<p><b>' + M.esc(emp) + ': ' + total + ' m³ · ' + M.money(totalVal) + '</b><br>' +
          Object.keys(st.by[emp]).map(function (p) {
            const v = byVal[emp] && byVal[emp][p] ? byVal[emp][p] : 0;
            return M.esc(p) + ': ' + st.by[emp][p] + ' m³ · ' + M.money(v);
          }).join('<br>') +
          '</p>';
      }).join('')
      : '<p class="muted">Sin crédito abierto en este turno.</p>';

    const be = Object.keys(st.be || {});
    $('byE').innerHTML = be.length
      ? be.map(function (emp) {
        return '<p><b>' + M.esc(emp) + ': ' + st.be[emp].t + ' m³ · ' + M.money(st.be[emp].val || 0) + '</b><br>' +
          'Crédito ' + st.be[emp].cr + ' m³ (' + M.money(st.be[emp].crVal || 0) + ') · Contado ' + st.be[emp].co + ' m³ (' + M.money(st.be[emp].coVal || 0) + ')</p>';
      }).join('')
      : '<p class="muted">Sin despachos en este turno.</p>';

    const cierres = s.cierres.slice().sort(function (a, b) { return b.cerradoEn - a.cerradoEn; });
    if (cierres.length) {
      const visible = cierresExpanded ? cierres : cierres.slice(0, 5);
      let html = visible.map(function (c) {
        return '<div class="closure-item"><div><b>' + M.esc(M.dateLabel(c.fecha)) + '</b>' +
          '<small>' + M.esc(c.operador || 'Sin registrar') + ' · ' + c.count + ' despacho(s)</small></div>' +
          '<div style="text-align:right"><b>' + M.num(c.reg) + ' m³</b>' +
          '<small>Descuadre ' + M.signed(c.desc || 0) + ' · ' + M.money(c.total) + '</small></div></div>';
      }).join('');
      if (cierres.length > 5) {
        html += cierresExpanded
          ? '<button type="button" class="btn ghost sm block mt8" data-cierres-less="1">Ver últimos 5</button>'
          : '<button type="button" class="btn ghost sm block mt8" data-cierres-more="1">Ver todos (' + cierres.length + ')</button>';
      }
      $('cierresList').innerHTML = html;
    } else {
      $('cierresList').innerHTML = '<p class="muted">Todavía no hay cierres archivados.</p>';
    }
  }

  function addGasto() {
    const desc = $('gDesc').value.trim();
    const raw = $('gVal').value;
    if (!M.isInt(raw) || Number(raw) <= 0) return say('Escribe el valor del gasto.');
    const s = ST.get();
    const record = {
      id: newId('G'),
      ts: Date.now(),
      fecha: M.todayStr(),
      turnoId: s.turno.id,
      desc: desc || 'Gasto',
      valor: Number(raw),
      operador: user.nombre,
      rev: Date.now()
    };
    ST.update(function (next) { next.gastos.push(record); });
    $('gDesc').value = '';
    $('gVal').value = '';
    delete dirtyFields.gDesc;
    delete dirtyFields.gVal;
    renderAll();
    toast('Gasto agregado', 'ok');
  }

  async function deleteGasto(id) {
    const ok = await ask('¿Eliminar este gasto?', 'Eliminar');
    if (!ok) return;
    ST.update(function (s) {
      s.tombstones.gastos[id] = Date.now();
      s.gastos = s.gastos.filter(function (g) { return g.id !== id; });
    });
    renderAll();
  }

  function setTurnoIni(value) {
    ST.update(function (s) {
      s.turno.ini = M.isInt(value) ? Number(value) : null;
      s.turno.upd = Date.now();
    });
    delete dirtyFields.tIni;
    delete dirtyFields.cIni;
    syncIniFromTurn(value);
    renderAll();
  }

  function setTurnoEnd(value) {
    ST.update(function (s) {
      s.turno.end = M.isInt(value) ? Number(value) : null;
      s.turno.upd = Date.now();
    });
    delete dirtyFields.tEnd;
    renderAll();
  }

  async function newShift() {
    const s = ST.get();
    const st = M.stats(s, s.turno.id);
    const hasData = st.count > 0 || st.gas > 0 || st.ti != null || st.last != null;
    const needsEnd = st.count > 0 || st.ti != null || st.last != null;

    if (needsEnd && !st.hasEnd) {
      await say('⚠ Falta escribir la lectura REAL del medidor al cierre.\n\nEscribe la lectura final REAL del turno antes de cerrar.');
      const tEnd = $('tEnd');
      if (tEnd) {
        try { tEnd.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* noop */ }
        try { tEnd.focus(); } catch (e) { /* noop */ }
      }
      return;
    }

    if (!await ask('¿Cerrar el turno actual e iniciar uno nuevo?\n\nSe archivará el cierre y el historial de días anteriores se conserva. Las placas no se modifican.', 'Continuar')) return;
    if (hasData && !await ask('CONFIRMA: se archivará el cierre de este turno y se reiniciarán las lecturas del medidor. ¿Ya descargaste el Excel o el respaldo?', 'Sí, cerrar turno')) return;

    const lastFin = M.lastReading(s);
    ST.update(function (next) {
      const stats = M.stats(next, next.turno.id);
      const already = next.cierres.some(function (c) { return c.turnoId === next.turno.id; });
      const has = stats.count > 0 || stats.gas > 0 || stats.ti != null || stats.last != null;
      if (!already && has) {
        next.cierres.push({
          id: 'C' + next.turno.id,
          turnoId: next.turno.id,
          fecha: next.turno.fecha,
          cerradoEn: Date.now(),
          operador: user.nombre,
          ini: stats.ti,
          last: stats.last,
          hasEnd: stats.hasEnd,
          endReal: stats.hasEnd,
          dif: stats.dif,
          reg: stats.reg,
          desc: stats.desc,
          gap: stats.gap,
          cr: stats.cr,
          co: stats.co,
          crVal: stats.crVal,
          coVal: stats.coVal,
          cartera: stats.cartera,
          ef: stats.ef,
          tr: stats.tr,
          gas: stats.gas,
          efn: stats.efn,
          total: stats.total,
          count: stats.count,
          by: stats.by,
          byVal: stats.byVal,
          be: stats.be,
          operadores: stats.operadores,
          gastosDetalle: next.gastos.filter(function (g) { return g.turnoId === next.turno.id; })
        });
      }
      next.turno = M.newTurno(lastFin, user);
    });

    resetForm();
    renderAll();
    toast('Turno cerrado. Nuevo turno iniciado.', 'ok');
  }

  /* ---------------- historial ---------------- */

  function renderHistory(s) {
    s = s || ST.get();
    const scope = $('histScope').value;
    const q = $('histSearch').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    function norm(v) { return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    const list = s.disp.filter(function (d) {
      if (scope === 'turno' && d.turnoId !== s.turno.id) return false;
      if (ui.filter !== 'all' && d.modo !== ui.filter) return false;
      if (q) {
        const hay = [d.placa, d.emp, d.ec, d.vale].map(norm).join('|');
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 400);

    document.querySelectorAll('.hist-filter').forEach(function (b) {
      b.classList.toggle('sel', b.dataset.filter === ui.filter);
    });

    if (!list.length) {
      $('hist').innerHTML = '<p class="muted">Sin despachos para este filtro.</p>';
      return;
    }

    let html = '';
    let currentDay = '';
    list.forEach(function (d) {
      if (d.fecha !== currentDay) {
        currentDay = d.fecha;
        html += '<div class="history-day">' + M.esc(M.dateLabel(d.fecha)) + '</div>';
      }
      const credit = d.modo === 'Crédito';
      const party = M.esc(d.ec) + (d.vale ? ' · Vale: ' + M.esc(d.vale) : '');
      html += '<div class="history-item ' + (credit ? 'credit' : '') + '">' +
        '<div class="hi-top"><b>' + M.nowTime(d.ts) + ' · ' + M.esc(d.placa) + '</b><span>' + d.m3 + ' m³</span></div>' +
        '<div class="hi-main">' + party + '</div>' +
        '<div class="hi-meta">' + d.ini + ' → ' + d.fin + ' · ' + (credit
          ? 'Crédito abierto · pendiente por cobrar · ' + M.money(d.valor)
          : 'Contado · ' + M.esc(d.medio) + ' · ' + M.money(d.valor)) +
        ' · Operador: ' + M.esc(d.operador || 'Sin registrar') +
        (d.editadoPor ? ' · Editado por ' + M.esc(d.editadoPor) : '') + '</div>' +
        '<div class="hi-actions">' +
        '<button type="button" class="btn ghost sm" data-edit-disp="' + M.esc(d.id) + '">Editar</button>' +
        '<button type="button" class="btn ghost sm" data-del-disp="' + M.esc(d.id) + '">Eliminar</button>' +
        '</div></div>';
    });
    $('hist').innerHTML = html;
  }

  /* ---------------- placas ---------------- */

  function renderPlates(s) {
    s = s || ST.get();
    $('platesList').innerHTML = s.plates.length
      ? s.plates.map(function (p) {
        return '<div class="plate-card">' +
          '<div class="pc-head"><span class="pc-plate">' + M.esc(p.placa) + '</span>' +
          '<span class="tag ' + (p.modo === 'credito' ? 'credit' : 'cash') + '">' +
          (p.modo === 'credito' ? 'Crédito abierto / Contado' : 'Solo contado') + '</span></div>' +
          '<div class="pc-company">' + M.esc(p.empresa) + (p.color ? ' · ' + M.esc(p.color) : '') + '</div>' +
          '<div class="pc-meta">' +
          (p.vol ? '<span class="tag">' + p.vol + ' m³ habitual</span>' : '') +
          (p.sugerido ? '<span class="tag">Sugerido ' + M.money(p.sugerido) + '</span>' : '') +
          '</div>' +
          '<div class="pc-actions">' +
          '<button type="button" class="btn ghost sm" data-edit-plate="' + M.esc(p.placa) + '">Editar</button>' +
          '<button type="button" class="btn ghost sm" data-del-plate="' + M.esc(p.placa) + '">Eliminar</button>' +
          '</div></div>';
      }).join('')
      : '<div class="card"><p class="muted">No hay placas autorizadas. Agrega la primera.</p></div>';
  }

  /* ---------------- reportes ---------------- */

  function ensureReportDefaults() {
    if (reportDefaultsSet) return;
    reportDefaultsSet = true;
    const today = M.todayStr();
    const month = today.slice(0, 7);
    if (!$('repDay').value) $('repDay').value = today;
    if (!$('repMonth').value) $('repMonth').value = month;
    if (!$('repDesde').value) $('repDesde').value = month + '-01';
    if (!$('repHasta').value) $('repHasta').value = today;
  }

  function renderReportCompanies(s) {
    s = s || ST.get();
    if (!s) return;
    const sel = $('repEmpresa');
    if (!sel) return;
    const current = sel.value;
    const names = {};
    (s.plates || []).forEach(function (p) { if (p.empresa) names[p.empresa] = 1; });
    (s.disp || []).forEach(function (d) { if (d.emp) names[d.emp] = 1; });
    const list = Object.keys(names).sort(function (a, b) { return a.localeCompare(b); });
    sel.innerHTML = '<option value="">Todas</option>' + list.map(function (name) {
      return '<option value="' + M.esc(name) + '">' + M.esc(name) + '</option>';
    }).join('');
    if (current && list.indexOf(current) >= 0) sel.value = current;
  }

  function renderReportPanel() {
    document.querySelectorAll('[data-rep-mode]').forEach(function (b) {
      const on = b.dataset.repMode === ui.repMode;
      b.classList.toggle('sel', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('[data-rep-panel]').forEach(function (p) {
      p.classList.toggle('hidden', p.dataset.repPanel !== ui.repMode);
    });
  }

  function activeReportFilter() {
    if (ui.repMode === 'mes') {
      return {
        filter: { type: 'mes', month: $('repMonth').value || M.todayStr().slice(0, 7) },
        warn: ''
      };
    }
    if (ui.repMode === 'rango') {
      const from = $('repDesde').value || M.todayStr();
      const to = $('repHasta').value || from;
      return {
        filter: { type: 'rango', from: from, to: to, empresa: $('repEmpresa').value || '' },
        warn: from > to ? 'Desde > Hasta: se ordenarán automáticamente al exportar.' : ''
      };
    }
    return {
      filter: { type: 'dia', day: $('repDay').value || M.todayStr() },
      warn: ''
    };
  }

  function renderReportPreview(s) {
    s = s || ST.get();
    if (!s) return;
    const info = activeReportFilter();
    const resolved = R.resolve(s, info.filter);
    const st = resolved.stats;
    const parts = [
      resolved.disp.length + ' despacho(s)',
      M.num(st.reg) + ' m³',
      'Recaudado ' + M.money(st.total),
      'Cartera ' + M.money(st.cartera)
    ];
    $('repPreview').innerHTML = '<b>' + M.esc(resolved.label) + '</b> · ' +
      parts.join(' · ') +
      (info.warn ? ' · <span class="rep-warn">' + M.esc(info.warn) + '</span>' : '');
  }

  function reportResult(res) {
    toast(res.fallback ? 'No se pudo crear el .xlsx: se descargó CSV.' : 'Reporte Excel descargado.', res.fallback ? 'warn' : 'ok');
  }

  async function exportDaily() {
    const s = ST.get();
    const day = $('repDay').value || M.todayStr();
    const resolved = R.resolve(s, { type: 'dia', day: day });
    if (!resolved.disp.length) return say('No hay despachos en ese día.');
    reportResult(R.exportDaily(resolved, user.nombre));
  }

  async function exportMonthly(currentOnly) {
    if (currentOnly) {
      $('repMonth').value = M.todayStr().slice(0, 7);
      renderReportPreview(ST.get());
    }
    const s = ST.get();
    const month = $('repMonth').value || M.todayStr().slice(0, 7);
    const resolved = R.resolve(s, { type: 'mes', month: month });
    if (!resolved.disp.length) return say('No hay despachos en ese mes.');
    reportResult(R.exportMonthly(resolved, user.nombre));
  }

  async function exportRange() {
    const from = $('repDesde').value;
    const to = $('repHasta').value;
    if (!from || !to) return say('Selecciona la fecha Desde y la fecha Hasta.');
    const s = ST.get();
    const resolved = R.resolve(s, {
      type: 'rango',
      from: from,
      to: to,
      empresa: $('repEmpresa').value || ''
    });
    if (!resolved.disp.length) return say('No hay despachos en el rango seleccionado.');
    reportResult(R.exportRange(resolved, user.nombre));
  }

  async function copyWhatsApp() {
    const s = ST.get();
    const resolved = R.resolve(s, { type: 'turno' });
    if (!resolved.disp.length) return say('No hay despachos en el turno actual.');
    const text = R.whatsapp(resolved, s);
    await copyText(text);
  }

  async function copyText(text) {
    const ok = function () { toast('Resumen copiado.', 'ok'); };
    if (global.navigator.clipboard && global.navigator.clipboard.writeText) {
      try { await global.navigator.clipboard.writeText(text); ok(); return; }
      catch (e) { /* fallback */ }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch (e) { done = false; }
    ta.remove();
    if (done) ok();
    else await say(text);
  }

  /* ---------------- respaldo / restauración ---------------- */

  function downloadBackup() {
    ST.downloadBackup(user ? user.nombre : 'Sin sesión');
    toast('Respaldo .json descargado.', 'ok');
  }

  async function onBackupFile(file) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      $('backupFile').value = '';
      return say('El archivo es demasiado grande (máximo 8 MB).');
    }
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch (e) {
      $('backupFile').value = '';
      return say('El archivo no es un JSON válido.');
    }
    const data = payload && payload.data ? payload.data : payload;
    if (!data || (!Array.isArray(data.disp) && !Array.isArray(data.plates) && !data.turno)) {
      $('backupFile').value = '';
      return say('El archivo no parece un respaldo de esta aplicación.');
    }

    const mode = $('restoreMode').value;
    const message = mode === 'replace'
      ? 'MODO REEMPLAZAR: se borrarán los datos actuales y se restaurará el respaldo.\n\n¿Continuar?'
      : 'MODO FUSIONAR: se combinarán los datos del respaldo con los actuales, conservando lo más reciente.\n\n¿Continuar?';
    if (!await ask(message, mode === 'replace' ? 'Reemplazar datos' : 'Fusionar')) {
      $('backupFile').value = '';
      return;
    }

    try {
      if (mode === 'replace') ST.replaceState(payload);
      else ST.mergeExternal(payload);
      $('backupStatus').textContent = 'Respaldo restaurado: ' + new Date().toLocaleString('es-CO');
      renderAll();
      toast('Respaldo restaurado.', 'ok');
    } catch (e) {
      console.error(e);
      await say('No se pudo restaurar el respaldo: ' + e.message);
    }
    $('backupFile').value = '';
  }

  /* ---------------- modal de placas ---------------- */

  function openPlateModal(placa) {
    const s = ST.get();
    const p = placa ? plateOf(placa, s) : null;
    origPlate = p ? p.placa : null;
    $('mTitle').textContent = p ? 'Editar vehículo' : 'Registrar / Autorizar vehículo';
    $('fP').value = p ? p.placa : M.normPlate($('placa').value || '');
    $('fE').value = p ? p.empresa : '';
    $('fC').value = p ? p.color || '' : '';
    $('fV').value = p ? p.vol || '' : '';
    $('fM').value = p ? p.modo || 'credito' : 'credito';
    $('fF').value = p && p.sugerido ? p.sugerido : '';
    $('modal').classList.add('open');
    setTimeout(function () { $('fP').focus(); }, 60);
  }

  function closePlateModal() {
    $('modal').classList.remove('open');
    origPlate = null;
  }

  async function savePlate() {
    const placa = M.normPlate($('fP').value);
    if (placa.replace('-', '').length !== 6) return say('La placa debe tener 6 caracteres (ej. ABC-123).');
    const s = ST.get();
    const duplicate = s.plates.find(function (p) { return p.placa === placa && p.placa !== origPlate; });
    if (duplicate) return say('Esa placa ya existe en el catálogo.');

    const vol = $('fV').value;
    const sug = $('fF').value;
    const record = {
      placa: placa,
      empresa: $('fE').value.trim() || 'Particular',
      color: $('fC').value.trim(),
      vol: M.isInt(vol) ? Number(vol) : 0,
      modo: $('fM').value === 'contado' ? 'contado' : 'credito',
      sugerido: M.isInt(sug) && Number(sug) > 0 ? Number(sug) : null,
      rev: Date.now()
    };

    ST.update(function (next) {
      const idx = origPlate ? next.plates.findIndex(function (p) { return p.placa === origPlate; }) : -1;
      if (idx >= 0) {
        if (origPlate !== placa) {
          next.tombstones.plates[origPlate] = Date.now();
          next.disp.forEach(function (d) { if (d.placa === origPlate) d.placa = placa; });
          if (next.nombres[origPlate]) {
            next.nombres[placa] = next.nombres[origPlate];
            delete next.nombres[origPlate];
          }
        }
        next.plates[idx] = record;
      } else {
        next.plates.push(record);
      }
      delete next.tombstones.plates[placa];
    });

    closePlateModal();
    renderAll();
    updateSuggestions(ST.get());
    toast('Vehículo guardado.', 'ok');
  }

  async function deletePlate(placa) {
    const ok = await ask('¿Eliminar la placa ' + placa + ' del catálogo?\n\nLos despachos históricos se conservan.', 'Eliminar');
    if (!ok) return;
    ST.update(function (s) {
      s.tombstones.plates[placa] = Date.now();
      s.plates = s.plates.filter(function (p) { return p.placa !== placa; });
    });
    renderAll();
    toast('Placa eliminada del catálogo.', 'warn');
  }

  /* ---------------- perfiles de trabajo (solo admin) ---------------- */

  function renderAdminProfiles(s) {
    if (!isAdmin()) return;
    const el = $('profilesList');
    if (!el) return;
    const list = A.list();
    el.innerHTML = list.length ? list.map(function (u) {
      const adminRole = u.rol === 'Administrador';
      return '<div class="profile-item ' + (adminRole ? 'admin' : '') + '">' +
        '<div class="pi-top"><b>' + M.esc(u.nombre) + '</b>' +
        '<span class="profile-badge ' + (adminRole ? 'admin' : 'op') + '">' +
        (adminRole ? 'Administrador' : 'Operador') + '</span></div>' +
        '<div class="pi-user">Usuario: ' + M.esc(u.usuario) + '</div>' +
        '<div class="pi-meta">Celular: ' + (u.telefono ? M.esc(A.formatPhone(u.telefono)) : '<span class="pending-text">Sin registrar</span>') + '</div>' +
        '<div class="pi-meta">' + (u.base ? 'Cuenta base del sistema' : 'Creado por ' + M.esc(u.creadoPor || '—')) + '</div>' +
        '<div class="pi-actions">' +
        '<button type="button" class="btn ghost sm" data-edit-profile="' + M.esc(u.usuario) + '">Editar</button>' +
        (u.base ? '' : '<button type="button" class="btn ghost sm" data-del-profile="' + M.esc(u.usuario) + '">Eliminar</button>') +
        '<button type="button" class="btn ghost sm" data-pass-profile="' + M.esc(u.usuario) + '">Contraseña</button>' +
        '</div></div>';
    }).join('') : '<p class="muted">No hay perfiles registrados.</p>';
  }

  function resetProfileForm() {
    profileEdit = null;
    $('pfUser').value = '';
    $('pfUser').disabled = false;
    $('pfName').value = '';
    $('pfPhone').value = '';
    $('pfPass').value = '';
    $('pfRole').value = 'Operador';
    $('pfRole').disabled = false;
    $('pfPassHint').classList.add('hidden');
    $('pfCancel').classList.add('hidden');
    $('pfMsg').classList.add('hidden');
    $('pfMsg').textContent = '';
    $('pfSave').textContent = 'GUARDAR PERFIL';
  }

  function showProfileMsg(message, kind) {
    const el = $('pfMsg');
    if (!el) return;
    el.textContent = message;
    el.className = 'alert ' + (kind === 'ok' ? 'a-ok' : 'a-b');
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* noop */ }
  }

  function editProfile(usuario) {
    if (!isAdmin()) return say('Solo el administrador puede gestionar perfiles.');
    const u = A.find(usuario);
    if (!u) return say('Perfil no encontrado.');
    profileEdit = u.usuario;
    $('pfUser').value = u.usuario;
    $('pfUser').disabled = true;
    $('pfName').value = u.nombre || '';
    $('pfPhone').value = u.telefono || '';
    $('pfPass').value = '';
    $('pfRole').value = u.rol === 'Administrador' ? 'Administrador' : 'Operador';
    $('pfRole').disabled = !!u.base;
    $('pfPassHint').classList.remove('hidden');
    $('pfCancel').classList.remove('hidden');
    $('pfSave').textContent = 'GUARDAR CAMBIOS';
    $('pfMsg').classList.add('hidden');
    try { $('pfName').focus(); } catch (e) { /* noop */ }
  }

  function saveProfile() {
    try {
      if (!isAdmin()) return say('Solo el administrador puede gestionar perfiles.');

      const usuario = String($('pfUser').value || '').trim().toLowerCase();
      const nombre = String($('pfName').value || '').trim();
      const phoneRaw = String($('pfPhone').value || '').trim();
      const telefono = A.normalizePhone(phoneRaw);
      const pass = String($('pfPass').value || '');
      const rol = $('pfRole').value === 'Administrador' ? 'Administrador' : 'Operador';
      const editing = profileEdit;

      if (!usuario) return showProfileMsg('Escribe el nombre de usuario.');
      if (/\s/.test(usuario)) return showProfileMsg('El usuario no puede tener espacios.');
      if (!/^[a-z0-9._-]{3,24}$/.test(usuario)) {
        return showProfileMsg('Usa de 3 a 24 caracteres: letras, números, punto, guion o guion bajo.');
      }
      if (!nombre) return showProfileMsg('Escribe el nombre visible.');
      const phoneInvalid = A.validatePhone(phoneRaw);
      if (phoneInvalid) return showProfileMsg(phoneInvalid);
      if (editing && usuario !== editing) return showProfileMsg('El nombre de usuario no se puede cambiar.');

      const existing = A.find(usuario);
      if (!editing && existing) return showProfileMsg('Ese usuario ya existe.');

      if (!editing) {
        const invalid = A.validatePassword(pass);
        if (invalid) return showProfileMsg(invalid);
      } else if (pass) {
        const invalid = A.validatePassword(pass);
        if (invalid) return showProfileMsg(invalid);
      }

      const target = A.find(usuario);
      const patch = {
        usuario: usuario,
        nombre: nombre,
        telefono: telefono,
        rol: target && target.base ? 'Administrador' : rol,
        rev: Date.now(),
        creadoPor: user.usuario
      };
      if (pass) {
        const cred = A.makeCredential(pass);
        patch.passwordHash = cred.passwordHash;
        patch.salt = cred.salt;
      }

      ST.update(function (s) {
        if (!Array.isArray(s.usuarios)) s.usuarios = [];
        const idx = s.usuarios.findIndex(function (u) { return u.usuario === usuario; });
        if (idx >= 0) s.usuarios[idx] = Object.assign({}, s.usuarios[idx], patch);
        else s.usuarios.push(Object.assign({ creadoEn: Date.now() }, patch));
        if (s.tombstones && s.tombstones.usuarios) delete s.tombstones.usuarios[usuario];
        s.upd = Date.now();
      });

      syncAuthUsers();
      if (user && user.usuario === usuario) {
        const live = A.current();
        if (live) user = live;
      }
      resetProfileForm();
      renderAll();

      if (editing) {
        showProfileMsg('Perfil actualizado. Para entrar usa el usuario "' + usuario + '".', 'ok');
        toast('Perfil actualizado.', 'ok');
      } else {
        showProfileMsg('Perfil creado. Para entrar usa el usuario "' + usuario + '" y la contraseña que asignaste.', 'ok');
        toast('Perfil creado: ' + usuario, 'ok');
      }
    } catch (e) {
      console.error('[Servicom] Error al guardar perfil:', e);
      showProfileMsg('No se pudo guardar el perfil: ' + (e && e.message ? e.message : 'error inesperado.') +
        ' Recarga con Ctrl+F5 e inténtalo de nuevo.');
    }
  }

  async function deleteProfile(usuario) {
    try {
      if (!isAdmin()) return say('Solo el administrador puede gestionar perfiles.');
      const u = A.find(usuario);
      if (!u) return say('Perfil no encontrado.');
      if (u.base) return say('La cuenta administradora base no se puede eliminar.');
      if (user && u.usuario === user.usuario) return say('No puedes eliminar tu propio perfil.');
      const admins = A.list().filter(function (x) { return x.rol === 'Administrador'; });
      if (u.rol === 'Administrador' && admins.length <= 1) {
        return say('Debe existir al menos un administrador.');
      }

      const ok = await ask('¿Eliminar el perfil "' + u.nombre + '" (' + u.usuario + ')?\n\nEl historial de despachos se conserva.', 'Eliminar');
      if (!ok) return;

      ST.update(function (s) {
        if (!s.tombstones) s.tombstones = {};
        if (!s.tombstones.usuarios) s.tombstones.usuarios = {};
        s.tombstones.usuarios[u.usuario] = Date.now();
        s.usuarios = (s.usuarios || []).filter(function (x) { return x.usuario !== u.usuario; });
        s.upd = Date.now();
      });
      syncAuthUsers();
      if (profileEdit === u.usuario) resetProfileForm();
      renderAll();
      toast('Perfil eliminado.', 'warn');
    } catch (e) {
      console.error('[Servicom] Error al eliminar perfil:', e);
      return say('No se pudo eliminar el perfil: ' + (e && e.message ? e.message : 'error inesperado.'));
    }
  }

  /* ---------------- cambio de contraseña ---------------- */

  function showPassMsg(message) {
    const el = $('pmMsg');
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function showOtpFeedback(el, message, kind) {
    if (!el) return;
    el.textContent = message;
    el.className = 'alert ' + (kind || 'a-w');
  }

  function resetPassOtp() {
    if (passTarget) A.clearOtp(passTarget);
    passOtp = { user: null, token: null };
    if ($('pmCode')) $('pmCode').value = '';
    if ($('pmOtpMsg')) {
      $('pmOtpMsg').textContent = '';
      $('pmOtpMsg').className = 'alert a-w hidden';
    }
    if ($('pmSave')) $('pmSave').disabled = true;
  }

  function openPassModal(usuario) {
    const target = usuario ? A.find(usuario) : (user ? A.find(user.usuario) : null);
    if (!target) return say('Perfil no encontrado.');
    resetPassOtp();
    const self = !!(user && target.usuario === user.usuario);
    passTarget = target.usuario;
    $('pmTitle').textContent = self ? 'Cambiar mi contraseña' : 'Resetear contraseña';
    $('pmWho').textContent = target.nombre + ' · ' + target.usuario;
    $('pmCurrentLabel').classList.toggle('hidden', !self);
    $('pmCurrent').classList.toggle('hidden', !self);
    $('pmCurrent').value = '';
    $('pmNew').value = '';
    $('pmConfirm').value = '';
    $('pmMsg').classList.add('hidden');
    $('pmMsg').textContent = '';
    $('pmPhone').textContent = target.telefono && !A.validatePhone(target.telefono)
      ? 'Celular registrado: ' + A.formatPhone(target.telefono)
      : 'Esta cuenta no tiene un celular válido registrado. Un administrador debe agregarlo en Perfiles antes de cambiar la contraseña.';
    $('passModal').classList.add('open');
    setTimeout(function () { (self ? $('pmCurrent') : $('pmNew')).focus(); }, 60);
  }

  function closePassModal() {
    resetPassOtp();
    $('passModal').classList.remove('open');
    passTarget = null;
  }

  async function sendPassCode() {
    if (!passTarget) return;
    const target = A.find(passTarget);
    if (!target) return showPassMsg('Perfil no encontrado.');
    $('pmMsg').classList.add('hidden');
    if (!target.telefono) {
      return showOtpFeedback($('pmOtpMsg'), 'Esta cuenta no tiene celular registrado. Un administrador debe agregarlo en Perfiles.', 'a-b');
    }
    const btn = $('pmSendCode');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Enviando…';
    try {
      const res = await A.sendOtp(target.usuario);
      if (!res.ok) return showOtpFeedback($('pmOtpMsg'), res.error, 'a-b');
      passOtp = { user: target.usuario, token: null };
      $('pmSave').disabled = true;
      $('pmCode').value = '';
      showOtpFeedback($('pmOtpMsg'), res.simulated
        ? 'Modo simulación local: escribe el código ' + res.code + '. Vence en 5 minutos. Activa APP_CONFIG.sms.provider para enviar SMS reales.'
        : 'Código SMS enviado a ' + A.formatPhone(target.telefono) + '. Vence en 5 minutos.', 'a-w');
      $('pmCode').focus();
    } catch (e) {
      console.error('[Servicom] Error al enviar OTP:', e);
      showOtpFeedback($('pmOtpMsg'), 'No se pudo enviar el código: ' + (e && e.message ? e.message : 'revisa la configuración.'), 'a-b');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  function verifyPassCode() {
    if (!passTarget) return;
    const target = A.find(passTarget);
    if (!target) return showPassMsg('Perfil no encontrado.');
    $('pmMsg').classList.add('hidden');
    const code = String($('pmCode').value || '').replace(/\D/g, '');
    if (code.length !== 6) {
      return showOtpFeedback($('pmOtpMsg'), 'Escribe los 6 dígitos del código SMS.', 'a-b');
    }
    const res = A.verifyOtp(target.usuario, code);
    if (!res.ok) {
      $('pmSave').disabled = true;
      return showOtpFeedback($('pmOtpMsg'), res.error, 'a-b');
    }
    passOtp = { user: target.usuario, token: res.token };
    $('pmSave').disabled = false;
    showOtpFeedback($('pmOtpMsg'), 'Código verificado para ' + A.maskPhone(res.telefono) + '. Ya puedes guardar la contraseña nueva.', 'a-ok');
  }

  function savePassModal() {
    try {
      if (!passTarget) return;
      const target = A.find(passTarget);
      if (!target) return showPassMsg('Perfil no encontrado.');
      const self = !!(user && target.usuario === user.usuario);
      const current = $('pmCurrent').value;
      const next = $('pmNew').value;
      const confirm = $('pmConfirm').value;

      if (self && !current) return showPassMsg('Escribe tu contraseña actual.');
      if (!next) return showPassMsg('Escribe la contraseña nueva.');
      if (next !== confirm) return showPassMsg('La confirmación no coincide.');
      if (!passOtp.token || passOtp.user !== target.usuario) {
        return showPassMsg('Verifica el código SMS del celular registrado antes de guardar la contraseña.');
      }

      let res;
      if (self) {
        res = A.changePassword(target.usuario, current, next, passOtp.token);
      } else if (isAdmin()) {
        res = A.resetPassword(target.usuario, next, passOtp.token);
      } else {
        res = { ok: false, error: 'Solo el administrador puede resetear contraseñas.' };
      }
      if (!res.ok) return showPassMsg(res.error);

      ST.update(function (s) {
        if (!Array.isArray(s.usuarios)) s.usuarios = [];
        const idx = s.usuarios.findIndex(function (u) { return u.usuario === res.patch.usuario; });
        if (idx >= 0) s.usuarios[idx] = Object.assign({}, s.usuarios[idx], res.patch);
        else s.usuarios.push(Object.assign({ creadoEn: Date.now(), creadoPor: user.usuario }, res.patch));
        if (s.tombstones && s.tombstones.usuarios) delete s.tombstones.usuarios[res.patch.usuario];
        s.upd = Date.now();
      });

      syncAuthUsers();
      closePassModal();
      renderAll();
      toast(target.usuario === (user && user.usuario) ? 'Tu contraseña fue actualizada.' : 'Contraseña actualizada.', 'ok');
    } catch (e) {
      console.error('[Servicom] Error al cambiar contraseña:', e);
      showPassMsg('No se pudo cambiar la contraseña: ' + (e && e.message ? e.message : 'error inesperado.'));
    }
  }

  /* ---------------- recuperación de contraseña (login) ---------------- */

  function showRecoverMsg(message) {
    const el = $('rcMsg');
    if (!el) return;
    el.textContent = message;
    el.className = 'alert a-b';
  }

  function previewRecoverPhone() {
    const value = String($('rcUser').value || '').trim();
    const target = value ? A.findLogin(value) : null;
    $('rcPhone').textContent = target && target.telefono && !A.validatePhone(target.telefono)
      ? 'Celular registrado: ' + A.maskPhone(target.telefono)
      : '';
  }

  function openRecoverModal() {
    if (recoverOtp.user) A.clearOtp(recoverOtp.user);
    recoverOtp = { user: null, token: null };
    $('rcUser').value = $('loginUser').value || '';
    previewRecoverPhone();
    $('rcCode').value = '';
    $('rcNew').value = '';
    $('rcConfirm').value = '';
    $('rcNew').disabled = true;
    $('rcConfirm').disabled = true;
    $('rcSave').disabled = true;
    $('rcOtpMsg').textContent = '';
    $('rcOtpMsg').className = 'alert a-w hidden';
    $('rcMsg').textContent = '';
    $('rcMsg').className = 'alert a-b hidden';
    $('recoverModal').classList.add('open');
    setTimeout(function () { $('rcUser').focus(); }, 60);
  }

  function closeRecoverModal() {
    if (recoverOtp.user) A.clearOtp(recoverOtp.user);
    recoverOtp = { user: null, token: null };
    $('recoverModal').classList.remove('open');
    $('rcCode').value = '';
    $('rcNew').value = '';
    $('rcConfirm').value = '';
    $('rcNew').disabled = true;
    $('rcConfirm').disabled = true;
    $('rcSave').disabled = true;
    $('rcPhone').textContent = '';
    $('rcOtpMsg').textContent = '';
    $('rcOtpMsg').className = 'alert a-w hidden';
    $('rcMsg').textContent = '';
    $('rcMsg').className = 'alert a-b hidden';
  }

  async function sendRecoverCode() {
    $('rcMsg').classList.add('hidden');
    const target = A.findLogin($('rcUser').value);
    if (!target) return showOtpFeedback($('rcOtpMsg'), 'Usuario no encontrado. Escribe el usuario o un nombre visible único.', 'a-b');
    if (!target.telefono) return showOtpFeedback($('rcOtpMsg'), 'Ese perfil no tiene celular registrado. Contacta al administrador para agregarlo.', 'a-b');
    $('rcPhone').textContent = 'Celular registrado: ' + A.maskPhone(target.telefono);
    const btn = $('rcSendCode');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Enviando…';
    try {
      const res = await A.sendOtp(target.usuario);
      if (!res.ok) return showOtpFeedback($('rcOtpMsg'), res.error, 'a-b');
      recoverOtp = { user: target.usuario, token: null };
      $('rcNew').disabled = true;
      $('rcConfirm').disabled = true;
      $('rcSave').disabled = true;
      $('rcCode').value = '';
      showOtpFeedback($('rcOtpMsg'), res.simulated
        ? 'Modo simulación local: escribe el código ' + res.code + '. Vence en 5 minutos. Activa APP_CONFIG.sms.provider para enviar SMS reales.'
        : 'Código SMS enviado al celular terminado en ' + A.normalizePhone(target.telefono).slice(-4) + '. Vence en 5 minutos.', 'a-w');
      $('rcCode').focus();
    } catch (e) {
      console.error('[Servicom] Error al enviar OTP de recuperación:', e);
      showOtpFeedback($('rcOtpMsg'), 'No se pudo enviar el código: ' + (e && e.message ? e.message : 'revisa la configuración.'), 'a-b');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  function verifyRecoverCode() {
    $('rcMsg').classList.add('hidden');
    if (!recoverOtp.user) {
      return showOtpFeedback($('rcOtpMsg'), 'Primero escribe tu usuario y solicita un código SMS.', 'a-b');
    }
    const code = String($('rcCode').value || '').replace(/\D/g, '');
    if (code.length !== 6) {
      return showOtpFeedback($('rcOtpMsg'), 'Escribe los 6 dígitos del código SMS.', 'a-b');
    }
    const res = A.verifyOtp(recoverOtp.user, code);
    if (!res.ok) {
      $('rcNew').disabled = true;
      $('rcConfirm').disabled = true;
      $('rcSave').disabled = true;
      return showOtpFeedback($('rcOtpMsg'), res.error, 'a-b');
    }
    recoverOtp.token = res.token;
    $('rcNew').disabled = false;
    $('rcConfirm').disabled = false;
    $('rcSave').disabled = false;
    showOtpFeedback($('rcOtpMsg'), 'Código verificado para ' + A.maskPhone(res.telefono) + '. Escribe y confirma la contraseña nueva.', 'a-ok');
    $('rcNew').focus();
  }

  function saveRecover() {
    try {
      if (!recoverOtp.user) return showRecoverMsg('Solicita y verifica primero el código SMS.');
      if (!recoverOtp.token) return showRecoverMsg('Verifica el código SMS antes de guardar la contraseña.');
      const next = $('rcNew').value;
      const confirm = $('rcConfirm').value;
      if (!next) return showRecoverMsg('Escribe la contraseña nueva.');
      if (next !== confirm) return showRecoverMsg('La confirmación no coincide.');

      const res = A.resetPassword(recoverOtp.user, next, recoverOtp.token);
      if (!res.ok) return showRecoverMsg(res.error);

      ST.update(function (s) {
        if (!Array.isArray(s.usuarios)) s.usuarios = [];
        const idx = s.usuarios.findIndex(function (u) { return u.usuario === res.patch.usuario; });
        if (idx >= 0) s.usuarios[idx] = Object.assign({}, s.usuarios[idx], res.patch);
        else s.usuarios.push(Object.assign({ creadoEn: Date.now(), creadoPor: 'recuperación' }, res.patch));
        if (s.tombstones && s.tombstones.usuarios) delete s.tombstones.usuarios[res.patch.usuario];
        s.upd = Date.now();
      });

      syncAuthUsers();
      const usuario = res.patch.usuario;
      closeRecoverModal();
      $('loginUser').value = usuario;
      $('loginPass').value = '';
      toast('Contraseña restablecida. Ya puedes ingresar.', 'ok');
    } catch (e) {
      console.error('[Servicom] Error al recuperar contraseña:', e);
      showRecoverMsg('No se pudo guardar la contraseña: ' + (e && e.message ? e.message : 'error inesperado.'));
    }
  }

  /* ---------------- configuración ⚙ ---------------- */

  function showSettingsMsg(id, message, kind) {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.className = 'alert ' + (kind || 'a-ok');
  }

  function renderSettingsCloud() {
    const provider = String(CFG.storage.provider || 'local').toLowerCase();
    const label = provider === 'firebase' ? 'Firebase' : (provider === 'supabase' ? 'Supabase' : 'Local');
    const nameEl = $('setCloudProvider');
    if (nameEl) nameEl.textContent = label;
    const infoEl = $('setCloudInfo');
    if (!infoEl) return;
    if (provider === 'local') {
      infoEl.textContent = 'Los datos se guardan solo en este dispositivo. Para compartirlos entre operadores configura Firebase o Supabase en js/config.js.';
      return;
    }
    const st = ST.getStatus ? ST.getStatus() : {};
    const connection = st.mode === 'connecting' ? 'Conectando…' : (st.mode === 'syncing' || st.syncing ? 'Guardando…' : (st.online ? 'En línea' : 'Sin conexión'));
    const bits = [connection];
    bits.push(st.lastSync ? 'Última sincronización: ' + new Date(st.lastSync).toLocaleString('es-CO') : 'Aún sin sincronización');
    if (st.error) bits.push(st.error);
    infoEl.textContent = bits.join(' · ');
  }

  function openSettings() {
    if (!user) return;
    const admin = isAdmin();
    $('setAccount').textContent = user.nombre + ' · ' + (admin ? 'Administrador' : 'Operador') + ' · ' + user.usuario;
    $('setManageProfiles').classList.toggle('hidden', !admin);

    const t = M.currentTarifas();
    $('setUmbral').value = t.umbralM3;
    $('setTarifaMenor').value = t.tarifaMenor;
    $('setTarifaMayor').value = t.tarifaMayor;
    ['setUmbral', 'setTarifaMenor', 'setTarifaMayor'].forEach(function (id) {
      $(id).readOnly = !admin;
    });
    $('setTarifasSave').classList.toggle('hidden', !admin);
    $('setTarifasNote').textContent = admin
      ? 'Se aplican de inmediato a los nuevos despachos y se comparten con todos los operadores.'
      : 'Solo el administrador puede editar las tarifas.';

    const prefs = currentPrefs();
    $('setDefaultMedio').value = prefs.defaultMedio;
    $('setHighContrast').checked = !!prefs.highContrast;

    $('setTarifasMsg').textContent = '';
    $('setTarifasMsg').className = 'alert a-b hidden';
    $('setPrefsMsg').textContent = '';
    $('setPrefsMsg').className = 'alert a-ok hidden';

    renderSettingsCloud();
    $('settingsModal').classList.add('open');
  }

  function closeSettings() {
    $('settingsModal').classList.remove('open');
  }

  function saveSettingsTarifas() {
    if (!isAdmin()) return showSettingsMsg('setTarifasMsg', 'Solo el administrador puede editar las tarifas.', 'a-b');
    const umbral = Number(String($('setUmbral').value || '').replace(/\D/g, ''));
    const menor = Number(String($('setTarifaMenor').value || '').replace(/\D/g, ''));
    const mayor = Number(String($('setTarifaMayor').value || '').replace(/\D/g, ''));
    if (!Number.isInteger(umbral) || umbral < 1) {
      return showSettingsMsg('setTarifasMsg', 'El umbral debe ser un número entero mayor o igual a 1 m³.', 'a-b');
    }
    if (!Number.isInteger(menor) || menor < 0 || !Number.isInteger(mayor) || mayor < 0) {
      return showSettingsMsg('setTarifasMsg', 'Las tarifas deben ser valores en pesos iguales o mayores a 0.', 'a-b');
    }
    ST.update(function (s) {
      s.tarifas = {
        umbralM3: umbral,
        tarifaMenor: menor,
        tarifaMayor: mayor,
        upd: Date.now()
      };
      s.upd = Date.now();
    });
    showSettingsMsg('setTarifasMsg', 'Tarifas guardadas: $' + M.num(menor) + ' por m³ bajo ' + umbral + ' m³ y $' + M.num(mayor) + ' por m³ desde ' + umbral + ' m³.', 'a-ok');
    renderDispatch(ST.get());
    toast('Tarifas actualizadas.', 'ok');
  }

  function saveSettingsPreferences() {
    const medio = $('setDefaultMedio').value;
    const high = !!$('setHighContrast').checked;
    ST.update(function (s) {
      s.prefs = { defaultMedio: medio, highContrast: high, upd: Date.now() };
      s.upd = Date.now();
    });
    applyHighContrastPref();
    if (medio === 'Efectivo' || medio === 'Transferencia') ui.medio = medio;
    else applyDefaultMedio();
    renderDispatch(ST.get());
    showSettingsMsg('setPrefsMsg', 'Preferencias guardadas.', 'a-ok');
  }

  async function settingsSyncNow() {
    const st = ST.getStatus();
    if (st.mode === 'local') {
      renderSettingsCloud();
      return toast('Modo local: los datos ya están guardados en este dispositivo.', 'warn');
    }
    const btn = $('setSyncNow');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Sincronizando…';
    try {
      if (typeof ST.flush === 'function') await ST.flush();
      if (st.mode === 'offline' || st.mode === 'error') await ST.retry();
      renderSettingsCloud();
      toast('Sincronización solicitada.', 'ok');
    } catch (e) {
      console.error('[Servicom] Error al sincronizar:', e);
      toast('No se pudo sincronizar: ' + (e && e.message ? e.message : 'revisa la conexión.'), 'warn');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  function settingsChangePass() {
    closeSettings();
    openPassModal(user ? user.usuario : null);
  }

  function settingsManageProfiles() {
    closeSettings();
    showTab(3);
  }

  /* ---------------- navegación, estado y avisos ---------------- */

  function showTab(n) {
    if (n === 3 && !isAdmin()) n = 0;
    ui.tab = n;
    [0, 1, 2, 3].forEach(function (i) {
      const sec = $('s' + i);
      const btn = $('n' + i);
      if (sec) sec.classList.toggle('on', i === n);
      if (btn) btn.classList.toggle('on', i === n);
    });
    if (n === 1) {
      renderCierre(ST.get());
      renderHistory(ST.get());
      renderReportPanel();
      renderReportPreview(ST.get());
    } else if (n === 2) {
      renderPlates(ST.get());
    } else if (n === 3) {
      renderAdminProfiles(ST.get());
    }
    try { global.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { global.scrollTo(0, 0); }
  }

  function renderSyncStatus(st) {
    st = st || ST.getStatus();
    const btn = $('syncBtn');
    const icon = $('syncIcon');
    const text = $('syncText');
    if (!btn) return;

    let label = 'Local';
    let cls = '';
    if (st.mode === 'local') { label = 'Solo este dispositivo'; icon.textContent = '▣'; }
    else if (st.mode === 'connecting') { label = 'Conectando…'; cls = 'syncing'; icon.textContent = '◌'; }
    else if (st.syncing) { label = 'Guardando…'; cls = 'syncing'; icon.textContent = '↑'; }
    else if (st.mode === 'cloud') { label = 'Nube al día'; cls = 'cloud'; icon.textContent = '☁'; }
    else if (st.mode === 'offline') { label = 'Sin conexión'; cls = 'offline'; icon.textContent = '⚠'; }
    else if (st.mode === 'error') { label = 'Revisar config.'; cls = 'error'; icon.textContent = '⚠'; }

    btn.className = 'sync-pill' + (cls ? ' ' + cls : '');
    text.textContent = label;
    btn.title = st.error || (st.lastSync
      ? 'Última sincronización: ' + new Date(st.lastSync).toLocaleString('es-CO')
      : 'Almacenamiento: ' + (CFG.storage.provider || 'local'));

    if (st.mode === 'local' || st.mode === 'cloud') noticeDismissed = false;
    const showNotice = !noticeDismissed && (st.mode === 'offline' || st.mode === 'error');
    $('cloudNotice').classList.toggle('hidden', !showNotice);
    $('cloudNotice').classList.toggle('error', st.mode === 'error');
    if (showNotice) {
      $('cloudNoticeText').textContent = st.error || 'No se pudo sincronizar. Los datos están a salvo en este dispositivo.';
    }
    renderSettingsCloud();
  }

  async function onSyncClick() {
    const st = ST.getStatus();
    if (st.mode === 'local') {
      return say('Modo local activo: los datos se guardan en este dispositivo.\n\nPara compartirlos entre operadores, configura Firebase o Supabase en js/config.js y recarga la página.');
    }
    if (st.mode === 'offline' || st.mode === 'error') {
      toast('Reintentando conexión…', 'warn');
      await ST.retry();
      return;
    }
    const last = st.lastSync ? new Date(st.lastSync).toLocaleString('es-CO') : 'aún no registrada';
    return say('Sincronización compartida: ' + (CFG.storage.provider || 'local') +
      '\nEstado: ' + (st.online ? 'en línea' : 'sin conexión') +
      '\nÚltima sincronización: ' + last);
  }

  /* ---------------- diálogos, toasts y utilidades ---------------- */

  function dialog(message, opts) {
    opts = opts || {};
    if (dialogResolve) { const prev = dialogResolve; dialogResolve = null; prev(false); }
    $('dMsg').textContent = message;
    $('dYes').textContent = opts.yes || 'Aceptar';
    $('dNo').textContent = opts.no || 'Cancelar';
    $('dNo').style.display = opts.onlyOk ? 'none' : '';
    $('dlg').classList.add('open');
    return new Promise(function (resolve) { dialogResolve = resolve; });
  }
  function closeDialog(value) {
    $('dlg').classList.remove('open');
    const resolve = dialogResolve;
    dialogResolve = null;
    if (resolve) resolve(!!value);
  }
  function ask(message, yesLabel) { return dialog(message, { yes: yesLabel || 'Aceptar' }); }
  function say(message) { return dialog(message, { yes: 'Entendido', onlyOk: true }); }

  function toast(message, kind) {
    const el = $('toast');
    el.textContent = message;
    el.className = 'show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = ''; }, 2600);
  }

  function newId(prefix) {
    try {
      if (global.crypto && global.crypto.randomUUID) {
        return prefix + '-' + global.crypto.randomUUID().replace(/-/g, '').slice(0, 10);
      }
    } catch (e) { /* fallback */ }
    return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* ---------------- eventos ---------------- */

  function bindEvents() {
    /* Perfiles y contraseña se enlazan primero y por delegación: si otra
       parte de la interfaz falla, estos botones siguen respondiendo. */
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('#settingsBtn')) { openSettings(); return; }
      if (e.target.closest('#settingsCloseBtn') || e.target.closest('#settingsDone')) { closeSettings(); return; }
      if (e.target.closest('#setChangePass')) { settingsChangePass(); return; }
      if (e.target.closest('#setManageProfiles')) { settingsManageProfiles(); return; }
      if (e.target.closest('#setTarifasSave')) { saveSettingsTarifas(); return; }
      if (e.target.closest('#setSyncNow')) { settingsSyncNow(); return; }
      if (e.target.closest('#setBackup')) { downloadBackup(); return; }
      if (e.target === $('settingsModal')) { closeSettings(); return; }

      if (e.target.closest('#forgotPassBtn')) { openRecoverModal(); return; }
      if (e.target.closest('#rcSendCode')) { sendRecoverCode(); return; }
      if (e.target.closest('#rcVerify')) { verifyRecoverCode(); return; }
      if (e.target.closest('#rcSave')) { saveRecover(); return; }
      if (e.target.closest('#rcCancel') || e.target.closest('#rcCloseBtn')) { closeRecoverModal(); return; }
      if (e.target === $('recoverModal')) { closeRecoverModal(); return; }

      if (e.target.closest('#pmSendCode')) { sendPassCode(); return; }
      if (e.target.closest('#pmVerify')) { verifyPassCode(); return; }
      if (e.target.closest('#pfSave')) { saveProfile(); return; }
      if (e.target.closest('#pfCancel')) { resetProfileForm(); return; }
      const edit = e.target.closest('[data-edit-profile]');
      if (edit) { editProfile(edit.dataset.editProfile); return; }
      const del = e.target.closest('[data-del-profile]');
      if (del) { deleteProfile(del.dataset.delProfile); return; }
      const pass = e.target.closest('[data-pass-profile]');
      if (pass) { openPassModal(pass.dataset.passProfile); return; }
      if (e.target.closest('#pmSave')) { savePassModal(); return; }
      if (e.target.closest('#pmCancel') || e.target.closest('#passCloseBtn')) { closePassModal(); return; }
      if (e.target === $('passModal')) { closePassModal(); return; }
    });

    ['pfUser', 'pfName', 'pfPhone', 'pfPass'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveProfile(); }
      });
    });
    ['pmCurrent', 'pmNew', 'pmConfirm'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); savePassModal(); }
      });
    });
    $('pmCode').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); verifyPassCode(); }
    });
    $('rcUser').addEventListener('input', previewRecoverPhone);
    $('rcCode').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); verifyRecoverCode(); }
    });
    ['rcNew', 'rcConfirm'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveRecover(); }
      });
    });
    $('setDefaultMedio').addEventListener('change', saveSettingsPreferences);
    $('setHighContrast').addEventListener('change', saveSettingsPreferences);

    /* Captura antes de los manejadores para registrar qué campos tocó el
       operador y protegerlos de una actualización remota. */
    FORM_FIELDS.forEach(function (id) {
      const el = $(id);
      if (!el) return;
      ['input', 'change'].forEach(function (evt) {
        el.addEventListener(evt, function () { markDirty(id); }, true);
      });
    });

    $('loginForm').addEventListener('submit', onLoginSubmit);
    $('logoutBtn').addEventListener('click', logout);

    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.addEventListener('click', function () { showTab(Number(b.dataset.tab)); });
    });

    $('placa').addEventListener('input', onPlateInput);
    $('placa').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('ini').focus(); }
    });
    $('ini').addEventListener('input', function () { onNum(this); });
    $('fin').addEventListener('input', function () { onNum(this); });
    $('ini').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('fin').focus(); }
    });
    $('fin').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('m3in').focus(); }
    });
    $('m3in').addEventListener('input', onM3Input);
    $('valor').addEventListener('input', onValueInput);
    $('emp').addEventListener('input', function () { ui.lastAuto = null; });

    $('bCr').addEventListener('click', function () { ui.mode = 'Crédito'; $('valor').value = ''; renderDispatch(ST.get()); });
    $('bCo').addEventListener('click', function () { ui.mode = 'Contado'; $('valor').value = ''; renderDispatch(ST.get()); });
    $('mEf').addEventListener('click', function () { ui.medio = 'Efectivo'; renderDispatch(ST.get()); });
    $('mTr').addEventListener('click', function () { ui.medio = 'Transferencia'; renderDispatch(ST.get()); });
    $('btnSave').addEventListener('click', saveDispatch);

    $('sug').addEventListener('click', function (e) {
      const b = e.target.closest('[data-placa]');
      if (b) pickPlate(b.dataset.placa);
    });
    $('rec').addEventListener('click', function (e) {
      if (e.target.closest('#useRecBtn')) useRec();
    });
    $('valBtns').addEventListener('click', function (e) {
      if (e.target.closest('#useCalcBtn')) useCalc();
      if (e.target.closest('#useSugBtn')) useSug();
    });
    $('editBan').addEventListener('click', function (e) {
      if (e.target.closest('#cancelEditBtn')) resetForm();
    });

    $('tIni').addEventListener('change', function () { setTurnoIni(this.value); });
    $('cIni').addEventListener('change', function () { setTurnoIni(this.value); });
    $('tEnd').addEventListener('change', function () { setTurnoEnd(this.value); });

    $('addGasto').addEventListener('click', addGasto);
    $('gVal').addEventListener('input', function () {
      const clean = this.value.replace(/\D/g, '');
      if (this.value !== clean) this.value = clean;
    });
    $('gList').addEventListener('click', function (e) {
      const b = e.target.closest('[data-del-gasto]');
      if (b) deleteGasto(b.dataset.delGasto);
    });

    $('newShiftBtn').addEventListener('click', newShift);

    $('cierresList').addEventListener('click', function (e) {
      if (e.target.closest('[data-cierres-more]')) {
        cierresExpanded = true;
        renderCierre(ST.get());
      } else if (e.target.closest('[data-cierres-less]')) {
        cierresExpanded = false;
        renderCierre(ST.get());
      }
    });

    document.querySelectorAll('[data-rep-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.repMode = b.dataset.repMode || 'dia';
        renderReportPanel();
        renderReportPreview(ST.get());
      });
    });

    ['repDay', 'repMonth', 'repDesde', 'repHasta', 'repEmpresa'].forEach(function (id) {
      $(id).addEventListener('change', function () { renderReportPreview(ST.get()); });
    });
    ['repDay', 'repMonth', 'repDesde', 'repHasta'].forEach(function (id) {
      $(id).addEventListener('input', function () { renderReportPreview(ST.get()); });
    });
    $('repDayXlsx').addEventListener('click', exportDaily);
    $('repMonthXlsx').addEventListener('click', function () { exportMonthly(false); });
    $('repMonthNow').addEventListener('click', function () { exportMonthly(true); });
    $('repRangeXlsx').addEventListener('click', exportRange);
    $('repWa').addEventListener('click', copyWhatsApp);

    $('histScope').addEventListener('change', function () { renderHistory(ST.get()); });
    $('histSearch').addEventListener('input', function () { renderHistory(ST.get()); });
    document.querySelectorAll('.hist-filter').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.filter = b.dataset.filter;
        renderHistory(ST.get());
      });
    });
    $('hist').addEventListener('click', function (e) {
      const edit = e.target.closest('[data-edit-disp]');
      if (edit) { editDispatch(edit.dataset.editDisp); return; }
      const del = e.target.closest('[data-del-disp]');
      if (del) deleteDispatch(del.dataset.delDisp);
    });

    $('platesList').addEventListener('click', function (e) {
      const edit = e.target.closest('[data-edit-plate]');
      if (edit) { openPlateModal(edit.dataset.editPlate); return; }
      const del = e.target.closest('[data-del-plate]');
      if (del) deletePlate(del.dataset.delPlate);
    });
    document.querySelectorAll('[data-open-plate]').forEach(function (b) {
      b.addEventListener('click', function () { openPlateModal(); });
    });

    $('backupBtn').addEventListener('click', downloadBackup);
    $('backupFile').addEventListener('change', function () { onBackupFile(this.files && this.files[0]); });

    $('plateSaveBtn').addEventListener('click', savePlate);
    $('plateCancelBtn').addEventListener('click', closePlateModal);
    $('modalCloseBtn').addEventListener('click', closePlateModal);
    $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closePlateModal(); });
    $('fP').addEventListener('input', function () {
      const norm = M.normPlate(this.value);
      if (this.value !== norm) this.value = norm;
    });

    $('dYes').addEventListener('click', function () { closeDialog(true); });
    $('dNo').addEventListener('click', function () { closeDialog(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if ($('settingsModal').classList.contains('open')) closeSettings();
        else if ($('recoverModal').classList.contains('open')) closeRecoverModal();
        else if ($('passModal').classList.contains('open')) closePassModal();
        else if ($('modal').classList.contains('open')) closePlateModal();
        else if ($('dlg').classList.contains('open')) closeDialog(false);
      }
    });

    $('cloudRetryBtn').addEventListener('click', function () { ST.retry(); });
    $('cloudDismissBtn').addEventListener('click', function () {
      noticeDismissed = true;
      $('cloudNotice').classList.add('hidden');
    });
    $('syncBtn').addEventListener('click', onSyncClick);
  }

  /* ---------------- inicio ---------------- */

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
