const MODELOS_GEMINI = {
  1: 'gemini-4-hydrogen',
  2: 'gemini-3.8-flash',
  3: 'gemini-3.5-flash-lite',
  4: 'gemini-4-neon',
};

const CABECERAS = {
  Config: ['clave', 'valor'],
  Claves_API: ['id', 'etiqueta', 'proveedor', 'api_key', 'activa', 'creada_en'],
  Claves_Acceso: ['palabra', 'activa', 'nota', 'creada_en', 'codigo'],
  Accesos_Invitados: ['id', 'palabra', 'token_hash', 'nombre', 'device_id', 'fecha_iso', 'revocado'],
  Registro_Uso: ['fecha_iso', 'evento', 'palabra', 'device_id', 'proveedor', 'modelo', 'detalle', 'job_id'],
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
  const accionesAdmin = ['admin_status', 'admin_upsert_word', 'admin_delete_key', 'admin_set_model', 'admin_set_member'];
  if (accionesAdmin.includes(datos.action)) {
    const clave = propiedades.getProperty('ADMIN_PASSWORD');
    if (!clave || datos.password !== clave) {
      return json_(fallo_('unauthorized', 'La contraseña maestra no es válida.'));
    }
  } else if (['render_authorize', 'render_log'].includes(datos.action)) {
    const esperado = propiedades.getProperty('RENDER_BRIDGE_TOKEN');
    if (!esToken43_(datos.bridgeToken) || !esToken43_(esperado) || !comparacionConstante_(datos.bridgeToken, esperado)) {
      return json_(fallo_('invalid_bridge_token', 'El servidor no pudo autorizar la conexión.'));
    }
  } else if (!['public_config', 'redeem_secure', 'log'].includes(datos.action)) {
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
        case 'redeem_secure': return canjear_(hojas, datos);
        case 'log': return registrar_(hojas, datos);
        case 'render_authorize': return autorizarRender_(hojas, datos);
        case 'render_log': return registrarRender_(hojas, datos);
        case 'admin_status': return estadoAdmin_(hojas);
        case 'admin_upsert_word': return guardarPalabra_(hojas.Claves_Acceso, datos);
        case 'admin_delete_key': return eliminarClave_(hojas.Claves_API, datos.id);
        case 'admin_set_model': return guardarModelo_(hojas.Config, datos.option);
        case 'admin_set_member': return guardarMiembro_(hojas.Accesos_Invitados, datos);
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
  asegurarEncabezado_(hojas.Claves_Acceso, 5, 'codigo');
  asegurarEncabezado_(hojas.Registro_Uso, 8, 'job_id');
  const config = filas_(hojas.Config);
  Object.entries({ modelo_opcion: 1, modelo_id: MODELOS_GEMINI[1], sheet_url: libro.getUrl() })
    .forEach(([clave, valor]) => {
      if (!config.some(([existente]) => existente === clave)) hojas.Config.appendRow([clave, valor]);
    });
  return hojas;
}
// Añade el encabezado de una columna nueva a una hoja existente solo si la
// celda está vacía; si está ocupada con otro encabezado, falla explícitamente.
function asegurarEncabezado_(hoja, columna, esperado) {
  const celda = hoja.getRange(1, columna);
  const actual = celda.getValue();
  const texto = actual === null || actual === undefined ? '' : String(actual).trim();
  if (!texto) {
    celda.setValue(esperado);
  } else if (texto !== esperado) {
    throw new Error('Encabezado inesperado en ' + hoja.getName() + ', columna ' + columna + ': ' + texto);
  }
}

function textoCelda_(valor) {
  return String(valor ?? '');
}

function esToken43_(valor) {
  return typeof valor === 'string' && /^[A-Za-z0-9_-]{43}$/.test(valor);
}

function comparacionConstante_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diferencia = a.length ^ b.length;
  const longitud = Math.max(a.length, b.length);
  for (let i = 0; i < longitud; i++) {
    diferencia |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diferencia === 0;
}

function bytesSha256_(texto) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8);
}

function hashSha256Hex_(texto) {
  return bytesSha256_(texto).map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join('');
}

// Código compartible de 43 caracteres base64url (32 bytes) derivado de dos UUID.
function generarCodigoAcceso_() {
  return Utilities.base64EncodeWebSafe(bytesSha256_(Utilities.getUuid() + Utilities.getUuid())).replace(/=+$/, '');
}

function nombreValido_(valor) {
  if (typeof valor !== 'string') return null;
  const nombre = valor.trim();
  if (!nombre || nombre.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(nombre)) return null;
  return nombre;
}

function esRevocado_(valor) {
  return valor !== false;
}

