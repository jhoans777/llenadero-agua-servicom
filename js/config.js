/* ============================================================
   Servicom Industriales S.A.S. · Despacho de Agua
   Configuración central del proyecto (Fase 2)
   ============================================================ */
(function (global) {
  'use strict';

  global.APP_CONFIG = {
    app: {
      nombre: 'Despacho de Agua',
      empresa: 'Servicom Industriales S.A.S.',
      version: '2.7.0',
      moneda: 'COP'
    },

    /* Tarifas iniciales. El administrador puede cambiarlas desde ⚙ y quedan
       guardadas en el estado compartido (`state.tarifas`), sin editar este archivo. */
    tarifas: {
      umbralM3: 4,
      tarifaMenor: 10000,
      tarifaMayor: 8000
    },

    /* Preferencias iniciales del turno. Se guardan en el estado compartido. */
    preferencias: {
      defaultMedio: 'recordar',   // 'recordar' | 'Efectivo' | 'Transferencia'
      highContrast: false
    },

    /* Catálogo autorizado. Un turno nuevo NO crea despachos ni lecturas. */
    placasIniciales: [
      { placa: 'QBN-949', empresa: 'Lagos de Mozambique', color: 'Blanco', vol: 22, modo: 'credito', sugerido: null },
      { placa: 'QON-950', empresa: 'Lagos de Mozambique', color: 'Blanco', vol: 22, modo: 'credito', sugerido: null },
      { placa: 'KNY-946', empresa: 'Lagos de Mozambique', color: '', vol: 18, modo: 'credito', sugerido: null },
      { placa: 'TSP-991', empresa: 'Lagos de Mozambique', color: '', vol: 10, modo: 'credito', sugerido: null },
      { placa: 'TOD-417', empresa: 'Enrique', color: 'Negro', vol: 12, modo: 'credito', sugerido: 90000 },
      { placa: 'WZA-006', empresa: 'Enrique', color: 'Verde', vol: 12, modo: 'credito', sugerido: 90000 },
      { placa: 'UAC-687', empresa: 'Enrique', color: 'Azul', vol: 6, modo: 'credito', sugerido: 50000 }
    ],

    /* Cuenta administradora inicial. Desde su panel crea los perfiles de
       trabajo (operadores u otros administradores). Cambia esta contraseña
       ANTES de publicar. La sesión es por pestaña/dispositivo; los datos
       SIEMPRE son compartidos. */
    usuarios: [
      { usuario: 'admin', nombre: 'Administrador', password: 'adriana', rol: 'Administrador', telefono: '' }
    ],

    /* ------------------------------------------------------------
       ALMACENAMIENTO COMPARTIDO
       provider: 'local' | 'firebase' | 'supabase'
       - 'local'    -> solo este dispositivo + respaldo .json (por defecto)
       - 'firebase' -> Firestore (capa gratuita)
       - 'supabase' -> Postgres/PostgREST (capa gratuita)
       Deja el proveedor elegido y completa SOLO su bloque.
       ------------------------------------------------------------ */
    storage: {
      provider: 'supabase',
      key: 'servicom_agua_v2',

      firebase: {
        apiKey: '',
        authDomain: '',
        projectId: '',
        storageBucket: '',
        messagingSenderId: '',
        appId: '',
        collection: 'servicom',
        docId: 'agua_compartida',
        usarAuthAnonimo: true
      },

      supabase: {
        url: 'https://rzgrzjzkhzyhqsweiofa.supabase.co',
        anonKey: 'sb_publishable_U7m7PzyddaHfsOWK2pbeaQ_4n88-Qx5',
        table: 'agua_servicom',
        id: 'agua_compartida'
      }
    },

    sync: {
      timeoutMs: 9000,          // Promise.race de carga/escritura (8-10 s)
      retryBaseMs: 2500,        // primer reintento de red
      retryMaxMs: 30000,        // techo del backoff
      maxReintentos: 5,         // luego el operador puede reintentar manualmente
      pollMs: 15000,            // sondeo para Supabase
      retencionDias: 730,       // historial conservado antes de purga automática
      purgaTombstonesDias: 30   // marcas de eliminados
    },

    auth: {
      sessionKey: 'servicom_sesion_v2'
    },

    /* ------------------------------------------------------------
       VERIFICACIÓN SMS (OTP)
       provider:
         - 'local'    -> simulación: el código de 6 dígitos se muestra en
                         pantalla. Úsalo solo mientras configuras el SMS real.
         - 'webhook'  -> POST { telefono, codigo, mensaje } a `webhook.url`,
                         con las cabeceras de `webhook.headers`.
         - 'firebase' -> POST al endpoint HTTPS de una Cloud Function que
                         envíe el SMS con Firebase Phone Auth / Admin SDK.
       El código siempre vence a los 5 minutos y es obligatorio para
       cambiar o recuperar una contraseña.
       ------------------------------------------------------------ */
    sms: {
      provider: 'local',
      codeLength: 6,
      ttlMs: 300000,
      maxIntentos: 5,
      messageTemplate: 'Servicom Industriales: tu código de verificación es {codigo}. Vence en 5 minutos.',
      webhook: {
        url: '',
        headers: { 'Content-Type': 'application/json' }
      },
      firebase: {
        endpoint: ''
      }
    }
  };

  global.SC = global.SC || {};
})(window);

