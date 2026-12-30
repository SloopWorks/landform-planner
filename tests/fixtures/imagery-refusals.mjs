// Independent expected outcomes for the Atlas queue, the original and
// preview read paths. Neither response order may hide a session expiry.
export const refusals = [
  { pair: [401, 403], expected: 401 },
  { pair: [403, 401], expected: 401 },
  { pair: [401, 410], expected: 401 },
  { pair: [410, 401], expected: 401 },
  { pair: [403, 410], expected: 403 },
  { pair: [410, 403], expected: 403 },
];

// Resolve both sets of headers together, even when the lookups start at
// different times. A queued third request must never reach the transport.
export function simultaneous(pair, onCancel) {
  const pending = [];
  return function fetch() {
    if (pending.length >= pair.length) throw Error("Unexpected follow-up lookup");
    const gate = Promise.withResolvers();
    pending.push(gate);
    if (pending.length === pair.length) {
      for (const [i, status] of pair.entries()) {
        const body = onCancel ? new ReadableStream({ cancel: onCancel }) : null;
        pending[i].resolve(new Response(body, { status }));
      }
    }
    return gate.promise;
  };
}
