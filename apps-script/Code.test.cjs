const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

function createHarness() {
  const master = 'test-admin-password';
  const bridge = 'B'.repeat(43);
  const legacyKey = 'AIza-fake-old-shared-key';
  const properties = new Map([
    ['SPREADSHEET_ID', 'test-sheet'], ['ADMIN_PASSWORD', master], ['RENDER_BRIDGE_TOKEN', bridge],
  ]);
  const sheets = new Map([
    ['Claves_Acceso', [['palabra', 'activa', 'nota', 'creada_en'], ['grupo-previo', 'SI', '', '2020-01-01']]],
    ['Claves_API', [['id', 'etiqueta', 'proveedor', 'api_key', 'activa', 'creada_en'],
      [randomUUID(), 'versión anterior', 'gemini', legacyKey, 'SI', '2020-01-01']]],
    ['Registro_Uso', [['fecha_iso', 'evento', 'palabra', 'device_id', 'proveedor', 'modelo', 'detalle']]],
  ]);
  let locked = false;
  const literal = (value) => {
    if (typeof value !== 'string') return value;
    assert.ok(!value.startsWith('='), 'A formula was written to Sheets');
    return value.startsWith("'") ? value.slice(1) : value;
  };
  function sheet(name) {
    const data = sheets.get(name);
    if (!data) return null;
    return {
      getName: () => name, getLastRow: () => data.length, setFrozenRows: () => {},
      appendRow: (values) => data.push(values.map(literal)),
      getRange(row, column, height = 1, width = 1) {
        function write(values) {
          assert.ok(locked);
          for (let r = 0; r < height; r++) {
            const target = data[row - 1 + r] ?? (data[row - 1 + r] = []);
            for (let c = 0; c < width; c++) target[column - 1 + c] = literal(values[r][c]);
          }
        }
        return {
          getValue: () => data[row - 1]?.[column - 1] ?? '',
          getValues: () => Array.from({ length: height }, (_, r) =>
            Array.from({ length: width }, (_, c) => data[row - 1 + r]?.[column - 1 + c] ?? '')),
          setValue: (value) => write([[value]]),
          setValues: write,
        };
      },
    };
  }
  const book = {
    getSheetByName: sheet,
    insertSheet: (name) => { sheets.set(name, []); return sheet(name); },
    getId: () => 'test-sheet',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/test-sheet',
  };
  const runtime = vm.createContext({
    SpreadsheetApp: {
      getActiveSpreadsheet: () => book,
      openById: (id) => { assert.equal(id, 'test-sheet'); return book; },
      flush: () => assert.equal(locked, true),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties.get(key) ?? null,
        setProperty: (key, value) => properties.set(key, value),
      }),
    },
    LockService: { getScriptLock: () => ({
      waitLock: () => { assert.equal(locked, false); locked = true; },
      releaseLock: () => { assert.equal(locked, true); locked = false; },
    }) },
    Utilities: {
      getUuid: randomUUID,
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (algorithm, value, charset) => [...createHash(algorithm).update(value, charset).digest()]
        .map((byte) => byte > 127 ? byte - 256 : byte),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64').replaceAll('+', '-').replaceAll('/', '_'),
    },
    ContentService: {
      createTextOutput: (json) => ({ setMimeType: () => json }), MimeType: { JSON: 'application/json' },
    },
  });
  vm.runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), runtime);
  function post(request) {
    runtime.body = JSON.stringify(request);
    return JSON.parse(vm.runInContext('doPost({postData: {contents: body}})', runtime));
  }
  return { post, sheets, bridge, master, legacyKey };
}

