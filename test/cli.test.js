"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const { createJsonLineServer, removeSocketIfPresent } = require("../src/ipc");

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(__dirname, "..");

test("packet command exposes the encoded frame from the new CLI", async () => {
  const { stdout } = await execFileAsync("node", [
    "src/cli.js",
    "packet",
    "--request",
    "power-set",
    "--device-id",
    "0x8003",
    "--off",
    "--seq",
    "1"
  ], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });

  assert.match(stdout.trim(), /^24 3c /);
});

test("control commands fail with a gateway-start hint when no socket is present", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-cli-"));

  await assert.rejects(
    execFileAsync("node", ["src/cli.js", "power", "on"], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8"
    }),
    /gateway is not running/
  );
});

test("device set defaults the raw device number when omitted", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-cli-device-set-"));

  await execFileAsync("node", [
    "src/cli.js",
    "device",
    "set",
    "--id",
    "0123456789abcdef0123456789abcdef",
    "--name",
    "MOLUS G60_DEMO"
  ], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOME: homeDir },
    encoding: "utf8"
  });

  const configRaw = await fs.readFile(path.join(homeDir, ".zhiyun-reverse", "config.json"), "utf8");
  const config = JSON.parse(configRaw);
  assert.equal(config.device.deviceNo, 0x8003);
});

test("adjust command sends a signed delta to the gateway", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-cli-adjust-"));
  const socketDir = path.join(homeDir, ".zhiyun-reverse");
  await fs.mkdir(socketDir, { recursive: true });
  const socketPath = path.join(socketDir, "gateway.sock");
  const requests = [];
  const server = createJsonLineServer(async (request) => {
    requests.push(request);
    return {
      previousBrightness: 40,
      brightness: 25,
      delta: -15,
      changed: true
    };
  });

  try {
    await new Promise((resolve) => server.listen(socketPath, resolve));
    const { stdout } = await execFileAsync("node", ["src/cli.js", "adjust", "-15"], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8"
    });

    assert.equal(requests[0].action, "adjust-brightness");
    assert.equal(requests[0].params.delta, -15);
    assert.match(stdout, /Brightness adjusted from 40 to 25/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await removeSocketIfPresent(socketPath);
  }
});

test("adjust command requires a numeric delta", async () => {
  await assert.rejects(
    execFileAsync("node", ["src/cli.js", "adjust"], {
      cwd: REPO_ROOT,
      encoding: "utf8"
    }),
    /adjust requires a numeric delta/
  );

  await assert.rejects(
    execFileAsync("node", ["src/cli.js", "adjust", "abc"], {
      cwd: REPO_ROOT,
      encoding: "utf8"
    }),
    /invalid adjust delta/
  );
});

test("toggle command sends a toggle-power request to the gateway", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-cli-toggle-"));
  const socketDir = path.join(homeDir, ".zhiyun-reverse");
  await fs.mkdir(socketDir, { recursive: true });
  const socketPath = path.join(socketDir, "gateway.sock");
  const requests = [];
  const server = createJsonLineServer(async (request) => {
    requests.push(request);
    return {
      previousEnabled: true,
      enabled: false,
      changed: true
    };
  });

  try {
    await new Promise((resolve) => server.listen(socketPath, resolve));
    const { stdout } = await execFileAsync("node", ["src/cli.js", "toggle"], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8"
    });

    assert.equal(requests[0].action, "toggle-power");
    assert.match(stdout, /Light turned off/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await removeSocketIfPresent(socketPath);
  }
});
