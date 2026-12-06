import { describe, expect, it } from 'vitest';
import { createLatestRequestGate } from '../../src/client/lib/latestRequest';

describe('Latest request protection', () => {
  it('rejects older responses after a newer request', () => {
    const gate = createLatestRequestGate();
    const first = gate.begin();
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });

  it('invalidates pending responses when the view closes', () => {
    const gate = createLatestRequestGate();
    const pending = gate.begin();
    gate.invalidate();
    expect(gate.isCurrent(pending)).toBe(false);
  });

  it('accepts new requests after invalidation', () => {
    const gate = createLatestRequestGate();
    const old = gate.begin();
    gate.invalidate();
    const current = gate.begin();
    expect(gate.isCurrent(old)).toBe(false);
    expect(gate.isCurrent(current)).toBe(true);
  });
});
