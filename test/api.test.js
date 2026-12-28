/* Tests for the Doorbird API's request helper and its events parser, against a local server. */
"use strict";

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { format } from "node:util";
import { DoorbirdApi } from "../dist/doorbird-api.js";

async function newApi(t, handler) {
  const lines = [];
  const write = (message, ...parameters) => lines.push(format(message, ...parameters));
  const server = http.createServer(handler);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = "127.0.0.1:" + server.address().port.toString();
  const api = new DoorbirdApi({ debug: write, log: Object.assign(write, { warn: write }) }, "Test", address, "user", "secret");

  t.after(() => {
    api.stopEventMonitor();
    server.closeAllConnections();
    server.close();
  });

  return { address, api, lines };
}

test("HTTP 204 is a valid response without content", async (t) => {
  const { address, api, lines } = await newApi(t, (request, response) => response.writeHead(204).end());
  const response = await api.fetch("http://" + address + "/bha-api/light-on.cgi");

  assert.equal(response?.status, 204);
  assert.equal((await response.buffer()).length, 0);
  assert.deepEqual(lines, []);
});

test("A request that cannot be made says why, without the credentials", async (t) => {
  const { api, lines } = await newApi(t);

  for(const url of [ "ftp://user:secret@doorbird/image", "http://user:secret@[doorbird/image" ]) {
    lines.length = 0;
    assert.equal(await api.fetch(url), null);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^Test: Doorbird API error: TypeError/);
    assert.ok(!lines[0].includes("secret"));
  }
});

test("The events parser joins characters split across packets, and does not collect an endless line", async (t) => {
  const { api, lines } = await newApi(t, (request, response) => {
    const line = Buffer.from("Tür\r\n");

    response.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=--ioboundary" });
    response.write(line.subarray(0, 2));
    setTimeout(() => response.write(line.subarray(2)), 50);
    setTimeout(() => response.write("x".repeat(5000)), 100);
    setTimeout(() => response.write("\r\n"), 150);
  });
  const unknown = () => lines.filter((line) => line.includes("unknown response"));

  api.launchEventMonitor();

  for(const deadline = Date.now() + 3000; (unknown().length < 2) && (Date.now() < deadline);) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(unknown()[0], "Test: Received an unknown response: Tür.");
  assert.ok(unknown()[1].length < 1200, unknown()[1].length.toString() + " characters");
});
