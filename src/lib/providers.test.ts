import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { MB, type PreparedAudio } from './audio';
import {
  clearInvitation, clearOwnAccess, detectProvider, readInvitation, readOwnAccess,
  saveInvitation, saveOwnAccess, transcribe, type InvitationAccess, type OwnAccess,
} from './providers';

const { renderMock } = vi.hoisted(() => ({ renderMock: vi.fn() }));
vi.mock('./render', () => ({ transcribeViaRender: renderMock }));

const ownKey = 'transcripcion-clave-propia';
const invitationKey = 'transcripcion-invitacion';
const token43 = 'a'.repeat(43);

function installStorage() {
  const data = new Map<string, string>();
  const storage: Record<string, unknown> = {};
  // Object.keys(localStorage) debe devolver las claves guardadas (lo usa clearInvitation).
  const syncKeys = () => {
    for (const key of Object.keys(storage)) delete storage[key];
    for (const key of data.keys()) {
      Object.defineProperty(storage, key, { value: data.get(key), configurable: true, enumerable: true, writable: true });
    }
  };
  Object.defineProperties(storage, {
    getItem: { configurable: true, value: (key: string) => (data.has(key) ? data.get(key) : null) },
    setItem: { configurable: true, value: (key: string, value: string) => { data.set(key, String(value)); syncKeys(); } },
    removeItem: { configurable: true, value: (key: string) => { data.delete(key); syncKeys(); } },
    clear: { configurable: true, value: () => { data.clear(); syncKeys(); } },
    key: { configurable: true, value: (index: number) => [...data.keys()][index] ?? null },
    length: { configurable: true, get: () => data.size },
  });
  vi.stubGlobal('localStorage', storage);
  return { storage, data };
}

let fetchMock: Mock;

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function audio(size = 4, mimeType = 'audio/mp3'): PreparedAudio {
  return { blob: new Blob(['x'.repeat(size)], { type: mimeType }), mimeType };
}

function fakeSizedAudio(size: number, mimeType = 'audio/mp3'): PreparedAudio {
  // No se lee su contenido: solo importa .size, y debe rechazarse antes de leerlo.
  return { blob: { size } as Blob, mimeType };
}

const literalOptions = { removeFillers: false, paragraphs: false, headings: false, literal: true };
const rewriteOptions = { removeFillers: false, paragraphs: true, headings: false, literal: false };

