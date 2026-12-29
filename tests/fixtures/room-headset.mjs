import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { api } from "./room-browser.mjs";

// The JVM runs LandformRoom and LandformScene unchanged. Only the gateway uses
// pipes in place of HTTPS, and the clock moves on demand for polling tests.
export function headset(t, mf, live = false, roomResponses = []) {
  const child = spawn(
    process.env.LANDFORM_JAVA,
    [
      "-cp",
      process.env.LANDFORM_PROBE_CLASSPATH,
      "com.sloopworks.landform.RoomProbe",
      "quest/app/build/generated/landformAssets/demo.json",
      ...(live ? ["--live"] : []),
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
  const queue = [];
  let socket;
  const origin = "https://landform-planner-explorer.patjackson52.workers.dev";
  const invoke = async (cmd) => {
    send(cmd);
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, "Headset client exited early");
      const call = JSON.parse(line.value);
      if (call.state) return call.state;
      if (call.open) {
        const response = await mf.dispatchFetch(origin + call.path, {
          headers: {
            Authorization: "Bearer " + call.token,
            Upgrade: "websocket",
          },
        });
        assert.equal(response.status, 101);
        const connection = call.open;
        socket = response.webSocket;
        socket.addEventListener("message", (ev) =>
          queue.push({ connection, text: ev.data }),
        );
        socket.addEventListener("close", (ev) =>
          queue.push({ connection, end: ev.code }),
        );
        socket.accept();
        socket.send(JSON.stringify({ type: "ping" }));
        continue;
      }
      if (call.send) {
        socket.send(call.text);
        continue;
      }
      if (call.close) {
        if (socket.readyState === 1) socket.close(1000);
        continue;
      }
      const headers = { "Content-Type": "application/json" };
      if (call.token) headers.Authorization = "Bearer " + call.token;
      const response = await mf.dispatchFetch(origin + api + call.path, {
        method: call.method,
        headers,
        body: JSON.stringify(call.body),
      });
      const body = await response.json();
      if (call.path.includes("/room?since=")) roomResponses.push(body);
      send({ status: response.status, body });
    }
  };
  invoke.receive = async (predicate) => {
    const until = Date.now() + 7500;
    while (Date.now() < until) {
      if (!queue.length) {
        await new Promise((resolve) => setTimeout(resolve, 8));
        continue;
      }
      const state = await invoke(queue.shift());
      if (predicate(state)) return state;
    }
    throw Error(
      "Timed out waiting for the native room to receive " + predicate,
    );
  };
  return invoke;
}
