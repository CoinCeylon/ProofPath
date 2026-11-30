import {
  fromBase45,
  fromHex,
  observedSet,
  toBase45,
  toHex,
  type Hex,
  type ObservedSet,
  type ParentLink,
} from '@proofpath/protocol';

// A gate batch QR (offer or return) carries only signed Merkle ROOTS of who
// each phone saw, because the lists can be too large for one code. The
// coordinator needs the lists themselves, so each phone also shows a second
// "list code". It needs no signature of its own: the receiving phone checks
// that the list hashes to the root the other phone already signed, so a
// changed list is rejected.
//
//   PPL1: + base45( kind u8 (1 receiver, 2 giver) | n u8 | n × childRef (32)
//                   | giver only: m u8 | m × (childRef 32 ‖ parentReceipt 32) )

export const LIST_PREFIX = 'PPL1:';
const REF = 32;

export type GateList =
  | { kind: 'receiver'; observed: Hex[] }
  | { kind: 'giver'; observed: Hex[]; parents: ParentLink[] };

export function isGateListCode(text: string): boolean {
  return text.startsWith(LIST_PREFIX);
}

export function encodeGateList(list: GateList): string {
  const n = list.observed.length;
  const m = list.kind === 'giver' ? list.parents.length : 0;
  if (n > 255 || m > 255) throw new Error('Too many children for one gate list');
  const bytes = new Uint8Array(2 + n * REF + (list.kind === 'giver' ? 1 + m * 2 * REF : 0));
  let at = 0;
  bytes[at++] = list.kind === 'receiver' ? 1 : 2;
  bytes[at++] = n;
  for (const ref of list.observed) {
    bytes.set(fromHex(ref, REF), at);
    at += REF;
  }
  if (list.kind === 'giver') {
    bytes[at++] = m;
    for (const p of list.parents) {
      bytes.set(fromHex(p.childRef, REF), at);
      bytes.set(fromHex(p.parentReceipt, REF), at + REF);
      at += 2 * REF;
    }
  }
  return LIST_PREFIX + toBase45(bytes);
}

export function decodeGateList(text: string): GateList {
  if (!isGateListCode(text)) throw new Error('That is not a gate list code.');
  const bytes = fromBase45(text.slice(LIST_PREFIX.length));
  let at = 0;
  const take = (len: number): Uint8Array => {
    if (at + len > bytes.length) throw new Error('The gate list code is cut short.');
    const out = bytes.slice(at, at + len);
    at += len;
    return out;
  };
  const kind = take(1)[0];
  if (kind !== 1 && kind !== 2) throw new Error('Unknown gate list kind.');
  const n = take(1)[0] ?? 0;
  const observed: Hex[] = [];
  for (let i = 0; i < n; i++) observed.push(toHex(take(REF)));
  if (kind === 1) {
    if (at !== bytes.length) throw new Error('The gate list code has extra bytes.');
    return { kind: 'receiver', observed };
  }
  const m = take(1)[0] ?? 0;
  const parents: ParentLink[] = [];
  for (let i = 0; i < m; i++) parents.push({ childRef: toHex(take(REF)), parentReceipt: toHex(take(REF)) });
  if (at !== bytes.length) throw new Error('The gate list code has extra bytes.');
  return { kind: 'giver', observed, parents };
}

/** Whether a list is exactly the one behind a signed observed set (offer or return). */
export function listMatchesSigned(roster: Hex[], observed: Hex[], signed: ObservedSet): boolean {
  try {
    const set = observedSet(roster, observed);
    return (
      set.rosterSize === signed.rosterSize &&
      set.observedCount === signed.observedCount &&
      set.observedRoot === signed.observedRoot
    );
  } catch {
    return false;
  }
}