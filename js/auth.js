/* ============================================================
   Autenticación local de operadores + perfiles de trabajo
   - Cuentas base en APP_CONFIG.usuarios
   - Perfiles creados por el administrador en el estado compartido
   - Contraseñas de perfiles con SHA-256 + salt (nunca en texto)
   Nota: es un control de acceso de interfaz. La protección real
   de los datos en la nube se configura con las reglas del
   proveedor (Firestore Rules / Supabase RLS).
   ============================================================ */
(function (global) {
  'use strict';

  const CFG = global.APP_CONFIG;
  const KEY = CFG.auth.sessionKey;
  const memory = { value: null };
  let extraUsers = [];

  /* ---------------- SHA-256 en JavaScript puro ----------------
     Se usa JS puro (no crypto.subtle) para que el hash sea idéntico
     en todos los navegadores y también abriendo index.html con
     doble clic (file://), donde crypto.subtle puede no existir. */
  function sha256(ascii) {
    function rightRotate(value, amount) {
      return (value >>> amount) | (value << (32 - amount));
    }

    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = ascii.length * 8;

    let hash = sha256.h = sha256.h || [];
    const k = sha256.k = sha256.k || [];
    let primeCounter = k.length;
    const isComposite = {};

    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }

    ascii += '\x80';
    while (ascii.length % 64 - 56) ascii += '\x00';
    for (let i = 0; i < ascii.length; i++) {
      const j = ascii.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = ((asciiBitLength / maxWord) | 0);
    words[words.length] = (asciiBitLength);

    for (let j = 0; j < words.length;) {
      const w = words.slice(j, j += 16);
      const oldHash = hash;
      hash = hash.slice(0, 8);

      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const a = hash[0];
        const e = hash[4];
        const temp1 = hash[7]
          + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
          + ((e & hash[5]) ^ ((~e) & hash[6]))
          + k[i]
          + (w[i] = (i < 16) ? w[i] : (
            w[i - 16]
            + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
            + w[i - 7]
            + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
          ) | 0
          );
        const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
          + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));

        hash = [(temp1 + temp2) | 0].concat(hash);
        hash[4] = (hash[4] + temp1) | 0;
      }

      for (let i = 0; i < 8; i++) {
        hash[i] = (hash[i] + oldHash[i]) | 0;
      }
    }

    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += ((b < 16) ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  function utf8(str) {
    try { return unescape(encodeURIComponent(String(str))); }
    catch (e) { return String(str); }
  }

  function hashHex(value) {
    return sha256(utf8(value));
  }

  function hashPassword(password, salt) {
    return hashHex(String(salt == null ? '' : salt) + ':' + String(password == null ? '' : password));
  }

  function randomSalt() {
    let out = '';
    try {
      const arr = new Uint8Array(16);
      if (global.crypto && global.crypto.getRandomValues) {
        global.crypto.getRandomValues(arr);
      } else {
        for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
      }
      for (let i = 0; i < arr.length; i++) out += ('0' + arr[i].toString(16)).slice(-2);
    } catch (e) {
      for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  }

  function makeCredential(password) {
    const salt = randomSalt();
    return { salt: salt, passwordHash: hashPassword(password, salt) };
  }

  function validatePassword(password) {
    const s = String(password == null ? '' : password);
    if (s.length < 6) return 'La contraseña debe tener al menos 6 caracteres.';
    if (s.length > 72) return 'La contraseña no puede superar 72 caracteres.';
    return '';
  }

  /* ---------------- celular ---------------- */

  function normalizePhone(value) {
    let d = String(value == null ? '' : value).replace(/\D/g, '');
    if (/^0057\d{10}$/.test(d)) d = d.slice(4);
    else if (/^57\d{10}$/.test(d)) d = d.slice(2);
    return d;
  }

  function validatePhone(value) {
    const d = normalizePhone(value);
    if (!/^\d{10}$/.test(d)) {
      return 'Escribe un celular de 10 dígitos (ej. 3001234567 o +573001234567).';
    }
    return '';
  }

  function formatPhone(value) {
    const d = normalizePhone(value);
    if (!/^\d{10}$/.test(d)) return '';
    return '+57 ' + d.slice(0, 3) + ' ' + d.slice(3, 6) + ' ' + d.slice(6);
  }

  function maskPhone(value) {
    const d = normalizePhone(value);
    if (!/^\d{10}$/.test(d)) return '';
    return '*** *** ' + d.slice(-4);
  }

  /* ---------------- OTP por SMS ----------------
     El código y el token viven solo en memoria de esta pestaña. Para
     cambiar o recuperar la contraseña se exige un token emitido después
     de verificar el código del celular registrado. */
  const otpSessions = Object.create(null);

  function otpKey(usuario) { return norm(usuario); }

  function otpCode() {
    const len = Math.max(4, Math.min(10, Number(CFG.sms && CFG.sms.codeLength) || 6));
    let out = '';
    try {
      const arr = new Uint8Array(len);
      if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(arr);
      else for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 256);
      for (let i = 0; i < len; i++) out += String(arr[i] % 10);
    } catch (e) {
      for (let i = 0; i < len; i++) out += String(Math.floor(Math.random() * 10));
    }
    return out;
  }

  function otpMessage(code) {
    const tpl = (CFG.sms && CFG.sms.messageTemplate) || 'Tu código de verificación es {codigo}.';
    return String(tpl).replace(/\{codigo\}/g, code);
  }

  async function sendOtp(usuario) {
    const user = findUser(usuario);
    if (!user) return { ok: false, error: 'Perfil no encontrado.' };
    if (!user.telefono || validatePhone(user.telefono)) {
      return { ok: false, error: 'Esta cuenta no tiene un celular válido registrado. Un administrador debe agregarlo en Perfiles.' };
    }
    const cfg = CFG.sms || {};
    const provider = String(cfg.provider || 'local').toLowerCase();
    const code = otpCode();
    const ttl = Number(cfg.ttlMs) || 300000;
    const key = otpKey(user.usuario);
    otpSessions[key] = {
      code: code,
      telefono: user.telefono,
      expires: Date.now() + ttl,
      attempts: 0,
      token: null,
      tokenUntil: 0
    };

    if (provider === 'local') {
      return {
        ok: true,
        provider: 'local',
        simulated: true,
        code: code,
        telefono: user.telefono,
        expires: otpSessions[key].expires,
        message: 'Modo simulación local: escribe el código ' + code + '. Vence en 5 minutos. Configura APP_CONFIG.sms.provider para enviar SMS reales.'
      };
    }

    const message = otpMessage(code);
    try {
      if (provider === 'webhook') {
        const url = cfg.webhook && cfg.webhook.url;
        if (!url) throw new Error('Falta APP_CONFIG.sms.webhook.url');
        const res = await global.fetch(url, {
          method: 'POST',
          headers: (cfg.webhook && cfg.webhook.headers) || { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telefono: user.telefono, codigo: code, mensaje: message })
        });
        if (!res || res.ok === false) throw new Error('El webhook rechazó el envío.');
      } else if (provider === 'firebase') {
        const endpoint = cfg.firebase && cfg.firebase.endpoint;
        if (!endpoint) throw new Error('Falta APP_CONFIG.sms.firebase.endpoint');
        const res = await global.fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telefono: user.telefono, codigo: code, mensaje: message })
        });
        if (!res || res.ok === false) throw new Error('La función de Firebase rechazó el envío.');
      } else {
        throw new Error('Proveedor SMS desconocido: ' + provider);
      }
    } catch (e) {
      delete otpSessions[key];
      console.error('[Servicom] Error al enviar SMS:', e);
      return { ok: false, error: 'No se pudo enviar el SMS: ' + (e && e.message ? e.message : 'revisa la configuración.') };
    }

    return {
      ok: true,
      provider: provider,
      simulated: false,
      telefono: user.telefono,
      expires: otpSessions[key].expires
    };
  }

  function verifyOtp(usuario, code) {
    const key = otpKey(usuario);
    const rec = otpSessions[key];
    if (!rec) return { ok: false, error: 'Solicita primero un código SMS.' };
    if (Date.now() > rec.expires) {
      delete otpSessions[key];
      return { ok: false, error: 'El código venció. Solicita uno nuevo.' };
    }
    rec.attempts = (rec.attempts || 0) + 1;
    const max = Number(CFG.sms && CFG.sms.maxIntentos) || 5;
    if (rec.attempts > max) {
      delete otpSessions[key];
      return { ok: false, error: 'Demasiados intentos. Solicita un código nuevo.' };
    }
    const clean = String(code == null ? '' : code).replace(/\D/g, '');
    if (!clean || clean !== rec.code) {
      return { ok: false, error: 'Código SMS incorrecto. Revisa los 6 dígitos.' };
    }
    const token = randomSalt() + randomSalt();
    rec.token = token;
    rec.tokenUntil = Date.now() + (Number(CFG.sms && CFG.sms.ttlMs) || 300000);
    return { ok: true, token: token, telefono: rec.telefono };
  }

  function clearOtp(usuario) {
    if (usuario == null) {
      Object.keys(otpSessions).forEach(function (k) { delete otpSessions[k]; });
      return;
    }
    delete otpSessions[otpKey(usuario)];
  }

  function consumeOtp(usuario, token) {
    const key = otpKey(usuario);
    const rec = otpSessions[key];
    if (!rec || !token || rec.token !== token) return false;
    if (!rec.tokenUntil || Date.now() > rec.tokenUntil) {
      delete otpSessions[key];
      return false;
    }
    delete otpSessions[key];
    return true;
  }

  /* ---------------- sesión ---------------- */

  function readRaw() {
    /* En modo privado/restringido sessionStorage puede lanzar al leer o
       aceptar la escritura y devolver null. En ambos casos mandamos la
       memoria, de modo que la sesión sigue viva mientras la pestaña esté abierta. */
    let stored = null;
    try { stored = global.sessionStorage.getItem(KEY); }
    catch (e) { return memory.value; }
    return stored == null ? memory.value : stored;
  }

  function writeRaw(value) {
    memory.value = value;
    try { global.sessionStorage.setItem(KEY, value); } catch (e) { /* modo memoria */ }
  }

  function clearRaw() {
    memory.value = null;
    try { global.sessionStorage.removeItem(KEY); } catch (e) { /* noop */ }
  }

  /* ---------------- usuarios base + perfiles ---------------- */

  function norm(value) {
    let s = String(value == null ? '' : value).trim().toLowerCase();
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* sin normalización */ }
    return s;
  }

  function baseUsers() {
    return (CFG.usuarios || []).map(function (u) {
      return {
        usuario: String(u.usuario || '').trim(),
        nombre: u.nombre || u.usuario,
        rol: u.rol === 'Administrador' ? 'Administrador' : 'Operador',
        password: u.password,
        telefono: normalizePhone(u.telefono),
        base: true
      };
    }).filter(function (u) { return u.usuario; });
  }

  function allUsers() {
    const map = {};
    baseUsers().forEach(function (u) {
      map[norm(u.usuario)] = Object.assign({}, u);
    });

    (extraUsers || []).forEach(function (u) {
      if (!u || !u.usuario) return;
      const key = norm(u.usuario);
      const existing = map[key];
      if (existing) {
        if (u.nombre) existing.nombre = u.nombre;
        if (u.telefono) existing.telefono = normalizePhone(u.telefono);
        if (u.passwordHash && u.salt) {
          existing.passwordHash = u.passwordHash;
          existing.salt = u.salt;
          existing.password = null;
        }
        existing.rev = Number(u.rev) || existing.rev || 0;
        existing.creadoPor = u.creadoPor || existing.creadoPor;
        /* El rol de las cuentas base no se puede degradar desde el panel. */
      } else {
        map[key] = {
          usuario: String(u.usuario).trim(),
          nombre: u.nombre || u.usuario,
          rol: u.rol === 'Administrador' ? 'Administrador' : 'Operador',
          telefono: normalizePhone(u.telefono),
          passwordHash: u.passwordHash || '',
          salt: u.salt || '',
          rev: Number(u.rev) || 0,
          creadoPor: u.creadoPor || null,
          base: false
        };
      }
    });

    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function findUser(usuario) {
    const key = norm(usuario);
    if (!key) return null;
    const list = allUsers();
    for (let i = 0; i < list.length; i++) {
      if (norm(list[i].usuario) === key) return list[i];
    }
    return null;
  }

  /* Permite entrar con el usuario o con el nombre visible cuando es único.
     Las operaciones internas (editar, resetear) siguen usando el usuario exacto. */
  function findLoginUser(value) {
    const exact = findUser(value);
    if (exact) return exact;
    const key = norm(value);
    if (!key) return null;
    const matches = allUsers().filter(function (u) { return norm(u.nombre) === key; });
    return matches.length === 1 ? matches[0] : null;
  }

  function verifyPassword(user, password) {
    if (!user) return false;
    if (user.passwordHash && user.salt) {
      return hashPassword(password, user.salt) === user.passwordHash;
    }
    return String(password == null ? '' : password) === String(user.password == null ? '' : user.password);
  }

  function publicUser(user) {
    return {
      usuario: user.usuario,
      nombre: user.nombre,
      rol: user.rol || 'Operador',
      telefono: user.telefono || ''
    };
  }

  function setExtraUsers(list) {
    extraUsers = Array.isArray(list) ? list.slice() : [];
  }

  function list() {
    return allUsers().map(function (u) {
      return {
        usuario: u.usuario,
        nombre: u.nombre,
        rol: u.rol || 'Operador',
        telefono: u.telefono || '',
        base: !!u.base,
        creadoPor: u.creadoPor || null
      };
    }).sort(function (a, b) {
      if (a.base !== b.base) return a.base ? -1 : 1;
      return String(a.nombre).localeCompare(String(b.nombre));
    });
  }

  /* ---------------- acceso ---------------- */

  function login(usuario, password) {
    const user = findLoginUser(usuario);
    if (!user) return { ok: false, error: 'Usuario no encontrado. Escribe el usuario o un nombre visible único.' };
    if (!verifyPassword(user, password)) {
      return { ok: false, error: 'Contraseña incorrecta.' };
    }
    writeRaw(JSON.stringify({
      usuario: user.usuario,
      nombre: user.nombre,
      rol: user.rol || 'Operador',
      telefono: user.telefono || '',
      inicio: Date.now()
    }));
    return { ok: true, user: publicUser(user) };
  }

  function current() {
    let ses;
    try { ses = JSON.parse(readRaw() || 'null'); } catch (e) { ses = null; }
    if (!ses || !ses.usuario) return null;
    const user = findUser(ses.usuario);
    if (!user) { clearRaw(); return null; }
    return {
      usuario: user.usuario,
      nombre: user.nombre,
      rol: user.rol || 'Operador',
      telefono: user.telefono || '',
      inicio: ses.inicio || Date.now()
    };
  }

  function logout() { clearRaw(); clearOtp(); }

  /* ---------------- cambio / reseteo de contraseña ---------------- */

  function changePassword(usuario, currentPassword, newPassword, otpToken) {
    const user = findUser(usuario);
    if (!user) return { ok: false, error: 'Perfil no encontrado.' };
    if (!verifyPassword(user, currentPassword)) {
      return { ok: false, error: 'La contraseña actual no coincide.' };
    }
    if (String(currentPassword) === String(newPassword)) {
      return { ok: false, error: 'La contraseña nueva debe ser diferente a la actual.' };
    }
    const invalid = validatePassword(newPassword);
    if (invalid) return { ok: false, error: invalid };
    if (!consumeOtp(user.usuario, otpToken)) {
      return { ok: false, error: 'Debes verificar el código SMS del celular registrado antes de guardar.' };
    }
    const cred = makeCredential(newPassword);
    return {
      ok: true,
      patch: {
        usuario: user.usuario,
        nombre: user.nombre,
        rol: user.rol || 'Operador',
        telefono: user.telefono || '',
        passwordHash: cred.passwordHash,
        salt: cred.salt,
        rev: Date.now()
      }
    };
  }

  function resetPassword(usuario, newPassword, otpToken) {
    const user = findUser(usuario);
    if (!user) return { ok: false, error: 'Perfil no encontrado.' };
    const invalid = validatePassword(newPassword);
    if (invalid) return { ok: false, error: invalid };
    if (!consumeOtp(user.usuario, otpToken)) {
      return { ok: false, error: 'Debes verificar el código SMS del celular registrado antes de guardar.' };
    }
    const cred = makeCredential(newPassword);
    return {
      ok: true,
      patch: {
        usuario: user.usuario,
        nombre: user.nombre,
        rol: user.rol || 'Operador',
        telefono: user.telefono || '',
        passwordHash: cred.passwordHash,
        salt: cred.salt,
        rev: Date.now()
      }
    };
  }

  global.SCAuth = {
    login: login,
    current: current,
    logout: logout,
    usuarios: function () {
      return list().map(function (u) {
        return { usuario: u.usuario, nombre: u.nombre, rol: u.rol, telefono: u.telefono };
      });
    },
    setExtraUsers: setExtraUsers,
    list: list,
    find: findUser,
    findLogin: findLoginUser,
    validatePassword: validatePassword,
    makeCredential: makeCredential,
    changePassword: changePassword,
    resetPassword: resetPassword,
    normalizePhone: normalizePhone,
    validatePhone: validatePhone,
    formatPhone: formatPhone,
    maskPhone: maskPhone,
    sendOtp: sendOtp,
    verifyOtp: verifyOtp,
    clearOtp: clearOtp,
    hashHex: hashHex
  };
})(window);
