import { describe, expect, it } from 'vitest';
import { detectWithRules, ibanValid, luhnValid } from '../src/detect/rules';
import { DOCTOR_LETTER, BANK_LETTER } from '../src/samples/letters';

const found = (text: string) => detectWithRules(text).map((f) => `${f.type}:${f.text}`);

describe('checksums', () => {
  it('validates card numbers with Luhn', () => {
    expect(luhnValid('4111111111111111')).toBe(true);
    expect(luhnValid('4111111111111112')).toBe(false);
  });
  it('validates IBAN', () => {
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 33')).toBe(false);
  });
});

describe('detectWithRules', () => {
  it('finds cards, SSN, email, phones', () => {
    const r = found('Card 4111 1111 1111 1111, SSN 123-45-6789, mail a.b@example.com, call (503) 555-0142 or +1 503 555 0199.');
    expect(r).toContain('CARD:4111 1111 1111 1111');
    expect(r).toContain('SSN:123-45-6789');
    expect(r).toContain('EMAIL:a.b@example.com');
    expect(r).toContain('PHONE:(503) 555-0142');
    expect(r).toContain('PHONE:+1 503 555 0199');
  });

  it('ignores numbers that fail the card check', () => {
    expect(found('Order 4111 1111 1111 1112 shipped')).not.toContain('CARD:4111 1111 1111 1112');
  });

  it('marks a date after DOB as a birth date and keeps other dates as dates', () => {
    const r = found('DOB: 03/12/1985. Seen on November 12, 2026.');
    expect(r).toContain('BIRTH_DATE:03/12/1985');
    expect(r).toContain('DATE:November 12, 2026');
  });

  it('finds labeled identifiers but not plain words after a label', () => {
    const r = found('MRN: 00483921\nMember ID: XJH-4471-02\nPatient 45-year-old female');
    expect(r).toContain('ID:00483921');
    expect(r).toContain('ID:XJH-4471-02');
    expect(r.some((x) => x.includes('45-year-old'))).toBe(false);
  });

  it('finds addresses', () => {
    const r = found('Mailed to 1847 Alder Creek Rd, Millbrook, OR 97000 today.');
    expect(r).toContain('ADDRESS:1847 Alder Creek Rd');
    expect(r).toContain('ADDRESS:Millbrook, OR 97000');
  });

  it('finds names after titles, labels, greetings and signatures', () => {
    const r = found('Dear Ms. Dana Whitfield,\nPatient: Dana R. Whitfield\n\nSincerely,\n\nMichael Osei, MD');
    expect(r).toContain('PERSON:Dana Whitfield');
    expect(r).toContain('PERSON:Dana R. Whitfield');
    expect(r).toContain('PERSON:Michael Osei');
  });

  it('does not treat "Dear Patient" as a name', () => {
    expect(found('Dear Patient,\nYour results are ready.').filter((x) => x.startsWith('PERSON'))).toEqual([]);
  });

  it('does not mark lowercase words after a name label', () => {
    expect(found('Name: see attached form').filter((x) => x.startsWith('PERSON'))).toEqual([]);
  });

  it('covers the sample doctor letter', () => {
    const r = found(DOCTOR_LETTER);
    for (const expected of [
      'PERSON:Dana Whitfield', 'BIRTH_DATE:03/12/1985', 'ID:00483921', 'ID:XJH-4471-02', 'CARD:4111 1111 1111 1111',
      'SSN:123-45-6789', 'EMAIL:dana.whitfield@example.com', 'PHONE:(503) 555-0142', 'ADDRESS:1847 Alder Creek Rd',
      'PERSON:Michael Osei',
    ]) {
      expect(r).toContain(expected);
    }
  });

  it('covers the sample bank letter', () => {
    const r = found(BANK_LETTER);
    for (const expected of [
      'PERSON:Raymond Castellano', 'ACCOUNT:88120-4471', 'ACCOUNT:5523019874', 'ACCOUNT:082000549', 'PHONE:1-800-555-0110',
      'ADDRESS:77 Willow Bend Lane, Apt 3', 'EMAIL:r.castellano@example.org', 'PERSON:Priya Natarajan', 'PERSON:Raymond J. Castellano',
    ]) {
      expect(r).toContain(expected);
    }
  });
});
