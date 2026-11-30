/**
 * Network log and leak guard. Wraps fetch() before Firebase starts, so every request
 * this page makes is listed on screen, and any request whose body still contains a
 * hidden value is stopped before it leaves the computer.
 */
import { findLeaks } from './mask';

export interface NetEntry {
  time: Date;
  host: string;
  path: string;
  bytes: number;
  kind: string;
  blocked: boolean;
  leaks: number;
}

type Listener = (entry: NetEntry) => void;

const listeners: Listener[] = [];
let hiddenValues: () => string[] = () => [];

export function onNetwork(listener: Listener): void {
  listeners.push(listener);
}

/** Tells the guard which values must not leave right now. */
export function setHiddenValuesSource(source: () => string[]): void {
  hiddenValues = source;
}

function describe(host: string, path: string): string {
  if (host === 'firebasevertexai.googleapis.com') return 'Gemini (Firebase AI Logic)';
  if (host === 'content-firebaseappcheck.googleapis.com') return 'App Check token';
  if (host === 'firebaseinstallations.googleapis.com') return 'Firebase installation id';
  if (host.endsWith('google.com') && path.includes('recaptcha')) return 'reCAPTCHA bot check';
  return 'Other';
}

async function bodyText(input: RequestInfo | URL, init?: RequestInit): Promise<string> {
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof Blob) return body.text();
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body as ArrayBuffer);
  if (body instanceof URLSearchParams) return body.toString();
  return '';
}

export class LeakBlockedError extends Error {
  constructor(public readonly count: number) {
    super(`Masker stopped a request: it still contained ${count} hidden item(s). Nothing was sent.`);
  }
}

export function installNetworkGuard(): void {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    // data: and blob: are read inside the page (for example a photo handed to Gemini Nano); nothing leaves.
    if (url.protocol === 'data:' || url.protocol === 'blob:') return original(input, init);
    const text = await bodyText(input, init);
    const leaks = text ? findLeaks(text, hiddenValues()) : [];
    const entry: NetEntry = {
      time: new Date(),
      host: url.host,
      path: url.pathname.replace(/\/projects\/[^/]+/, '/projects/…'),
      bytes: new TextEncoder().encode(text).length,
      kind: describe(url.host, url.pathname),
      blocked: leaks.length > 0,
      leaks: leaks.length,
    };
    for (const l of listeners) l(entry);
    if (entry.blocked) throw new LeakBlockedError(leaks.length);
    return original(input, init);
  };
}
