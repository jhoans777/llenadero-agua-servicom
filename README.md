# Despacho de Agua · Servicom Industriales S.A.S.

Aplicación estática (HTML + CSS + JavaScript, sin backend propio) para registrar despachos de agua y compartir **el mismo proyecto, las mismas placas y el mismo historial** entre 2 o 3 operadores. Funciona en local, GitHub Pages o Vercel.

---

## 1. Estructura del proyecto

```text
index.html              Estructura: login + configuración ⚙ + aplicación por pestañas
css/styles.css          Tema oscuro corporativo, mobile-first y modo alto contraste
js/config.js            Tarifas iniciales, preferencias, SMS/OTP, cuenta base y conexión compartida
js/auth.js              Sesión, perfiles, contraseñas SHA-256 + salt y verificación SMS (OTP)
js/meter.js             Medidor, m³, tarifas dinámicas, continuidad y explicación del descuadre
js/storage.js           Nube + localStorage, fusión por `upd`, timeout, reintentos y respaldos
js/reports.js           Excel diario/mensual/rango (.xlsx), CSV de respaldo y WhatsApp
js/app.js               Controlador de interfaz, ajustes ⚙, perfiles y flujo de despacho
```

La app usa `script` clásicos (no módulos ES) para que **`index.html` se pueda abrir directamente con doble clic** y también publicarse en GitHub Pages / Vercel sin compilación.

---

## 2. Acceso y perfiles de trabajo

La cuenta base está en `js/config.js` → `usuarios`:

| Usuario | Contraseña | Nombre | Rol | Celular |
|---|---|---|---|---|
| `admin` | `adriana` | Administrador | Administrador | configurable en `APP_CONFIG.usuarios` |

> **Cambia la contraseña del administrador antes de publicar.** La autenticación es un control de acceso de interfaz; no cifra los datos. La seguridad real de la nube se configura con reglas de Firestore o RLS de Supabase.

### 2.1 Perfiles (solo administrador)

Al entrar con `admin`, la pestaña **Perfiles** permite crear, editar y eliminar cuentas de trabajo:

- Usuario (3 a 24 caracteres: letras, números, punto, guion o guion bajo), nombre visible, **número de celular obligatorio**, contraseña y rol.
- El celular acepta `3001234567` o `+573001234567`; se guarda normalizado a 10 dígitos en `state.usuarios[].telefono` y se muestra como `+57 300 123 4567`. Es obligatorio para recibir el código SMS de cambio/recuperación de contraseña.
- Se pueden crear **operadores** y **administradores adicionales**.
- Las contraseñas se guardan como **SHA-256 + salt** en el estado compartido; nunca en texto plano ni visibles desde la pantalla.
- La cuenta base `admin` no se puede eliminar ni degradar desde el panel.
- Al guardar, la app confirma el **usuario exacto** con el que se debe iniciar sesión.
- Para entrar se puede usar el **usuario** (por ejemplo `operador1`) o el **nombre visible** cuando sea único. Si dos perfiles comparten el mismo nombre visible, usa el usuario.
- Los perfiles viajan en el mismo estado compartido (`usuarios`), así que se sincronizan entre los 3 operadores cuando se configura Firebase/Supabase.
- Los archivos JS/CSS se cargan con versión (`?v=2.7.0`) para evitar que el navegador ejecute una versión antigua en caché. Tras desplegar, usa `Ctrl+Shift+R` una vez.

### 2.2 Cambio y recuperación de contraseña con OTP SMS

- El botón **⚙ Configuración** de la barra superior abre el cambio de contraseña. También existe **¿Olvidaste tu contraseña?** en la pantalla de login.
- Ambos flujos exigen verificar un **código OTP de 6 dígitos** enviado al celular registrado del perfil:
  1. Se muestra el celular (completo en el cambio de sesión y **enmascarado** `*** *** 4567` en recuperación).
  2. **Enviar código SMS** genera un código temporal con vencimiento de **5 minutos** y máximo de intentos configurable.
  3. **Verificar código** habilita el guardado. Sin OTP válido, `#pmSave` / `#rcSave` permanecen deshabilitados y el backend local de autenticación rechaza el cambio.
