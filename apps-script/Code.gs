// Configura ADMIN_PASSWORD en las propiedades del script. Como alternativa,
// introduce aquí una contraseña propia antes de desplegar. Vacía, impide el acceso.
const ADMIN_PASSWORD_FALLBACK = '';

const MODELOS_GEMINI = {
  1: 'gemini-4-hydrogen',
  2: 'gemini-3.8-flash',
  3: 'gemini-3.5-flash-lite',
  4: 'gemini-4-neon',
};

const CABECERAS = {
  Config: ['clave', 'valor'],
  Claves_API: ['id', 'etiqueta', 'proveedor', 'api_key', 'activa', 'creada_en'],
  Claves_Acceso: ['palabra', 'activa', 'nota', 'creada_en'],
  Registro_Uso: ['fecha_iso', 'evento', 'palabra', 'device_id', 'proveedor', 'modelo', 'detalle'],
};

// Ejecuta esta función una vez desde el editor vinculado a la hoja de cálculo.
// La aplicación web abre el archivo por ID porque se ejecuta fuera del editor.
function inicializar() {
  const libro = SpreadsheetApp.getActiveSpreadsheet();
  if (!libro) throw new Error('Abre Apps Script desde la hoja de cálculo.');
  conBloqueo_(() => {
    PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', libro.getId());
    prepararHojas_(libro);
  });
}

function doPost(e) {
  let datos;
  try {
    datos = JSON.parse(e.postData.contents);
  } catch {
    return json_(fallo_('invalid_request', 'La solicitud debe contener JSON válido.'));
  }
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) {
    return json_(fallo_('invalid_request', 'La solicitud debe contener un objeto JSON.'));
  }

  const propiedades = PropertiesService.getScriptProperties();
  const accionesAdmin = ['admin_status', 'admin_upsert_word', 'admin_upsert_key', 'admin_delete_key', 'admin_set_model'];
  if (accionesAdmin.includes(datos.action)) {
    const clave = propiedades.getProperty('ADMIN_PASSWORD') || ADMIN_PASSWORD_FALLBACK;
    if (!clave || datos.password !== clave) {
      return json_(fallo_('unauthorized', 'La contraseña maestra no es válida.'));
    }
  } else if (!['public_config', 'redeem', 'log'].includes(datos.action)) {
    return json_(fallo_('unknown_action', 'La acción solicitada no existe.'));
  }

  const id = propiedades.getProperty('SPREADSHEET_ID');
  if (!id) return json_(fallo_('not_configured', 'Ejecuta inicializar desde el editor de Apps Script.'));
  try {
    const resultado = conBloqueo_(() => {
      const hojas = prepararHojas_(SpreadsheetApp.openById(id));
      switch (datos.action) {
        case 'public_config': {
          const { modelOption, modelId } = leerConfig_(hojas.Config);
          return { ok: true, modelOption, modelId };
        }
        case 'redeem': return canjear_(hojas, datos);
        case 'log': return registrar_(hojas, datos);
        case 'admin_status': return estadoAdmin_(hojas);
        case 'admin_upsert_word': return guardarPalabra_(hojas.Claves_Acceso, datos);
        case 'admin_upsert_key': return guardarClave_(hojas.Claves_API, datos);
        case 'admin_delete_key': return eliminarClave_(hojas.Claves_API, datos.id);
        case 'admin_set_model': return guardarModelo_(hojas.Config, datos.option);
      }
    });
    return json_(resultado);
  } catch {
    return json_(fallo_('backend_error', 'No se pudo completar la operación en la hoja. Inténtalo de nuevo.'));
  }
}

function json_(resultado) {
  return ContentService.createTextOutput(JSON.stringify(resultado)).setMimeType(ContentService.MimeType.JSON);
}

function fallo_(code, error) {
  return { ok: false, code, error };
}

// Mantiene coherentes el canje, las escrituras y las lecturas del panel.
function conBloqueo_(operacion) {
  const bloqueo = LockService.getScriptLock();
  bloqueo.waitLock(10000);
  try {
    const resultado = operacion();
    SpreadsheetApp.flush();
    return resultado;
  } finally {
    bloqueo.releaseLock();
  }
}

function prepararHojas_(libro) {
  const hojas = {};
  Object.entries(CABECERAS).forEach(([nombre, cabeceras]) => {
    const hoja = libro.getSheetByName(nombre) || libro.insertSheet(nombre);
    if (hoja.getLastRow() === 0) {
      hoja.getRange(1, 1, 1, cabeceras.length).setValues([cabeceras]);
      hoja.setFrozenRows(1);
    }
    hojas[nombre] = hoja;
  });
  const config = filas_(hojas.Config);
  Object.entries({ modelo_opcion: 1, modelo_id: MODELOS_GEMINI[1], sheet_url: libro.getUrl() })
    .forEach(([clave, valor]) => {
      if (!config.some(([existente]) => existente === clave)) hojas.Config.appendRow([clave, valor]);
    });
  return hojas;
}

function filas_(hoja) {
  const ultima = hoja.getLastRow();
  return ultima > 1 ? hoja.getRange(2, 1, ultima - 1, CABECERAS[hoja.getName()].length).getValues() : [];
}