if (require.main === module) {
  test('legacy canje is disabled, members survive closure, and only the owner can revoke an individual access', () => {
    const { post, sheets, bridge, master, legacyKey } = createHarness();
    const word = 'grupo-previo';
    const accessToken = 'T'.repeat(43);
    const tokenDigest = createHash('sha256').update(accessToken).digest('hex');
    const deviceId = 'device-1';
    const admin = (action, data) => post({ action, password: master, ...data });
    const create = (active) => admin('admin_upsert_word', { word, note: '', active });
    assert.equal(post({ action: 'redeem', word, deviceId }).code, 'unknown_action');
    assert.equal(post({ action: 'redeem_secure', word, deviceId }).code, 'invalid_token');
    assert.equal(create(true).ok, true);
    const { inviteCode } = admin('admin_status').words[0];
    assert.match(inviteCode, /^[A-Za-z0-9_-]{43}$/);
    const signup = { action: 'redeem_secure', word, inviteCode, accessToken, deviceId, name: '=Ana' };
    const first = post(signup);
    assert.deepEqual(first, { ok: true, word, memberId: first.memberId, name: '=Ana' });
    assert.ok(!JSON.stringify(first).includes(legacyKey));
    assert.equal(sheets.get('Accesos_Invitados')[1][2], tokenDigest);
    assert.equal(create(false).ok, true);
    assert.equal(admin('admin_status').words[0].inviteCode, inviteCode);
    assert.equal(post({ ...signup, accessToken: 'Z'.repeat(43) }).code, 'inactive_invitation');
    assert.deepEqual(post(signup), first);
    assert.equal(post({ action: 'render_authorize', word, tokenDigest }).code, 'invalid_bridge_token');
    const authorize = () => post({ action: 'render_authorize', word, tokenDigest, bridgeToken: bridge });
    assert.equal(authorize().deviceId, deviceId);
    const log = { action: 'render_log', word, deviceId, model: authorize().modelId, jobId: randomUUID(), bridgeToken: bridge };
    assert.equal(post(log).ok, true);
    assert.equal(post(log).ok, true);
    assert.equal(post({ action: 'log', event: 'descarga', word, deviceId, tokenDigest }).code, 'unauthorized');
    assert.equal(post({ action: 'log', event: 'descarga', word, accessToken, detail: '.pdf' }).ok, true);
    const status = admin('admin_status');
    assert.equal(status.stats.totalTranscriptions, 1);
    assert.equal(status.stats.totalDownloads, 1);
    assert.ok(!JSON.stringify(status).includes(tokenDigest));
    const revoke = { memberId: first.memberId, revoked: true };
    assert.equal(post({ action: 'admin_set_member', ...revoke }).code, 'unauthorized');
    assert.equal(admin('admin_set_member', revoke).ok, true);
    assert.equal(authorize().code, 'unauthorized');
    assert.equal(post(signup).code, 'revoked');
    assert.equal(admin('admin_set_member', { ...revoke, revoked: false }).ok, true);
    assert.equal(authorize().ok, true);
  });

  function crearMiembro(h) {
    const { post, master } = h;
    const word = 'grupo-prueba';
    assert.equal(post({ action: 'admin_upsert_word', password: master, word, note: '', active: true }).ok, true);
    const { inviteCode } = post({ action: 'admin_status', password: master }).words.find((entry) => entry.word === word);
    const accessToken = 'T'.repeat(43);
    const signup = { action: 'redeem_secure', word, inviteCode, accessToken, deviceId: 'device-1', name: 'Ana' };
    return { ...h, word, accessToken, signup };
  }

  test('instalacion se recupera de forma idempotente si el miembro ya existía pero faltaba la fila', () => {
    const { post, sheets, signup } = crearMiembro(createHarness());
    assert.equal(post(signup).ok, true);
    const rows = sheets.get('Registro_Uso');
    const indice = rows.findIndex((row) => row[1] === 'instalacion');
    assert.ok(indice >= 0);
    rows.splice(indice, 1);
    assert.equal(post(signup).ok, true);
    assert.equal(post(signup).ok, true);
    assert.equal(rows.filter((row) => row[1] === 'instalacion').length, 1);
  });

  test('la descarga conserva el modelo exacto de su jobId', () => {
    const { post, sheets, bridge, word, accessToken, signup } = crearMiembro(createHarness());
    assert.equal(post(signup).ok, true);
    const jobHydrogen = randomUUID();
    const jobNeon = randomUUID();
    for (const [jobId, model] of [[jobHydrogen, 'gemini-4-hydrogen'], [jobNeon, 'gemini-4-neon']]) {
      assert.equal(post({ action: 'render_log', word, deviceId: 'device-1', model, jobId, bridgeToken: bridge }).ok, true);
    }
    assert.equal(post({ action: 'log', event: 'descarga', word, accessToken, detail: '.pdf', jobId: jobHydrogen }).ok, true);
    assert.equal(post({ action: 'log', event: 'descarga', word, accessToken, detail: '.docx', jobId: jobNeon }).ok, true);
    const descargas = sheets.get('Registro_Uso').filter((row) => row[1] === 'descarga');
    assert.deepEqual(descargas.map((row) => [row[5], row[7]]), [['gemini-4-hydrogen', jobHydrogen], ['gemini-4-neon', jobNeon]]);
  });
}

module.exports = { createHarness };
