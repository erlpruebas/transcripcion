declare global {
  interface Window {
    __REESCRITOR_VAULT__?: { data: string; mask: string };
    __REESCRITOR_VAULT_READY__?: Promise<void>;
  }
}

export async function getApiKey(): Promise<string | null> {
  const localKey = import.meta.env.DEV && import.meta.env.VITE_GEMINI_API_KEY?.trim();
  if (localKey) return localKey;

  await window.__REESCRITOR_VAULT_READY__;
  const vault = window.__REESCRITOR_VAULT__;
  if (!vault) return null;

  try {
    const data = atob(vault.data);
    const mask = atob(vault.mask);
    if (data.length !== mask.length) return null;
    const bytes = Uint8Array.from(data, (byte, i) => byte.charCodeAt(0) ^ mask.charCodeAt(i));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim() || null;
  } catch {
    return null;
  }
}
