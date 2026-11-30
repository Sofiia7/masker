import { describe, expect, it } from 'vitest';
import { detectWithRules } from '../src/detect/rules';
import { ageFrom, findLeaks, labelFindings, maskFreeText, maskedText, Vault } from '../src/mask';
import type { Finding } from '../src/detect/types';
import { DOCTOR_LETTER } from '../src/samples/letters';

function maskAll(text: string) {
  const vault = new Vault();
  const spans = labelFindings(text, detectWithRules(text), vault);
  return { vault, spans, masked: maskedText(text, spans, vault) };
}

describe('masking', () => {
  it('gives one label to every spelling of the same person', () => {
    const { masked } = maskAll('Dear Ms. Jane Doe,\nPatient: Jane Doe\nJane, please call.');
    expect(masked).toBe('Dear Ms. [PERSON_1],\nPatient: [PERSON_1]\n[PERSON_1], please call.');
  });

  it('turns a birth date into a label with an age', () => {
    const today = new Date(2026, 10, 30);
    expect(ageFrom('03/12/1985', today)).toBe(41);
    expect(ageFrom('December 1, 1985', today)).toBe(40);
    const { masked } = maskAll('DOB: 03/12/1985');
    expect(masked).toMatch(/^DOB: \[BIRTH_DATE_1\] \(age \d+\)$/);
  });

  it('leaves ordinary dates visible by default', () => {
    const { masked } = maskAll('Seen on November 12, 2026.');
    expect(masked).toBe('Seen on November 12, 2026.');
  });

  it('keeps no real identifier of the sample letter in the masked text', () => {
    const { masked, vault } = maskAll(DOCTOR_LETTER);
    for (const secret of ['Whitfield', '4111 1111 1111 1111', '123-45-6789', '00483921', 'dana.whitfield@example.com', 'Alder Creek', 'Osei']) {
      expect(masked).not.toContain(secret);
    }
    expect(findLeaks(masked, vault.maskedValues())).toEqual([]);
    expect(masked).toContain('multiple sclerosis');
  });

  it('restores labels with or without brackets and in any case', () => {
    const { vault } = maskAll('Dear Ms. Jane Doe, card 4111 1111 1111 1111.');
    expect(vault.restore('Hi [PERSON_1], your card CARD_1 and [person_1].')).toBe(
      'Hi Jane Doe, your card 4111 1111 1111 1111 and Jane Doe.',
    );
    expect(vault.restore('Unknown [PERSON_9] stays.')).toBe('Unknown [PERSON_9] stays.');
  });

  it('respects a label the person chose to reveal', () => {
    const { vault, spans } = maskAll('Dear Ms. Jane Doe, card 4111 1111 1111 1111.');
    vault.setMasked('PERSON_1', false);
    expect(maskedText('Dear Ms. Jane Doe, card 4111 1111 1111 1111.', spans, vault)).toBe('Dear Ms. Jane Doe, card [CARD_1].');
  });

  it('masks the question with known labels', () => {
    const { vault } = maskAll('Dear Ms. Jane Doe, card 4111 1111 1111 1111.');
    expect(maskFreeText('Should jane doe worry? Her SSN is 123-45-6789.', detectWithRules('Should jane doe worry? Her SSN is 123-45-6789.'), vault)).toBe(
      'Should [PERSON_1] worry? Her SSN is [SSN_1].',
    );
  });
});

describe('name parts in separate form fields', () => {
  it('gives the first and last name one label', () => {
    // Fictional tax form layout: the model returns the two parts separately.
    const text = 'Dependents\n(1) First name\nJOHN\nLast name\nDOE\n(3) Relationship\nSon';
    const f = (word: string): Finding => {
      const start = text.indexOf(word);
      return { start, end: start + word.length, text: word, type: 'PERSON', source: 'device', masked: true };
    };
    const vault = new Vault();
    const spans = labelFindings(text, [f('JOHN'), f('DOE')], vault);
    expect(maskedText(text, spans, vault)).toBe('Dependents\n(1) First name\n[PERSON_1]\nLast name\n[PERSON_1]\n(3) Relationship\nSon');
    expect(vault.restore('[PERSON_1] is a dependent')).toBe('JOHN DOE is a dependent');
  });

  it('finds names in form fields with patterns alone, before any AI', () => {
    const text = 'Your first name and middle initial\nJOHN A\nLast name\nDOE\nDependents (1) First name\nMARY\nLast name\nDOE';
    const vault = new Vault();
    const masked = maskedText(text, labelFindings(text, detectWithRules(text), vault), vault);
    expect(masked).not.toMatch(/JOHN|DOE|MARY/);
    expect(masked).toContain('Last name\n[PERSON_1]');
    expect(detectWithRules('First name\nLast name\n').filter((f) => f.type === 'PERSON')).toEqual([]);
  });

  it('keeps two different people apart', () => {
    const text = 'Dear Ms. Jane Doe and Mr. Tom Lee,';
    const vault = new Vault();
    const masked = maskedText(text, labelFindings(text, detectWithRules(text), vault), vault);
    expect(masked).toBe('Dear Ms. [PERSON_1] and Mr. [PERSON_2],');
  });
});

