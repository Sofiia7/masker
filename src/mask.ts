/**
 * Masking core: turns findings into labels like [PERSON_1], builds the text
 * the cloud will see, and puts the real values back into answers.
 * The vault (label -> real value) lives only in this tab's memory.
 */
import { resolveOverlaps } from './detect/rules';
import type { EntityType, Finding, FindingSource } from './detect/types';
import { VISIBLE_BY_DEFAULT } from './detect/types';

export interface Entity {
  label: string;
  type: EntityType;
  /** Every spelling seen for this entity: "Jane Doe", "Ms. Doe", "Jane". */
  values: string[];
  masked: boolean;
  sources: Set<FindingSource>;
}

export interface Span {
  start: number;
  end: number;
  text: string;
  label: string;
}

const LABEL_TYPES: EntityType[] = [
  'PERSON', 'ORG', 'ADDRESS', 'BIRTH_DATE', 'DATE', 'SSN', 'CARD', 'IBAN', 'ACCOUNT', 'ID', 'EMAIL', 'PHONE', 'URL', 'DETAIL',
];
// BIRTH_DATE must come before DATE so the longer name wins.
const LABEL_RE = new RegExp(String.raw`\[?\b(${LABEL_TYPES.join('|')})_(\d{1,3})\b\]?`, 'gi');

const TITLES = /^(mr|mrs|ms|miss|mx|dr|prof)\.?$/i;
const NOT_NAME_TOKENS = new Set(['the', 'and', 'of', 'dear', 'jr', 'sr', 'ii', 'iii', 'md', 'do', 'rn', 'phd']);

