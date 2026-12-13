import type { ModelOption } from './modelConfig';
import type { InvitationAccess, Provider } from './providers';

export interface AppConfig {
  scriptUrl: string;
  sheetUrl: string;
  renderUrl: string;
}

interface PublicConfig {
  modelOption: ModelOption;
  modelId: string;
}

export interface AccessWord {
  word: string;
  active: boolean;
  note: string;
  createdAt: string;
  inviteCode: string;
}

export interface InvitedMember {
  id: string;
  word: string;
  name: string;
  createdAt: string;
  revoked: boolean;
}

interface SharedKey {
  id: string;
  label: string;
  provider: Provider;
  maskedKey: string;
  active: boolean;
  createdAt: string;
}

interface PeriodStats {
  users: number;
  transcriptions: number;
  downloads: number;
}

export interface AdminStatus extends PublicConfig {
  sheetUrl: string;
  words: AccessWord[];
  apiKeys: SharedKey[];
  members: InvitedMember[];
  stats: {
    totalUsers: number;
    totalTranscriptions: number;
    totalDownloads: number;
    last7Days: PeriodStats;
    byWord: (PeriodStats & { word: string; last7Days: PeriodStats })[];
  };
}

export interface Usage {
  event: 'instalacion' | 'transcripcion' | 'descarga';
  deviceId: string;
  word?: string;
  provider: Provider;
  model: string;
  detail?: string;
  accessToken?: string;
  jobId?: string;
}

const SCRIPT_URL_PATTERN = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;

export class BackendError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export async function loadAppConfig() {
  const empty: AppConfig = { scriptUrl: '', sheetUrl: '', renderUrl: '' };
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}config-app.json`, {
      cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return empty;
    const config: { scriptUrl?: unknown; sheetUrl?: unknown; renderUrl?: unknown } | null = await response.json();
    return {
      scriptUrl: typeof config?.scriptUrl === 'string' ? config.scriptUrl.trim() : '',
      sheetUrl: typeof config?.sheetUrl === 'string' ? config.sheetUrl.trim() : '',
      renderUrl: typeof config?.renderUrl === 'string' ? config.renderUrl.trim() : '',
    };
  } catch {
    return empty;
  }
}

export class Backend {
  constructor(readonly config: AppConfig) {}

  private async post<T>(action: string, payload: object = {}, keepalive = false): Promise<T> {
    if (!this.config.scriptUrl) throw new BackendError('El servicio de invitaciones y administración aún no está configurado.', 'not_configured');
    if (!SCRIPT_URL_PATTERN.test(this.config.scriptUrl)) throw new BackendError('La dirección del servicio de invitaciones (scriptUrl) no es válida. Corrige config-app.json.', 'invalid_config');
    let response: Response;
    let result: ({ ok: true } & T) | { ok: false; code?: string; error?: string };
    try {
      response = await fetch(this.config.scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, ...payload }),
        cache: 'no-store',
        keepalive,
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error();
      result = await response.json();
    } catch {
      throw new BackendError('No se pudo conectar con Apps Script. Inténtalo de nuevo.', 'connection');
    }
    if (result?.ok === true) return result;
    throw new BackendError(result?.error || 'Apps Script no pudo completar la operación.', result?.code || 'backend_error');
  }

  publicConfig() {
    return this.post<PublicConfig>('public_config');
  }

  async redeem(word: string, inviteCode: string, accessToken: string, deviceId: string, name: string): Promise<InvitationAccess> {
    const result = await this.post<{ word: string; memberId: string; name: string }>(
      'redeem_secure', { word, inviteCode, accessToken, deviceId, name },
    );
    if (result.word !== word || typeof result.memberId !== 'string' || typeof result.name !== 'string') {
      throw new BackendError('El servicio devolvió datos de invitación no válidos.', 'backend_error');
    }
    return { source: 'invitation', provider: 'gemini', word, token: accessToken, memberId: result.memberId, name: result.name };
  }

  log(usage: Usage) {
    if (this.config.scriptUrl) void this.post('log', usage, true).catch(() => undefined);
  }

  adminStatus(password: string) {
    return this.post<AdminStatus>('admin_status', { password });
  }

  upsertWord(password: string, word: Pick<AccessWord, 'word' | 'active' | 'note'>) {
    return this.post('admin_upsert_word', { password, ...word });
  }

  setMember(password: string, memberId: string, revoked: boolean) {
    return this.post('admin_set_member', { password, memberId, revoked });
  }

  deleteKey(password: string, id: string) {
    return this.post('admin_delete_key', { password, id });
  }

  setModel(password: string, option: ModelOption) {
    return this.post('admin_set_model', { password, option });
  }
}