- El token OTP se guarda **solo en memoria de la pestaña**, se consume una sola vez y se borra al cerrar sesión o el modal.
- El administrador puede resetear la contraseña de otro perfil, pero también debe completar el OTP del celular de ese perfil.
- El cambio de la cuenta base se guarda como hash en el estado compartido y reemplaza a la contraseña semilla de `js/config.js`. Si se borra el estado compartido, la cuenta base vuelve a `adriana`.

### 2.3 Configuración ⚙

El modal `#settingsModal` concentra los ajustes sin recargar la app:

1. **Cuenta y seguridad:** cambiar mi contraseña con OTP y, para administradores, acceso a **Gestionar perfiles de trabajo**.
2. **Tarifas vigentes (COP/m³):** umbral en m³, tarifa bajo el umbral y tarifa desde el umbral. Solo el administrador puede editarlas; el operador las ve en modo lectura. Se guardan en `state.tarifas` con su propio `upd` y `SCMeter.tarifa(m3)` las aplica de inmediato, sin tocar `js/config.js`.
3. **Preferencias del turno:** medio de pago predeterminado en contado (`Recordar último usado`, `Efectivo` o `Transferencia`) y **modo alto contraste** para exteriores. El alto contraste activa `body.high-contrast` y refuerza textos secundarios, bordes y campos.
4. **Estado de nube y respaldo:** proveedor activo (`Local`, `Firebase` o `Supabase`), estado/última sincronización, **Sincronizar ahora** y descarga directa del respaldo `.json`.

Las tarifas y preferencias viven en el estado compartido (`tarifas` y `prefs`). La fusión usa un `upd` independiente para que una edición de despachos no pise un cambio de tarifas o preferencias hecho por el administrador.

### 2.4 Configurar el envío real de SMS

En `js/config.js` → `sms`:

```js
sms: {
  provider: 'local',          // 'local' | 'webhook' | 'firebase'
  codeLength: 6,
  ttlMs: 300000,              // 5 minutos
  maxIntentos: 5,
  messageTemplate: 'Servicom Industriales: tu código de verificación es {codigo}. Vence en 5 minutos.',
  webhook: {
    url: '',                  // POST { telefono, codigo, mensaje }
    headers: { 'Content-Type': 'application/json' }
  },
  firebase: {
    endpoint: ''              // Cloud Function / endpoint HTTPS de Firebase Phone Auth
  }
}
```

- `local` (**por defecto**): modo simulación. El código se muestra en el aviso del modal y **también se exige escribirlo**. Úsalo solo mientras configuras el proveedor real.
- `webhook`: hace `POST` a `webhook.url` con `{ telefono, codigo, mensaje }`. Sirve para Twilio, SMS masivo o un backend propio.
- `firebase`: hace `POST` al endpoint HTTPS configurado para que una Cloud Function envíe el SMS con Firebase Phone Auth / Admin SDK.
- El código y el token OTP nunca se guardan en `localStorage` ni en la nube.

Todos los usuarios comparten el mismo estado (`servicom_agua_v2` / documento compartido). No hay cuentas con datos aislados. Cada despacho, gasto y cierre guarda el campo `operador`. La sesión vive en `sessionStorage` y, si este está bloqueado, se conserva en memoria mientras la pestaña siga abierta.

---

## 3. Conexión compartida

En `js/config.js` → `storage.provider`:

- `'local'` (**valor actual por defecto**): solo este dispositivo, con respaldo en `localStorage` y exportación/importación `.json`.
- `'firebase'`: Firestore en capa gratuita, sincronización en tiempo real.
- `'supabase'`: Postgres/PostgREST en capa gratuita, con sondeo cada 15 s.

> **Para compartir entre 3 operadores** cambia `provider` a `'firebase'` o `'supabase'`, completa el bloque del proveedor elegido y publica la app. Los 3 operadores deben abrir **la misma URL publicada**; si cada uno abre el archivo desde su propio PC, no comparten datos.

