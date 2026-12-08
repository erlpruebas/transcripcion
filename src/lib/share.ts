export function appUrl(word?: string) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (word) url.searchParams.set('acceso', word);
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
