import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { AudioLines, Check, ChevronDown, CircleAlert, Copy, Download, FileAudio, FileText, LoaderCircle, LockKeyhole, Moon, SlidersHorizontal, Sun, UploadCloud, X } from 'lucide-react';
import { getApiKey } from './lib/apiKey';
import { AUDIO_ACCEPT, estimateDuration, isAudio, MB, prepareAudio } from './lib/audio';
import { downloadFormats, parseMarkdown, toPlainText, type Block, type ExportFormat, type Inline } from './lib/exporters';
import { transcribe, type Progress } from './lib/gemini';
import { loadModelConfig, type ModelConfig, type ModelOption } from './lib/modelConfig';
import { buildPrompt, type RewriteOptions } from './lib/prompt';

const rewriteLabels: { key: keyof RewriteOptions; label: string }[] = [
  { key: 'removeFillers', label: 'Quitar muletillas y repeticiones' },
  { key: 'paragraphs', label: 'Organizar en párrafos limpios' },
  { key: 'headings', label: 'Añadir títulos y subtítulos' },
  { key: 'literal', label: 'Transcripción exacta literal' },
];

const formats: { id: ExportFormat; label: string }[] = [
  { id: 'docx', label: 'Word' }, { id: 'md', label: 'Markdown' }, { id: 'txt', label: 'Texto plano' },
];

const phaseLabels = {
  preparing: 'Preparando audio', uploading: 'Subiendo audio',
  generating: 'Transcribiendo y reescribiendo', done: 'Listo',
};

const numberFormat = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const missingKey = 'Falta configurar la clave de Gemini para poder transcribir el audio.';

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
  const [config, setConfig] = useState<ModelConfig | null>(null);
  const [override, setOverride] = useState<ModelOption | null>(null);
  const [showModels, setShowModels] = useState(() => window.location.hash === '#modelos');
  const [keyAvailable, setKeyAvailable] = useState<boolean | null>(null);
  const [configError, setConfigError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [metadata, setMetadata] = useState<{ file: File; duration: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [rewrite, setRewrite] = useState<RewriteOptions>({ removeFillers: true, paragraphs: true, headings: true, literal: false });
  const [title, setTitle] = useState('');
  const [terms, setTerms] = useState('');
  const [selected, setSelected] = useState<ExportFormat[]>(['docx']);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{ markdown: string; title: string; file: File; cleanupFailed: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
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
    void loadModelConfig().then(setConfig, () => setConfigError('No se pudo cargar la configuración del modelo. Recarga la página para volver a intentarlo.'));
    void getApiKey().then((key) => setKeyAvailable(Boolean(key)));
    const updateHash = () => setShowModels(window.location.hash === '#modelos');
    window.addEventListener('hashchange', updateHash);
    return () => window.removeEventListener('hashchange', updateHash);
  }, []);

  useEffect(() => {
    if (!file) return;
    let active = true;
    void estimateDuration(file).then((value) => {
      if (active) setMetadata({ file, duration: value });
    }, () => {
      if (active) setMetadata({ file, duration: null });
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

  async function generate() {
    if (!file || !config || busy || !keyAvailable) return;
    setProgress({ phase: 'preparing' });
    setError('');
    setExportError('');
    setCopied(false);
    const documentTitle = title.trim();
    try {
      const key = await getApiKey();
      if (!key) throw new Error(missingKey);
      const audio = await prepareAudio(file, duration);
      const model = config.modelos[override ?? config.opcion].id;
      const generated = await transcribe(audio, model, key, buildPrompt(rewrite, documentTitle, terms), setProgress);
      setResult({ ...generated, title: documentTitle, file });
    } catch (issue) {
      setProgress(null);
      setError(issue instanceof Error ? issue.message : 'No se pudo completar la transcripción.');
    }
  }

  async function download(requested: ExportFormat[]) {
    if (!result || !requested.length || exporting) return;
    setExportError('');
    setExporting(true);
    try {
      await downloadFormats(requested, result.markdown, blocks, result.title, result.file.name);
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

  const progressLabel = progress?.phase === 'uploading' && progress.processing
    ? 'Preparando audio en Gemini'
    : progress && phaseLabels[progress.phase];

  return <>
    <header className="site-header">
      <div className="shell header-inner">
        <div className="brand"><span className="brand-icon"><AudioLines size={22} /></span>Transcripción</div>
        <button type="button" className="icon-button theme-toggle" aria-label={themeAction} title={themeAction} onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
        </button>
      </div>
    </header>

    <main className="shell">
      <div className="intro">
        <h1>Transcripción<span>.</span></h1>
        <p>Audio a texto limpio y bien estructurado</p>
      </div>

      {showModels && config && <aside className="model-panel">
        <label htmlFor="model">Modelo para esta sesión</label>
        <select id="model" value={override ?? config.opcion} disabled={busy}
          onChange={(event) => setOverride(Number(event.target.value) as ModelOption)}>
          {Object.entries(config.modelos).map(([id, model]) => <option key={id} value={id}>{model.nombre}</option>)}
        </select>
      </aside>}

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
                <input id="title" type="text" value={title} onChange={(event) => setTitle(event.target.value)} />
                <label htmlFor="terms">Nombres propios o términos clave (opcional)</label>
                <textarea id="terms" rows={2} placeholder="Personas, lugares o términos especializados" value={terms} onChange={(event) => setTerms(event.target.value)} />
              </fieldset>
            </details>

            {(error || configError || keyAvailable === false) && <p className="message error" role="alert"><CircleAlert size={18} /><span>{error || configError || missingKey}</span></p>}
            <button type="button" className="primary generate" onClick={() => void generate()} disabled={!file || !config || !keyAvailable || busy}>
              {busy ? <LoaderCircle size={19} className="spin" /> : <AudioLines size={19} />}
              {busy ? 'Procesando audio…' : 'Transcribir audio'}
            </button>
          </section>
          <p className="privacy"><LockKeyhole size={15} /> El audio se envía a Gemini para procesarlo.</p>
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
              <p className="document-stats">{numberFormat.format(wordCount)} {wordCount === 1 ? 'palabra' : 'palabras'}{duration !== null && <> · Aprox. {formatDuration(duration)} de audio</>}</p>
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
  </>;
}
