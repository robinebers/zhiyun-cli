"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createJsonLineServer, removeSocketIfPresent, sendIpcRequest } = require("../src/ipc");

test("ipc server handles a json line request round-trip", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-ipc-"));
  const socketPath = path.join(dir, "gateway.sock");
  const server = createJsonLineServer(async (request) => {
    assert.equal(request.action, "ping");
    return { ok: true, seen: request.action };
  });

  try {
    await new Promise((resolve) => server.listen(socketPath, resolve));
    const result = await sendIpcRequest(socketPath, { action: "ping" }, 1000);
    assert.deepEqual(result, { ok: true, seen: "ping" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await removeSocketIfPresent(socketPath);
  }
});
