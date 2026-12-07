/* ============================================================
   Lógica del medidor, tarifas, continuidad y cierre
   ============================================================ */
(function (global) {
  'use strict';

  const CFG = global.APP_CONFIG;

  function isInt(v) { return /^\d+$/.test(String(v == null ? '' : v)); }
  function num(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function money(n) { return '$' + num(n); }
  function pad(n) { return String(n).padStart(2, '0'); }

  function dateFromTs(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayStr() { return dateFromTs(Date.now()); }
  function nowTime(ts) {
    const d = new Date(ts || Date.now());
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function dateLabel(fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return String(fecha || '');
    const p = fecha.split('-');
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    try {
      return d.toLocaleDateString('es-CO', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    } catch (e) { return fecha; }
  }
  function normPlate(v) {
    let s = String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    return s.length > 3 ? s.slice(0, 3) + '-' + s.slice(3) : s;
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  let tarifaProvider = null;

  function setTarifaProvider(fn) {
    tarifaProvider = typeof fn === 'function' ? fn : null;
  }

  function currentTarifas() {
    try {
      const t = tarifaProvider ? tarifaProvider() : null;
      if (t && t.umbralM3 != null && t.tarifaMenor != null && t.tarifaMayor != null) return t;
    } catch (e) { /* usa configuración */ }
    return CFG.tarifas;
  }

  function tarifa(m3) {
    const m = Number(m3) || 0;
    const t = currentTarifas();
    return m < Number(t.umbralM3) ? m * Number(t.tarifaMenor) : m * Number(t.tarifaMayor);
  }

  function calcularM3(ini, fin) {
    if (!isInt(ini) || !isInt(fin)) return null;
    const m = Number(fin) - Number(ini);
    return m > 0 ? m : null;
  }

  function signed(n) {
    const v = Number(n) || 0;
    if (v === 0) return '0';
    return (v > 0 ? '+' : '-') + num(Math.abs(v));
  }

  function lastReading(state) {
    const list = (state.disp || []).slice().sort(function (a, b) { return a.ts - b.ts; });
    return list.length ? list[list.length - 1].fin : null;
  }

  function currentTurnDispatches(state, turnoId) {
    return (state.disp || [])
      .filter(function (d) { return d.turnoId === turnoId; })
      .sort(function (a, b) { return a.ts - b.ts; });
  }

  function suggestInitial(state) {
    const list = currentTurnDispatches(state, state.turno && state.turno.id);
    if (list.length) return list[list.length - 1].fin;
    if (state.turno && state.turno.ini != null) return state.turno.ini;
    const last = lastReading(state);
    if (last != null) return last;
    return null;
  }

  /* Estadísticas de un conjunto de despachos/gastos. */
  function statsFor(dispatches, gastos, opts) {
    opts = opts || {};
    const list = (dispatches || []).slice().sort(function (a, b) { return a.ts - b.ts; });
    const by = {};
    const byVal = {};
    const be = {};
    const operadores = {};
    let reg = 0, cr = 0, co = 0, crVal = 0, coVal = 0, ef = 0, tr = 0, gap = 0;

    list.forEach(function (d, i) {
      const m3 = Number(d.m3) || 0;
      const valor = Number(d.valor) || 0;
      reg += m3;
      const op = d.operador || 'Sin registrar';
      operadores[op] = (operadores[op] || 0) + 1;

      if (!be[d.emp]) be[d.emp] = { t: 0, cr: 0, co: 0, crVal: 0, coVal: 0, val: 0, count: 0 };
      be[d.emp].t += m3;
      be[d.emp].val += valor;
      be[d.emp].count += 1;

      if (d.modo === 'Crédito') {
        cr += m3;
        crVal += valor;
        be[d.emp].cr += m3;
        be[d.emp].crVal += valor;
        if (!by[d.emp]) by[d.emp] = {};
        by[d.emp][d.placa] = (by[d.emp][d.placa] || 0) + m3;
        if (!byVal[d.emp]) byVal[d.emp] = {};
        byVal[d.emp][d.placa] = (byVal[d.emp][d.placa] || 0) + valor;
      } else {
        co += m3;
        coVal += valor;
        be[d.emp].co += m3;
        be[d.emp].coVal += valor;
        if (d.medio === 'Transferencia') tr += valor;
        else ef += valor;
      }

      if (i > 0 && Number(d.ini) > Number(list[i - 1].fin)) {
        const prev = list[i - 1];
        const sameShift = d.turnoId && prev.turnoId && d.turnoId === prev.turnoId;
        if (sameShift || d.fecha === prev.fecha) {
          gap += Number(d.ini) - Number(prev.fin);
        }
      }
    });

    const gas = (gastos || []).reduce(function (a, g) { return a + (Number(g.valor) || 0); }, 0);
    const hasIni = opts.ini !== undefined && opts.ini !== null && opts.ini !== '';
    const hasEnd = opts.end !== undefined && opts.end !== null && opts.end !== '';
    const ti = hasIni
      ? Number(opts.ini)
      : (list.length ? Number(list[0].ini) : null);
    const last = hasEnd
      ? Number(opts.end)
      : (list.length ? Number(list[list.length - 1].fin) : null);
    const dif = ti !== null && last !== null ? last - ti : 0;

    return {
      disp: list,
      count: list.length,
      hasIni: hasIni,
      hasEnd: hasEnd,
      endReal: hasEnd,
      ti: ti,
      last: last,
      dif: dif,
      reg: reg,
      desc: dif - reg,
      gap: gap,
      cr: cr,
      co: co,
      crVal: crVal,
      coVal: coVal,
      cartera: crVal,
      ef: ef,
      tr: tr,
      gas: gas,
      efn: ef - gas,
      total: ef + tr,
      by: by,
      byVal: byVal,
      be: be,
      operadores: operadores
    };
  }

  function stats(state, turnoId) {
    const t = state.turno && state.turno.id === turnoId ? state.turno : null;
    const disp = (state.disp || []).filter(function (d) { return d.turnoId === turnoId; });
    const gastos = (state.gastos || []).filter(function (g) { return g.turnoId === turnoId; });
    return statsFor(disp, gastos, {
      ini: t && t.ini != null ? t.ini : undefined,
      end: t && t.end != null ? t.end : undefined
    });
  }

  function explainText(s) {
    if (!s || !s.hasEnd) {
      return '⚠ Falta escribir la lectura REAL del medidor al cierre: el consumo mostrado es ESTIMADO según el último despacho y debe confirmarse con la lectura final REAL del medidor al cierre.';
    }
    if (s.desc === 0) {
      return 'Cuadre exacto (0 m³): el consumo del medidor coincide exactamente con los m³ registrados en los despachos.';
    }
    const abs = num(Math.abs(s.desc));
    if (s.desc < 0) {
      return 'Descuadre de -' + abs + ' m³: se registraron ' + abs + ' m³ MÁS en los despachos de lo que marcó el consumo del medidor (revisar si se anotó agua de más, si hubo error en una lectura o si el reloj no marcó ese volumen).';
    }
    return 'Descuadre de +' + abs + ' m³: el medidor registró ' + abs + ' m³ de consumo que NO quedaron anotados en los despachos (faltó registrar agua despachada o hubo fuga/purga sin anotar).';
  }

  function explain(s) {
    if (s.ti === null || s.last === null) {
      return ['Aún no hay lecturas suficientes para explicar el cierre. Registra la lectura inicial y la lectura final REAL del medidor.'];
    }
    const out = [];
    out.push('Consumo del medidor (m³): ' + num(s.dif) + ' m³ (' + num(s.ti) + ' → ' + num(s.last) + ').');
    out.push('Total registrado en despachos: ' + num(s.reg) + ' m³ en ' + s.count + ' despacho(s).');
    if (!s.hasEnd) {
      out.push('El consumo mostrado es ESTIMADO según la última lectura registrada en los despachos; falta confirmarlo con la lectura final REAL del medidor al cierre.');
    } else {
      out.push(explainText(s));
    }
    if (s.gap > 0) {
      out.push('Nota: ' + num(s.gap) + ' m³ corresponden a saltos entre carros (la lectura inicial de un carro superó la final del anterior y ese consumo no quedó asignado a ningún despacho).');
    }
    return out;
  }

  function newTurno(ini, user) {
    const now = Date.now();
    return {
      id: 'T' + now.toString(36) + Math.random().toString(36).slice(2, 5),
      fecha: todayStr(),
      ini: ini !== null && ini !== undefined && isInt(ini) ? Number(ini) : null,
      end: null,
      abiertoEn: now,
      operador: user ? user.nombre : null,
      upd: now
    };
  }

  global.SCMeter = {
    isInt: isInt,
    num: num,
    money: money,
    signed: signed,
    dateFromTs: dateFromTs,
    todayStr: todayStr,
    nowTime: nowTime,
    dateLabel: dateLabel,
    normPlate: normPlate,
    esc: esc,
    setTarifaProvider: setTarifaProvider,
    currentTarifas: currentTarifas,
    tarifa: tarifa,
    calcularM3: calcularM3,
    lastReading: lastReading,
    currentTurnDispatches: currentTurnDispatches,
    suggestInitial: suggestInitial,
    statsFor: statsFor,
    stats: stats,
    explain: explain,
    explainText: explainText,
    newTurno: newTurno
  };
})(window);
