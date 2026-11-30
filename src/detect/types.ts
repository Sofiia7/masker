/** Kinds of personal data Masker knows how to hide. */
export type EntityType =
  | 'PERSON'
  | 'ORG'
  | 'ADDRESS'
  | 'BIRTH_DATE'
  | 'DATE'
  | 'SSN'
  | 'CARD'
  | 'IBAN'
  | 'ACCOUNT'
  | 'ID'
  | 'EMAIL'
  | 'PHONE'
  | 'URL'
  | 'DETAIL';

/** Who found the item: a plain rule, the on-device model, the person, or a cloud hint. */
export type FindingSource = 'rule' | 'device' | 'manual' | 'cloud-hint';

/** A span of the original text that may hold personal data. */
export interface Finding {
  start: number;
  end: number;
  text: string;
  type: EntityType;
  source: FindingSource;
  /** Hidden from the cloud when true. Dates are found but left visible by default. */
  masked: boolean;
}

/** Types that stay visible unless the person hides them. */
export const VISIBLE_BY_DEFAULT: ReadonlySet<EntityType> = new Set<EntityType>(['DATE']);

export function makeFinding(
  start: number,
  text: string,
  type: EntityType,
  source: FindingSource,
): Finding {
  return { start, end: start + text.length, text, type, source, masked: !VISIBLE_BY_DEFAULT.has(type) };
}
