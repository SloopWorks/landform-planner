import assert from "node:assert/strict";
import test from "node:test";
import { roomLink } from "../landscape/workspace-client.ts";

const full = { revision: 1, role: "editor", participants: [], layers: [], annotations: [{ id: "a" }] };
const short = {
  unchanged: true,
  roomVersion: "p:1",
  revision: 2,
  role: "viewer",
  participants: [{ id: "b" }],
};

function client(t, presence = false) {
  const received = [],
    errors = [],
    requests = [];
  let reply;
  globalThis.document = new EventTarget();
  globalThis.window = globalThis;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new Headers(init.headers).get("X-Landform-Profile"), "test-profile");
    requests.push([url, init.method]);
    return Response.json(reply, { status: reply.status ?? 200 });
  });
  const link = roomLink(
    "p",
    { cursor: () => [1, 2, 3] },
    (value) => received.push(value),
    (e) => errors.push(e),
    presence,
    "test-profile",
  );
  t.after(() => {
    link.leave(false);
    delete globalThis.document;
    delete globalThis.window;
  });
  return {
    received,
    requests,
    errors,
    link,
    poll(value) {
      reply = value;
      return link.poll();
    },
  };
}

test("conditional presence and passive rooms reuse only the collections and accept full replacements", async (t) => {
  const { received, requests, errors, poll } = client(t, true);
  await poll({ ...full, roomVersion: "p:1" });
  await poll(short);
  assert.deepEqual(requests, [
    ["/api/v1/projects/p/room", "POST"],
    ["/api/v1/projects/p/room?since=p%3A1", "GET"],
  ]);
  assert.equal(received[1].annotations, received[0].annotations);
  assert.equal(received[1].layers, received[0].layers);
  assert.deepEqual(received[1].participants, short.participants);
  assert.equal(received[1].role, "viewer");
  assert.equal(received[1].revision, 2);
  assert.equal(received[1].unchanged, undefined);
  await poll({ ...full, annotations: [], roomVersion: "p:2" });
  assert.deepEqual(received.at(-1).annotations, []);
  await poll(full);
  await poll(full);
  assert.equal(requests.at(-1)[0], "/api/v1/projects/p/room");
  assert.deepEqual(errors, []);
});

test("partial, mismatched and denied polls require a new full room", async (t) => {
  const { requests, errors, received, poll } = client(t);
  for (const bad of [short, { ...short, roomVersion: "p:2" }, { ...short, layers: [] }, { status: 404 }]) {
    if (bad !== short) await poll({ ...full, roomVersion: "p:1" });
    await poll(bad);
    await poll(full);
    assert.equal(requests.at(-1)[0], "/api/v1/projects/p/room");
  }
  assert.equal(errors.length, 4);
  assert.equal(received.length, 7);
});
