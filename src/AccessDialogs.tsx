import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { Backend, BackendError, type AccessWord, type AdminStatus } from './lib/backend';
import type { ModelOption } from './lib/modelConfig';
import { detectProvider, normalizeWord, providerNames, type Access } from './lib/providers';
import { appUrl, copyLink, readLastWord, saveLastWord } from './lib/share';

function Modal({ title, wide, close, children }: { title: string; wide?: boolean; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className={`modal${wide ? ' modal-wide' : ''}`} aria-labelledby="modal-heading"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="modal-header">
      <h2 id="modal-heading">{title}</h2>
      <button type="button" className="icon-button" aria-label="Cerrar" onClick={close}><X size={19} /></button>
    </div>
    {children}
  </dialog>;
}

function ErrorMessage({ text }: { text: string }) {
  return text && <p className="message error" role="alert"><CircleAlert size={18} /><span>{text}</span></p>;
}

export function HelpDialog({ close }: { close: () => void }) {
  return <Modal title="Ayuda" close={close}>
    <div className="help-content">
      <ol className="help-steps">
        <li><strong>Sube tu audio:</strong> arrastra o selecciona un archivo MP3, nota de voz (M4A, OGG, OPUS, WAV, WebM, AAC o FLAC). Funciona tanto en móvil como en ordenador.</li>
        <li><strong>Elige el estilo:</strong> marca las casillas para quitar muletillas, organizar en párrafos o añadir títulos, o elige <em>Transcripción exacta literal</em>. En <em>Contexto opcional</em> puedes añadir nombres propios o términos clave para mejorar la precisión.</li>
        <li><strong>Descarga o copia:</strong> revisa el texto en la vista previa y descárgalo en Word (<code>.docx</code>), PDF (<code>.pdf</code>), Markdown (<code>.md</code>) o texto plano (<code>.txt</code>), o cópialo al portapapeles.</li>
        <li><strong>Clave propia:</strong> si no tienes una invitación activa, puedes usar tu propia clave API de Gemini, Groq, OpenAI u OpenRouter desde el icono de <em>Configuración</em>.</li>
        <li><strong>Enseñar datos:</strong> dentro de <em>Configuración</em> puedes activar esta casilla si quieres ver debajo de cada transcripción el consumo técnico de tokens y el coste aproximado en euros.</li>
      </ol>
      <section className="dedication" aria-labelledby="dedication-heading">
        <h3 id="dedication-heading">Dedicación</h3>
        <p>
          Que, gracias a las virtudes acumuladas,<br />
          todo el sufrimiento desaparezca de inmediato,<br />
          todos los seres disfruten de alegría y felicidad,<br />
          y el Dharma sagrado florezca sin cesar.
        </p>
      </section>
    </div>
  </Modal>;
}

export function SettingsDialog({ access, showMetrics, onToggleMetrics, close, save, clear }: {
  access: Access | null; showMetrics: boolean; onToggleMetrics: (value: boolean) => void;
  close: () => void; save: (key: string) => void; clear: () => void;
}) {
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const provider = detectProvider(key);
  const currentProvider = access && providerNames[access.provider];
  const status = access?.source === 'invitation' ? `Invitación activa · ${access.word} · ${currentProvider}`
    : access ? `${access.source === 'own' ? 'Clave propia' : 'Clave de desarrollo local'} · ${currentProvider}` : 'Sin clave API';

  function update(operation: () => void, message: string) {
    setError('');
    setNotice('');
    try {
      operation();
      setKey('');
      setNotice(message);
    } catch {
      setError('El navegador no pudo actualizar la clave guardada. Comprueba los permisos de almacenamiento.');
    }
  }

  return <Modal title="Configuración" close={close}>
    <p className="access-status">{status}</p>
    <form className="modal-form" onSubmit={(event) => {
      event.preventDefault();
      if (provider) update(() => save(key), 'Clave propia guardada.');
    }}>
      <label htmlFor="personal-key">Tu clave API</label>
      <input id="personal-key" type="password" autoComplete="off" spellCheck={false} value={key}
        onChange={(event) => { setKey(event.target.value); setNotice(''); }} />
      {key.trim() && <p className="field-note" aria-live="polite">
        {provider ? `Proveedor detectado · ${providerNames[provider]}` : 'Prefijo desconocido. Usa una clave de Gemini, Groq, OpenRouter u OpenAI.'}
      </p>}
      <div className="modal-actions">
        <button type="submit" className="primary" disabled={!provider}>Guardar clave</button>
        {access?.source === 'own' && <button type="button" className="secondary"
          onClick={() => update(clear, 'Clave propia borrada.')}>Borrar clave propia</button>}
      </div>
    </form>
    <div className="settings-divider" />
    <label className="check-row">
      <input type="checkbox" checked={showMetrics} onChange={(event) => onToggleMetrics(event.target.checked)} />
      <span>Enseñar datos</span>
    </label>
    <ErrorMessage text={error} />
    {notice && <p className="message notice" role="status">{notice}</p>}
  </Modal>;
}

const sections = ['Estadísticas', 'Palabras clave', 'Claves API', 'Modelo de Gemini'] as const;
const modelOptions: Record<ModelOption, string> = {
  1: 'gemini-4-hydrogen', 2: 'gemini-3.8-flash', 3: 'gemini-3.5-flash-lite', 4: 'gemini-4-neon',
};

function Statistics({ stats }: { stats: AdminStatus['stats'] }) {
  const metrics = [
    { label: 'Usuarios instalados', total: stats.totalUsers, week: stats.last7Days.users },
    { label: 'Transcripciones', total: stats.totalTranscriptions, week: stats.last7Days.transcriptions },
    { label: 'Descargas', total: stats.totalDownloads, week: stats.last7Days.downloads },
  ];
  return <>
    <div className="admin-metrics">
      {metrics.map(({ label, total, week }) => <div key={label}>
        <h3>{label}</h3>
        <strong>{total.toLocaleString('es')}</strong>
        <p>Últimos 7 días · {week.toLocaleString('es')}</p>
      </div>)}
    </div>
    <h3>Actividad por palabra clave</h3>
    <p className="field-note">Cada celda muestra el total y los últimos 7 días.</p>
    {stats.byWord.length ? <div className="admin-table" tabIndex={0} role="region" aria-label="Actividad por palabra clave">
      <table>
        <thead><tr><th scope="col">Palabra</th><th scope="col">Usuarios</th><th scope="col">Transcripciones</th><th scope="col">Descargas</th></tr></thead>
        <tbody>{stats.byWord.map(({ word, users, transcriptions, downloads, last7Days }) => <tr key={word}>
          <th scope="row">{word || 'Sin invitación'}</th>
          <td>{users} / {last7Days.users}</td>
          <td>{transcriptions} / {last7Days.transcriptions}</td>
          <td>{downloads} / {last7Days.downloads}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="field-note">Todavía no hay actividad por palabra clave.</p>}
  </>;
}

function sheetLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'docs.google.com' && url.pathname.startsWith('/spreadsheets/') ? url.href : null;
  } catch {
    return null;
  }
}

export function AdminDialog({ backend, close }: { backend: Backend | null; close: () => void }) {
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [section, setSection] = useState<(typeof sections)[number]>(sections[0]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [word, setWord] = useState('');
  const [note, setNote] = useState('');
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [activate, setActivate] = useState(false);
  const provider = detectProvider(key);
  const sheetUrl = sheetLink(backend?.config.sheetUrl ?? '') ?? sheetLink(status?.sheetUrl ?? '');

  async function update(mutation?: (server: Backend) => Promise<unknown>) {
    if (!backend || pending) return false;
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (mutation) await mutation(backend);
      const next = await backend.adminStatus(password);
      const lastWord = readLastWord();
      if (!next.words.some((entry) => entry.active && entry.word === lastWord)) {
        saveLastWord(next.words.find((entry) => entry.active)?.word);
      }
      setStatus(next);
      return true;
    } catch (issue) {
      if (issue instanceof BackendError && issue.code === 'unauthorized') {
        setStatus(null);
        setPassword('');
      }
      setError(issue instanceof Error ? issue.message : 'No se pudo completar la operación.');
      return false;
    } finally {
      setPending(false);
    }
  }

  function login(event: FormEvent) {
    event.preventDefault();
    if (password) void update();
  }

  function updateWord(entry: Pick<AccessWord, 'word' | 'note' | 'active'>) {
    const word = normalizeWord(entry.word);
    return update(async (server) => {
      await server.upsertWord(password, { ...entry, word });
      if (entry.active) saveLastWord(word);
      else if (readLastWord() === word) {
        saveLastWord(status?.words.find((item) => item.active && item.word !== word)?.word);
      }
    });
  }

  async function copyInvitation(value: string) {
    setPending(true);
    setNotice('');
    setError('');
    try {
      await copyLink(appUrl(value));
      saveLastWord(value);
      setNotice(`Enlace de «${value}» copiado.`);
    } catch {
      setError(`Copia este enlace de invitación manualmente: ${appUrl(value)}`);
    } finally {
      setPending(false);
    }
  }

  return <Modal title="Modo Desarrollador" wide={Boolean(status)} close={close}>
    {!status ? <>
      {backend && !backend.config.scriptUrl ? <ErrorMessage text="Configura la URL de Apps Script en config-app.json para acceder." />
        : <form className="modal-form" onSubmit={login}>
          <label htmlFor="master-password">Contraseña maestra</label>
          <input id="master-password" type="password" autoComplete="current-password" value={password}
            onChange={(event) => setPassword(event.target.value)} disabled={pending} required autoFocus />
          <button type="submit" className="primary" disabled={!backend || pending || !password}>
            {pending ? 'Verificando…' : 'Entrar'}
          </button>
        </form>}
    </> : <>
      <div className="admin-toolbar">
        <button type="button" className="link-button" disabled={pending} onClick={() => void update()}>Actualizar datos</button>
        {sheetUrl && <a className="link-button sheet-link" href={sheetUrl} target="_blank" rel="noopener noreferrer">Abrir Google Sheets</a>}
      </div>
      <nav className="admin-nav" aria-label="Secciones de administración">
        {sections.map((entry) => <button key={entry} type="button" className="secondary" aria-pressed={section === entry}
          onClick={() => { setSection(entry); setNotice(''); setError(''); }}>{entry}</button>)}
      </nav>
      <section className="admin-section" aria-label={section} aria-busy={pending}>
        {section === 'Estadísticas' && <Statistics stats={status.stats} />}
        {section === 'Palabras clave' && <>
          <form className="modal-form admin-form" onSubmit={async (event) => {
            event.preventDefault();
            if (await updateWord({ word, note, active: true })) {
              setWord('');
              setNote('');
            }
          }}>
            <label htmlFor="invite-word">Nueva palabra clave</label>
            <input id="invite-word" value={word} onChange={(event) => setWord(event.target.value)} maxLength={64} required />
            <label htmlFor="invite-note">Nota (opcional)</label>
            <input id="invite-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
            <button type="submit" className="primary" disabled={pending || !word.trim()}>Crear invitación</button>
          </form>
          <ul className="admin-records">{status.words.map((entry) => <li key={entry.word}>
            <div><strong>{entry.word}</strong><p>{entry.active ? 'Activa' : 'Cancelada'}{entry.note && ` · ${entry.note}`}</p></div>
            <div className="modal-actions">
              <button type="button" className="secondary" disabled={pending || !entry.active}
                onClick={() => void copyInvitation(entry.word)}>Copiar enlace</button>
              <button type="button" className="secondary" disabled={pending}
                onClick={() => void updateWord({ ...entry, active: !entry.active })}>
                {entry.active ? 'Cancelar' : 'Activar'}
              </button>
            </div>
          </li>)}</ul>
        </>}
        {section === 'Claves API' && <>
          <form className="modal-form admin-form" onSubmit={async (event) => {
            event.preventDefault();
            if (provider && await update((server) => server.upsertKey(password, { label, apiKey: key.trim(), active: activate }))) {
              setLabel('');
              setKey('');
              setActivate(false);
            }
          }}>
            <label htmlFor="key-label">Etiqueta de la clave</label>
            <input id="key-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={120} required />
            <label htmlFor="shared-key">Clave API compartida</label>
            <input id="shared-key" type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" spellCheck={false} required />
            {key.trim() && <p className="field-note" aria-live="polite">{provider ? `Proveedor detectado · ${providerNames[provider]}` : 'Prefijo de proveedor desconocido.'}</p>}
            <label className="check-row"><input type="checkbox" checked={activate} onChange={(event) => setActivate(event.target.checked)} /> Activar para nuevas instalaciones</label>
            <button type="submit" className="primary" disabled={pending || !label.trim() || !provider}>Añadir clave</button>
          </form>
          <ul className="admin-records">{status.apiKeys.map((entry) => <li key={entry.id}>
            <div><strong>{entry.label}</strong><p>{providerNames[entry.provider]} · {entry.maskedKey} · {entry.active ? 'Activa' : 'Inactiva'}</p></div>
            <div className="modal-actions">
              <button type="button" className="secondary" disabled={pending}
                onClick={() => void update((server) => server.upsertKey(password, { id: entry.id, label: entry.label, active: !entry.active }))}>
                {entry.active ? 'Desactivar' : 'Activar'}
              </button>
              <button type="button" className="secondary" disabled={pending} onClick={() => {
                if (window.confirm(`¿Eliminar la clave «${entry.label}» de la hoja?`)) {
                  void update((server) => server.deleteKey(password, entry.id));
                }
              }}>Eliminar</button>
            </div>
          </li>)}</ul>
        </>}
        {section === 'Modelo de Gemini' && <div className="modal-form admin-form">
          <label htmlFor="active-model">Modelo activo de Gemini</label>
          <select id="active-model" value={status.modelOption} disabled={pending}
            onChange={(event) => {
              const option = Number(event.target.value) as ModelOption;
              void update((server) => server.setModel(password, option));
            }}>
            {Object.entries(modelOptions).map(([option, name]) => <option key={option} value={option}>{name}</option>)}
          </select>
          <p className="field-note">En uso · {status.modelId}</p>
        </div>}
      </section>
    </>}
    <ErrorMessage text={error} />
    {notice && <p className="message notice" role="status">{notice}</p>}
  </Modal>;
}