beforeEach(() => {
  installStorage();
  renderMock.mockReset();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('detectProvider', () => {
  it.each([
    ['AIzaSyEjemplo', 'gemini'],
    ['AQ.AbEjemplo', 'gemini'],
    ['gsk_ejemplo', 'groq'],
    ['sk-or-v1-ejemplo', 'openrouter'],
    ['sk-ejemplo', 'openai'],
    ['sk-proj-ejemplo', 'openai'],
    ['  gsk_ejemplo  ', 'groq'],
  ] as const)('detecta %s -> %s', (value, expected) => {
    expect(detectProvider(value)).toBe(expected);
  });

  it.each(['', 'clave-desconocida', 'gsk', 'or-v1-sin-prefijo'])('no reconoce %j', (value) => {
    expect(detectProvider(value)).toBeNull();
  });
});

describe('persistencia en localStorage', () => {
  it('guarda, lee y borra la clave propia', () => {
    const saved = saveOwnAccess('  gsk_ejemplo  ');
    expect(saved).toEqual({ apiKey: 'gsk_ejemplo', provider: 'groq', source: 'own' });
    expect(readOwnAccess()).toEqual(saved);
    clearOwnAccess();
    expect(readOwnAccess()).toBeNull();
    expect(localStorage.getItem(ownKey)).toBeNull();
  });

  it('rechaza guardar una clave desconocida', () => {
    expect(() => saveOwnAccess('desconocida')).toThrow(/proveedor compatible/);
    expect(readOwnAccess()).toBeNull();
  });

  it('guarda, lee (global y por palabra) y borra la invitación', () => {
    const invitation: InvitationAccess = {
      source: 'invitation', provider: 'gemini', word: 'grupo', token: token43, memberId: 'm1', name: 'Ana',
    };
    saveInvitation(invitation);
    expect(readInvitation()).toEqual(invitation);
    expect(readInvitation('grupo')).toEqual(invitation);
    clearInvitation('grupo');
    expect(readInvitation()).toBeNull();
    expect(readInvitation('grupo')).toBeNull();
  });

  it('borra el formato antiguo con apiKey sin tocar la clave propia', () => {
    saveOwnAccess('sk-or-v1-ejemplo');
    localStorage.setItem(invitationKey, JSON.stringify({ apiKey: 'AIza-antigua', word: 'grupo' }));
    expect(readInvitation()).toBeNull();
    expect(localStorage.getItem(invitationKey)).toBeNull();
    expect(readOwnAccess()).toEqual({ apiKey: 'sk-or-v1-ejemplo', provider: 'openrouter', source: 'own' });
  });
});

describe('límite previo de tamaño', () => {
  it('OpenRouter rechaza >20 MB antes de leer/enviar', async () => {
    const access: OwnAccess = { apiKey: 'sk-or-v1-ejemplo', provider: 'openrouter', source: 'own' };
    await expect(transcribe(fakeSizedAudio(20 * MB + 1, 'audio/mp3'), access, 'modelo', literalOptions, '', '', vi.fn()))
      .rejects.toThrow(/20 MB/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['groq', 'gsk_ejemplo'],
    ['openai', 'sk-ejemplo'],
  ] as const)('%s rechaza >25 MB antes de leer/enviar', async (provider, apiKey) => {
    const access: OwnAccess = { apiKey, provider, source: 'own' };
    await expect(transcribe(fakeSizedAudio(25 * MB + 1), access, 'modelo', literalOptions, '', '', vi.fn()))
      .rejects.toThrow(/25 MB/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('proveedores vigentes', () => {
  function mockSpeechAndChat() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/audio/transcriptions')) {
        return jsonResponse({ text: 'Hola mundo', duration: 1, usage: { seconds: 1 } });
      }
      if (url.includes('/chat/completions')) {
        return jsonResponse({
          choices: [{ finish_reason: 'stop', message: { content: '# Hola' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
      }
      throw new Error(`URL inesperada: ${url}`);
    });
  }

  it.each([
    ['groq', 'gsk_ejemplo', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo', 'openai/gpt-oss-120b'],
    ['openai', 'sk-ejemplo', 'https://api.openai.com/v1', 'gpt-transcribe', 'gpt-4o-mini'],
  ] as const)('%s usa %s + %s', async (provider, apiKey, baseUrl, speechModel, chatModel) => {
    mockSpeechAndChat();
    const access: OwnAccess = { apiKey, provider, source: 'own' };
    const result = await transcribe(audio(), access, 'modelo-gemini', rewriteOptions, '', '', vi.fn());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [speechUrl, speechInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(speechUrl).toBe(`${baseUrl}/audio/transcriptions`);
    expect(speechInit.headers).toMatchObject({ Authorization: `Bearer ${apiKey}` });
    const form = speechInit.body as FormData;
    expect(form.get('model')).toBe(speechModel);

    const [chatUrl, chatInit] = fetchMock.mock.calls[1] as unknown as [string, { body: string }];
    expect(chatUrl).toBe(`${baseUrl}/chat/completions`);
    expect(JSON.parse(chatInit.body).model).toBe(chatModel);
    expect(result.model).toBe(`${speechModel} + ${chatModel}`);
    expect(result.markdown).toBe('# Hola');
  });

  it('la ruta de invitación usa Render y propaga su jobId', async () => {
    renderMock.mockResolvedValue({
      markdown: '# Hola',
      model: 'gemini-x',
      cleanupFailed: false,
      jobId: 'job-987',
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 1, totalTokenCount: 8 },
    });
    const access: InvitationAccess = {
      source: 'invitation', provider: 'gemini', word: 'grupo', token: token43, memberId: 'm1', name: 'Ana',
    };
    const result = await transcribe(audio(), access, 'modelo', literalOptions, 'T', '', vi.fn(), 'https://transcripcion-render.onrender.com');

    expect(renderMock).toHaveBeenCalledTimes(1);
    const renderInput = renderMock.mock.calls[0][0] as Record<string, unknown>;
    expect(renderInput.token).toBe(token43);
    expect(renderInput.word).toBe('grupo');
    expect(renderInput.renderUrl).toBe('https://transcripcion-render.onrender.com');
    expect(result.jobId).toBe('job-987');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