function buscarMiembroPorHash_(hojas, word, hashHex) {
  const filas = filas_(hojas.Accesos_Invitados);
  const indice = filas.findIndex(([id, palabra, tokenHash]) =>
    id && normalizarPalabra_(palabra) === word && textoCelda_(tokenHash).trim().toLowerCase() === hashHex);
  return indice === -1 ? null : { fila: filas[indice], indice };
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

function dispositivoValido_(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function canjear_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  if (!dispositivoValido_(datos.deviceId)) return fallo_('invalid_device', 'El identificador del dispositivo no es válido.');
  if (!esToken43_(datos.accessToken)) return fallo_('invalid_token', 'El token de acceso no es válido.');
  if (!esToken43_(datos.inviteCode)) return fallo_('invalid_invitation', 'El código de invitación no es válido.');
  const name = nombreValido_(datos.name);
  if (!name) return fallo_('invalid_name', 'El nombre no es válido.');
  const invitacion = palabraValida_(word) && filas_(hojas.Claves_Acceso)
    .find(([palabra]) => normalizarPalabra_(palabra) === word);
  if (!invitacion) {
    return fallo_('inactive_invitation', 'Esta invitación está cerrada o no existe.');
  }
  const codigoGuardado = textoCelda_(invitacion[4]).trim();
  if (!esToken43_(codigoGuardado) || !comparacionConstante_(codigoGuardado, datos.inviteCode)) {
    return fallo_('invalid_invitation', 'El código de invitación no es válido.');
  }
  const hash = hashSha256Hex_(datos.accessToken);
  const existente = buscarMiembroPorHash_(hojas, word, hash);
  if (existente) {
    if (esRevocado_(existente.fila[6])) return fallo_('revoked', 'Este acceso ha sido revocado.');
    anotar_(hojas.Registro_Uso, { event: 'instalacion', word, deviceId: textoCelda_(existente.fila[4]), provider: 'gemini', model: leerConfig_(hojas.Config).modelId });
    return { ok: true, word, memberId: textoCelda_(existente.fila[0]), name: textoCelda_(existente.fila[3]) };
  }
  if (invitacion[1] !== 'SI') {
    return fallo_('inactive_invitation', 'Esta invitación está cerrada a nuevos registros.');
  }
  const memberId = Utilities.getUuid();
  hojas.Accesos_Invitados.appendRow([
    literal_(memberId), literal_(word), literal_(hash), literal_(name), literal_(datos.deviceId),
    literal_(new Date().toISOString()), false,
  ]);
  anotar_(hojas.Registro_Uso, { event: 'instalacion', word, deviceId: datos.deviceId, provider: 'gemini', model: leerConfig_(hojas.Config).modelId });
  return { ok: true, word, memberId, name };
}

function registrar_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  if (!['instalacion', 'transcripcion', 'descarga'].includes(datos.event) || (word && !palabraValida_(word))) {
    return fallo_('invalid_event', 'El evento de uso no es válido.');
  }
  if (word) {
    // Los eventos de invitado se registran desde el servidor; desde el cliente
    // solo se admite la descarga, validada contra el acceso activo guardado.
    if (datos.event !== 'descarga') {
      return fallo_('invalid_event', 'El evento de uso no es válido.');
    }
    const encontrado = esToken43_(datos.accessToken)
      ? buscarMiembroPorHash_(hojas, word, hashSha256Hex_(datos.accessToken)) : null;
    if (!encontrado || esRevocado_(encontrado.fila[6])) {
      return fallo_('unauthorized', 'El acceso no es válido.');
    }
    const deviceId = textoCelda_(encontrado.fila[4]);
    const jobId = typeof datos.jobId === 'string' ? datos.jobId.trim() : '';
    const jobIdValido = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(jobId);
    const filasRegistro = filas_(hojas.Registro_Uso);
    const porJobId = jobIdValido ? filasRegistro.find(([, tipo, palabra, id, , , , jobIdGuardado]) =>
      tipo === 'transcripcion' && normalizarPalabra_(palabra) === word && textoCelda_(id) === deviceId &&
      textoCelda_(jobIdGuardado).trim().toLowerCase() === jobId.toLowerCase()) : null;
    const registroPrevio = porJobId ?? [...filasRegistro].reverse()
      .find(([, tipo, palabra, id]) => tipo === 'transcripcion' && normalizarPalabra_(palabra) === word && textoCelda_(id) === deviceId);
    anotar_(hojas.Registro_Uso, {
      event: 'descarga', word, deviceId,
      provider: 'gemini', model: registroPrevio ? textoCelda_(registroPrevio[5]) : '',
      detail: datos.detail, jobId: jobIdValido ? jobId : undefined,
    });
    return { ok: true };
  }
  if (!dispositivoValido_(datos.deviceId)) {
    return fallo_('invalid_event', 'El evento de uso no es válido.');
  }
  if (datos.event === 'instalacion') {
    return fallo_('inactive_invitation', 'La invitación no está activa.');
  }
  anotar_(hojas.Registro_Uso, {
    event: datos.event, word, deviceId: datos.deviceId,
    provider: datos.provider, model: datos.model, detail: datos.detail,
  });
  return { ok: true };
}

