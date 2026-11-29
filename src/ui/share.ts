export const gameUrl = (hash: string): string => `${location.href.split('#')[0]}#${hash}`;

export const canShareNative = (): boolean => typeof navigator.share === 'function';

/** Opens the system share sheet (Messages, WhatsApp, email…). Returns false if it failed or was cancelled. */
export async function shareNative(title: string, text: string, url: string): Promise<boolean> {
  try {
    await navigator.share({ title, text, url });
    return true;
  } catch {
    return false;
  }
}

// "sms:?&body=" is the form that works on both iOS and Android.
export const smsHref = (body: string): string => `sms:?&body=${encodeURIComponent(body)}`;

export const mailHref = (subject: string, body: string): string =>
  `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
