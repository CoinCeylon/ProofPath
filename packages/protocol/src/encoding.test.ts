import { describe, expect, it } from 'vitest';
import { toHex } from './bytes.js';
import { ByteWriter } from './encoding.js';
import { sealOutcome, tripRef, tripSealFindings } from './seal.js';

describe('byte writer', () => {
  it('writes big-endian integers and length prefixes', () => {
    const bytes = new ByteWriter()
      .u8(1)
      .u16(0x0203)
      .u32(0x04050607)
      .u64(1_795_660_800_000)
      .text('ab')
      .list([0x0a, 0x0b], (w, n) => w.u8(n))
      .finish();
    expect(toHex(bytes)).toBe('01' + '0203' + '04050607' + '000001a215b96000' + '00026162' + '00020a0b');
  });

  it('rejects out-of-range values, wrong widths and empty text', () => {
    expect(() => new ByteWriter().u8(256)).toThrow();
    expect(() => new ByteWriter().u16(-1)).toThrow();
    expect(() => new ByteWriter().u32(1.5)).toThrow();
    expect(() => new ByteWriter().u64(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => new ByteWriter().fixed(new Uint8Array(31), 32)).toThrow();
    expect(() => new ByteWriter().text('')).toThrow();
  });
});

describe('seal outcome', () => {
  it('follows the day-manifest rule', () => {
    expect(sealOutcome({ missingRequired: 0, mismatches: 0 })).toEqual({ outcome: 'Complete', faults: [] });
    expect(sealOutcome({ missingRequired: 0, mismatches: 2 })).toEqual({ outcome: 'Discrepancy', faults: ['mismatch'] });
    expect(sealOutcome({ missingRequired: 1, mismatches: 0 })).toEqual({ outcome: 'Incomplete', faults: ['missing_required'] });
  });

  it('keeps both faults when both occur', () => {
    expect(sealOutcome({ missingRequired: 1, mismatches: 1 })).toEqual({
      outcome: 'Incomplete',
      faults: ['missing_required', 'mismatch'],
    });
  });
});

describe('trip seal findings', () => {
  const a2 = { schoolId: 'school-a', phase: 'H2' as const };
  const a3 = { schoolId: 'school-a', phase: 'H3' as const };

  it('counts a required stage with only a one-sided batch as missing', () => {
    const f = tripSealFindings({
      expected: [a2, a3],
      batches: [
        { ...a2, paired: true, matched: true },
        { ...a3, paired: false, matched: false },
      ],
      missingStops: 0,
      openCases: 0,
    });
    expect(f).toEqual({ missingRequired: 1, mismatches: 0 });
  });

  it('adds differing roots to open cases, and missing stops to missing gates', () => {
    const f = tripSealFindings({ expected: [a2], batches: [{ ...a2, paired: true, matched: false }], missingStops: 2, openCases: 1 });
    expect(f).toEqual({ missingRequired: 2, mismatches: 2 });
  });

  it('refuses a batch for a stage the plan does not require', () => {
    expect(() => tripSealFindings({ expected: [a2], batches: [{ ...a3, paired: true, matched: true }], missingStops: 0, openCases: 0 })).toThrow();
  });

  it('names a trip by its salt, so the same id on another day is unlinkable', () => {
    const salt1 = '11'.repeat(32);
    const salt2 = '22'.repeat(32);
    expect(tripRef(salt1, 'trip-demo-1')).toMatch(/^[0-9a-f]{64}$/);
    expect(tripRef(salt1, 'trip-demo-1')).not.toBe(tripRef(salt2, 'trip-demo-1'));
  });
});
