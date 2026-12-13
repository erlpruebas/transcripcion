import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Backend, BackendError, type AppConfig } from './backend';

const validScriptUrl = 'https://script.google.com/macros/s/AKfycbwEjemplo123_-xyz/exec';
const code43 = 'a'.repeat(43);

let fetchMock: Mock;

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body };
}

function backend(partial: Partial<AppConfig> = {}): Backend {
  return new Backend({ scriptUrl: validScriptUrl, sheetUrl: '', renderUrl: '', ...partial });
}

function lastBody(): Record<string, unknown> {
  const init = fetchMock.mock.calls.at(-1)?.[1] as { body: string; headers: Record<string, string> } | undefined;
  return JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
}

async function flush() {
  // La cadena de log() solo espera promesas de fetch ya resueltas: microtareas bastan.
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('validación de scriptUrl', () => {
  it('vacío -> BackendError not_configured, sin llamar a fetch', async () => {
    const error = await backend({ scriptUrl: '' }).redeem('grupo', code43, 'tok', 'dev1', 'Ana')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).code).toBe('not_configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    'https://ejemplo.com/macros/s/abc/exec',
    'http://script.google.com/macros/s/abc/exec',
    'no-es-una-url',
    'https://script.google.com/macros/s/abc/exec?extra=1',
  ])('URL no válida %s -> invalid_config, sin llamar a fetch', async (scriptUrl) => {
    const error = await backend({ scriptUrl }).publicConfig().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).code).toBe('invalid_config');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('error de red -> connection', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const error = await backend().publicConfig().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).code).toBe('connection');
  });
});

describe('redeem()', () => {
  it('llama a redeem_secure y devuelve un InvitationAccess válido', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, word: 'grupo', memberId: 'm1', name: 'Ana' }));
    const result = await backend().redeem('grupo', code43, 'token-personal', 'dev1', 'Ana');

    expect(result).toEqual({
      source: 'invitation', provider: 'gemini', word: 'grupo', token: 'token-personal', memberId: 'm1', name: 'Ana',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toBe(validScriptUrl);
    expect(init.headers['Content-Type']).toBe('text/plain;charset=utf-8');
    expect(lastBody()).toMatchObject({
      action: 'redeem_secure', word: 'grupo', inviteCode: code43, accessToken: 'token-personal', deviceId: 'dev1', name: 'Ana',
    });
  });

  it.each([
    ['palabra distinta', { ok: true, word: 'otra', memberId: 'm1', name: 'Ana' }],
    ['sin memberId', { ok: true, word: 'grupo', name: 'Ana' }],
    ['nombre no textual', { ok: true, word: 'grupo', memberId: 'm1', name: 42 }],
  ])('rechaza una respuesta mal formada: %s', async (_name, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const error = await backend().redeem('grupo', code43, 'token-personal', 'dev1', 'Ana')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).code).toBe('backend_error');
  });
});

describe('log()', () => {
  it('envía jobId si existe', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    expect(() => backend().log({
      event: 'transcripcion', deviceId: 'dev1', word: 'grupo', provider: 'gemini', model: 'gemini-x', jobId: 'job-42',
    })).not.toThrow();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastBody()).toMatchObject({ action: 'log', event: 'transcripcion', deviceId: 'dev1', jobId: 'job-42' });
  });

  it('nunca lanza aunque falle la red ni aunque la respuesta sea de error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(() => backend().log({ event: 'instalacion', deviceId: 'dev1', provider: 'gemini', model: 'm' })).not.toThrow();
    await flush();

    fetchMock.mockResolvedValue(jsonResponse({ ok: false, error: 'no' }, false));
    expect(() => backend().log({ event: 'descarga', deviceId: 'dev1', provider: 'gemini', model: 'm', detail: '.md' })).not.toThrow();
    await flush();
  });

  it('sin scriptUrl no llama a fetch ni lanza', async () => {
    expect(() => backend({ scriptUrl: '' }).log({ event: 'instalacion', deviceId: 'dev1', provider: 'gemini', model: 'm' })).not.toThrow();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
