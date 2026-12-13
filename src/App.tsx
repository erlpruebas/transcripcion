import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { AudioLines, Check, ChevronDown, CircleAlert, Copy, Download, FileAudio, FileText, HelpCircle, LoaderCircle, LockKeyhole, Moon, Settings, Share2, SlidersHorizontal, Sun, UploadCloud, X } from 'lucide-react';
import { AdminDialog, HelpDialog, SettingsDialog } from './AccessDialogs';
import { AUDIO_ACCEPT, AUDIO_SIZE_LIMITS, audioMimeType, estimateDuration, isAudio, MB, prepareAudio } from './lib/audio';
import { Backend, BackendError, loadAppConfig, type Usage } from './lib/backend';
import { downloadFormats, parseMarkdown, toPlainText, type Block, type ExportFormat, type Inline } from './lib/exporters';
import { loadModelConfig } from './lib/modelConfig';
import {
  clearInvitation, clearOwnAccess, developmentAccess, getDeviceId, providerNames, readInvitation, readOwnAccess,
  saveInvitation, saveOwnAccess, transcribe, type Progress, type UsageMetrics,
} from './lib/providers';
import type { RewriteOptions } from './lib/prompt';
import { RenderError } from './lib/render';
import { appUrl, copyLink, invitationFromUrl, readLastInvitation, saveLastInvitation } from './lib/share';

const rewriteLabels: { key: keyof RewriteOptions; label: string }[] = [
  { key: 'removeFillers', label: 'Quitar muletillas y repeticiones' },
  { key: 'paragraphs', label: 'Organizar en párrafos limpios' },
  { key: 'headings', label: 'Añadir títulos y subtítulos' },
  { key: 'literal', label: 'Transcripción exacta literal' },
];

const formats: { id: ExportFormat; label: string }[] = [
  { id: 'docx', label: 'Word' }, { id: 'pdf', label: 'PDF' },
  { id: 'md', label: 'Markdown' }, { id: 'txt', label: 'Texto plano' },
];

const phaseLabels = {
  preparing: 'Preparando audio', uploading: 'Subiendo audio',
  generating: 'Transcribiendo y reescribiendo', done: 'Listo',
};

const numberFormat = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const euroFormat = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const smallEuroFormat = new Intl.NumberFormat('es-ES', {
  style: 'currency', currency: 'EUR', minimumFractionDigits: 3, maximumFractionDigits: 3,
});
const missingKey = 'Añade una clave API en Configuración para transcribir el audio.';

function clearInvitationUrl() {
  const url = new URL(window.location.href);
  url.searchParams.delete('acceso');
  if (url.hash !== '#admin') url.hash = '';
  window.history.replaceState(window.history.state, '', url);
}

type Theme = 'light' | 'dark';

const themeKey = 'reescritor-theme';
const systemThemeQuery = '(prefers-color-scheme: dark)';

