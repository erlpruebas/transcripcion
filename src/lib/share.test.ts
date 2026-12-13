import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appUrl, invitationFromUrl, readLastInvitation, saveLastInvitation } from './share';

const code43 = 'aB3-_'.repeat(9).slice(0, 43);
const base = 'https://erlpruebas.github.io/transcripcion/';

function setHref(href: string) {
  vi.stubGlobal('window', { location: { href } });
}

function installWorkingStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (data.has(key) ? (data.get(key) as string) : null),
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
  };
  vi.stubGlobal('localStorage', storage);
  return { storage, data };
}

beforeEach(() => {
  expect(code43).toHaveLength(43);
  installWorkingStorage();
  setHref(base);
  saveLastInvitation(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('invitationFromUrl', () => {
  it('lee ?acceso=<word>#invitacion=<43 chars> y normaliza la palabra', () => {
    setHref(`${base}?acceso=Grupo#invitacion=${code43}`);
    expect(invitationFromUrl()).toEqual({ word: 'grupo', inviteCode: code43 });
  });

  it.each([
    ['sin fragmento', `${base}?acceso=grupo`],
    ['sin acceso', `${base}#invitacion=${code43}`],
    ['sin código', `${base}?acceso=grupo#otro=${code43}`],
    ['código corto', `${base}?acceso=grupo#invitacion=${code43.slice(0, 42)}`],
    ['código largo', `${base}?acceso=grupo#invitacion=${code43}x`],
    ['código con carácter inválido', `${base}?acceso=grupo#invitacion=${code43.slice(0, 42)}+`],
    ['palabra inválida', `${base}?acceso=_grupo#invitacion=${code43}`],
    ['sin nada', base],
  ])('rechaza el enlace: %s', (_name, href) => {
    setHref(href);
    expect(invitationFromUrl()).toBeUndefined();
  });
});

describe('appUrl', () => {
  it('pone el código solo en el fragmento y nunca en la query', () => {
    setHref(`${base}?acceso=viejo&extra=1#invitacion=${'b'.repeat(43)}`);
    const url = new URL(appUrl({ word: 'grupo', inviteCode: code43 }));
    expect(url.searchParams.get('acceso')).toBe('grupo');
    expect(url.searchParams.get('invitacion')).toBeNull();
    expect(url.hash).toBe(`#invitacion=${code43}`);
    expect(url.href).not.toContain(`invitacion=${code43}&`);
    expect(url.href).not.toContain('extra=1');
  });

  it('sin invitación no añade acceso ni código', () => {
    setHref(`${base}?acceso=grupo#invitacion=${code43}`);
    const url = new URL(appUrl());
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
  });

  it('ignora una invitación con código mal formado', () => {
    setHref(base);
    const url = new URL(appUrl({ word: 'grupo', inviteCode: 'corto' }));
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
  });
});

describe('última invitación guardada', () => {
  it('persiste en localStorage cuando funciona', () => {
    saveLastInvitation({ word: 'grupo', inviteCode: code43 });
    expect(readLastInvitation()).toEqual({ word: 'grupo', inviteCode: code43 });
    saveLastInvitation(undefined);
    expect(readLastInvitation()).toBeUndefined();
  });

  it('usa el respaldo en memoria cuando localStorage lanza al guardar', () => {
    const invitation = { word: 'grupo', inviteCode: code43 };
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceeded'); },
      removeItem: () => { throw new Error('QuotaExceeded'); },
    });
    expect(() => saveLastInvitation(invitation)).not.toThrow();
    expect(readLastInvitation()).toEqual(invitation);
  });

  it('también recupera de memoria si localStorage lanza al leer', () => {
    const invitation = { word: 'grupo', inviteCode: code43 };
    saveLastInvitation(invitation);
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('SecurityError'); },
      removeItem: () => { throw new Error('SecurityError'); },
    });
    // Con storageWriteFailed=false y getItem lanzando, readLastInvitation cae al respaldo.
    expect(readLastInvitation()).toEqual(invitation);
    // Restaurar estado limpio para otros tests.
    installWorkingStorage();
    saveLastInvitation(undefined);
  });
});
