import { Option } from 'effect';
import { ProtocolVersion } from '@midnightntwrk/wallet-sdk';

// Where preprod's dust event timeline reaches ledger v9, so a fresh dust wallet can start its v9 variant there and
// skip replaying the ledger-v8 dust history (about 1.86 million events at about 45 a second, roughly 12 hours).
//
// Wallet SDK 2.0.1 has this search built in (`skipLedgerV8DustHistory`), but against Blockfrost a probe times out
// partway through and the SDK silently falls back to the full replay. This is the same search, step for step
// (`narrowToBoundary` in wallet-sdk-dust-wallet/dist/v2/Sync.js), over one plain graphql-transport-ws connection (Node's WebSocket),
// where each probe answers in about 0.2 seconds.

export interface DustTimelineStart {
  /** The last dust event id below the boundary. */
  cursor: bigint;
  /** The version the first dust event at or beyond the boundary was reported at. */
  version: ProtocolVersion.ProtocolVersion;
}

interface DustEvent {
  id: number;
  version: bigint;
  maxId: number;
}

const PROBE_TIMEOUT_MS = 10_000;

/** Opens one indexer subscription connection and returns a probe for "the first dust event from `id` on". */
function connect(indexerWsUrl: string): Promise<{ firstFrom: (id: number | null) => Promise<DustEvent>; close: () => void }> {
  return new Promise((resolveConnection, rejectConnection) => {
    const ws = new WebSocket(indexerWsUrl, 'graphql-transport-ws');
    const waiting = new Map<string, { resolve: (e: DustEvent) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
    let next = 0;
    const fail = (error: Error) => {
      for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(error); }
      waiting.clear();
    };
    ws.onerror = () => {
      const error = new Error('could not reach the indexer websocket');
      rejectConnection(error);
      fail(error);
    };
    ws.onclose = () => fail(new Error('indexer connection closed'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'connection_init' }));
    ws.onmessage = (message) => {
      const m = JSON.parse(String(message.data)) as { type: string; id?: string; payload?: { data?: { dustLedgerEvents?: { id: number; maxId: number; protocolVersion: number } }; message?: string } | { message: string }[] };
      if (m.type === 'connection_ack') {
        resolveConnection({
          firstFrom: (id) => new Promise((resolve, reject) => {
            const sub = `probe-${next++}`;
            const timer = setTimeout(() => { waiting.delete(sub); reject(new Error(`no dust event from ${id ?? 'the start'} within ${PROBE_TIMEOUT_MS} ms`)); }, PROBE_TIMEOUT_MS);
            waiting.set(sub, { resolve, reject, timer });
            const args = id === null ? '' : `(id: ${id})`;
            ws.send(JSON.stringify({ id: sub, type: 'subscribe', payload: { query: `subscription { dustLedgerEvents${args} { id maxId protocolVersion } }` } }));
          }),
          close: () => ws.close(),
        });
        return;
      }
      const w = m.id ? waiting.get(m.id) : undefined;
      if (!w || !m.id) return;
      waiting.delete(m.id);
      clearTimeout(w.timer);
      ws.send(JSON.stringify({ id: m.id, type: 'complete' }));
      const event = !Array.isArray(m.payload) ? m.payload?.data?.dustLedgerEvents : undefined;
      if (m.type === 'next' && event) w.resolve({ id: event.id, maxId: event.maxId, version: BigInt(event.protocolVersion) });
      else w.reject(new Error(`indexer answered ${m.type}: ${JSON.stringify(m.payload).slice(0, 200)}`));
    };
  });
}

/** Where the dust timeline reaches `boundary`, or nothing when it starts at or beyond it or hasn't reached it. */
export async function findDustTimelineStart(indexerWsUrl: string, boundary: bigint): Promise<Option.Option<DustTimelineStart>> {
  const indexer = await connect(indexerWsUrl);
  try {
    const first = await indexer.firstFrom(null);
    const last = await indexer.firstFrom(first.maxId);
    if (first.version >= boundary || last.version < boundary) return Option.none();
    let low = first.id + 1;
    let high = last.id;
    let atHigh = last;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const probed = await indexer.firstFrom(middle);
      if (probed.version >= boundary) {
        high = middle;
        atHigh = probed;
      } else {
        low = probed.id + 1;
      }
    }
    return Option.some({ cursor: BigInt(low - 1), version: ProtocolVersion.ProtocolVersion(atHigh.version) });
  } finally {
    indexer.close();
  }
}