describe('first name alone after a full name', () => {
  it('masks "Dana" in a question and the guard knows it', () => {
    const doc = 'Dear Ms. Dana Whitfield,\nPatient: Dana R. Whitfield';
    const { vault } = maskAll(doc);
    const q = 'Should Dana worry? Ask Whitfield.';
    expect(maskFreeText(q, detectWithRules(q), vault)).toBe('Should [PERSON_1] worry? Ask [PERSON_1].');
    expect(findLeaks('{"text":"hi Dana"}', vault.maskedValues())).toEqual(['Dana']);
  });
});

describe('leak guard', () => {
  it('catches hidden values in a JSON body, including compact numbers', () => {
    const body = JSON.stringify({ contents: [{ parts: [{ text: 'Hello Jane Doe, card 4111111111111111' }] }] });
    expect(findLeaks(body, ['Jane Doe', '4111 1111 1111 1111'])).toEqual(['Jane Doe', '4111 1111 1111 1111']);
  });
  it('does not flag lowercase words that only look like a hidden name', () => {
    expect(findLeaks('a grace period applies', ['Grace'])).toEqual([]);
  });
});

describe('forms with fields on separate lines (fictional data)', () => {
  const device = (text: string, word: string, type: Finding['type'], from = 0): Finding => {
    const start = text.indexOf(word, from);
    return { start, end: start + word.length, text: word, type, source: 'device', masked: true };
  };

  it('joins address lines into one label', () => {
    const text = 'Address (number and street)\n12 OAK ST\nSpringfield, NJ 07000\nNew Jersey\nNJ\nMake sure the SSN is correct.';
    const findings = [...detectWithRules(text), device(text, 'New Jersey', 'ADDRESS'), device(text, 'NJ\n', 'ADDRESS', text.indexOf('Jersey'))];
    findings[findings.length - 1] = { ...findings[findings.length - 1], text: 'NJ', end: findings[findings.length - 1].start + 2 };
    const vault = new Vault();
    const masked = maskedText(text, labelFindings(text, findings, vault), vault);
    expect(masked).toBe('Address (number and street)\n[ADDRESS_1]\nMake sure the SSN is correct.');
  });

  it('keeps a first name and a double last name as one person', () => {
    const text = 'Last name\nDOE\nSMITH\nFirst name\nJANE\nAddress';
    const findings = [...detectWithRules(text), device(text, 'SMITH', 'PERSON')];
    const vault = new Vault();
    const masked = maskedText(text, labelFindings(text, findings, vault), vault);
    expect(masked).toBe('Last name\n[PERSON_1]\n[PERSON_1]\nFirst name\n[PERSON_1]\nAddress');
    expect(vault.restore('[PERSON_1]')).toBe('DOE SMITH JANE');
  });
});

describe('a form photo read row by row (fictional data)', () => {
  it('hides names on the line under a row of name labels', () => {
    const text =
      'Your first name and initial Last name Your social security number\nJane DOE\n' +
      "If a joint return, spouse's first name and initial Last name\nMARY ROE\n" +
      'Home address (number and street)\n12 OAK ST';
    const vault = new Vault();
    const masked = maskedText(text, labelFindings(text, detectWithRules(text), vault), vault);
    expect(masked).not.toMatch(/Jane|DOE|MARY|ROE/);
    expect(masked).toContain('Your first name and initial Last name Your social security number\n[PERSON_1]');
    expect(masked).toContain('Home address (number and street)\n[ADDRESS_1]');
  });
});
