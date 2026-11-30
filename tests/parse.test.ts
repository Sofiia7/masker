import { describe, expect, it } from 'vitest';
import { chunkText, parseDetectResponse } from '../src/detect/nano';
import { parseRisks } from '../src/cloud/risk';

describe('on-device response parsing', () => {
  const chunk = 'Dear Tomas, see you at Lakeview Neurology Associates.';
  it('keeps items that are really in the text, with the right offset', () => {
    const r = parseDetectResponse(JSON.stringify({ items: [{ text: 'Tomas', type: 'PERSON' }, { text: 'Lakeview Neurology Associates', type: 'ORG' }] }), chunk, 100);
    expect(r.map((f) => [f.type, f.text, f.start])).toEqual([
      ['PERSON', 'Tomas', 105],
      ['ORG', 'Lakeview Neurology Associates', 123],
    ]);
  });
  it('drops made-up items and broken JSON', () => {
    expect(parseDetectResponse(JSON.stringify({ items: [{ text: 'John Smith', type: 'PERSON' }] }), chunk, 0)).toEqual([]);
    expect(parseDetectResponse('not json', chunk, 0)).toEqual([]);
  });
});

describe('chunking', () => {
  it('covers the whole text with correct offsets', () => {
    const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} `.repeat(30)).join('\n\n');
    const chunks = chunkText(text, 1000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(text.slice(c.offset, c.offset + c.text.length)).toBe(c.text);
    expect(chunks.map((c) => c.text).join('')).toBe(text);
  });
});

describe('risk parsing', () => {
  const masked = 'You work as the only licensed falconry instructor in Millbrook. [PERSON_1] called.';
  it('keeps phrases from the masked text and drops labels or invented phrases', () => {
    const r = parseRisks(
      JSON.stringify({
        risks: [
          { phrase: 'the only licensed falconry instructor in Millbrook', reason: 'Very rare job in a small town.' },
          { phrase: '[PERSON_1] called', reason: 'x' },
          { phrase: 'lives near the lake', reason: 'x' },
        ],
      }),
      masked,
    );
    expect(r).toEqual([{ phrase: 'the only licensed falconry instructor in Millbrook', reason: 'Very rare job in a small town.' }]);
  });
});

describe('on-device findings with different case or spacing', () => {
  it('still finds the item in the text', () => {
    const chunk = 'Last name\nDOE   SMITH\nFirst name\nJANE';
    const r = parseDetectResponse(JSON.stringify({ items: [{ text: 'Doe Smith', type: 'PERSON' }, { text: 'Jane', type: 'PERSON' }] }), chunk, 0);
    expect(r.map((f) => f.text)).toEqual(['DOE   SMITH', 'JANE']);
  });
  it('drops form labels', () => {
    expect(parseDetectResponse(JSON.stringify({ items: [{ text: 'Social security number', type: 'ID' }] }), 'Your Social security number 123', 0)).toEqual([]);
  });
});
