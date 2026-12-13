const MIME_TYPES: Readonly<Record<string, string>> = {
  mp3: 'audio/mp3', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', webm: 'audio/webm', aac: 'audio/aac', flac: 'audio/flac',
  aiff: 'audio/aiff', aif: 'audio/aiff',
};

export const AUDIO_ACCEPT = `audio/*,${Object.keys(MIME_TYPES).map((ext) => `.${ext}`).join(',')}`;
export const MB = 1024 * 1024;
export const AUDIO_SIZE_LIMITS = {
  invitation: 2_000_000_000,
  gemini: 2_000_000_000,
  openrouter: 20 * MB,
  speech: 25 * MB,
} as const;

export function assertAudioSize(size: number, limit: number, label: string) {
  if (size > limit) {
    throw new Error(`El audio supera el límite de tamaño (${label}). Divide el archivo en partes más cortas o comprime el audio.`);
  }
}
const SAMPLE_RATE = 16000;

function mimeType(file: File): string {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return Object.hasOwn(MIME_TYPES, extension) ? MIME_TYPES[extension] : file.type;
}

export function isAudio(file: File): boolean {
  return mimeType(file).startsWith('audio/');
}

export function audioMimeType(file: File): string {
  return mimeType(file);
}

export function estimateDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const player = document.createElement('audio');
    const url = URL.createObjectURL(file.slice(0, file.size, mimeType(file)));
    const finish = (duration: number | null) => {
      clearTimeout(timeout);
      player.onloadedmetadata = null;
      player.onerror = null;
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const timeout = setTimeout(() => finish(null), 8000);
    player.preload = 'metadata';
    player.onloadedmetadata = () => finish(Number.isFinite(player.duration) && player.duration > 0 ? player.duration : null);
    player.onerror = () => finish(null);
    player.src = url;
  });
}

export interface PreparedAudio {
  blob: Blob;
  mimeType: string;
  durationSeconds?: number;
}

export async function prepareAudio(file: File, duration: number | null): Promise<PreparedAudio> {
  const type = mimeType(file);
  const original = { blob: file, mimeType: type, durationSeconds: duration ?? undefined };
  if (file.size <= 15 * MB || !['audio/wav', 'audio/aiff', 'audio/flac'].includes(type)) return original;
  if (duration !== null && 44 + Math.ceil(duration * SAMPLE_RATE) * 2 >= file.size) return original;

  try {
    const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    const decoded = await decoder.decodeAudioData(await file.arrayBuffer());
    if (44 + decoded.length * 2 >= file.size) return original;
    return await renderWav(decoded);
  } catch {
    return original;
  }
}

export async function convertAudioToWav(audio: PreparedAudio): Promise<PreparedAudio> {
  try {
    const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    return await renderWav(await decoder.decodeAudioData(await audio.blob.arrayBuffer()));
  } catch {
    throw new Error('No se pudo convertir este formato de audio. Prueba con un archivo MP3 o WAV.');
  }
}

async function renderWav(decoded: AudioBuffer): Promise<PreparedAudio> {
  const mixer = new OfflineAudioContext(1, decoded.length, SAMPLE_RATE);
  const source = mixer.createBufferSource();
  source.buffer = decoded;
  source.connect(mixer.destination);
  source.start();
  const mono = await mixer.startRendering();
  return { blob: encodeWav(mono.getChannelData(0)), mimeType: 'audio/wav', durationSeconds: mono.duration };
}

function encodeWav(samples: Float32Array): Blob {
  const wav = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (offset: number, label: string) => {
    for (let i = 0; i < label.length; i++) wav.setUint8(offset + i, label.charCodeAt(i));
  };

  tag(0, 'RIFF');
  wav.setUint32(4, wav.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, SAMPLE_RATE, true);
  wav.setUint32(28, SAMPLE_RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  tag(36, 'data');
  wav.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    wav.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true);
  }
  return new Blob([wav.buffer], { type: 'audio/wav' });
}

export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de audio.'));
    reader.readAsDataURL(blob);
  });
}
