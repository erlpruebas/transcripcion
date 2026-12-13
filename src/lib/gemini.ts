import { AUDIO_SIZE_LIMITS, assertAudioSize, MB, toBase64, type PreparedAudio } from './audio';
import { SYSTEM_INSTRUCTION } from './prompt';

const API = 'https://generativelanguage.googleapis.com';

export type Progress =
  | { phase: 'preparing' | 'generating' | 'done' }
  | { phase: 'uploading'; percent?: number; processing?: boolean };

interface RemoteFile {
  name: string;
  uri?: string;
  state?: string;
}

interface Generation {
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
}

function apiUrl(path: string, key: string): string {
  return `${API}${path}?key=${encodeURIComponent(key)}`;
}

function responseError(status: number, action: string): Error {
  if (status === 401 || status === 403) return new Error('Gemini rechazó el acceso. Revisa la clave y sus permisos.');
  if (status === 429) return new Error('Se alcanzó el límite de uso de Gemini. Inténtalo más tarde.');
  return new Error(`${action} (HTTP ${status}).`);
}

async function request(url: string, action: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(5 * 60 * 1000) });
  } catch {
    throw new Error(`${action}. Comprueba tu conexión e inténtalo de nuevo.`);
  }
  if (!response.ok) throw responseError(response.status, action);
  return response;
}

async function uploadAudio(audio: PreparedAudio, key: string, report: (progress: Progress) => void): Promise<RemoteFile> {
  report({ phase: 'uploading', percent: 0 });
  const start = await request(apiUrl('/upload/v1beta/files', key), 'No se pudo iniciar la subida del audio', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(audio.blob.size),
      'X-Goog-Upload-Header-Content-Type': audio.mimeType,
    },
    body: JSON.stringify({ file: { displayName: 'Audio de Transcripción' } }),
  });

  const url = start.headers.get('x-goog-upload-url');
  if (!url || new URL(url).origin !== API) throw new Error('Gemini no proporcionó una URL de subida válida.');

  return new Promise((resolve, reject) => {
    const upload = new XMLHttpRequest();
    upload.open('POST', url);
    upload.responseType = 'json';
    upload.setRequestHeader('Content-Type', audio.mimeType);
    upload.setRequestHeader('X-Goog-Upload-Offset', '0');
    upload.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');
    upload.upload.onprogress = (event) => {
      if (event.lengthComputable) report({ phase: 'uploading', percent: Math.round(event.loaded / event.total * 100) });
    };
    upload.onerror = () => reject(new Error('Se interrumpió la subida del audio. Comprueba tu conexión e inténtalo de nuevo.'));
    upload.onload = () => {
      if (upload.status < 200 || upload.status >= 300) {
        reject(responseError(upload.status, 'No se pudo subir el audio'));
        return;
      }
      const file: RemoteFile | undefined = upload.response?.file;
      if (!file || !/^files\/[a-z\d-]+$/.test(file.name)) {
        reject(new Error('Gemini no devolvió un identificador de archivo válido.'));
        return;
      }
      resolve(file);
    };
    upload.send(audio.blob);
  });
}

async function waitForAudio(file: RemoteFile, key: string, report: (progress: Progress) => void): Promise<string> {
  const url = apiUrl(`/v1beta/${file.name}`, key);
  const deadline = Date.now() + 5 * 60 * 1000;
  let current = file;
  while (current.state !== 'ACTIVE') {
    if (current.state === 'FAILED') throw new Error('Gemini no pudo procesar el audio. Prueba con otro formato.');
    if (Date.now() >= deadline) throw new Error('Gemini tardó demasiado en preparar el audio. Inténtalo de nuevo.');
    report({ phase: 'uploading', processing: true });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const response = await request(url, 'No se pudo consultar el estado del audio');
    current = await response.json();
  }
  const uri = current.uri ?? file.uri;
  if (!uri) throw new Error('Gemini no devolvió la ubicación del audio preparado.');
  return uri;
}

export async function transcribe(
  audio: PreparedAudio,
  model: string,
  key: string,
  prompt: string,
  report: (progress: Progress) => void,
): Promise<{ markdown: string; cleanupFailed: boolean; usageMetadata?: Generation['usageMetadata'] }> {
  let remoteFile: RemoteFile | undefined;
  let cleanupFailed = false;
  let markdown: string;
  let usageMetadata: Generation['usageMetadata'];
  assertAudioSize(audio.blob.size, AUDIO_SIZE_LIMITS.gemini, 'máximo 2 GB con Gemini directo');

  try {
    let media;
    if (audio.blob.size > 10 * MB) {
      remoteFile = await uploadAudio(audio, key, report);
      const fileUri = await waitForAudio(remoteFile, key, report);
      media = { fileData: { mimeType: audio.mimeType, fileUri } };
    } else {
      media = { inlineData: { mimeType: audio.mimeType, data: await toBase64(audio.blob) } };
    }

    report({ phase: 'generating' });
    const response = await request(apiUrl(`/v1beta/models/${encodeURIComponent(model)}:generateContent`, key),
      'No se pudo generar la transcripción con el modelo configurado', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [{ parts: [media, { text: prompt }] }],
          generationConfig: { maxOutputTokens: 65536, temperature: 0.2 },
        }),
      });
    const result: Generation = await response.json();
    usageMetadata = result.usageMetadata;
    const candidate = result.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new Error('La transcripción superó el límite de texto de Gemini. Divide el audio en archivos más cortos.');
    }
    markdown = candidate?.content?.parts?.filter((part) => !part.thought).map((part) => part.text ?? '').join('').trim() ?? '';
    if (!markdown || result.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) {
      throw new Error('Gemini no devolvió una transcripción completa para este audio.');
    }
  } finally {
    if (remoteFile) {
      try {
        const response = await fetch(apiUrl(`/v1beta/${remoteFile.name}`, key), {
          method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        cleanupFailed = !response.ok && response.status !== 404;
      } catch {
        cleanupFailed = true;
      }
    }
  }

  report({ phase: 'done' });
  return { markdown, cleanupFailed, usageMetadata };
}
