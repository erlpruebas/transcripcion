import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedAudio } from './audio';
import type { RewriteOptions } from './prompt';
import { RenderError, transcribeViaRender } from './render';

const options: RewriteOptions = { removeFillers: true, paragraphs: true, headings: false, literal: false };

type Behavior =
  | { kind: 'response'; status: number; response: unknown }
  | { kind: 'error' }
  | { kind: 'timeout' };

let behavior: Behavior = { kind: 'response', status: 200, response: { markdown: '# Hola', model: 'gemini-x' } };

class FakeUpload {
  onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null = null;
  onload: (() => void) | null = null;
}

class FakeXMLHttpRequest {
  static instances: FakeXMLHttpRequest[] = [];
  upload = new FakeUpload();
  headers = new Map<string, string>();
  method = '';
  url = '';
  responseType = '';
  timeout = 0;
  withCredentials = true;
  status = 0;
  response: unknown = null;
  sentBody: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXMLHttpRequest.instances.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }

  send(body: unknown) {
    this.sentBody = body;
    if (behavior.kind === 'error') {
      this.onerror?.();
      return;
    }
    if (behavior.kind === 'timeout') {
      this.ontimeout?.();
      return;
    }
    for (const loaded of [0, 50, 100]) {
      this.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 });
    }
    this.upload.onload?.();
    this.status = behavior.status;
    this.response = behavior.response;
    this.onload?.();
  }
}

function audio(): PreparedAudio {
  return { blob: new Blob(['audio'], { type: 'audio/webm' }), mimeType: 'audio/webm' };
}

function decodeBase64Url(value: string): string {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function call(overrides: Partial<Parameters<typeof transcribeViaRender>[0]> = {}) {
  const report = vi.fn();
  const promise = transcribeViaRender({
    audio: audio(),
    token: 'token-secreto',
    renderUrl: 'https://transcripcion-render.onrender.com',
    title: 'Título con ñ y 🔊',
    terms: 'término, palabra',
    options,
    word: 'grupo',
    report,
    ...overrides,
  });
  return { promise, report };
}

beforeEach(() => {
  FakeXMLHttpRequest.instances = [];
  behavior = { kind: 'response', status: 200, response: { markdown: '# Hola', model: 'gemini-x' } };
  vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('transcribeViaRender', () => {
  it('envía cabeceras, opciones en base64url UTF-8 y eventos de progreso, y lee jobId/usageMetadata', async () => {
    behavior = {
      kind: 'response',
      status: 200,
      response: {
        markdown: '  # Hola  ',
        model: 'gemini-x',
        jobId: ' job-123 ',
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 },
      },
    };
    const { promise, report } = call();
    const result = await promise;

    expect(result).toEqual({
      markdown: '# Hola',
      model: 'gemini-x',
      cleanupFailed: undefined,
      jobId: 'job-123',
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 },
    });

    expect(FakeXMLHttpRequest.instances).toHaveLength(1);
    const request = FakeXMLHttpRequest.instances[0];
    expect(request.method).toBe('POST');
    expect(request.url).toBe('https://transcripcion-render.onrender.com/v1/app/transcriptions');
    expect(request.responseType).toBe('json');
    expect(request.withCredentials).toBe(false);
    expect(request.headers.get('Authorization')).toBe('Bearer token-secreto');
    expect(request.headers.get('Content-Type')).toBe('audio/webm');
    expect(request.headers.get('X-Audio-Size')).toBe('5');

    const header = request.headers.get('X-Transcription-Options') ?? '';
    expect(header).not.toMatch(/[+/=]/);
    expect(JSON.parse(decodeBase64Url(header))).toEqual({
      title: 'Título con ñ y 🔊',
      terms: 'término, palabra',
      options,
      word: 'grupo',
    });

    expect(report.mock.calls.map(([progress]) => progress)).toEqual([
      { phase: 'uploading', percent: 0 },
      { phase: 'uploading', percent: 0 },
      { phase: 'uploading', percent: 50 },
      { phase: 'uploading', percent: 100 },
      { phase: 'generating' },
      { phase: 'done' },
    ]);
  });

  it.each([
    ['respuesta nula', null],
    ['sin markdown', { markdown: '  ', model: 'gemini-x' }],
    ['sin modelo', { markdown: '# Hola', model: '' }],
    ['markdown no textual', { markdown: 42, model: 'gemini-x' }],
  ])('rechaza una respuesta 200 incompleta o inválida: %s', async (_name, response) => {
    behavior = { kind: 'response', status: 200, response };
    const { promise } = call();
    await expect(promise).rejects.toThrow('no devolvió una transcripción válida');
  });

  it.each([401, 413, 429, 502, 503])('rechaza con RenderError y status %s', async (status) => {
    behavior = { kind: 'response', status, response: { error: 'x' } };
    const { promise } = call();
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).status).toBe(status);
  });

  it('rechaza un error de red sin convertirlo en RenderError', async () => {
    behavior = { kind: 'error' };
    const { promise } = call();
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RenderError);
    expect((error as Error).message).toMatch(/conexión/);
  });

  it('rechaza un timeout sin convertirlo en RenderError', async () => {
    behavior = { kind: 'timeout' };
    const { promise } = call();
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RenderError);
    expect((error as Error).message).toMatch(/demasiado/);
  });

  it('valida título, términos y cabecera antes de crear el XMLHttpRequest', () => {
    expect(() => call({ title: 'a'.repeat(301) })).toThrow(/300 caracteres/);
    expect(() => call({ terms: 'a'.repeat(1501) })).toThrow(/1500 caracteres/);
    expect(() => call({ title: '€'.repeat(300), terms: '€'.repeat(1500), word: 'x'.repeat(3000) }))
      .toThrow(/superan el tamaño admitido/);
    expect(FakeXMLHttpRequest.instances).toHaveLength(0);
  });
});
