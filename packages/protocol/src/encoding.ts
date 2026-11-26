import { concat, utf8 } from './bytes.js';

// Deterministic binary encoding for signed messages. Every field has a fixed
// width or an explicit length prefix, and all integers are big-endian, so the
// same message always produces the same bytes in the browser, the coordinator
// and an Aiken validator. The layouts are documented in EVIDENCE.md.

const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

export class ByteWriter {
  private readonly parts: Uint8Array[] = [];

  u8(n: number): this {
    checkInt(n, 0xff, 'u8');
    this.parts.push(Uint8Array.of(n));
    return this;
  }

  u16(n: number): this {
    checkInt(n, U16_MAX, 'u16');
    this.parts.push(Uint8Array.of(n >>> 8, n & 0xff));
    return this;
  }

  u32(n: number): this {
    checkInt(n, U32_MAX, 'u32');
    this.parts.push(Uint8Array.of(n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff));
    return this;
  }

  /** Unsigned 64-bit, limited to safe integers (enough for millisecond timestamps). */
  u64(n: number): this {
    checkInt(n, Number.MAX_SAFE_INTEGER, 'u64');
    const out = new Uint8Array(8);
    let v = BigInt(n);
    for (let i = 7; i >= 0; i--) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    this.parts.push(out);
    return this;
  }

  /** Exactly `length` bytes, no prefix. For keys, hashes and nonces. */
  fixed(bytes: Uint8Array, length: number, field = 'field'): this {
    if (bytes.length !== length) throw new Error(`${field}: expected ${length} bytes, got ${bytes.length}`);
    this.parts.push(bytes.slice());
    return this;
  }

  /** u16 length prefix, then the bytes. */
  bytes(bytes: Uint8Array, field = 'field'): this {
    if (bytes.length > U16_MAX) throw new Error(`${field}: too long (${bytes.length} bytes)`);
    this.u16(bytes.length);
    this.parts.push(bytes.slice());
    return this;
  }

  /** UTF-8 text with a u16 length prefix. Must be non-empty. */
  text(value: string, field = 'field'): this {
    if (value.length === 0) throw new Error(`${field}: must not be empty`);
    return this.bytes(utf8(value), field);
  }

  /** u16 count, then each item. */
  list<T>(items: readonly T[], write: (w: this, item: T) => void, field = 'list'): this {
    if (items.length > U16_MAX) throw new Error(`${field}: too many items (${items.length})`);
    this.u16(items.length);
    for (const item of items) write(this, item);
    return this;
  }

  finish(): Uint8Array {
    return concat(...this.parts);
  }
}

function checkInt(n: number, max: number, kind: string): void {
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${kind}: out of range (${n})`);
}
