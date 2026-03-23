"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { DEFAULT_DEVICE_NO, readConfig, resolvePaths, setDefaultDevice } = require("../src/config");

test("resolvePaths keeps config and socket inside the user app dir", () => {
  const paths = resolvePaths({ homeDir: "/tmp/example-home" });

  assert.equal(paths.appDir, "/tmp/example-home/.zhiyun-reverse");
  assert.equal(paths.configPath, "/tmp/example-home/.zhiyun-reverse/config.json");
  assert.equal(paths.socketPath, "/tmp/example-home/.zhiyun-reverse/gateway.sock");
});

test("setDefaultDevice persists the default light selection", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-config-"));
  const paths = resolvePaths({ homeDir });

  await setDefaultDevice({
    id: "0123456789abcdef0123456789abcdef",
    name: "MOLUS G60_DEMO",
    deviceNo: 0x8003
  }, paths);

  const config = await readConfig(paths);
  assert.deepEqual(config.device, {
    id: "0123456789abcdef0123456789abcdef",
    name: "MOLUS G60_DEMO",
    deviceNo: 0x8003
  });
});

test("setDefaultDevice falls back to the proven G60 raw device number", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-config-default-"));
  const paths = resolvePaths({ homeDir });

  await setDefaultDevice({
    id: "0123456789abcdef0123456789abcdef",
    name: "MOLUS G60_DEMO"
  }, paths);

  const config = await readConfig(paths);
  assert.equal(config.device.deviceNo, DEFAULT_DEVICE_NO);
});
