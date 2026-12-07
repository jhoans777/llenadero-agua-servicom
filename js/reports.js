/* ============================================================
   Reportes: Excel estilizado (.xlsx), resumen WhatsApp y CSV
   ============================================================ */
(function (global) {
  'use strict';

  const M = global.SCMeter;
  const CFG = global.APP_CONFIG;

  const THIN = { style: 'thin', color: { rgb: 'CBD5E1' } };
  const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN };
  const MONEY = '"$"#,##0';
  const M3 = '0 "m³"';
  const TITLE_FILL = '7F1D1D';
  const HEAD_FILL = '334155';
  const SECTION_FILL = 'E2E8F0';
  const TOTAL_FILL = 'E2E8F0';
  const COLORS = {
    cash: { fill: 'DCFCE7', font: '14532D' },
    transfer: { fill: 'CCFBF1', font: '134E4A' },
    credit: { fill: 'DBEAFE', font: '1E3A8A' }
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function isFecha(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')); }

  function daysInMonth(month) {
    const p = String(month || '').split('-');
    const y = Number(p[0]);
    const m = Number(p[1]);
    if (!y || !m) return 31;
    return new Date(y, m, 0).getDate();
  }

  function eachDate(from, to) {
    if (!isFecha(from) || !isFecha(to)) return [];
    const out = [];
    const p1 = from.split('-').map(Number);
    const p2 = to.split('-').map(Number);
    const d = new Date(p1[0], p1[1] - 1, p1[2]);
    const end = new Date(p2[0], p2[1] - 1, p2[2]);
    while (d <= end) {
      out.push(d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()));
      d.setDate(d.getDate() + 1);
      if (out.length > 1000) break;
    }
    return out;
  }

  function partyOf(d) {
    const parts = [];
    const company = d.emp && d.emp !== 'Particular' ? d.emp : '';
    const name = d.ec && d.ec !== d.emp ? d.ec : '';
    if (company) parts.push(company);
    if (name) parts.push(name);
    if (!parts.length) parts.push(d.ec || d.emp || 'Particular');
    if (d.vale) parts.push('Vale: ' + d.vale);
    return parts.join(' · ');
  }

  function paymentOf(d) {
    if (d.modo === 'Crédito') return 'Crédito abierto';
    return d.medio === 'Transferencia' ? 'Transferencia' : 'Efectivo';
  }

  function colorOf(d) {
    if (d.modo === 'Crédito') return COLORS.credit;
    return d.medio === 'Transferencia' ? COLORS.transfer : COLORS.cash;
  }

  function collectedOf(d) {
    return d.modo === 'Crédito' ? 0 : (Number(d.valor) || 0);
  }

  function portfolioOf(d) {
    return d.modo === 'Crédito' ? (Number(d.valor) || 0) : 0;
  }

  /* ---------------- resolución de períodos ---------------- */

  function resolve(state, filter) {
    filter = filter || { type: 'turno' };
    state = state || { disp: [], gastos: [], cierres: [], turno: null, plates: [] };

    let disp = [];
    let gastos = [];
    let closures = [];
    let label = '';
    let from = '';
    let to = '';
    let turno = null;
    let dayTurn = null;
    const empresa = String(filter.empresa || '').trim();

    if (filter.type === 'turno') {
      turno = state.turno;
      if (turno) {
        disp = state.disp.filter(function (d) { return d.turnoId === turno.id; });
        gastos = state.gastos.filter(function (g) { return g.turnoId === turno.id; });
        closures = state.cierres.filter(function (c) { return c.turnoId === turno.id; });
        from = to = turno.fecha;
        label = 'Turno del ' + M.dateLabel(turno.fecha);
      }
    } else if (filter.type === 'dia') {
      const day = isFecha(filter.day) ? filter.day : M.todayStr();
      disp = state.disp.filter(function (d) { return d.fecha === day; });
      gastos = state.gastos.filter(function (g) { return g.fecha === day; });
      closures = state.cierres.filter(function (c) { return c.fecha === day; });
      from = to = day;
      label = 'Día ' + M.dateLabel(day);

      if (state.turno && state.turno.fecha === day) {
        dayTurn = state.turno;
      } else {
        const cs = closures.slice().sort(function (a, b) { return a.cerradoEn - b.cerradoEn; });
        if (cs.length) {
          const c = cs[cs.length - 1];
          dayTurn = {
            ini: c.ini,
            end: (c.endReal === false || c.hasEnd === false) ? null : c.last
          };
        }
      }
    } else if (filter.type === 'mes') {
      const month = /^\d{4}-\d{2}$/.test(String(filter.month || '')) ? filter.month : M.todayStr().slice(0, 7);
      disp = state.disp.filter(function (d) { return String(d.fecha).slice(0, 7) === month; });
      gastos = state.gastos.filter(function (g) { return String(g.fecha).slice(0, 7) === month; });
      closures = state.cierres.filter(function (c) { return String(c.fecha).slice(0, 7) === month; });
      from = month + '-01';
      to = month + '-' + pad(daysInMonth(month));
      label = 'Mes ' + month;
    } else {
      from = isFecha(filter.from) ? filter.from : M.todayStr();
      to = isFecha(filter.to) ? filter.to : from;
      if (from > to) { const tmp = from; from = to; to = tmp; }
      disp = state.disp.filter(function (d) { return d.fecha >= from && d.fecha <= to; });
      gastos = state.gastos.filter(function (g) { return g.fecha >= from && g.fecha <= to; });
      closures = state.cierres.filter(function (c) { return c.fecha >= from && c.fecha <= to; });
      label = 'Del ' + M.dateLabel(from) + ' al ' + M.dateLabel(to);
    }

    if (empresa && empresa !== 'Todas') {
      disp = disp.filter(function (d) { return d.emp === empresa || d.ec === empresa; });
      /* Un gasto no se puede asignar a una empresa: se excluye para no restar
         dinero de otras empresas del consolidado filtrado. */
      gastos = [];
      label += ' · Empresa: ' + empresa;
    }

    disp = disp.slice().sort(function (a, b) { return a.ts - b.ts; });
    gastos = gastos.slice().sort(function (a, b) { return a.ts - b.ts; });

    const statsOpts = {};
    if (filter.type === 'turno' && turno) {
      statsOpts.ini = turno.ini != null ? turno.ini : undefined;
      statsOpts.end = turno.end != null ? turno.end : undefined;
    } else if (filter.type === 'dia' && dayTurn) {
      statsOpts.ini = dayTurn.ini != null ? dayTurn.ini : undefined;
      statsOpts.end = dayTurn.end != null ? dayTurn.end : undefined;
    }

    const stats = M.statsFor(disp, gastos, statsOpts);
    const fechas = Array.from(new Set(disp.map(function (d) { return d.fecha; }))).sort();
    const operadores = Object.keys(stats.operadores || {});
    const days = eachDate(from, to);

    return {
      filter: filter,
      label: label,
      empresa: empresa,
      from: from,
      to: to,
      days: days,
      disp: disp,
      gastos: gastos,
      closures: closures,
      stats: stats,
      fechas: fechas,
      operadores: operadores
    };
  }

  /* ---------------- utilidades de hoja ---------------- */

  function cell(value, opts) {
    opts = opts || {};
    const isNum = typeof value === 'number' && isFinite(value);
    const style = {
      font: {
        name: 'Calibri',
        sz: opts.sz || 11,
        bold: !!opts.b,
        color: { rgb: opts.c || '0F172A' }
      },
      alignment: {
        horizontal: opts.h || (isNum ? 'right' : 'left'),
        vertical: 'center',
        wrapText: !!opts.w
      }
    };
    if (!opts.nb) style.border = BORDER;
    if (opts.f) style.fill = { patternType: 'solid', fgColor: { rgb: opts.f } };
    const out = { v: value == null ? '—' : value, t: isNum ? 'n' : 's', s: style };
    if (opts.z) out.z = opts.z;
    return out;
  }

  function rowOf(text, cols, opts) {
    const row = [cell(text, opts)];
    for (let i = 1; i < cols; i++) row.push(cell('', opts));
    return row;
  }

  function mergeRow(data, merges, text, cols, opts) {
    const r = data.length;
    data.push(rowOf(text, cols, opts));
    merges.push({ s: { r: r, c: 0 }, e: { r: r, c: cols - 1 } });
  }

  function section(data, merges, text, cols, fill, color) {
    mergeRow(data, merges, text, cols, {
      b: 1,
      c: color || '0F172A',
      f: fill || SECTION_FILL,
      nb: 1,
      w: 1
    });
  }

  function titleBlock(data, merges, cols, title, subtitle) {
    mergeRow(data, merges, title, cols, { b: 1, c: 'FFFFFF', f: TITLE_FILL, nb: 1, sz: 15 });
    mergeRow(data, merges, subtitle, cols, { b: 1, c: '475569', nb: 1, sz: 11 });
    data.push(rowOf('', cols, { nb: 1 }));
  }

  function headerRow(headers) {
    return headers.map(function (h) {
      return cell(h, { b: 1, c: 'FFFFFF', f: HEAD_FILL, h: 'center', w: 1 });
    });
  }

  function setSheetShape(ws, data, cols, merges) {
    ws['!cols'] = cols.map(function (w) { return { wch: w }; });
    ws['!merges'] = merges || [];
    ws['!rows'] = data.map(function (row, i) {
      if (i === 0) return { hpt: 36 };
      if (i === 1) return { hpt: 24 };
      if (i === 3) return { hpt: 34 };
      const text = String(row && row[0] && row[0].v != null ? row[0].v : '');
      if (text.length > 85) return { hpt: 44 };
      if (text.length > 45) return { hpt: 30 };
      return { hpt: 22 };
    });
  }

  function subtitleFor(resolved, userName) {
    return resolved.label +
      '   ·   Despachos: ' + resolved.disp.length +
      '   ·   Operador(es): ' + (resolved.operadores.join(', ') || 'Sin despachos') +
      '   ·   Exportado: ' + M.todayStr() + ' por ' + (userName || 'Sin sesión');
  }

  const DETAIL_HEADERS = [
    'Fecha', 'Hora', 'Placa', 'Empresa / Conductor / Vale', 'Cantidad (m³)',
    'Modalidad', 'Medio de Pago', 'Valor Cobrado ($ COP)', 'Valor Cartera ($ COP)',
    'Lectura Inicial', 'Lectura Final', 'Operador'
  ];
  const DETAIL_COLS = [12, 9, 11, 44, 14, 18, 17, 20, 20, 15, 15, 18];

  function detailRow(d) {
    const c = colorOf(d);
    const base = { f: c.fill, c: c.font };
    return [
      cell(d.fecha, Object.assign({ h: 'center' }, base)),
      cell(M.nowTime(d.ts), Object.assign({ h: 'center' }, base)),
      cell(d.placa, Object.assign({ b: 1, h: 'center' }, base)),
      cell(partyOf(d), Object.assign({ w: 1 }, base)),
      cell(Number(d.m3) || 0, Object.assign({ z: M3 }, base)),
      cell(d.modo === 'Crédito' ? 'Crédito abierto' : 'Contado', Object.assign({ h: 'center' }, base)),
      cell(paymentOf(d), Object.assign({ h: 'center' }, base)),
      cell(collectedOf(d), Object.assign({ z: MONEY }, base)),
      cell(portfolioOf(d), Object.assign({ z: MONEY }, base)),
      cell(Number(d.ini) || 0, Object.assign({ z: M3 }, base)),
      cell(Number(d.fin) || 0, Object.assign({ z: M3 }, base)),
      cell(d.operador || 'Sin registrar', Object.assign({ h: 'center' }, base))
    ];
  }

  function totalDetailRow(label, m3, collected, portfolio, fill) {
    const style = { b: 1, f: fill || TOTAL_FILL };
    return [
      cell(label, style), cell('', style), cell('', style), cell('', style),
      cell(m3, Object.assign({ z: M3 }, style)), cell('', style), cell('', style),
      cell(collected, Object.assign({ z: MONEY }, style)),
      cell(portfolio, Object.assign({ z: MONEY }, style)),
      cell('', style), cell('', style), cell('', style)
    ];
  }

  /* ---------------- hoja diaria ---------------- */

  function buildDailySheet(resolved, userName) {
    const data = [];
    const merges = [];
    titleBlock(data, merges, DETAIL_HEADERS.length,
      'SERVICOM INDUSTRIALES S.A.S. · REPORTE DIARIO DE DESPACHO DE AGUA',
      subtitleFor(resolved, userName));
    data.push(headerRow(DETAIL_HEADERS));

    const cash = resolved.disp.filter(function (d) { return d.modo !== 'Crédito'; })
      .sort(function (a, b) { return a.ts - b.ts; });
    const credit = resolved.disp.filter(function (d) { return d.modo === 'Crédito'; })
      .sort(function (a, b) { return a.ts - b.ts; });

    if (cash.length) {
      section(data, merges, 'CONTADO · DINERO PAGADO EN EL MOMENTO (EFECTIVO / TRANSFERENCIA)',
        DETAIL_HEADERS.length, 'DCFCE7', '14532D');
      cash.forEach(function (d) { data.push(detailRow(d)); });
    }
    if (credit.length) {
      section(data, merges, 'CRÉDITO ABIERTO · PENDIENTE POR COBRAR (CUENTA CORRIENTE)',
        DETAIL_HEADERS.length, 'DBEAFE', '1E3A8A');
      credit.forEach(function (d) { data.push(detailRow(d)); });
    }
    if (!resolved.disp.length) {
      mergeRow(data, merges, 'Sin despachos en el período seleccionado.', DETAIL_HEADERS.length, { nb: 1 });
    } else {
      const s = resolved.stats;
      data.push(totalDetailRow('TOTAL CONTADO', s.co, s.ef + s.tr, 0, 'DCFCE7'));
      data.push(totalDetailRow('TOTAL CRÉDITO ABIERTO', s.cr, 0, s.cartera, 'DBEAFE'));
      data.push(totalDetailRow('TOTAL GENERAL', s.reg, s.total, s.cartera, 'E2E8F0'));
    }

    const ws = global.XLSX.utils.aoa_to_sheet(data);
    setSheetShape(ws, data, DETAIL_COLS, merges);
    return ws;
  }

  function buildResumenCierre(resolved, userName) {
    const s = resolved.stats;
    const cols = 3;
    const data = [];
    const merges = [];
    titleBlock(data, merges, cols,
      'SERVICOM INDUSTRIALES S.A.S. · RESUMEN DEL CIERRE',
      subtitleFor(resolved, userName));

    function kv(label, value, opts, z, extra) {
      opts = opts || {};
      data.push([
        cell(label, { b: !!opts.lb, f: opts.f, c: opts.c, w: 1 }),
        cell(value, { b: 1, h: 'right', z: z, f: opts.f, c: opts.c }),
        cell(extra || '', { f: opts.f, c: opts.c, w: 1 })
      ]);
    }

    section(data, merges, 'METRAJE Y CONSUMO DEL MEDIDOR', cols);
    kv('Lectura inicial del día', s.ti == null ? '—' : s.ti, {}, M3);
    kv('Lectura final REAL del día', s.hasEnd ? s.last : '— pendiente de escribir', s.hasEnd ? {} : { f: 'FEF3C7', c: '92400E', lb: 1 }, M3);
    kv('Consumo del medidor (m³)' + (s.hasEnd ? '' : ' · ESTIMADO'), s.dif, { f: 'FEF9C3', lb: 1 }, M3);
    kv('Total m³ registrados en despachos', s.reg, {}, M3);
    kv('Descuadre (m³)', s.desc, s.hasEnd
      ? (s.desc === 0 ? { f: 'DCFCE7', c: '14532D', lb: 1 } : { f: 'FEE2E2', c: '991B1B', lb: 1 })
      : { f: 'FEF3C7', c: '92400E', lb: 1 }, M3);
    kv('Descuadre en texto', M.signed(s.desc) + ' m³', s.hasEnd ? {} : { f: 'FEF3C7', c: '92400E' }, '0');
    if (!s.hasEnd) {
      mergeRow(data, merges,
        'Consumo ESTIMADO según la última lectura registrada en los despachos; falta confirmarlo con la lectura final REAL del medidor al cierre.',
        cols, { b: 1, w: 1, f: 'FEF3C7', c: '92400E' });
    }
    mergeRow(data, merges, M.explainText(s), cols, {
      b: 1, w: 1,
      f: s.hasEnd ? (s.desc === 0 ? 'DCFCE7' : 'FEE2E2') : 'FEF3C7',
      c: s.hasEnd ? (s.desc === 0 ? '14532D' : '991B1B') : '92400E'
    });
    if (s.gap > 0 && s.desc !== 0) kv('Saltos entre carros (m³)', s.gap, { f: 'FEF3C7', c: '92400E' }, M3);

    section(data, merges, 'VOLUMEN DESPACHADO', cols);
    kv('m³ a crédito abierto', s.cr, { f: 'DBEAFE', c: '1E3A8A' }, M3);
    kv('m³ de contado', s.co, { f: 'DCFCE7', c: '14532D' }, M3);

    section(data, merges, 'DINERO RECAUDADO', cols);
    kv('Efectivo cobrado', s.ef, { f: 'DCFCE7', c: '14532D' }, MONEY);
    kv('Transferencias', s.tr, { f: 'CCFBF1', c: '134E4A' }, MONEY);
    kv('Gastos ($)', s.gas, { f: 'FEE2E2', c: '991B1B' }, MONEY);
    kv('Total recaudado (efectivo + transferencias)', s.total, { f: 'FEF9C3', lb: 1 }, MONEY);
    kv('Cartera a crédito (pendiente por cobrar)', s.cartera, { f: 'DBEAFE', c: '1E3A8A', lb: 1 }, MONEY);

    section(data, merges, 'CARTERA A CRÉDITO POR EMPRESA / PLACA (PENDIENTE POR COBRAR)', cols);
    const empresas = Object.keys(s.by || {});
    if (!empresas.length) kv('Sin crédito abierto en el período', '', {}, MONEY);
    empresas.forEach(function (emp) {
      const totalM3 = Object.keys(s.by[emp]).reduce(function (a, p) { return a + s.by[emp][p]; }, 0);
      const totalVal = Object.keys((s.byVal && s.byVal[emp]) || {}).reduce(function (a, p) {
        return a + ((s.byVal[emp] && s.byVal[emp][p]) || 0);
      }, 0);
      kv(emp, totalVal, { lb: 1, f: 'DBEAFE', c: '1E3A8A' }, MONEY, totalM3 + ' m³');
      Object.keys(s.by[emp]).forEach(function (p) {
        const val = (s.byVal && s.byVal[emp] && s.byVal[emp][p]) || 0;
        kv('      ' + p, val, {}, MONEY, s.by[emp][p] + ' m³');
      });
    });

    section(data, merges, 'm³ POR EMPRESA / CLIENTE', cols);
    const be = Object.keys(s.be || {});
    if (!be.length) kv('Sin despachos en el período', '', {}, M3);
    be.forEach(function (emp) {
      kv(emp, s.be[emp].t, { lb: 1 }, M3,
        'Crédito ' + s.be[emp].cr + ' m³ · Contado ' + s.be[emp].co + ' m³ · ' + M.money(s.be[emp].val || 0));
    });

    section(data, merges, 'DESPACHOS POR OPERADOR', cols);
    const ops = Object.keys(s.operadores || {});
    if (!ops.length) kv('Sin despachos', '', {}, '0');
    ops.forEach(function (op) { kv(op, s.operadores[op], {}, '0', 'despacho(s)'); });

    if (resolved.gastos.length) {
      section(data, merges, 'DETALLE DE GASTOS ($)', cols);
      resolved.gastos.forEach(function (g) {
        kv(M.nowTime(g.ts) + ' · ' + g.desc, g.valor, { f: 'FEF2F2' }, MONEY, g.operador || '');
      });
    }

    const ws = global.XLSX.utils.aoa_to_sheet(data);
    setSheetShape(ws, data, [48, 24, 62], merges);
    return ws;
  }

  /* ---------------- detalle mensual / rango ---------------- */

  function buildPeriodDetail(resolved, userName, title, sheetName) {
    const data = [];
    const merges = [];
    titleBlock(data, merges, DETAIL_HEADERS.length, title, subtitleFor(resolved, userName));
    data.push(headerRow(DETAIL_HEADERS));
    resolved.disp.forEach(function (d) { data.push(detailRow(d)); });
    if (!resolved.disp.length) {
      mergeRow(data, merges, 'Sin despachos en el período seleccionado.', DETAIL_HEADERS.length, { nb: 1 });
    } else {
      const s = resolved.stats;
      data.push(totalDetailRow('TOTAL CONTADO', s.co, s.ef + s.tr, 0, 'DCFCE7'));
      data.push(totalDetailRow('TOTAL CRÉDITO ABIERTO', s.cr, 0, s.cartera, 'DBEAFE'));
      data.push(totalDetailRow('TOTAL GENERAL', s.reg, s.total, s.cartera, 'E2E8F0'));
    }
    const ws = global.XLSX.utils.aoa_to_sheet(data);
    setSheetShape(ws, data, DETAIL_COLS, merges);
    ws._servicomName = sheetName;
    return ws;
  }

  function buildResumenPorDia(resolved, userName) {
    const cols = 10;
    const data = [];
    const merges = [];
    titleBlock(data, merges, cols,
      'SERVICOM INDUSTRIALES S.A.S. · RESUMEN POR DÍA',
      subtitleFor(resolved, userName));
    data.push(headerRow([
      'Fecha', 'Despachos', 'Total m³', 'Crédito m³', 'Contado m³',
      'Efectivo ($)', 'Transferencias ($)', 'Total Recaudado ($)',
      'Cartera Crédito ($)', 'Operadores'
    ]));

    const totals = { count: 0, reg: 0, cr: 0, co: 0, ef: 0, tr: 0, total: 0, cartera: 0 };
    resolved.days.forEach(function (day) {
      const list = resolved.disp.filter(function (d) { return d.fecha === day; });
      const st = M.statsFor(list, [], {});
      totals.count += st.count;
      totals.reg += st.reg;
      totals.cr += st.cr;
      totals.co += st.co;
      totals.ef += st.ef;
      totals.tr += st.tr;
      totals.total += st.total;
      totals.cartera += st.cartera;
      data.push([
        cell(day, { h: 'center', b: 1 }),
        cell(st.count, { h: 'center', z: '0' }),
        cell(st.reg, { z: M3 }),
        cell(st.cr, { z: M3, f: 'DBEAFE', c: '1E3A8A' }),
        cell(st.co, { z: M3, f: 'DCFCE7', c: '14532D' }),
        cell(st.ef, { z: MONEY, f: 'DCFCE7', c: '14532D' }),
        cell(st.tr, { z: MONEY, f: 'CCFBF1', c: '134E4A' }),
        cell(st.total, { z: MONEY, b: 1 }),
        cell(st.cartera, { z: MONEY, f: 'DBEAFE', c: '1E3A8A' }),
        cell(Object.keys(st.operadores || {}).join(', ') || '—', { w: 1 })
      ]);
    });

    data.push([
      cell('TOTAL DEL PERÍODO', { b: 1, f: TOTAL_FILL }),
      cell(totals.count, { b: 1, f: TOTAL_FILL, h: 'center', z: '0' }),
      cell(totals.reg, { b: 1, f: TOTAL_FILL, z: M3 }),
      cell(totals.cr, { b: 1, f: TOTAL_FILL, z: M3 }),
      cell(totals.co, { b: 1, f: TOTAL_FILL, z: M3 }),
      cell(totals.ef, { b: 1, f: TOTAL_FILL, z: MONEY }),
      cell(totals.tr, { b: 1, f: TOTAL_FILL, z: MONEY }),
      cell(totals.total, { b: 1, f: TOTAL_FILL, z: MONEY }),
      cell(totals.cartera, { b: 1, f: TOTAL_FILL, z: MONEY }),
      cell('', { b: 1, f: TOTAL_FILL })
    ]);

    const ws = global.XLSX.utils.aoa_to_sheet(data);
    setSheetShape(ws, data, [13, 11, 13, 13, 14, 16, 18, 20, 22, 30], merges);
    return ws;
  }

  function buildConsolidadoEmpresas(resolved, userName) {
    const cols = 7;
    const data = [];
    const merges = [];
    titleBlock(data, merges, cols,
      'SERVICOM INDUSTRIALES S.A.S. · CONSOLIDADO POR EMPRESA / PLACA',
      subtitleFor(resolved, userName));
    data.push(headerRow([
      'Empresa / Cliente', 'Placa', 'm³ Crédito', 'm³ Contado',
      'm³ Total', 'Valor Cobrado ($)', 'Cartera Crédito ($)'
    ]));

    const map = {};
    resolved.disp.forEach(function (d) {
      const emp = d.emp || 'Particular';
      if (!map[emp]) map[emp] = {};
      if (!map[emp][d.placa]) {
        map[emp][d.placa] = { cr: 0, co: 0, m3: 0, collected: 0, portfolio: 0 };
      }
      const row = map[emp][d.placa];
      const m3 = Number(d.m3) || 0;
      const value = Number(d.valor) || 0;
      row.m3 += m3;
      if (d.modo === 'Crédito') {
        row.cr += m3;
        row.portfolio += value;
      } else {
        row.co += m3;
        row.collected += value;
      }
    });

    const grand = { cr: 0, co: 0, m3: 0, collected: 0, portfolio: 0 };
    Object.keys(map).sort(function (a, b) { return a.localeCompare(b); }).forEach(function (emp) {
      const plates = Object.keys(map[emp]).sort(function (a, b) { return a.localeCompare(b); });
      const sub = { cr: 0, co: 0, m3: 0, collected: 0, portfolio: 0 };
      plates.forEach(function (p) {
        sub.cr += map[emp][p].cr;
        sub.co += map[emp][p].co;
        sub.m3 += map[emp][p].m3;
        sub.collected += map[emp][p].collected;
        sub.portfolio += map[emp][p].portfolio;
      });
      grand.cr += sub.cr;
      grand.co += sub.co;
      grand.m3 += sub.m3;
      grand.collected += sub.collected;
      grand.portfolio += sub.portfolio;

      data.push([
        cell(emp, { b: 1, f: SECTION_FILL }),
        cell('TOTAL EMPRESA', { b: 1, f: SECTION_FILL }),
        cell(sub.cr, { b: 1, f: SECTION_FILL, z: M3 }),
        cell(sub.co, { b: 1, f: SECTION_FILL, z: M3 }),
        cell(sub.m3, { b: 1, f: SECTION_FILL, z: M3 }),
        cell(sub.collected, { b: 1, f: SECTION_FILL, z: MONEY }),
        cell(sub.portfolio, { b: 1, f: SECTION_FILL, z: MONEY })
      ]);

      plates.forEach(function (p) {
        const row = map[emp][p];
        data.push([
          cell('', {}),
          cell(p, { b: 1, h: 'center' }),
          cell(row.cr, { z: M3, f: 'DBEAFE', c: '1E3A8A' }),
          cell(row.co, { z: M3, f: 'DCFCE7', c: '14532D' }),
          cell(row.m3, { z: M3, b: 1 }),
          cell(row.collected, { z: MONEY, f: 'DCFCE7', c: '14532D' }),
          cell(row.portfolio, { z: MONEY, f: 'DBEAFE', c: '1E3A8A' })
        ]);
      });
    });

    if (!Object.keys(map).length) {
      mergeRow(data, merges, 'Sin despachos en el período seleccionado.', cols, { nb: 1 });
    } else {
      data.push([
        cell('TOTAL GENERAL', { b: 1, f: TOTAL_FILL }),
        cell('', { b: 1, f: TOTAL_FILL }),
        cell(grand.cr, { b: 1, f: TOTAL_FILL, z: M3 }),
        cell(grand.co, { b: 1, f: TOTAL_FILL, z: M3 }),
        cell(grand.m3, { b: 1, f: TOTAL_FILL, z: M3 }),
        cell(grand.collected, { b: 1, f: TOTAL_FILL, z: MONEY }),
        cell(grand.portfolio, { b: 1, f: TOTAL_FILL, z: MONEY })
      ]);
    }

    const ws = global.XLSX.utils.aoa_to_sheet(data);
    setSheetShape(ws, data, [34, 14, 14, 14, 14, 20, 22], merges);
    return ws;
  }

  /* ---------------- libro y descarga ---------------- */

  function buildWorkbook(resolved, userName, kind) {
    const wb = global.XLSX.utils.book_new();
    if (kind === 'dia') {
      global.XLSX.utils.book_append_sheet(wb, buildDailySheet(resolved, userName), 'Despachos_Dia');
      global.XLSX.utils.book_append_sheet(wb, buildResumenCierre(resolved, userName), 'Resumen_Cierre');
    } else if (kind === 'mes') {
      const month = resolved.from.slice(0, 7);
      global.XLSX.utils.book_append_sheet(wb,
        buildPeriodDetail(resolved, userName, 'SERVICOM INDUSTRIALES S.A.S. · DETALLE MENSUAL DE DESPACHOS ' + month, 'Detalle_Mensual'),
        'Detalle_Mensual');
      global.XLSX.utils.book_append_sheet(wb, buildResumenPorDia(resolved, userName), 'Resumen_Por_Dia');
      global.XLSX.utils.book_append_sheet(wb, buildConsolidadoEmpresas(resolved, userName), 'Consolidado_Empresas');
    } else {
      global.XLSX.utils.book_append_sheet(wb,
        buildPeriodDetail(resolved, userName,
          'SERVICOM INDUSTRIALES S.A.S. · DETALLE POR RANGO ' + resolved.from + ' A ' + resolved.to,
          'Detalle_Rango'),
        'Detalle_Rango');
      global.XLSX.utils.book_append_sheet(wb, buildResumenPorDia(resolved, userName), 'Resumen_Por_Dia');
      global.XLSX.utils.book_append_sheet(wb, buildConsolidadoEmpresas(resolved, userName), 'Consolidado_Empresas');
    }
    return wb;
  }

  function filenameFor(resolved, kind, ext) {
    if (kind === 'dia') return 'Reporte_Agua_Diario_' + resolved.from + '.' + ext;
    if (kind === 'mes') return 'Reporte_Mensual_Agua_' + resolved.from.slice(0, 7) + '.' + ext;
    return 'Reporte_Agua_' + resolved.from + '_a_' + resolved.to + '.' + ext;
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

  function csvFallback(resolved, kind) {
    const s = resolved.stats;
    const rows = [];
    rows.push(['SERVICOM INDUSTRIALES S.A.S. · REPORTE DE DESPACHO DE AGUA']);
    rows.push(['Período', resolved.label]);
    rows.push(['Empresa', resolved.empresa || 'Todas']);
    rows.push([]);
    rows.push(DETAIL_HEADERS);
    resolved.disp.forEach(function (d) {
      rows.push([
        d.fecha, M.nowTime(d.ts), d.placa, partyOf(d), d.m3,
        d.modo === 'Crédito' ? 'Crédito abierto' : 'Contado',
        paymentOf(d), collectedOf(d), portfolioOf(d), d.ini, d.fin, d.operador
      ]);
    });
    rows.push([]);
    rows.push(['RESUMEN DEL CIERRE']);
    rows.push(['Lectura inicial del día', s.ti == null ? '' : s.ti]);
    rows.push(['Lectura final REAL del día', s.hasEnd ? s.last : 'PENDIENTE']);
    rows.push(['Consumo del medidor (m³)', s.dif]);
    rows.push(['Total m³ registrados', s.reg]);
    rows.push(['Descuadre (m³)', s.desc]);
    rows.push(['Explicación del descuadre', M.explainText(s)]);
    rows.push(['m³ crédito abierto', s.cr]);
    rows.push(['m³ contado', s.co]);
    rows.push(['Efectivo cobrado', s.ef]);
    rows.push(['Transferencias', s.tr]);
    rows.push(['Gastos ($)', s.gas]);
    rows.push(['Total recaudado', s.total]);
    rows.push(['Cartera a crédito', s.cartera]);
    const csv = '\ufeff' + rows.map(function (r) {
      return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    downloadBlob(csv, filenameFor(resolved, kind, 'csv'), 'text/csv;charset=utf-8');
    return { filename: filenameFor(resolved, kind, 'csv'), fallback: true };
  }

  function makeXlsx(resolved, userName, kind) {
    const filename = filenameFor(resolved, kind, 'xlsx');
    try {
      if (typeof global.XLSX === 'undefined' || !global.XLSX.utils) throw new Error('xlsx-js-style no disponible');
      const wb = buildWorkbook(resolved, userName || 'Sin sesión', kind);
      const out = global.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      downloadBlob(out, filename, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return { filename: filename, fallback: false };
    } catch (e) {
      console.warn('[Servicom] No se pudo generar .xlsx, se descarga CSV:', e);
      return csvFallback(resolved, kind);
    }
  }

  function exportDaily(resolved, userName) { return makeXlsx(resolved, userName, 'dia'); }
  function exportMonthly(resolved, userName) { return makeXlsx(resolved, userName, 'mes'); }
  function exportRange(resolved, userName) { return makeXlsx(resolved, userName, 'rango'); }

  function exportXlsx(resolved, userName) {
    const type = resolved && resolved.filter ? resolved.filter.type : 'dia';
    if (type === 'mes') return exportMonthly(resolved, userName);
    if (type === 'rango') return exportRange(resolved, userName);
    return exportDaily(resolved, userName);
  }

  /* ---------------- WhatsApp ---------------- */

  function whatsapp(resolved) {
    const s = resolved.stats;
    let t = '*CIERRE AGUA · ' + CFG.app.empresa + '*\n';
    t += '_' + resolved.label + '_\n';
    t += 'Operador(es): ' + (resolved.operadores.join(', ') || 'Sin despachos') + '\n\n';
    t += 'Consumo del medidor (m³): ' + M.num(s.dif) + ' m³ (' +
      (s.ti == null ? '—' : s.ti) + ' → ' + (s.hasEnd ? s.last : 'pendiente') + ')\n';
    t += 'Lectura final REAL: ' + (s.hasEnd ? s.last : 'PENDIENTE de escribir al cierre') + '\n';
    t += 'Total registrado en despachos: ' + M.num(s.reg) + ' m³ (contado ' + M.num(s.co) +
      ' · crédito abierto ' + M.num(s.cr) + ')\n';
    t += 'Descuadre: ' + M.signed(s.desc) + ' m³\n';
    t += '*Explicación:* ' + M.explainText(s) + '\n';
    t += 'Despachos: ' + s.count + '\n\n';
    t += 'Efectivo cobrado: ' + M.money(s.ef) + '\n';
    t += 'Transferencias: ' + M.money(s.tr) + '\n';
    t += 'Gastos ($): ' + M.money(s.gas);
    if (resolved.gastos.length) {
      resolved.gastos.forEach(function (g) { t += '\n   - ' + g.desc + ': ' + M.money(g.valor); });
    }
    t += '\n*Total recaudado: ' + M.money(s.total) + '*\n';
    t += '*Cartera a crédito (pendiente): ' + M.money(s.cartera) + '*';

    const empresas = Object.keys(s.by || {});
    if (empresas.length) {
      t += '\n\n*Crédito abierto por empresa (pendiente por cobrar):*';
      empresas.forEach(function (emp) {
        const total = Object.keys(s.by[emp]).reduce(function (a, p) { return a + s.by[emp][p]; }, 0);
        const totalVal = Object.keys((s.byVal && s.byVal[emp]) || {}).reduce(function (a, p) {
          return a + ((s.byVal[emp] && s.byVal[emp][p]) || 0);
        }, 0);
        t += '\n' + emp + ': ' + total + ' m³ · ' + M.money(totalVal);
        Object.keys(s.by[emp]).forEach(function (p) {
          const val = (s.byVal && s.byVal[emp] && s.byVal[emp][p]) || 0;
          t += '\n  - ' + p + ': ' + s.by[emp][p] + ' m³ · ' + M.money(val);
        });
      });
    }
    const be = Object.keys(s.be || {});
    if (be.length) {
      t += '\n\n*m³ por empresa:*';
      be.forEach(function (emp) {
        t += '\n' + emp + ': ' + s.be[emp].t + ' m³ (' + M.money(s.be[emp].val || 0) + ')';
      });
    }
    return t;
  }

  global.SCReports = {
    resolve: resolve,
    exportDaily: exportDaily,
    exportMonthly: exportMonthly,
    exportRange: exportRange,
    exportXlsx: exportXlsx,
    whatsapp: whatsapp,
    downloadBlob: downloadBlob
  };
})(window);
