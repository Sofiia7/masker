import { describe, expect, it } from 'vitest';
import { detectWithRules } from '../src/detect/rules';
import { labelFindings, maskedText, Vault } from '../src/mask';

// Fictional Russian payment slip: every name and number here is made up.
const SLIP = `Извещение
ИНН плательщика 123456789012
Плательщик: Иванова Мария Петровна
ИВАНОВА МАРИЯ ПЕТРОВНА
Дата рождения: 14.07.1990
СНИЛС 123-456-789 00
Паспорт 45 01 123456
Телефон +7 (916) 555-01-23
Адрес плательщика: 101000, г. Москва, ул. Примерная, д. 1, кв. 2
Счёт получателя 40102810545370000003
Исполнение запроса P001-0325000000-117400000
Кассир 16902 руб. 00 коп.
Мария, оплатите до 01.12.2026.`;

function maskAll(text: string) {
  const vault = new Vault();
  const spans = labelFindings(text, detectWithRules(text), vault);
  return { vault, masked: maskedText(text, spans, vault) };
}

describe('Russian documents', () => {
  it('hides names, numbers, phone and address', () => {
    const { masked } = maskAll(SLIP);
    for (const secret of [
      'Иванова', 'ИВАНОВА', 'Мария', '123456789012', '14.07.1990', '123-456-789 00', '45 01 123456', '555-01-23',
      'Примерная', '40102810545370000003', '0325000000',
    ]) {
      expect(masked, secret).not.toContain(secret);
    }
    expect(masked).toContain('Кассир 16902 руб. 00 коп.');
    expect(masked).toMatch(/Дата рождения: \[BIRTH_DATE_1\] \(age \d+\)/);
  });
});