function nameTokens(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((t) => t.replace(/[.'’]+$/g, '').toLowerCase())
    .filter((t) => t.length > 1 && !TITLES.test(t) && !NOT_NAME_TOKENS.has(t));
}

function normalize(type: EntityType, value: string): string {
  if (type === 'PERSON') return nameTokens(value).join(' ');
  if (['CARD', 'SSN', 'PHONE', 'IBAN', 'ACCOUNT', 'ID'].includes(type)) return value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Everything that counts as this entity in new text: its spellings and, for people,
 * each part of the name, so "Dana" alone is caught after "Dana Whitfield" was found.
 */
export function searchValues(e: Entity): string[] {
  const out = new Set(e.values);
  if (e.type === 'PERSON') {
    for (const v of e.values) {
      for (const token of v.split(/[\s,]+/)) {
        const clean = token.replace(/[.,'’]+$/g, '');
        if (clean.length >= 3 && /^\p{Lu}/u.test(clean) && !TITLES.test(clean)) out.add(clean);
      }
    }
  }
  return [...out];
}

export class Vault {
  readonly entities = new Map<string, Entity>();
  private readonly counters = new Map<EntityType, number>();

  /** Finds the entity this value belongs to, or creates a new label. */
  assign(type: EntityType, value: string, source: FindingSource, masked = !VISIBLE_BY_DEFAULT.has(type)): Entity {
    const key = normalize(type, value);
    for (const e of this.entities.values()) {
      if (!this.sameEntity(e, type, key)) continue;
      if (!e.values.includes(value)) e.values.push(value);
      e.sources.add(source);
      return e;
    }
    const n = (this.counters.get(type) ?? 0) + 1;
    this.counters.set(type, n);
    const e: Entity = { label: `${type}_${n}`, type, values: [value], masked, sources: new Set([source]) };
    this.entities.set(e.label, e);
    return e;
  }

  /** The entity this value already belongs to, if any. */
  find(type: EntityType, value: string): Entity | undefined {
    const key = normalize(type, value);
    for (const e of this.entities.values()) if (this.sameEntity(e, type, key)) return e;
    return undefined;
  }

  /** Adds another spelling to an existing entity, e.g. a last name from the next form field. */
  link(label: string, value: string, source: FindingSource): Entity | undefined {
    const e = this.entities.get(label);
    if (!e) return undefined;
    if (!e.values.includes(value)) e.values.push(value);
    e.sources.add(source);
    return e;
  }

  private sameEntity(e: Entity, type: EntityType, key: string): boolean {
    const dateLike = (t: EntityType) => t === 'DATE' || t === 'BIRTH_DATE';
    if (e.type !== type && !(dateLike(e.type) && dateLike(type))) return false;
    const keys = e.values.map((v) => normalize(e.type, v));
    if (keys.includes(key)) return true;
    if (type !== 'PERSON' || !key) return false;
    // "Petrovic" or "Jelena" joins "Jelena Petrovic" when its words are a subset.
    const tokens = key.split(' ');
    return keys.some((k) => {
      const kt = k.split(' ');
      return tokens.every((t) => kt.includes(t)) || kt.every((t) => tokens.includes(t));
    });
  }

  /** The value shown when a label comes back: the longest spelling. */
  canonical(label: string): string | undefined {
    const e = this.entities.get(label.toUpperCase());
    if (!e) return undefined;
    return [...e.values].sort((a, b) => b.length - a.length)[0];
  }

  /** Values that must never leave this computer right now. */
  maskedValues(): string[] {
    const out: string[] = [];
    for (const e of this.entities.values()) if (e.masked) out.push(...searchValues(e));
    return out;
  }

  setMasked(label: string, masked: boolean): void {
    const e = this.entities.get(label);
    if (e) e.masked = masked;
  }

  /** Replaces [PERSON_1], PERSON_1 and [person_1] with the real values. */
  restore(text: string): string {
    return text.replace(LABEL_RE, (whole, type: string, n: string) => this.canonical(`${type}_${n}`) ?? whole);
  }

  /** Splits restored text into parts so the page can highlight what came back. */
  restoreParts(text: string): { text: string; label?: string }[] {
    const parts: { text: string; label?: string }[] = [];
    let last = 0;
    for (const m of text.matchAll(LABEL_RE)) {
      const label = `${m[1].toUpperCase()}_${m[2]}`;
      const value = this.canonical(label);
      if (value === undefined) continue;
      if (m.index > last) parts.push({ text: text.slice(last, m.index) });
      parts.push({ text: value, label });
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
  }

  clear(): void {
    this.entities.clear();
    this.counters.clear();
  }

  get size(): number {
    return this.entities.size;
  }
}

/**
 * Adds every other place where an already-found value appears,
 * so a name found once is hidden everywhere ("Jane Doe" ... "Jane").
 */
export function expandFindings(text: string, findings: Finding[]): Finding[] {
  const extra: Finding[] = [];
  const seen = new Set<string>();
  for (const f of findings) {
    const needles = new Set<string>([f.text]);
    if (f.type === 'PERSON') {
      for (const token of f.text.split(/[\s,]+/)) {
        const clean = token.replace(/[.,'’]+$/g, '');
        if (clean.length >= 3 && /^\p{Lu}/u.test(clean) && !TITLES.test(clean)) needles.add(clean);
      }
    }
    for (const needle of needles) {
      const key = `${f.type}|${needle}`;
      if (seen.has(key) || needle.trim().length < 3) continue;
      seen.add(key);
      const re = new RegExp(String.raw`(?<![\p{L}\p{N}_])${escapeRegExp(needle)}(?![\p{L}\p{N}_])`, 'gu');
      for (const m of text.matchAll(re)) {
        extra.push({ ...f, start: m.index, end: m.index + needle.length, text: needle });
      }
    }
  }
  return resolveOverlaps([...findings, ...extra]);
}

/**
 * What may stand between parts of one person's name:
 * spaces, a comma, or a form label ("Last name DOE SMITH First name JANE", "M.I.").
 */
const NAME_GAP = /^[\s,]*(?:(?:first|middle|last|given|family|sur)[ \t]*name|surname|initial|m\.?[ \t]?i\.?|имя|фамилия|отчество)?[\s:.,]*$/i;

/**
 * Address lines that follow each other ("226 MAIN ST" / "Springfield, NJ 07005" / "New Jersey")
 * become one finding, so the cloud sees one [ADDRESS_1] instead of four labels.
 */
function joinAddressLines(text: string, findings: Finding[]): Finding[] {
  const out: Finding[] = [];
  for (const f of findings) {
    const last = out[out.length - 1];
    if (last && last.type === 'ADDRESS' && f.type === 'ADDRESS' && /^[\s,]{0,4}$/.test(text.slice(last.end, f.start))) {
      out[out.length - 1] = { ...last, end: f.end, text: text.slice(last.start, f.end), masked: last.masked || f.masked };
    } else {
      out.push(f);
    }
  }
  return out;
}

/** Builds spans with labels from findings. Name parts in neighbouring form fields share one label. */
export function labelFindings(text: string, findings: Finding[], vault: Vault): Span[] {
  const expanded = joinAddressLines(text, expandFindings(text, findings));
  let chain: { end: number; label: string; parts: string[] } | undefined;
  const words = (s: string) => s.trim().split(/\s+/).length;
  return expanded.map((f) => {
    let e: Entity | undefined;
    if (f.type === 'PERSON' && chain && f.start - chain.end <= 40) {
      const gap = text.slice(chain.end, f.start);
      const last = chain.parts[chain.parts.length - 1];
      // Parts of one name are short ("DOE", "SMITH", "JANE"); two full names in a list are two people.
      const short = words(f.text) <= 2 && words(last) <= 2 && Math.min(words(f.text), words(last)) === 1;
      const commaOk = !gap.includes(',') || words(last) + words(f.text) === 2;
      const known = vault.find(f.type, f.text);
      if (short && commaOk && NAME_GAP.test(gap) && (!known || known.label === chain.label)) {
        e = vault.link(chain.label, f.text, f.source);
        chain.parts.push(f.text);
        // The whole name too, so the answer says "Jane Doe Smith" rather than one part.
        const full = chain.parts.join(' ');
        if (e && !e.values.includes(full)) e.values.push(full);
      }
    }
    e ??= vault.assign(f.type, f.text, f.source, f.masked);
    if (f.type !== 'PERSON') chain = undefined;
    else if (!chain || chain.label !== e.label) chain = { end: f.end, label: e.label, parts: [f.text] };
    else chain.end = f.end;
    return { start: f.start, end: f.end, text: f.text, label: e.label };
  });
}

/** Age in whole years from a date string, or undefined if it cannot be read. */
export function ageFrom(dateText: string, today = new Date()): number | undefined {
  const t = dateText.trim();
  let d: Date | undefined;
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += y > today.getFullYear() % 100 ? 1900 : 2000;
    d = new Date(y, Number(m[1]) - 1, Number(m[2]));
  } else if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
    d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  } else {
    const parsed = Date.parse(t.replace(/(\d)(st|nd|rd|th)\b/, '$1').replace(/\bof\b/, ''));
    if (!Number.isNaN(parsed)) d = new Date(parsed);
  }
  if (!d || Number.isNaN(d.getTime())) return undefined;
  let age = today.getFullYear() - d.getFullYear();
  const beforeBirthday =
    today.getMonth() < d.getMonth() || (today.getMonth() === d.getMonth() && today.getDate() < d.getDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 130 ? age : undefined;
}

/** The text the cloud will see. Birth dates become a label plus an age, as US HIPAA Safe Harbor allows (90+ grouped). */
export function maskedText(text: string, spans: Span[], vault: Vault): string {
  let out = '';
  let last = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const e = vault.entities.get(s.label);
    out += text.slice(last, s.start);
    if (e?.masked) {
      out += `[${s.label}]`;
      if (e.type === 'BIRTH_DATE') {
        const age = ageFrom(s.text);
        if (age !== undefined) out += age >= 90 ? ' (age 90 or older)' : ` (age ${age})`;
      }
    } else {
      out += s.text;
    }
    last = s.end;
  }
  return out + text.slice(last);
}

/**
 * Masks free text such as the person's own question: known values are replaced
 * by their labels, and new findings get new labels.
 */
export function maskFreeText(text: string, findings: Finding[], vault: Vault): string {
  const known: Finding[] = [];
  for (const e of vault.entities.values()) {
    for (const v of searchValues(e)) {
      if (v.trim().length < 3) continue;
      const re = new RegExp(String.raw`(?<![\p{L}\p{N}_])${escapeRegExp(v)}(?![\p{L}\p{N}_])`, 'giu');
      for (const m of text.matchAll(re)) {
        known.push({ start: m.index, end: m.index + m[0].length, text: m[0], type: e.type, source: 'rule', masked: e.masked });
      }
    }
  }
  const spans = labelFindings(text, resolveOverlaps([...known, ...findings]), vault);
  return maskedText(text, spans, vault);
}

/**
 * Leak guard: true when `payload` still contains a value that is meant to stay hidden.
 * Checked on every request body before it leaves the page.
 */
export function findLeaks(payload: string, hiddenValues: string[]): string[] {
  // Case-sensitive on purpose: masking is case-sensitive too, so "grace period" is not the name "Grace".
  const hay = payload;
  const leaks: string[] = [];
  for (const v of hiddenValues) {
    const value = v.trim();
    if (value.length < 3) continue;
    const forms = new Set([value, JSON.stringify(value).slice(1, -1)]);
    const compact = value.replace(/[\s-]/g, '');
    if (/\d{4,}/.test(compact)) forms.add(compact);
    for (const form of forms) {
      const re = new RegExp(String.raw`(?<![\p{L}\p{N}])${escapeRegExp(form)}(?![\p{L}\p{N}])`, 'u');
      if (re.test(hay)) {
        leaks.push(value);
        break;
      }
    }
  }
  return leaks;
}
