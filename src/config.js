"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const APP_DIRNAME = ".zhiyun-reverse";
const DEFAULT_GATEWAY_LABEL = "dev.zhuyun-cli.gateway";
const DEFAULT_DEVICE_NO = 0x8003;

function resolvePaths(overrides = {}) {
  const homeDir = overrides.homeDir ?? os.homedir();
  const appDir = overrides.appDir ?? path.join(homeDir, APP_DIRNAME);
  const launchAgentsDir = overrides.launchAgentsDir ?? path.join(homeDir, "Library", "LaunchAgents");

  return {
    homeDir,
    appDir,
    configPath: overrides.configPath ?? path.join(appDir, "config.json"),
    socketPath: overrides.socketPath ?? path.join(appDir, "gateway.sock"),
    stdoutPath: overrides.stdoutPath ?? path.join(appDir, "gateway.stdout.log"),
    stderrPath: overrides.stderrPath ?? path.join(appDir, "gateway.stderr.log"),
    launchAgentsDir,
    launchAgentLabel: overrides.launchAgentLabel ?? DEFAULT_GATEWAY_LABEL,
    plistPath: overrides.plistPath ?? path.join(launchAgentsDir, `${overrides.launchAgentLabel ?? DEFAULT_GATEWAY_LABEL}.plist`)
  };
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function ensureAppPaths(paths) {
  await ensureDir(paths.appDir);
  await ensureDir(paths.launchAgentsDir);
}

function defaultConfig() {
  return {
    device: null
  };
}

async function readConfig(paths = resolvePaths()) {
  try {
    const raw = await fs.readFile(paths.configPath, "utf8");
    return {
      ...defaultConfig(),
      ...JSON.parse(raw)
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return defaultConfig();
    }
    throw error;
  }
}

async function writeConfig(config, paths = resolvePaths()) {
  await ensureAppPaths(paths);
  const normalized = {
    ...defaultConfig(),
    ...config
  };
  await fs.writeFile(paths.configPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

async function setDefaultDevice(device, paths = resolvePaths()) {
  const config = await readConfig(paths);
  config.device = {
    id: String(device.id),
    name: device.name ?? "",
    deviceNo: Number(device.deviceNo ?? DEFAULT_DEVICE_NO)
  };
  return writeConfig(config, paths);
}

module.exports = {
  DEFAULT_DEVICE_NO,
  DEFAULT_GATEWAY_LABEL,
  ensureAppPaths,
  readConfig,
  resolvePaths,
  setDefaultDevice,
  writeConfig
};
