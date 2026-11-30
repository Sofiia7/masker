/**
 * Rule layer: finds personal data with plain patterns, no AI.
 * It runs instantly, works in every browser, and is the safety net
 * when the on-device model is missing or misses something.
 * Formats target US documents (SSN, US phones, ZIP codes, MM/DD/YYYY).
 */
import { type EntityType, type Finding, makeFinding } from './types';

const NAME_TOKEN = String.raw`[A-Z][a-z]+(?:[-'’][A-Z][a-z]+)*`;
/** One to four capitalized words on one line, middle initials allowed: "Jane A. Doe". */
const FULL_NAME = String.raw`${NAME_TOKEN}(?:[ \t]+(?:[A-Z]\.|${NAME_TOKEN})){0,3}`;
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?`;
const US_STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR';
const STREET_SUFFIX =
  'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Ter|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Square|Sq|Trail|Trl';

/** Words that look like names after "Dear" but are not. */
const NOT_A_NAME = /^(Sir|Madam|Patient|Customer|Member|Valued|Client|Colleague|Team|Friend|All|Doctor|Parent|Guardian|Resident|Tenant|Applicant|Policyholder|Hiring|To)\b/;

interface PatternSpec {
  re: RegExp;
  type: EntityType;
  /** Capture group holding the value; 0 = whole match. */
  group?: number;
  /** Extra check on the matched value. */
  accept?: (value: string) => boolean;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function ibanValid(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const code = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of code) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

const ID_LABELS = [
  'MRN', 'Medical Record', 'Patient ID', 'Patient', 'Member ID', 'Member', 'Subscriber ID', 'Subscriber',
  'Policy', 'Group', 'Claim', 'Case', 'Docket', 'File', 'Reference', 'Ref', 'Confirmation', 'Invoice',
  'Order', 'Ticket', 'Visit', 'Encounter', 'Accession', 'Specimen', "Driver'?s License", 'DL', 'License',
  'Passport', 'Medicare', 'Medicaid', 'Employee ID', 'Student ID', 'Tax ID', 'EIN', 'ITIN', 'NPI', 'ID',
].join('|');
const ACCOUNT_LABELS = ['Account', 'Acct', 'Routing', 'ABA', 'Loan'].join('|');
/** After a label we need a colon, a "#" or a word like "Number", so "Patient 45-year-old" is not an ID. */
const LABEL_TAIL = String.raw`(?:\.?(?:[ \t]*(?:Number|No\.?|Num\.?|ID|#))?[ \t]*[:#][ \t]*|\.?[ \t]+(?:Number|No\.?|Num\.?|ID|#)[ \t]*:?[ \t]*)`;
/** Short codes that are identifiers on their own: "MRN 00483921". */
const CODE_LABELS = 'MRN|NPI|EIN|ITIN';
const LABEL_VALUE = String.raw`([A-Z0-9][A-Z0-9-]{2,}[A-Z0-9])\b`;
const hasDigit = (v: string) => /\d/.test(v);

const PERSON_LABELS = [
  'Patient', 'Patient name', 'Name', 'Full name', 'Insured', 'Policyholder', 'Member name', 'Guarantor',
  'Account holder', 'Cardholder', 'Beneficiary', 'Tenant', 'Employee', 'Client', 'Applicant', 'Spouse',
  'Emergency contact', 'Parent', 'Guardian', 'Referring physician', 'Physician', 'Provider', 'Attorney',
];

/** "Patient name" -> "Patient name|Patient Name|PATIENT NAME": labels match any case, names stay capitalized. */
function labelVariants(labels: string[]): string {
  const out = new Set<string>();
  for (const l of labels) {
    out.add(l);
    out.add(l.charAt(0).toUpperCase() + l.slice(1));
    out.add(l.replace(/\b[a-z]/g, (c) => c.toUpperCase()));
    out.add(l.toUpperCase());
  }
  return [...out].sort((a, b) => b.length - a.length).join('|');
}

const PATTERNS: PatternSpec[] = [
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, type: 'EMAIL' },
  { re: /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+/g, type: 'URL' },
  // SSN with separators, or bare nine digits right after an SSN label.
  { re: /\b(?!000|666|9\d\d)\d{3}([- ])(?!00)\d{2}\1(?!0000)\d{4}\b/g, type: 'SSN' },
  { re: /\b(?:SSN|SS#|Social Security(?: Number| No\.?| #)?)[ \t]*[:#]?[ \t]*(\d{9})\b/gi, type: 'SSN', group: 1 },
  // Card numbers: 13-19 digits, spaces or dashes allowed, must pass the Luhn check.
  {
    re: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
    type: 'CARD',
    accept: (v) => {
      const digits = v.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits);
    },
  },
  { re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g, type: 'IBAN', accept: ibanValid },
  // US phones: (555) 123-4567, 555-123-4567, +1 555 123 4567, with optional extension.
  {
    re: /(?<![\d-])(?:\+?1[ .-]?)?(?:\(\d{3}\)[ ]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?:[ ]?(?:x|ext\.?)[ ]?\d{1,5})?(?![\d-])/g,
    type: 'PHONE',
  },
  // Other international numbers written with a plus sign.
  { re: /(?<![\w+])\+(?:[2-9]\d{0,2})[ .-]?\d(?:[ .-]?\d){6,13}(?!\d)/g, type: 'PHONE' },
  // Labeled identifiers: "MRN: 00483921", "Member ID # XJH-4471-02", "Account No. 123456789".
  { re: new RegExp(String.raw`\b(?:${ACCOUNT_LABELS})${LABEL_TAIL}${LABEL_VALUE}`, 'gi'), type: 'ACCOUNT', group: 1, accept: hasDigit },
  { re: new RegExp(String.raw`\b(?:${ID_LABELS})${LABEL_TAIL}${LABEL_VALUE}`, 'gi'), type: 'ID', group: 1, accept: hasDigit },
  { re: new RegExp(String.raw`\b(?:${CODE_LABELS})\b[ \t]*[:#]?[ \t]*${LABEL_VALUE}`, 'g'), type: 'ID', group: 1, accept: hasDigit },
  // Street addresses and "City, ST 12345" lines.
  {
    re: new RegExp(
      String.raw`(?<![\w-])\d{1,6}[ \t]+(?:[NSEW]\.?[ \t]+)?(?:[A-Z0-9][A-Za-z0-9'’.-]*[ \t]+){0,4}(?:${STREET_SUFFIX}|${STREET_SUFFIX.toUpperCase()})\b\.?(?:,?[ \t]*(?:Apt|APT|Apartment|Suite|SUITE|Ste|STE|Unit|UNIT|Fl|Floor|#)\.?[ \t]*[A-Z0-9-]+)?`,
      'g',
    ),
    type: 'ADDRESS',
  },
  { re: /\bP\.? ?O\.? ?Box[ \t]+\d+\b/gi, type: 'ADDRESS' },
  {
    re: new RegExp(String.raw`\b[A-Z][a-zA-Z.'-]+(?:[ \t]+[A-Z][a-zA-Z.'-]+){0,3},[ \t]*(?:${US_STATES})[ \t]+\d{5}(?:-\d{4})?\b`, 'g'),
    type: 'ADDRESS',
  },
  // Dates.
  { re: /\b(?:0?[1-9]|1[0-2])([/.-])(?:0?[1-9]|[12]\d|3[01])\1(?:19|20)?\d{2}\b/g, type: 'DATE' },
  { re: /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g, type: 'DATE' },
  { re: new RegExp(String.raw`\b${MONTH}[ \t]+${DAY}(?:,?[ \t]+(?:19|20)\d{2})?\b`, 'g'), type: 'DATE' },
  { re: new RegExp(String.raw`\b${DAY}[ \t]+(?:of[ \t]+)?${MONTH},?[ \t]+(?:19|20)\d{2}\b`, 'g'), type: 'DATE' },
  // Names the rules can spot without AI.
  { re: new RegExp(String.raw`\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof)\.?[ \t]+(${FULL_NAME})`, 'g'), type: 'PERSON', group: 1 },
  {
    re: new RegExp(
      String.raw`\b(?:${labelVariants(PERSON_LABELS)})[ \t]*:[ \t]*(${FULL_NAME})`,
      'g',
    ),
    type: 'PERSON',
    group: 1,
  },
  { re: new RegExp(String.raw`\bDear[ \t]+(${FULL_NAME})(?=[ \t]*[,:])`, 'g'), type: 'PERSON', group: 1, accept: (v) => !NOT_A_NAME.test(v) },
  {
    re: new RegExp(
      String.raw`\b(?:Sincerely|Regards|Best regards|Kind regards|Warm regards|Respectfully|Yours truly|Yours sincerely|Thank you),?[ \t]*\r?\n(?:[ \t]*\r?\n)?[ \t]*(${FULL_NAME})`,
      'g',
    ),
    type: 'PERSON',
    group: 1,
  },
  { re: new RegExp(String.raw`\b(${FULL_NAME}),?[ \t]+(?:MD|M\.D\.|DO|RN|NP|PA-C|PhD|DDS|DMD|Esq)\b`, 'g'), type: 'PERSON', group: 1 },
];

// Russian documents: names with a patronymic, INN, SNILS, passport, phones, addresses, dd.mm.yyyy dates.
const CYR_UP = 'А-ЯЁ';
const CYR_LO = 'а-яё';
const NOT_CYR_BEFORE = `(?<![${CYR_UP}${CYR_LO}])`;
const NOT_CYR_AFTER = `(?![${CYR_UP}${CYR_LO}])`;
const RU_PATTERNS: PatternSpec[] = [
  {
    // Величковская София Максимовна / Иванов Иван Иванович
    re: new RegExp(
      `${NOT_CYR_BEFORE}[${CYR_UP}][${CYR_LO}]+(?:-[${CYR_UP}][${CYR_LO}]+)?[ \\t]+[${CYR_UP}][${CYR_LO}]+[ \\t]+[${CYR_UP}][${CYR_LO}]+(?:вич|вна|ична|инична|ьич|ич|оглы|кызы)${NOT_CYR_AFTER}`,
      'g',
    ),
    type: 'PERSON',
  },
  {
    // ИВАНОВА МАРИЯ ПЕТРОВНА
    re: new RegExp(
      `${NOT_CYR_BEFORE}[${CYR_UP}]{2,}(?:-[${CYR_UP}]{2,})?[ \\t]+[${CYR_UP}]{2,}[ \\t]+[${CYR_UP}]{2,}(?:ВИЧ|ВНА|ИЧНА|ИНИЧНА|ЬИЧ|ИЧ|ОГЛЫ|КЫЗЫ)${NOT_CYR_AFTER}`,
      'g',
    ),
    type: 'PERSON',
  },
  // Иванова М. П.
  { re: new RegExp(`${NOT_CYR_BEFORE}[${CYR_UP}][${CYR_LO}]{2,}[ \\t]+[${CYR_UP}]\\.[ \\t]?[${CYR_UP}]\\.`, 'g'), type: 'PERSON' },
  {
    re: new RegExp(`(?:ФИО|Ф\\.И\\.О\\.|Плательщик|Получатель|Пациент|Заявитель|Клиент)[ \\t]*:[ \\t]*([${CYR_UP}][${CYR_LO}]+(?:[ \\t]+[${CYR_UP}][${CYR_LO}]+){1,2})`, 'g'),
    type: 'PERSON',
    group: 1,
  },
  { re: /(?<!\d)\d{3}-\d{3}-\d{3}[ -]\d{2}(?!\d)/g, type: 'ID' }, // SNILS
  { re: /(?<!\d)\d{2}[ \t]\d{2}[ \t]\d{6}(?!\d)/g, type: 'ID' }, // passport series and number
  { re: /(?<![\d+])(?:\+7|8)[ \t(-]*\d{3}[ \t)-]*\d{3}[ \t-]*\d{2}[ \t-]*\d{2}(?!\d)/g, type: 'PHONE' },
  {
    re: new RegExp(
      `(?:\\d{6},[ \\t]*)?(?:(?:г|ул|пр-т|просп|пер|наб|ш|бул|д|дом|кв|корп|стр|обл|р-н|пос|с)\\.[ \\t]?[^,\\n]{1,40},?[ \\t]*){2,}`,
      'g',
    ),
    type: 'ADDRESS',
  },
  { re: /(?<!\d)(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?:19|20)\d{2}(?!\d)/g, type: 'DATE' },
];

/**
 * Catch-alls that work in any language. They come last, so a more specific pattern wins a tie.
 * Long numbers (accounts, tax numbers) and codes with many digits ("P001-0325755372-117485559").
 */
const GENERIC_PATTERNS: PatternSpec[] = [
  { re: /(?<![\d.,-])\d{10,25}(?![\d.,-])/g, type: 'ID' },
  {
    re: /(?<![\w-])[A-Z0-9]+(?:-[A-Z0-9]+){1,5}(?![\w-])/g,
    type: 'ID',
    accept: (v) => (v.match(/\d/g)?.length ?? 0) >= 8 && !/^\d{4}-\d{2}-\d{2}$/.test(v),
  },
];

// Names in form fields ("First name\nJOHN A", "Last name: DOE"), instant and without AI.
const FORM_NAME_LABELS = labelVariants([
  'first name', 'first name and middle initial', 'first name and initial', 'middle name', 'last name',
  'surname', 'given name', 'family name',
]);
const FORM_PATTERNS: PatternSpec[] = [
  {
    re: new RegExp(
      String.raw`\b(?:(?:[Yy]our|YOUR|[Ss]pouse'?s|SPOUSE'?S|[Dd]ependent'?s|DEPENDENT'?S)[ \t]+)?(?:${FORM_NAME_LABELS})[ \t]*(?::[ \t]*|\r?\n[ \t]*)([A-Z][A-Za-z'’-]+(?:[ \t]+(?:[A-Z]\.?|[A-Z][A-Za-z'’-]+))?)(?=[ \t]*(?:\r?\n|$))`,
      'g',
    ),
    type: 'PERSON',
    group: 1,
    accept: (v) => !/^(last|first|middle|name|surname|initial|given|family|and)\b/i.test(v),
  },
  {
    // A photo of a form is often read row by row: a line of field labels, then a line of values.
    // "Your first name and initial   Last name   Your social security number" / "Jane   DOE"
    re: new RegExp(
      String.raw`(?<=\b(?:[Ff]irst|[Ll]ast|[Mm]iddle|FIRST|LAST|MIDDLE)[ \t]+(?:[Nn]ame|NAME)[^\n]*\n[ \t]*)([A-Z][A-Za-z'’-]+(?:[ \t]+[A-Z][A-Za-z'’-]+){0,2})(?=[ \t]*(?:\r?\n|$))`,
      'g',
    ),
    type: 'PERSON',
    group: 1,
    accept: (v) =>
      !/\b(name|names|last|first|middle|initial|spouse|your|social|security|number|home|address|city|state|zip|return|street|apt|foreign|country|dependents?)\b/i.test(v),
  },
];

PATTERNS.push(...FORM_PATTERNS, ...RU_PATTERNS, ...GENERIC_PATTERNS);

const BIRTH_CONTEXT = /(?:\bDOB|\bD\.O\.B\.|date of birth|birth ?date|\bborn(?:[ \t]+on)?|дата рождения|д\.\s?р\.|родил(?:ся|ась))[ \t]*[:-]?[ \t]*$/i;

/** Keeps the longest of overlapping findings; earlier start wins ties. */
export function resolveOverlaps(findings: Finding[]): Finding[] {
  const sorted = [...findings].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const kept: Finding[] = [];
  for (const f of sorted) {
    const clash = kept.findIndex((k) => f.start < k.end && k.start < f.end);
    if (clash === -1) {
      kept.push(f);
    } else if (f.end - f.start > kept[clash].end - kept[clash].start) {
      kept[clash] = f;
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** Finds personal data in `text` with rules only. */
export function detectWithRules(text: string): Finding[] {
  const found: Finding[] = [];
  for (const spec of PATTERNS) {
    const re = new RegExp(spec.re.source, spec.re.flags.includes('d') ? spec.re.flags : spec.re.flags + 'd');
    for (const m of text.matchAll(re)) {
      const group = spec.group ?? 0;
      const value = m[group];
      const indices = m.indices?.[group];
      if (!value || !indices) continue;
      if (spec.accept && !spec.accept(value)) continue;
      let type = spec.type;
      if (type === 'DATE' && BIRTH_CONTEXT.test(text.slice(Math.max(0, indices[0] - 30), indices[0]))) {
        type = 'BIRTH_DATE';
      }
      found.push(makeFinding(indices[0], value, type, 'rule'));
    }
  }
  return resolveOverlaps(found);
}
