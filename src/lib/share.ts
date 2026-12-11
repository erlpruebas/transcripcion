const lastInvitationKey = 'transcripcion-ultimo-enlace';
export type ShareableInvitation = { word: string; inviteCode: string };
const inviteCodePattern = /^[A-Za-z0-9_-]{43}$/;
let lastInvitation: ShareableInvitation | undefined;
let storageWriteFailed = false;

export function readLastInvitation(): ShareableInvitation | undefined {
  if (storageWriteFailed) return lastInvitation;
  try {
    const saved = JSON.parse(localStorage.getItem(lastInvitationKey) ?? 'null');
    return typeof saved?.word === 'string' && typeof saved.inviteCode === 'string' && inviteCodePattern.test(saved.inviteCode)
      ? { word: saved.word, inviteCode: saved.inviteCode }
      : undefined;
  } catch {
    return lastInvitation;
  }
}

export function saveLastInvitation(invitation?: ShareableInvitation) {
  lastInvitation = invitation ? { word: invitation.word, inviteCode: invitation.inviteCode } : undefined;
  try {
    if (lastInvitation) localStorage.setItem(lastInvitationKey, JSON.stringify(lastInvitation));
    else localStorage.removeItem(lastInvitationKey);
    storageWriteFailed = false;
  } catch {
    storageWriteFailed = true;
  }
}

export function invitationFromUrl(): ShareableInvitation | undefined {
  const url = new URL(window.location.href);
  const word = url.searchParams.get('acceso')?.trim().normalize('NFC').toLowerCase();
  const inviteCode = new URLSearchParams(url.hash.slice(1)).get('invitacion');
  if (!word || !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(word) || !inviteCode || !inviteCodePattern.test(inviteCode)) {
    return undefined;
  }
  return { word, inviteCode };
}

export function appUrl(invitation?: ShareableInvitation) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (invitation?.word && inviteCodePattern.test(invitation.inviteCode)) {
    url.searchParams.set('acceso', invitation.word);
    url.hash = new URLSearchParams({ invitacion: invitation.inviteCode }).toString();
  }
  return url.href;
}

export async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    return;
  } catch {
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = url;
    field.readOnly = true;
    field.className = 'clipboard-field';
    (document.querySelector('dialog[open]') ?? document.body).append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('No se pudo copiar el enlace.');
    } finally {
      field.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    }
  }
}