function readThemePreference(): Theme | null {
  try {
    const saved = window.localStorage.getItem(themeKey);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const remainder = total % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`, (remainder || !total) && `${remainder} s`]
    .filter(Boolean).join(' ');
}

function formatSize(bytes: number): string {
  return bytes >= MB ? `${numberFormat.format(bytes / MB)} MB` : `${numberFormat.format(bytes / 1024)} KB`;
}

function formatUsage({ inputTokens, outputTokens, totalTokens, estimatedCostEur }: UsageMetrics): string {
  const count = (value?: number) => value === undefined ? '—' : numberFormat.format(value);
  const tokens = inputTokens === undefined && outputTokens === undefined && totalTokens === undefined
    ? 'Tokens no disponibles'
    : `Tokens: ${count(totalTokens)} total (${count(inputTokens)} entrada / ${count(outputTokens)} salida)`;
  if (estimatedCostEur === undefined) return `${tokens} · Coste no disponible`;
  if (estimatedCostEur > 0 && estimatedCostEur < 0.0005) {
    return `${tokens} · Coste aprox. < ${smallEuroFormat.format(0.001)}`;
  }
  if (estimatedCostEur > 0 && estimatedCostEur < 0.01) {
    const threshold = `< ${euroFormat.format(0.01)}`;
    const amount = estimatedCostEur < 0.0095 ? ` (${smallEuroFormat.format(estimatedCostEur)})` : '';
    return `${tokens} · Coste aprox. ${threshold}${amount}`;
  }
  return `${tokens} · Coste aprox. ${euroFormat.format(estimatedCostEur)}`;
}

function renderRuns(runs: Inline[]) {
  return runs.map(({ text, bold, italic }, i) => <span key={i}>
    {bold ? <strong>{italic ? <em>{text}</em> : text}</strong> : italic ? <em>{text}</em> : text}
  </span>);
}

function Preview({ blocks }: { blocks: Block[] }) {
  return <article className="document" aria-label="Vista previa de la transcripción">
    {blocks.map((block, i) => {
      if (block.kind === 'list') return <ul key={i}>{block.items.map((item, j) => <li key={j}>{renderRuns(item)}</li>)}</ul>;
      if (block.kind === 'paragraph') return <p key={i}>{renderRuns(block.runs)}</p>;
      const Heading = block.level === 1 ? 'h3' : block.level === 2 ? 'h4' : 'h5';
      return <Heading key={i} className={`document-heading-${block.level}`}>{renderRuns(block.runs)}</Heading>;
    })}
  </article>;
}

export default function App() {
  const [themePreference, setThemePreference] = useState(readThemePreference);
  const [systemTheme, setSystemTheme] = useState<Theme>(() =>
    window.matchMedia(systemThemeQuery).matches ? 'dark' : 'light');
  const theme = themePreference ?? systemTheme;
  const themeAction = theme === 'dark' ? 'Activar tema claro' : 'Activar tema oscuro';
  const [backend, setBackend] = useState<Backend | null>(null);
  const [ownAccess, setOwnAccess] = useState(readOwnAccess);
  const [invitation, setInvitation] = useState(() => readInvitation());
  const [showMetrics, setShowMetrics] = useState(() => {
    try { return window.localStorage.getItem('transcripcion-ensenar-datos') === '1'; } catch { return false; }
  });
  const [dialog, setDialog] = useState<'admin' | 'settings' | 'help' | null>(() => window.location.hash === '#admin' ? 'admin' : null);
  const [link, setLink] = useState(invitationFromUrl);
  const [name, setName] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [invitationNotice, setInvitationNotice] = useState('');
  const pendingToken = useRef<{ word: string; token: string } | null>(null);
  const [shareNotice, setShareNotice] = useState('');
  const [manualShare, setManualShare] = useState('');
  const access = ownAccess ?? invitation ?? developmentAccess();
  const [file, setFile] = useState<File | null>(null);
  const [metadata, setMetadata] = useState<{ file: File; duration: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [rewrite, setRewrite] = useState<RewriteOptions>({ removeFillers: true, paragraphs: true, headings: true, literal: false });
  const [title, setTitle] = useState('');
  const [terms, setTerms] = useState('');
  const [selected, setSelected] = useState<ExportFormat[]>(['docx']);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState('');
  const [invitationRevoked, setInvitationRevoked] = useState(false);
  const [exportError, setExportError] = useState('');
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{
    markdown: string; title: string; file: File; cleanupFailed: boolean; metrics: UsageMetrics;
    usage: Omit<Usage, 'event' | 'detail'>;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const durationRequest = useRef<{ file: File; promise: Promise<number | null> } | null>(null);
  const dragDepth = useRef(0);
  const brandClicks = useRef({ count: 0, last: 0 });
  const busy = progress !== null && progress.phase !== 'done';
  const blocks = useMemo(() => result ? parseMarkdown(result.markdown) : [], [result]);
  const plainText = useMemo(() => toPlainText(blocks), [blocks]);
  const wordCount = plainText.trim() ? plainText.trim().split(/\s+/u).length : 0;
  const duration = metadata?.file === file ? metadata?.duration ?? null : null;

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColor) themeColor.content = getComputedStyle(root).backgroundColor;
  }, [theme]);

  useEffect(() => {
    if (themePreference !== null) return;
    const query = window.matchMedia(systemThemeQuery);
    const updateTheme = () => setSystemTheme(query.matches ? 'dark' : 'light');
    query.addEventListener('change', updateTheme);
    updateTheme();
    return () => query.removeEventListener('change', updateTheme);
  }, [themePreference]);

  useEffect(() => {
    let active = true;
    const incoming = invitationFromUrl();
    const existing = incoming && (readInvitation(incoming.word) ?? readInvitation());
    if (incoming && existing?.word === incoming.word) {
      setInvitation(existing);
      try { saveInvitation(existing); } catch { /* el acceso sigue activo en esta sesión */ }
      setLink(undefined);
      clearInvitationUrl();
    } else if (!incoming && (new URLSearchParams(location.search).has('acceso') || location.hash === '#enlace-antiguo')) {
      setInvitationNotice('Este enlace es antiguo o está incompleto. Pide una invitación actualizada.');
      clearInvitationUrl();
    }
    void loadAppConfig().catch(() => ({ scriptUrl: '', sheetUrl: '', renderUrl: '' })).then((config) => {
      if (active) setBackend(new Backend(config));
    });
    const updateHash = () => {
      if (window.location.hash === '#admin') setDialog('admin');
      else setDialog((current) => current === 'admin' ? null : current);
    };
    window.addEventListener('hashchange', updateHash);
    return () => {
      active = false;
      window.removeEventListener('hashchange', updateHash);
    };
  }, []);

  async function register(event: FormEvent) {
    event.preventDefault();
    if (!backend || !link || !name.trim() || redeeming) return;
    setRedeeming(true);
    setInvitationNotice('');
    try {
      const { word, inviteCode } = link;
      const storageKey = 'transcripcion-registro-pendiente:' + word;
      let token = pendingToken.current?.word === word ? pendingToken.current.token : '';
      try { token ||= localStorage.getItem(storageKey) ?? ''; } catch { /* mantiene el token en memoria */ }
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        token = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      }
      pendingToken.current = { word, token };
      try { localStorage.setItem(storageKey, token); } catch { /* mantiene el token en memoria */ }
      const redeemed = await backend.redeem(word, inviteCode, token, getDeviceId(), name.trim());
      setInvitation(redeemed);
      setLink(undefined);
      saveLastInvitation(link);
      clearInvitationUrl();
      setInvitationNotice('Invitación activada.');
      try {
        saveInvitation(redeemed);
        localStorage.removeItem(storageKey);
      } catch {
        setInvitationNotice('Invitación activa durante esta sesión. Abre el enlace en una pestaña normal para conservar el acceso.');
      }
    } catch (issue) {
      const message = issue instanceof Error ? issue.message : 'No se pudo activar la invitación.';
      setInvitationNotice(message);
      if (issue instanceof BackendError && ['inactive_invitation', 'invalid_invitation', 'revoked'].includes(issue.code)) {
        setLink(undefined);
        clearInvitationUrl();
      }
    } finally { setRedeeming(false); }
  }

  useEffect(() => {
    if (!file) return;
    let active = true;
    const promise = estimateDuration(file).catch(() => null);
    durationRequest.current = { file, promise };
    void promise.then((value) => {
      if (active) setMetadata({ file, duration: value });
    });
    return () => { active = false; };
  }, [file]);

  function chooseFile(next: File | null) {
    if (busy) return;
    if (next && (!isAudio(next) || !next.size)) {
      setError('Selecciona un archivo de audio válido y con contenido.');
      return;
    }
    setFile(next);
    setMetadata(null);
    setProgress(null);
    setResult(null);
    setError('');
    setExportError('');
    setCopied(false);
  }

  function dropFile(event: DragEvent) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped) chooseFile(dropped);
  }

  function removeSavedInvitation(word?: string) {
    const revokedWord = word ?? invitation?.word;
    clearInvitation(revokedWord);
    setInvitation(null);
    setInvitationRevoked(false);
    setError('');
    const last = readLastInvitation();
    if (last && revokedWord && last.word === revokedWord) setLink(last);
    else if (revokedWord) setInvitationNotice('Invitación guardada quitada. Puedes registrarte de nuevo con un enlace de invitación o usar tu clave propia.');
  }

  async function generate() {
    if (!file || busy || !access || redeeming) return;
    setProgress({ phase: 'preparing' });
    setError('');
    setExportError('');
    setCopied(false);
    setInvitationRevoked(false);
    const documentTitle = title.trim();
    try {
      let model = '';
      if (access.provider === 'gemini' && access.source !== 'invitation') {
        const remote = backend?.config.scriptUrl ? await backend.publicConfig().catch(() => null) : null;
        model = remote?.modelId || '';
        if (!model) {
          const local = await loadModelConfig();
          model = local.modelos[local.opcion].id;
        }
      }
      const request = durationRequest.current;
      const audioDuration = access.provider === 'openai' && duration === null && request?.file === file
        ? await request.promise
        : duration;
      let audio;
      if (access.source === 'invitation') {
        if (!isAudio(file)) throw new Error('Selecciona un archivo de audio válido.');
        if (file.size > AUDIO_SIZE_LIMITS.invitation) throw new Error('El audio supera el límite de 2 GB admitido con invitación. Divide el archivo en partes más cortas.');
        const mimeType = audioMimeType(file);
        if (!mimeType.startsWith('audio/')) throw new Error('Selecciona un archivo de audio válido.');
        audio = { blob: file, mimeType, durationSeconds: duration ?? undefined };
      } else {
        audio = await prepareAudio(file, audioDuration);
      }
      const generated = await transcribe(audio, access, model, rewrite, documentTitle, terms, setProgress, backend?.config.renderUrl);
      const usage = {
        deviceId: getDeviceId(), provider: access.provider, model: generated.model,
        word: access.source === 'invitation' ? access.word : undefined,
        accessToken: access.source === 'invitation' ? access.token : undefined,
        jobId: generated.jobId,
      };
      setResult({ ...generated, title: documentTitle, file, usage });
      const detail = [
        audio.durationSeconds === undefined ? '' : `${Math.round(audio.durationSeconds)} s`,
        formatUsage(generated.metrics),
      ].filter(Boolean).join(' · ');
      if (access.source !== 'invitation') backend?.log({ ...usage, event: 'transcripcion', detail });
    } catch (issue) {
      setProgress(null);
      setError(issue instanceof Error ? issue.message : 'No se pudo completar la transcripción.');
      if (issue instanceof RenderError && issue.status === 401) setInvitationRevoked(true);
    }
  }

  async function download(requested: ExportFormat[]) {
    if (!result || !requested.length || exporting) return;
    setExportError('');
    setExporting(true);
    try {
      await downloadFormats(requested, result.markdown, blocks, result.title, result.file.name);
      for (const format of requested) backend?.log({ ...result.usage, event: 'descarga', detail: `.${format}` });
    } catch {
      setExportError('No se pudo preparar la descarga. Inténtalo de nuevo.');
    } finally {
      setExporting(false);
    }
  }

  async function copyText() {
    setExportError('');
    try {
      await navigator.clipboard.writeText(plainText);
      setCopied(true);
    } catch {
      setExportError('No se pudo copiar. Puedes seleccionar el texto de la vista previa para copiarlo manualmente.');
    }
  }

  function toggleFormat(id: ExportFormat) {
    setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
    try {
      window.localStorage.setItem(themeKey, next);
    } catch {
      // La selección sigue activa durante esta sesión.
    }
  }

  async function shareApp() {
    const url = appUrl(link ?? readLastInvitation());
    setShareNotice('');
    setManualShare('');
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Transcripción', url });
        return;
      } catch (issue) {
        if (issue instanceof Error && issue.name === 'AbortError') return;
      }
    }
    try {
      await copyLink(url);
      setShareNotice('Enlace copiado.');
    } catch {
      setManualShare(url);
    }
  }

  function clickBrand() {
    const now = Date.now();
    const count = now - brandClicks.current.last < 1500 ? brandClicks.current.count + 1 : 1;
    brandClicks.current = { count: count === 5 ? 0 : count, last: now };
    if (count === 5) setDialog('admin');
  }

  function closeDialog() {
    if (window.location.hash === '#admin') {
      const url = new URL(window.location.href);
      url.hash = '';
      window.history.replaceState(window.history.state, '', url);
    }
    setDialog(null);
  }

  const progressLabel = progress?.phase === 'uploading' && progress.processing
    ? 'Preparando audio en Gemini'
    : progress && phaseLabels[progress.phase];

  const revokedNotice = invitationRevoked ? createElement('section', { className: 'card settings page-message', 'aria-label': 'Invitación revocada' },
    createElement('p', { className: 'message error', role: 'alert' }, 'Este acceso ya no es válido. Puede que quien te invitó haya revocado tu registro: espera y reinténtalo si restaura tu acceso, o quita la invitación guardada para registrarte de nuevo con un enlace o usar tu clave propia.'),
    createElement('div', { className: 'modal-actions' },
      createElement('button', { type: 'button', className: 'secondary', onClick: () => { setInvitationRevoked(false); void generate(); } }, 'Esperar y reintentar'),
      createElement('button', { type: 'button', className: 'secondary', onClick: () => removeSavedInvitation() }, 'Quitar invitación guardada'))) : null;

  return <>
    <header className="site-header">
      <div className="shell header-inner">
        <button type="button" className="brand" onClick={clickBrand}><span className="brand-icon"><AudioLines size={22} aria-hidden="true" /></span>Transcripción</button>
        <div className="header-actions">
          <button type="button" className="icon-button header-button share-button" aria-label="Compartir" title="Compartir" onClick={() => void shareApp()}>
            <Share2 size={18} aria-hidden="true" /><span>Compartir</span>
          </button>
          <button type="button" className="icon-button header-button" aria-label="Ayuda" title="Ayuda"
            onClick={() => setDialog('help')}><HelpCircle size={19} aria-hidden="true" /></button>
          <button type="button" className="icon-button header-button" aria-label="Configuración" title="Configuración"
            onClick={() => setDialog('settings')}><Settings size={19} aria-hidden="true" /></button>
          <button type="button" className="icon-button header-button" aria-label={themeAction} title={themeAction} onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>

    <main className="shell">
      <div className="intro">
        <h1>Transcripción<span>.</span></h1>
        <p>Audio a texto limpio y bien estructurado</p>
      </div>

      {link && <section className="card settings page-message" aria-label="Registro con invitación">
        <form className="modal-form" onSubmit={(event) => void register(event)}>
          <label htmlFor="invited-name">Tu nombre</label>
          <input id="invited-name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" maxLength={80} required />
          <button type="submit" className="primary" disabled={!backend || redeeming || !name.trim()}>
            {redeeming ? 'Comprobando invitación…' : 'Registrarme con la invitación'}
          </button>
        </form>
      </section>}
      {invitationNotice && <p className="message notice page-message" role="status">{invitationNotice}</p>}
      {revokedNotice}
      {(shareNotice || manualShare) && <p className="message notice page-message" role="status">
        {manualShare ? <span>Copia este enlace para compartir <a href={manualShare}>{manualShare}</a></span> : shareNotice}
      </p>}

      <div className="workspace">
        <div className="input-column">
          <section className="card settings" aria-labelledby="audio-title">
            <div className="section-title">
              <span className="section-icon"><UploadCloud size={19} /></span>
              <div><h2 id="audio-title">Archivo de audio</h2><p>Selecciona el audio que quieres transcribir.</p></div>
            </div>

            <div className={`drop-zone${dragging ? ' dragging' : ''}${file ? ' has-file' : ''}`}
              onDragEnter={(event) => { event.preventDefault(); if (!busy) { dragDepth.current++; setDragging(true); } }}
              onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; }}
              onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
              onDrop={dropFile}>
              <input ref={fileInput} type="file" accept={AUDIO_ACCEPT} hidden disabled={busy} onChange={(event) => {
                chooseFile(event.target.files?.[0] ?? null);
                event.target.value = '';
              }} />
              {file ? <div className="file-row">
                <FileAudio size={23} className="file-icon" />
                <div className="file-info">
                  <strong title={file.name}>{file.name}</strong>
                  <span>{formatSize(file.size)} · {duration !== null ? `Aprox. ${formatDuration(duration)}` : metadata ? 'Duración no disponible' : 'Calculando duración…'}</span>
                  <button type="button" className="link-button" disabled={busy} onClick={() => fileInput.current?.click()}>Cambiar archivo</button>
                </div>
                <button type="button" className="icon-button" aria-label="Quitar archivo" disabled={busy} onClick={() => chooseFile(null)}><X size={18} /></button>
              </div> : <button type="button" className="drop-button" disabled={busy} onClick={() => fileInput.current?.click()}>
                <span className="upload-icon"><UploadCloud size={24} /></span>
                <strong>Seleccionar archivo</strong>
                <span className="drop-hint">o arrastra el audio aquí</span>
                <span className="extensions">MP3, M4A, OGG, OPUS, WAV, WebM, AAC, FLAC</span>
              </button>}
            </div>

            <div className="settings-divider" />

            <fieldset disabled={busy} className="rewrite-options">
              <legend><SlidersHorizontal size={17} /> Opciones de reescritura</legend>
              {rewriteLabels.map(({ key, label }) => <label className={`check-row${key === 'literal' ? ' literal-row' : ''}`} key={key}>
                <input type="checkbox" checked={rewrite[key]} disabled={key !== 'literal' && rewrite.literal}
                  onChange={(event) => setRewrite({ ...rewrite, [key]: event.target.checked })} />
                <span>{label}</span>
              </label>)}
            </fieldset>

            <details className="context">
              <summary>Contexto opcional <ChevronDown size={17} /></summary>
              <fieldset disabled={busy} className="context-fields">
                <label htmlFor="title">Título del documento (opcional)</label>
                <input id="title" type="text" value={title} maxLength={access?.source === 'invitation' ? 300 : undefined}
                  onChange={(event) => setTitle(event.target.value)} />
                <label htmlFor="terms">Nombres propios o términos clave (opcional)</label>
                <textarea id="terms" rows={2} placeholder="Personas, lugares o términos especializados" value={terms}
                  maxLength={access?.source === 'invitation' ? 1500 : undefined} onChange={(event) => setTerms(event.target.value)} />
              </fieldset>
            </details>

            {(error || (!access && !link)) && <p className="message error" role="alert"><CircleAlert size={18} /><span>{error || missingKey}</span></p>}
            <button type="button" className="primary generate" onClick={() => void generate()} disabled={!file || !access || redeeming || busy}>
              {busy ? <LoaderCircle size={19} className="spin" /> : <AudioLines size={19} />}
              {busy ? 'Procesando audio…' : 'Transcribir audio'}
            </button>
          </section>
          {access && <p className="privacy"><LockKeyhole size={15} /> El audio se envía a {providerNames[access.provider]} para procesarlo.</p>}
        </div>

        <section className="card result-card" aria-labelledby="result-title" aria-busy={busy}>
          <div className="section-title result-header">
            <span className="section-icon"><FileText size={19} /></span>
            <div><h2 id="result-title">Resultado</h2><p>Vista previa de la transcripción</p></div>
            {result && !busy && <span className="ready"><Check size={15} /> Listo</span>}
          </div>

          <div className="result-body">
            {busy ? <div className="empty-state" role="status">
              <span className="empty-icon"><LoaderCircle className="spin" size={30} /></span>
              <h3>{progressLabel}</h3>
              {progress?.phase === 'uploading' && !progress.processing && progress.percent !== undefined
                ? <progress max={100} value={progress.percent} aria-label="Progreso de subida" />
                : <p>El tiempo de espera depende de la duración del audio.</p>}
            </div> : result ? <>
              <Preview blocks={blocks} />
              <p className="document-stats">
                {numberFormat.format(wordCount)} {wordCount === 1 ? 'palabra' : 'palabras'}
                {duration !== null && <> · Aprox. {formatDuration(duration)} de audio</>}
                {showMetrics && <>{' · '}{formatUsage(result.metrics)}</>}
              </p>
              {result.cleanupFailed && <p className="message notice" role="status"><CircleAlert size={18} /><span>No se pudo confirmar la eliminación de la copia temporal en Gemini.</span></p>}
            </> : <div className="empty-state">
              <span className="empty-icon"><FileText size={31} strokeWidth={1.4} /></span>
              <h3>Tu texto aparecerá aquí</h3>
              <p>Añade un archivo de audio y pulsa «Transcribir audio».</p>
            </div>}
          </div>

          <div className="export-area">
            <fieldset className="format-options">
              <legend>Formatos de descarga</legend>
              <div className="format-list">{formats.map(({ id, label }) => <label className="format-pill" key={id}>
                <input type="checkbox" checked={selected.includes(id)} onChange={() => toggleFormat(id)} />
                <span>{label} <small>.{id}</small></span>
              </label>)}</div>
            </fieldset>
            <div className="download-actions">
              <button type="button" className="primary" disabled={!result || busy || exporting || !selected.length} onClick={() => void download(selected)}>
                {exporting ? <LoaderCircle size={18} className="spin" /> : <Download size={18} />} Descargar seleccionados
              </button>
              <button type="button" className="secondary" disabled={!result || busy} onClick={() => void copyText()}>
                {copied ? <Check size={17} /> : <Copy size={17} />} {copied ? 'Copiado' : 'Copiar texto'}
              </button>
            </div>
            {result && <div className="individual-downloads">{formats.map(({ id, label }) => <button type="button" key={id}
              className="link-button" disabled={busy || exporting} aria-label={`Descargar ${label}`} onClick={() => void download([id])}>.{id}</button>)}</div>}
            {exportError && <p className="message error" role="alert"><CircleAlert size={18} /><span>{exportError}</span></p>}
          </div>
        </section>
      </div>
    </main>
    {dialog === 'help' && <HelpDialog close={closeDialog} />}
    {dialog === 'settings' && <SettingsDialog access={access} showMetrics={showMetrics}
      onToggleMetrics={(value) => {
        setShowMetrics(value);
        try { window.localStorage.setItem('transcripcion-ensenar-datos', value ? '1' : '0'); } catch { /* noop */ }
      }}
      close={closeDialog}
      save={(key) => setOwnAccess(saveOwnAccess(key))}
      clearInvitation={() => removeSavedInvitation()}
      clear={() => { clearOwnAccess(); setOwnAccess(null); }} />}
    {dialog === 'admin' && <AdminDialog backend={backend} close={closeDialog} />}
  </>;
}