function leerConfig_(hoja) {
  const config = new Map(filas_(hoja));
  const opcion = config.get('modelo_opcion');
  const modelOption = Object.prototype.hasOwnProperty.call(MODELOS_GEMINI, opcion) ? Number(opcion) : 1;
  const id = texto_(config.get('modelo_id'), 100);
  const modelId = /^[a-z0-9][a-z0-9.-]*$/.test(id) ? id : MODELOS_GEMINI[modelOption];
  return { modelOption, modelId, sheetUrl: texto_(config.get('sheet_url'), 2048) };
}

function texto_(valor, maximo) {
  return typeof valor === 'string' ? valor.trim().slice(0, maximo) : '';
}

function normalizarPalabra_(valor) {
  return typeof valor === 'string' ? valor.trim().normalize('NFC').toLowerCase() : '';
}

function palabraValida_(palabra) {
  return /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(palabra);
}

// Guarda valores de usuario como texto incluso si empiezan con un signo de fórmula.
function literal_(valor) {
  return typeof valor === 'string' && valor ? "'" + valor : valor;
}

function indicador_(activa) {
  return activa ? 'SI' : 'NO';
}

function proveedor_(clave) {
  if (/^(AIza|AQ)/.test(clave)) return 'gemini';
  if (clave.startsWith('gsk_')) return 'groq';
  if (clave.startsWith('sk-or-v1-')) return 'openrouter';
  if (clave.startsWith('sk-')) return 'openai';
  return '';
}

function dispositivoValido_(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function canjear_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  if (!dispositivoValido_(datos.deviceId)) return fallo_('invalid_device', 'El identificador del dispositivo no es válido.');
  const invitacion = palabraValida_(word) && filas_(hojas.Claves_Acceso)
    .find(([palabra]) => normalizarPalabra_(palabra) === word);
  if (!invitacion || invitacion[1] !== 'SI') {
    return fallo_('inactive_invitation', 'Esta invitación está cancelada o no existe. Puedes usar tu propia clave API en Configuración.');
  }
  const activa = filas_(hojas.Claves_API).find((fila) => fila[4] === 'SI' && proveedor_(texto_(fila[3], 2048)));
  if (!activa) return fallo_('no_active_key', 'La invitación está activa, pero ahora mismo no hay una clave compartida disponible.');

  const apiKey = texto_(activa[3], 2048);
  const provider = proveedor_(apiKey);
  const { modelId } = leerConfig_(hojas.Config);
  anotar_(hojas.Registro_Uso, {
    event: 'instalacion', word, deviceId: datos.deviceId, provider, model: provider === 'gemini' ? modelId : '',
  });
  return { ok: true, apiKey, provider, modelId, word };
}

function registrar_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  if (!['instalacion', 'transcripcion', 'descarga'].includes(datos.event) ||
      !dispositivoValido_(datos.deviceId) || (word && !palabraValida_(word))) {
    return fallo_('invalid_event', 'El evento de uso no es válido.');
  }
  if (datos.event === 'instalacion' && !filas_(hojas.Claves_Acceso)
    .some(([palabra, activa]) => normalizarPalabra_(palabra) === word && activa === 'SI')) {
    return fallo_('inactive_invitation', 'La invitación no está activa.');
  }
  anotar_(hojas.Registro_Uso, { ...datos, word });
  return { ok: true };
}

function anotar_(hoja, datos) {
  const { event, word, deviceId } = datos;
  // El mismo navegador puede canjear varias palabras. Cada alta se cuenta una vez por palabra.
  if (event === 'instalacion' && filas_(hoja).some(([, tipo, palabra, id]) =>
    tipo === event && normalizarPalabra_(palabra) === word && String(id) === deviceId)) return;
  hoja.appendRow([
    literal_(new Date().toISOString()), event, literal_(word), literal_(deviceId),
    literal_(texto_(datos.provider, 30)), literal_(texto_(datos.model, 200)), literal_(texto_(datos.detail, 250)),
  ]);
}

function estadoAdmin_(hojas) {
  const words = filas_(hojas.Claves_Acceso).filter(([palabra]) => palabra)
    .map(([palabra, activa, nota, fecha]) => ({
      word: normalizarPalabra_(palabra), active: activa === 'SI', note: String(nota), createdAt: fecha,
    }));
  const apiKeys = filas_(hojas.Claves_API).filter(([id]) => id)
    .map(([id, etiqueta, proveedor, clave, activa, fecha]) => {
      const apiKey = String(clave);
      const maskedKey = apiKey.length > 10 ? apiKey.slice(0, 5) + '…' + apiKey.slice(-3) : '••••';
      return { id: String(id), label: String(etiqueta), provider: proveedor, maskedKey, active: activa === 'SI', createdAt: fecha };
    });
  const stats = estadisticas_(filas_(hojas.Registro_Uso), words);
  return { ok: true, ...leerConfig_(hojas.Config), words, apiKeys, stats };
}

function contador_() {
  return { usuarios: new Set(), transcriptions: 0, downloads: 0 };
}

