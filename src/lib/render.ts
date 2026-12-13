import type { PreparedAudio } from './audio';
import type { Progress } from './gemini';
import type { RewriteOptions } from './prompt';

export interface RenderTranscription {
  markdown: string;
  model: string;
  cleanupFailed?: boolean;
  jobId?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

export class RenderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'RenderError';
  }
}

const TIMEOUT_MS = 35 * 60 * 1000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function transcriptionUrl(renderUrl: string): string {
  const invalid = () => new Error('La dirección del servicio de transcripción no es válida.');
  let url: URL;
  try {
    url = new URL(renderUrl.trim());
  } catch {
    throw invalid();
  }
  if (!renderUrl.trim() || url.username || url.password || url.search || url.hash ||
      (url.pathname !== '' && url.pathname !== '/')) throw invalid();
  const loopback = LOOPBACK_HOSTS.has(url.hostname.replace(/^\[|\]$/g, ''));
  if (url.protocol !== 'https:' && !(import.meta.env.DEV && url.protocol === 'http:' && loopback)) {
    throw invalid();
  }
  return `${url.origin}/v1/app/transcriptions`;
}

function base64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function statusError(status: number): RenderError {
  if (status === 401) return new RenderError('Este acceso ya no es válido. Pide a quien te invitó que revise tu registro.', status);
  if (status === 413) return new RenderError('El audio supera el tamaño admitido por el servicio de transcripción. Divide el archivo en partes más cortas.', status);
  if (status === 429) return new RenderError('Se alcanzó el límite de uso del servicio de transcripción. Inténtalo más tarde.', status);
  if (status === 502) return new RenderError('Gemini no pudo procesar la transcripción en el servicio. Inténtalo de nuevo.', status);
  if (status === 503) return new RenderError('El servicio de transcripción no está disponible temporalmente. Inténtalo más tarde.', status);
  return new RenderError(`El servicio de transcripción no pudo procesar la solicitud (HTTP ${status}).`, status);
}

export function transcribeViaRender(input: {
  audio: PreparedAudio;
  token: string;
  renderUrl: string;
  title: string;
  terms: string;
  options: RewriteOptions;
  word: string;
  report: (progress: Progress) => void;
}): Promise<RenderTranscription> {
  const { audio, token, renderUrl, title, terms, options, word, report } = input;
  const url = transcriptionUrl(renderUrl);
  const optionsHeader = base64UrlUtf8(JSON.stringify({ title, terms, options, word }));
  if (title.length > 300) throw new Error('El título supera los 300 caracteres admitidos. Acórtalo e inténtalo de nuevo.');
  if (terms.length > 1500) throw new Error('Los términos clave superan los 1500 caracteres admitidos. Acórtalos e inténtalo de nuevo.');
  if (optionsHeader.length > 8192) throw new Error('Los datos de contexto (título, términos y opciones) superan el tamaño admitido. Acorta el título o los términos e inténtalo de nuevo.');

  return new Promise<RenderTranscription>((resolve, reject) => {
    const request = new XMLHttpRequest();
    let generating = false;
    const generatingOnce = () => {
      if (!generating) {
        generating = true;
        report({ phase: 'generating' });
      }
    };

    // XMLHttpRequest sigue las redirecciones automáticamente: no permite desactivarlas
    // ni detectar antes del envío si el destino cambia de origen. La app de Render debe
    // servirse sin redirecciones; la URL validada arriba acota el origen inicial.
    request.open('POST', url);
    request.responseType = 'json';
    request.timeout = TIMEOUT_MS;
    request.withCredentials = false;
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.setRequestHeader('Content-Type', audio.mimeType);
    request.setRequestHeader('X-Audio-Size', String(audio.blob.size));
    request.setRequestHeader('X-Transcription-Options', optionsHeader);

    report({ phase: 'uploading', percent: 0 });
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        report({ phase: 'uploading', percent: Math.round(event.loaded / event.total * 100) });
      }
    };
    request.upload.onload = generatingOnce;

    request.onerror = () => reject(new Error('Se interrumpió la conexión con el servicio de transcripción. Comprueba tu conexión e inténtalo de nuevo.'));
    request.ontimeout = () => reject(new Error('La transcripción tardó demasiado. Inténtalo de nuevo con un audio más corto.'));
    request.onabort = () => reject(new Error('Se canceló la transcripción.'));

    request.onload = () => {
      if (request.status !== 200) {
        reject(statusError(request.status));
        return;
      }
      const result = request.response as Partial<RenderTranscription> | null;
      const markdown = typeof result?.markdown === 'string' ? result.markdown.trim() : '';
      const model = typeof result?.model === 'string' ? result.model : '';
      if (!markdown || !model) {
        reject(new Error('El servicio de transcripción no devolvió una transcripción válida.'));
        return;
      }
      report({ phase: 'done' });
      resolve({
        markdown,
        model,
        cleanupFailed: typeof result?.cleanupFailed === 'boolean' ? result.cleanupFailed : undefined,
        jobId: typeof result?.jobId === 'string' && result.jobId.trim() ? result.jobId.trim() : undefined,
        usageMetadata: result?.usageMetadata,
      });
    };

    request.send(audio.blob);
  });
}