### 3.1 Firebase Firestore

1. Crea un proyecto en <https://console.firebase.google.com> y una base **Firestore**.
2. Agrega una app web y copia su configuración.
3. Completa en `js/config.js`:

```js
storage: {
  provider: 'firebase',
  key: 'servicom_agua_v2',
  firebase: {
    apiKey: '...',
    authDomain: '...',
    projectId: '...',
    storageBucket: '...',
    messagingSenderId: '...',
    appId: '...',
    collection: 'servicom',
    docId: 'agua_compartida',
    usarAuthAnonimo: true
  },
  // ...
}
```

4. Activa **Authentication → Sign-in method → Anonymous** si dejas `usarAuthAnonimo: true`.
5. Reglas recomendadas (solo usuarios autenticados anónimos):

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /servicom/{docId} {
      allow read, write: if request.auth != null;
    }
  }
}
```

Sin autenticación anónima puedes usar `allow read, write: if true;`, pero entonces cualquier persona con la configuración podría leer/escribir. No se recomienda para producción.

La sincronización usa un documento único (`servicom/agua_compartida`) con el estado completo en JSON. Firestore entrega cambios en tiempo real con `onSnapshot`.

### 3.2 Supabase

1. Crea un proyecto en <https://supabase.com>.
2. Ejecuta en el SQL Editor:

```sql
create table if not exists public.agua_servicom (
  id text primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_ms bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.agua_servicom enable row level security;

create policy "agua_select" on public.agua_servicom
  for select using (true);
create policy "agua_insert" on public.agua_servicom
  for insert with check (true);
create policy "agua_update" on public.agua_servicom
  for update using (true) with check (true);
```

3. Completa en `js/config.js`:

```js
storage: {
  provider: 'supabase',
  key: 'servicom_agua_v2',
  supabase: {
    url: 'https://TU-PROYECTO.supabase.co',
    anonKey: 'TU_ANON_KEY',
    table: 'agua_servicom',
    id: 'agua_compartida'
  }
}
```

La app usa la API REST de Supabase (`/rest/v1/...`) con `fetch`, sin SDK adicional. Sondea cada `sync.pollMs` (15 s por defecto) y también sincroniza al recuperar el foco.

> Las políticas anteriores permiten lectura/escritura a cualquiera que tenga la `anonKey`, que es pública en el navegador. Para un entorno real, restringe el acceso con Supabase Auth o reglas personalizadas. Esta fase prioriza facilidad de configuración y operación sin backend.

### 3.3 Comportamiento ante fallos

- Carga inicial y escrituras con `Promise.race` y timeout de **9 s** (`sync.timeoutMs`).
- Si no hay red, la app sigue funcionando con `localStorage` y reintenta con backoff exponencial (máx. 5 intentos).
- Errores de permisos/configuración **no** entran en bucle: se muestra un aviso claro y el botón del estado de sincronización permite reintentar.
- El indicador de la cabecera muestra: `Solo este dispositivo`, `Conectando…`, `Guardando…`, `Nube al día`, `Sin conexión` o `Revisar config.`. El modal ⚙ muestra el mismo estado con el proveedor activo y el botón **Sincronizar ahora**.

---

## 4. Datos, turnos e historial

- Cada despacho guarda `fecha: "YYYY-MM-DD"`, `turnoId`, lecturas, m³, modalidad, `valor`, `operador` y `vale` (vale/observación opcional, separado del nombre del conductor/empresa).
- `nombres[placa]` guarda **solo** el nombre del conductor o empresa. El vale ya no se mezcla con ese campo.
- Las lecturas no tienen longitud fija: `9995 → 10005` es válido (10 m³). Solo se exige que la lectura final sea **mayor** que la inicial, porque el medidor siempre sube al despachar. La lectura final se puede editar libremente (centenas y millares) sin que la ayuda de los últimos 2 dígitos la recorte.
- El paso 2 se habilita cuando la placa está en el catálogo **o** tiene al menos **5 caracteres alfanuméricos**; al completar 6 se conserva el formato estándar `ABC-123`. Una placa de solo contado fija la modalidad en **Contado**.
- Crédito abierto y contado son distintos: **Contado** es dinero pagado ahora (Efectivo o Transferencia) y entra al recaudo del turno; **Crédito abierto** es deuda pendiente (cuenta corriente) que se acumula en la **cartera** por empresa/placa.
- El medio del contado (**Efectivo** o **Transferencia**) se aplica según ⚙: con **Recordar último usado** se conserva el anterior; con **Efectivo** o **Transferencia** se fija ese medio en cada formulario nuevo. El campo **vale** siempre se limpia tras guardar para que no se arrastre uno viejo.
- El **modo alto contraste** de ⚙ se guarda en `state.prefs` y se aplica al `body` al iniciar y al recibir cambios.
- Borrar el campo **Poner m³ directo** solo revierte la lectura final cuando esa lectura era el cálculo automático; una lectura final escrita a mano se respeta.
- Cada gasto guarda fecha, turno, valor y operador.
- Al cerrar un turno se archiva un objeto en `cierres` con el resumen completo, la lectura real y el operador que cerró.
- **El historial no se borra**: los despachos de días anteriores se conservan para reportes diarios, mensuales y por rango.
- El nuevo turno reinicia las lecturas del turno actual y continúa desde la última lectura física del medidor, para no perder la continuidad entre carros/días.
- Purga automática: registros con más de `sync.retencionDias` (730 días) y marcas de eliminados con más de `sync.purgaTombstonesDias` (30 días). Configurable en `js/config.js`.
- Al fusionar estados de varios operadores se conserva lo más reciente por ID (`rev`), se aplican marcas de eliminación (`tombstones`) y se elige el turno activo con `upd` más reciente. Si los dos estados son del **mismo turno**, la fusión conserva la lectura inicial y la lectura final no nulas de cualquiera de los dos, de modo que un cambio parcial no borra un dato válido ya registrado por el otro operador.
- Una edición o eliminación remota **no sobrescribe un formulario en curso**: se conservan placa, lecturas (inicial/final/m³ directo), valor, empresa, vale, gastos y lecturas de cierre mientras tengan foco o cambios sin guardar. La cabecera, el historial, los cierres y los perfiles sí se actualizan.
- La sesión funciona también en modo privado o con `sessionStorage` bloqueado: se mantiene en memoria mientras la pestaña esté abierta, sin excepciones no controladas.

### Descuadre

La pestaña **Historial / Cierre** explica el descuadre con el texto exacto:

```text
consumo del medidor − m³ registrados en despachos = descuadre
```

- **Sin lectura final real**: indicador **ámbar** `#92400E`. El aviso `⚠ Falta escribir la lectura REAL del medidor al cierre` ya no se muestra de forma permanente: aparece solo al intentar cerrar el turno, que queda bloqueado hasta escribir la lectura final REAL. Tanto la explicación en pantalla como el `Resumen_Cierre` aclaran que el consumo mostrado es **ESTIMADO según el último despacho** y falta confirmarlo con la lectura final REAL. Los reportes de Excel y WhatsApp sí conservan el aviso.
- **Descuadre = 0** con lectura real: indicador **verde** `#059669`. *Cuadre exacto (0 m³): el consumo del medidor coincide exactamente con los m³ registrados en los despachos.*
- **Descuadre < 0**: indicador **rojo** `#DC2626`. Se registraron más m³ en despachos de los que marcó el medidor (revisar agua anotada de más, error de lectura o reloj que no marcó ese volumen).
- **Descuadre > 0**: indicador **rojo** `#DC2626`. El medidor registró consumo que no quedó anotado en despachos (faltó registrar agua despachada o hubo fuga/purga sin anotar).

Los saltos entre carros (lectura inicial mayor que la final del carro anterior) se reportan como m³ no asignados a un despacho.

---

## 5. Reportes y respaldos

Todos los reportes se generan con `xlsx-js-style` (formato `.xlsx` real, con colores y formatos numéricos). Si el CDN no está disponible, la descarga cae automáticamente a **CSV** para no bloquear el cierre.

La tarjeta **REPORTES EN EXCEL** usa un selector segmentado **Diario / Mensual / Por rango** y muestra solo los controles del modo activo, con distribución compacta en celular:

- **Diario:** fecha `#repDay` y botón `#repDayXlsx` en una misma fila.
- **Mensual:** mes `#repMonth` y botón rápido **Este mes** (`#repMonthNow`) en fila; la descarga `#repMonthXlsx` queda debajo.
- **Por rango:** `#repDesde` y `#repHasta` en dos columnas, empresa opcional `#repEmpresa` y botón `#repRangeXlsx`.

Debajo, `#repPreview` resume siempre en una línea compacta la cantidad de despachos, total de m³, total recaudado ($) y cartera a crédito ($) del filtro activo; si **Desde > Hasta** avisa que las fechas se ordenarán automáticamente al exportar. El botón de WhatsApp (`#repWa`) queda debajo con espaciado compacto (`mt8`).

En **Historial / Cierre**:
- La búsqueda (`#histSearch`) filtra por **placa, empresa/conductor o vale**.
- **CIERRES ARCHIVADOS** muestra por defecto los últimos **5** cierres y un botón **Ver todos** cuando hay más.

### 5.1 Reporte diario

- Archivo: `Reporte_Agua_Diario_YYYY-MM-DD.xlsx`
- Hojas: `Despachos_Dia` y `Resumen_Cierre`
- `Despachos_Dia` separa **Contado** (Efectivo/Transferencia) y **Crédito abierto**, con columnas `Fecha`, `Hora`, `Placa`, `Empresa / Conductor / Vale`, `Cantidad (m³)`, `Modalidad`, `Medio de Pago`, `Valor Cobrado ($ COP)`, `Valor Cartera ($ COP)`, `Lectura Inicial`, `Lectura Final`, `Operador`.
- `Resumen_Cierre` incluye consumo del medidor, lectura final real (o aviso ámbar si falta), descuadre con explicación, m³ crédito/contado, efectivo, transferencias, gastos ($), total recaudado, cartera por empresa/placa, m³ por empresa y despachos por operador.

### 5.2 Reporte mensual

- Archivo: `Reporte_Mensual_Agua_YYYY-MM.xlsx`
- Hojas: `Detalle_Mensual`, `Resumen_Por_Dia` y `Consolidado_Empresas`
- `Resumen_Por_Dia` incluye **todos los días del mes**, también los de cero actividad.
- `Consolidado_Empresas` agrupa por empresa y desglosa por placa.

### 5.3 Reporte por rango de fechas

- Archivo: `Reporte_Agua_YYYY-MM-DD_a_YYYY-MM-DD.xlsx`
- Hojas: `Detalle_Rango`, `Resumen_Por_Dia` y `Consolidado_Empresas`
- Filtro opcional por empresa/cliente. Al filtrar, los gastos se excluyen para no restar dinero de otras empresas del consolidado.

### 5.4 Colores y formatos

- Efectivo: fondo `#DCFCE7`, texto `#14532D`.
- Transferencia: fondo `#CCFBF1`, texto `#134E4A`.
- Crédito abierto: fondo `#DBEAFE`, texto `#1E3A8A`.
- Dinero con formato `"$"#,##0`; volumen con `0 "m³"`.
- Anchos de columna amplios y alturas de fila generosas para lectura e impresión.

> Se usa “**Consumo del medidor (m³)**” para volumen y “**Gastos ($)**” para dinero. “Cantidad (m³)” se usa en el detalle de despachos.

### 5.5 WhatsApp y respaldo

- **WhatsApp**: copia el resumen del turno con consumo del medidor, descuadre, explicación exacta, recaudo y cartera.
- **Respaldo `.json`**: descarga con metadatos (empresa, fecha, operador) desde Configuración ⚙ o desde la pestaña de respaldos.
- **Restauración**: `<input type="file" accept=".json">` con dos modos:
  - **Fusionar** (recomendado): combina sin perder lo actual.
  - **Reemplazar**: restaura exactamente el respaldo.

---

## 6. Publicación

### GitHub Pages

1. Sube el proyecto a un repositorio.
2. **Settings → Pages → Deploy from a branch → `main` / root**.
3. Abre la URL publicada. No requiere build.

### Vercel

1. Importa el repositorio.
2. Framework preset: **Other**.
3. Build command: vacío. Output directory: `.` (raíz).

### Uso local

Abre `index.html` con doble clic o sirve la carpeta:

```bash
npx serve .
```

Abrir con doble clic funciona porque los scripts son clásicos; el CDN de Excel y la nube requieren internet.

---

## 7. Limpieza de datos de prueba

Se eliminaron por completo `seedV`, `seedT`, `seedR`, `seedR2`, lecturas forzadas como `turnIni = 25211` y despachos ficticios. También se retiró la placa/etiqueta “Carro Vino Tinto”. Una instalación limpia crea:

- catálogo de 7 placas autorizadas;
- cero despachos, cero gastos y cero cierres;
- turno activo con lecturas inicial/final en `null`.

El archivo HTML monolítico anterior fue reemplazado por esta estructura modular; ya no queda código de siembra ni datos ficticios en el proyecto. La clave antigua `agua_v1` **no se importa automáticamente** para no arrastrar los datos de prueba; si necesitas recuperar datos reales antiguos, expórtalos/transfórmalos manualmente a un JSON compatible y usa **Restaurar respaldo**.

---

## 8. Verificación realizada

- Sintaxis validada con `node --check` en todos los archivos JS.
- Pruebas de lógica en Node (82/82): lecturas sin longitud fija (`9995 → 10005`), descuadre 0/negativo/positivo con textos exactos, estadísticas con y sin lectura final real, cartera de crédito, `vale` separado, normalización, resolución de turno/día/mes/rango, filtro por empresa, hojas y columnas exactas de Excel, WhatsApp y CSV. Incluye celular (`+57` → 10 dígitos, formato, máscara), OTP local de 6 dígitos, rechazo de OTP incorrecto, cambio/recuperación sin token, consumo único del token, tarifas/preferencias desde `state`, timeout de 8–10 s, reintentos limitados, respaldo JSON y purga por retención.
- Fusión segura del turno (5/5): conserva `ini`/`end` cuando el otro operador llega con `null`, adopta lecturas nuevas si el local estaba en `null`, resuelve conflictos por `upd` y no hereda lecturas de un turno distinto.
- Prueba de flujo en Chrome headless (118/118, sin errores de consola): login, sincronización de lectura inicial, despacho contado y crédito, vale separado, limpieza del vale, scroll al guardar, placas de 5 caracteres, modalidad forzada de solo contado, lectura final manual, medio de pago conservado, estados ámbar/verde/rojo del descuadre, bloqueo del cierre sin lectura final, botón de volumen habitual, edición remota que no pisa el formulario, búsqueda por vale/conductor, distribución compacta de los 3 modos de reporte, vista previa en una línea con recaudado/cartera y aviso de fechas invertidas, celular obligatorio en perfiles, modal ⚙ (tarifas en tiempo real, preferencias, alto contraste, solo lectura para operador), cambio de clave con OTP y recuperación con celular enmascarado.
- Prueba con la librería real `xlsx-js-style` (23/23): nombres de archivo, nombres de hojas, columnas requeridas, formatos `"$"#,##0` y `0 "m³"`, colores ARGB de la paleta, anchos y alturas.
- Verificación estática: IDs de HTML sin duplicados y 0 referencias JS faltantes.
- Limpieza del módulo de Empleados (Node): un respaldo o `localStorage` antiguo que todavía traiga `empleados`, `empleadoPlantilla` o `tombstones.empleados` se abre sin errores y esas propiedades se ignoran al normalizar.
