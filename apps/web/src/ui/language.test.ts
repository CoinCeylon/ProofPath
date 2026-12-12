import { describe, expect, it } from 'vitest';
import { translator } from './language.js';
import { sinhala } from './sinhala.js';

describe('language selection', () => {
  const en = translator('en');
  const si = translator('si');

  it('uses English by default and preserves familiar technical terms in Sinhala', () => {
    expect(en('Enter Your PIN')).toBe('Enter Your PIN');
    expect(si('Enter Your PIN')).toBe('PIN එක දාන්න');
    expect(si('Scan Their Code')).toContain('scan');
    expect(si('Developer')).toBe('Developer');
    expect(si('constructor')).toBe('constructor');
  });

  it('reorders words without translating or reinterpreting inserted values', () => {
    const name = 'Guardian {1}';
    expect(si`Rider Details For ${name}`).toBe('Guardian {1} ගැන විස්තර');
    expect(si`${3} Children`).toBe('දරුවන් 3');
    expect(en`${3} Children`).toBe('3 Children');
    expect(si`Unknown ${name}`).toBe('Unknown Guardian {1}');
  });

  it('uses only placeholders provided by each source message', () => {
    for (const [source, text] of Object.entries(sinhala)) {
      for (const placeholder of text.match(/\{\d+\}/g) ?? []) {
        expect(source).toContain(placeholder);
      }
    }
  });
});
