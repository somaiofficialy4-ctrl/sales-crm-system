export type LatestRequestGate = {
  begin: () => number;
  isCurrent: (requestId: number) => boolean;
  invalidate: () => void;
};

/**
 * Monotonic request gate for detail views.
 * Only the most recently started request may apply its result.
 */
export function createLatestRequestGate(): LatestRequestGate {
  let sequence = 0;

  return {
    begin() {
      sequence += 1;
      return sequence;
    },
    isCurrent(requestId) {
      return requestId === sequence;
    },
    invalidate() {
      sequence += 1;
    }
  };
}
