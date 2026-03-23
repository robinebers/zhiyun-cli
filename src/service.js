"use strict";

const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const { ensureAppPaths, resolvePaths } = require("./config");
const { sendIpcRequest } = require("./ipc");

const execFileAsync = promisify(execFile);

function launchctlDomain(uid = process.getuid()) {
  return `gui/${uid}`;
}

function launchctlTarget(paths, uid = process.getuid()) {
  return `${launchctlDomain(uid)}/${paths.launchAgentLabel}`;
}

function renderLaunchAgentPlist({ label, cwd, nodePath, gatewayScriptPath, stdoutPath, stderrPath, appDir }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${gatewayScriptPath}</string>
    <string>daemon</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${cwd}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${appDir}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${stdoutPath}</string>
  <key>StandardErrorPath</key>
  <string>${stderrPath}</string>
</dict>
</plist>
`;
}

async function runLaunchctl(args) {
  try {
    return await execFileAsync("launchctl", args, { encoding: "utf8" });
  } catch (error) {
    error.stdout = error.stdout ?? "";
    error.stderr = error.stderr ?? "";
    throw error;
  }
}

async function isLaunchAgentLoaded(paths = resolvePaths()) {
  try {
    await runLaunchctl(["print", launchctlTarget(paths)]);
    return true;
  } catch {
    return false;
  }
}

async function waitForGatewayHealthy(socketPath, timeoutMs = 10000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      await sendIpcRequest(socketPath, { action: "ping" }, 1000);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("gateway did not become healthy in time");
}

async function installLaunchAgent({ paths = resolvePaths(), cwd, nodePath, gatewayScriptPath }) {
  await ensureAppPaths(paths);
  const plist = renderLaunchAgentPlist({
    label: paths.launchAgentLabel,
    cwd,
    nodePath,
    gatewayScriptPath,
    stdoutPath: paths.stdoutPath,
    stderrPath: paths.stderrPath,
    appDir: paths.homeDir
  });
  await fs.writeFile(paths.plistPath, plist, "utf8");
  const started = await startLaunchAgent({ paths });
  return {
    action: "install",
    installed: true,
    ...started
  };
}

async function startLaunchAgent({ paths = resolvePaths() }) {
  if (!(await fileExists(paths.plistPath))) {
    throw new Error(`launch agent is not installed: ${paths.plistPath}`);
  }
  if (await isLaunchAgentLoaded(paths)) {
    try {
      await sendIpcRequest(paths.socketPath, { action: "ping" }, 1000);
      return { action: "start", loaded: true, healthy: true, alreadyRunning: true };
    } catch {
      try {
        await runLaunchctl(["kickstart", "-k", launchctlTarget(paths)]);
      } catch {
      }
      await waitForGatewayHealthy(paths.socketPath);
      return { action: "start", loaded: true, healthy: true, alreadyRunning: false };
    }
  }
  await runLaunchctl(["bootstrap", launchctlDomain(), paths.plistPath]);
  await waitForGatewayHealthy(paths.socketPath);
  return { action: "start", loaded: true, healthy: true, alreadyRunning: false };
}

async function stopLaunchAgent({ paths = resolvePaths() }) {
  if (!(await isLaunchAgentLoaded(paths))) {
    return { action: "stop", loaded: false, alreadyStopped: true };
  }
  await runLaunchctl(["bootout", launchctlTarget(paths)]);
  return { action: "stop", loaded: false, alreadyStopped: false };
}

async function restartLaunchAgent({ paths = resolvePaths() }) {
  if (!(await fileExists(paths.plistPath))) {
    throw new Error(`launch agent is not installed: ${paths.plistPath}`);
  }
  if (await isLaunchAgentLoaded(paths)) {
    await runLaunchctl(["kickstart", "-k", launchctlTarget(paths)]);
  } else {
    await runLaunchctl(["bootstrap", launchctlDomain(), paths.plistPath]);
  }
  await waitForGatewayHealthy(paths.socketPath);
  return { action: "restart", loaded: true, healthy: true };
}

async function uninstallLaunchAgent({ paths = resolvePaths() }) {
  if (await isLaunchAgentLoaded(paths)) {
    await stopLaunchAgent({ paths });
  }
  try {
    await fs.unlink(paths.plistPath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  return { action: "uninstall", installed: false };
}

async function gatewayStatus(paths = resolvePaths()) {
  const installed = await fileExists(paths.plistPath);
  const loaded = installed ? await isLaunchAgentLoaded(paths) : false;
  let healthy = false;
  let gateway = null;
  try {
    gateway = await sendIpcRequest(paths.socketPath, { action: "status" }, 1000);
    healthy = true;
  } catch {
    healthy = false;
  }
  return {
    installed,
    loaded,
    healthy,
    paths: {
      socketPath: paths.socketPath,
      configPath: paths.configPath,
      plistPath: paths.plistPath,
      stdoutPath: paths.stdoutPath,
      stderrPath: paths.stderrPath
    },
    gateway
  };
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  gatewayStatus,
  installLaunchAgent,
  launchctlDomain,
  launchctlTarget,
  renderLaunchAgentPlist,
  restartLaunchAgent,
  startLaunchAgent,
  stopLaunchAgent,
  uninstallLaunchAgent,
  waitForGatewayHealthy
};