function autorizarRender_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  const digest = typeof datos.tokenDigest === 'string' ? datos.tokenDigest.trim().toLowerCase() : '';
  if (!palabraValida_(word) || !/^[0-9a-f]{64}$/.test(digest)) return { ok: false, code: 'unauthorized' };
  const encontrado = buscarMiembroPorHash_(hojas, word, digest);
  if (!encontrado || esRevocado_(encontrado.fila[6])) return { ok: false, code: 'unauthorized' };
  const { modelId } = leerConfig_(hojas.Config);
  return { ok: true, word, modelId, deviceId: textoCelda_(encontrado.fila[4]) };
}

function registrarRender_(hojas, datos) {
  const word = normalizarPalabra_(datos.word);
  const jobId = typeof datos.jobId === 'string' ? datos.jobId.trim() : '';
  if (!palabraValida_(word) || !dispositivoValido_(datos.deviceId) || typeof datos.model !== 'string' ||
      !/^[a-z0-9][a-z0-9.-]{0,99}$/.test(datos.model) ||
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(jobId)) {
    return fallo_('invalid_event', 'El evento de uso no es válido.');
  }
  anotar_(hojas.Registro_Uso, {
    event: 'transcripcion', word, deviceId: datos.deviceId,
    provider: 'gemini', model: datos.model, detail: datos.detail, jobId,
  });
  return { ok: true };
}

function anotar_(hoja, datos) {
  const { event, word, deviceId } = datos;
  // El mismo navegador puede canjear varias palabras. Cada alta se cuenta una vez por palabra.
  if (event === 'instalacion' && filas_(hoja).some(([, tipo, palabra, id]) =>
    tipo === event && normalizarPalabra_(palabra) === word && textoCelda_(id) === deviceId)) return;
  if (event === 'transcripcion' && datos.jobId && filas_(hoja).some((fila) =>
    textoCelda_(fila[7]).trim().toLowerCase() === String(datos.jobId).trim().toLowerCase())) return;
  hoja.appendRow([
    literal_(new Date().toISOString()), event, literal_(word), literal_(deviceId),
    literal_(texto_(datos.provider, 30)), literal_(texto_(datos.model, 200)),
    literal_(texto_(datos.detail, 250)), literal_(datos.jobId ? String(datos.jobId) : ''),
  ]);
}

function estadoAdmin_(hojas) {
  const words = filas_(hojas.Claves_Acceso).filter(([palabra]) => palabra)
    .map(([palabra, activa, nota, fecha, codigo]) => ({
      word: normalizarPalabra_(palabra), active: activa === 'SI', note: String(nota), createdAt: fecha,
      inviteCode: textoCelda_(codigo),
    }));
  const members = filas_(hojas.Accesos_Invitados).filter(([id]) => id)
    .map(([id, palabra, , nombre, , fecha, revocado]) => ({
      id: textoCelda_(id), word: normalizarPalabra_(palabra), name: textoCelda_(nombre),
      createdAt: fecha, revoked: esRevocado_(revocado),
    }));
  const apiKeys = filas_(hojas.Claves_API).filter(([id]) => id)
    .map(([id, etiqueta, proveedor, clave, activa, fecha]) => {
      const apiKey = String(clave);
      const maskedKey = apiKey.length > 10 ? apiKey.slice(0, 5) + '…' + apiKey.slice(-3) : '••••';
      return { id: String(id), label: String(etiqueta), provider: proveedor, maskedKey, active: activa === 'SI', createdAt: fecha };
    });
  const stats = estadisticas_(filas_(hojas.Registro_Uso), words);
  return { ok: true, ...leerConfig_(hojas.Config), words, members, apiKeys, stats };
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
  const codigoAnterior = textoCelda_(anterior?.[4]).trim();
  const codigo = esToken43_(codigoAnterior) ? codigoAnterior : generarCodigoAcceso_();
  const fila = [
    literal_(palabra), indicador_(datos.active), literal_(nota),
    anterior?.[3] || literal_(new Date().toISOString()), literal_(codigo),
  ];
  if (indice === -1) hoja.appendRow(fila);
  else hoja.getRange(indice + 2, 1, 1, fila.length).setValues([fila]);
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

function guardarMiembro_(hoja, datos) {
  if (typeof datos.memberId !== 'string' || !datos.memberId.trim() || typeof datos.revoked !== 'boolean') {
    return fallo_('invalid_member', 'El miembro o su estado no son válidos.');
  }
  const filas = filas_(hoja);
  const indice = filas.findIndex(([id]) => textoCelda_(id) === datos.memberId.trim());
  if (indice === -1) return fallo_('member_not_found', 'El miembro ya no existe.');
  hoja.getRange(indice + 2, 7).setValue(datos.revoked);
  return { ok: true };
}
