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

/**
 * Reads the layouts ByteWriter writes. Every read is bounds-checked and
 * `done()` rejects trailing bytes, so a decoder accepts exactly one encoding.
 */
export class ByteReader {
  private offset = 0;

  constructor(private readonly data: Uint8Array) {}

  get remaining(): number {
    return this.data.length - this.offset;
  }

  private take(n: number, field: string): Uint8Array {
    if (n > this.remaining) throw new Error(`${field}: truncated`);
    const out = this.data.slice(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  u8(field = 'u8'): number {
    return this.take(1, field)[0] as number;
  }

  u16(field = 'u16'): number {
    const b = this.take(2, field);
    return ((b[0] as number) << 8) | (b[1] as number);
  }

  u32(field = 'u32'): number {
    const b = this.take(4, field);
    return (((b[0] as number) << 24) >>> 0) + (((b[1] as number) << 16) | ((b[2] as number) << 8) | (b[3] as number));
  }

  u64(field = 'u64'): number {
    let v = 0n;
    for (const byte of this.take(8, field)) v = (v << 8n) | BigInt(byte);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${field}: out of range`);
    return Number(v);
  }

  fixed(length: number, field = 'field'): Uint8Array {
    return this.take(length, field);
  }

  bytes(field = 'field'): Uint8Array {
    return this.take(this.u16(field), field);
  }

  text(field = 'field'): string {
    const raw = this.bytes(field);
    if (raw.length === 0) throw new Error(`${field}: must not be empty`);
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  }

  list<T>(read: (r: this) => T, field = 'list'): T[] {
    const n = this.u16(field);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read(this));
    return out;
  }

  /** Throws if any bytes are left over. */
  done(): void {
    if (this.remaining !== 0) throw new Error(`${this.remaining} unexpected trailing bytes`);
  }
}

function checkInt(n: number, max: number, kind: string): void {
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${kind}: out of range (${n})`);
}