function acumular_(contador, evento, id) {
  if (evento === 'instalacion' && id) contador.usuarios.add(String(id));
  if (evento === 'transcripcion') contador.transcriptions++;
  if (evento === 'descarga') contador.downloads++;
}

function resumen_(contador) {
  return { users: contador.usuarios.size, transcriptions: contador.transcriptions, downloads: contador.downloads };
}

function estadisticas_(registros, palabras) {
  const total = contador_();
  const recientes = contador_();
  const grupos = new Map(palabras.map(({ word }) => [word, { total: contador_(), recientes: contador_() }]));
  const ahora = Date.now();
  const desde = ahora - 7 * 24 * 60 * 60 * 1000;
  registros.forEach(([fecha, evento, palabra, id]) => {
    if (!['instalacion', 'transcripcion', 'descarga'].includes(evento)) return;
    const word = normalizarPalabra_(palabra);
    if (!grupos.has(word)) grupos.set(word, { total: contador_(), recientes: contador_() });
    const grupo = grupos.get(word);
    acumular_(total, evento, id);
    acumular_(grupo.total, evento, id);
    const instante = new Date(fecha).getTime();
    if (instante >= desde && instante <= ahora) {
      acumular_(recientes, evento, id);
      acumular_(grupo.recientes, evento, id);
    }
  });
  return {
    totalUsers: total.usuarios.size,
    totalTranscriptions: total.transcriptions,
    totalDownloads: total.downloads,
    last7Days: resumen_(recientes),
    byWord: Array.from(grupos, ([word, grupo]) => ({
      word, ...resumen_(grupo.total), last7Days: resumen_(grupo.recientes),
    })),
  };
}

function guardarPalabra_(hoja, datos) {
  const palabra = normalizarPalabra_(datos.word);
  if (!palabraValida_(palabra) || typeof datos.active !== 'boolean') {
    return fallo_('invalid_word', 'Usa hasta 64 letras, números, guiones o guiones bajos y empieza con una letra o un número.');
  }
  const filas = filas_(hoja);
  const indice = filas.findIndex(([valor]) => normalizarPalabra_(valor) === palabra);
  const anterior = filas[indice];
  const nota = datos.note === undefined ? String(anterior?.[2] ?? '') : texto_(datos.note, 500);
  const fila = [literal_(palabra), indicador_(datos.active), literal_(nota), anterior?.[3] || literal_(new Date().toISOString())];
  if (indice === -1) hoja.appendRow(fila);
  else hoja.getRange(indice + 2, 1, 1, fila.length).setValues([fila]);
  return { ok: true };
}

function guardarClave_(hoja, datos) {
  const filas = filas_(hoja);
  const indice = datos.id ? filas.findIndex(([id]) => String(id) === datos.id) : -1;
  if (datos.id && indice === -1) return fallo_('key_not_found', 'La clave ya no existe.');
  const anterior = filas[indice];
  const etiqueta = datos.label === undefined ? String(anterior?.[1] ?? '') : texto_(datos.label, 120);
  const clave = texto_(datos.apiKey === undefined ? anterior?.[3] : datos.apiKey, 2048);
  const proveedor = proveedor_(clave);
  if (!etiqueta || !proveedor || typeof datos.active !== 'boolean') {
    return fallo_('invalid_key', 'Indica una etiqueta, un estado y una clave de un proveedor compatible.');
  }
  if (anterior && datos.apiKey === undefined && etiqueta === anterior[1]) {
    if (!datos.active) hoja.getRange(indice + 2, 5).setValue('NO');
  } else {
    const fila = [
      anterior?.[0] || Utilities.getUuid(), literal_(etiqueta), proveedor, literal_(clave),
      indicador_(datos.active && anterior?.[4] === 'SI'), anterior?.[5] || literal_(new Date().toISOString()),
    ];
    if (indice === -1) hoja.appendRow(fila);
    else hoja.getRange(indice + 2, 1, 1, fila.length).setValues([fila]);
  }
  // Cambia toda la columna en una sola escritura al activar una clave.
  if (datos.active) {
    const activa = indice === -1 ? filas.length : indice;
    const estados = Array.from({ length: hoja.getLastRow() - 1 }, (_, i) => [indicador_(i === activa)]);
    hoja.getRange(2, 5, estados.length, 1).setValues(estados);
  }
  return { ok: true };
}

function eliminarClave_(hoja, id) {
  const indice = filas_(hoja).findIndex(([valor]) => valor && String(valor) === id);
  if (indice === -1) return fallo_('key_not_found', 'La clave ya no existe.');
  hoja.deleteRow(indice + 2);
  return { ok: true };
}

function guardarModelo_(hoja, option) {
  if (![1, 2, 3, 4].includes(option)) return fallo_('invalid_model', 'Elige una opción de modelo entre 1 y 4.');
  const config = filas_(hoja);
  const valores = config.map(([clave, valor]) =>
    [clave === 'modelo_opcion' ? option : clave === 'modelo_id' ? MODELOS_GEMINI[option] : valor]);
  hoja.getRange(2, 2, valores.length, 1).setValues(valores);
  return { ok: true };
}
