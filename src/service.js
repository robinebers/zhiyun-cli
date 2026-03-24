"use strict";

const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const { ensureAppPaths, resolvePaths } = require("./config");
const { sendIpcRequest } = require("./ipc");

const execFileAsync = promisify(execFile);
const LEGACY_LAUNCH_AGENT_LABELS = [
  "dev.rebers.zhiyun-reverse.gateway"
];

function launchctlDomain(uid = process.getuid()) {
  return `gui/${uid}`;
}

function launchctlTarget(paths, uid = process.getuid()) {
  return `${launchctlDomain(uid)}/${paths.launchAgentLabel}`;
}

function launchctlTargetForLabel(label, uid = process.getuid()) {
  return `${launchctlDomain(uid)}/${label}`;
}

function launchAgentPlistPath(launchAgentsDir, label) {
  return `${launchAgentsDir}/${label}.plist`;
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

async function isLaunchAgentLoadedForLabel(label, uid = process.getuid()) {
  try {
    await runLaunchctl(["print", launchctlTargetForLabel(label, uid)]);
    return true;
  } catch {
    return false;
  }
}

async function removeLegacyLaunchAgents(paths = resolvePaths()) {
  for (const label of LEGACY_LAUNCH_AGENT_LABELS) {
    if (label === paths.launchAgentLabel) {
      continue;
    }

    let removedLoadedAgent = false;
    if (await isLaunchAgentLoadedForLabel(label)) {
      await runLaunchctl(["bootout", launchctlTargetForLabel(label)]);
      removedLoadedAgent = true;
    }

    const plistPath = launchAgentPlistPath(paths.launchAgentsDir, label);
    try {
      await fs.unlink(plistPath);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }

    if (removedLoadedAgent) {
      await waitForGatewayUnavailable(paths);
    }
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

async function isGatewayHealthy(socketPath) {
  try {
    await sendIpcRequest(socketPath, { action: "ping" }, 1000);
    return true;
  } catch {
    return false;
  }
}

async function waitForGatewayUnavailable(paths = resolvePaths(), timeoutMs = 10000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const [loaded, healthy, socketExists] = await Promise.all([
      isLaunchAgentLoaded(paths),
      isGatewayHealthy(paths.socketPath),
      fileExists(paths.socketPath)
    ]);
    if (!loaded && !healthy && !socketExists) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("gateway did not shut down in time");
}

async function installLaunchAgent({ paths = resolvePaths(), cwd, nodePath, gatewayScriptPath }) {
  await ensureAppPaths(paths);
  await removeLegacyLaunchAgents(paths);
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
  await removeLegacyLaunchAgents(paths);
  await waitForGatewayUnavailable(paths).catch(() => {});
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
  await removeLegacyLaunchAgents(paths);
  if (!(await isLaunchAgentLoaded(paths))) {
    await waitForGatewayUnavailable(paths).catch(() => {});
    return { action: "stop", loaded: false, alreadyStopped: true };
  }
  await runLaunchctl(["bootout", launchctlTarget(paths)]);
  await waitForGatewayUnavailable(paths);
  return { action: "stop", loaded: false, alreadyStopped: false };
}

async function restartLaunchAgent({ paths = resolvePaths() }) {
  if (!(await fileExists(paths.plistPath))) {
    throw new Error(`launch agent is not installed: ${paths.plistPath}`);
  }
  await removeLegacyLaunchAgents(paths);
  if (await isLaunchAgentLoaded(paths)) {
    await runLaunchctl(["kickstart", "-k", launchctlTarget(paths)]);
  } else {
    await runLaunchctl(["bootstrap", launchctlDomain(), paths.plistPath]);
  }
  await waitForGatewayHealthy(paths.socketPath);
  return { action: "restart", loaded: true, healthy: true };
}

async function uninstallLaunchAgent({ paths = resolvePaths() }) {
  await removeLegacyLaunchAgents(paths);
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
  LEGACY_LAUNCH_AGENT_LABELS,
  gatewayStatus,
  installLaunchAgent,
  isGatewayHealthy,
  launchAgentPlistPath,
  launchctlDomain,
  launchctlTarget,
  launchctlTargetForLabel,
  removeLegacyLaunchAgents,
  renderLaunchAgentPlist,
  restartLaunchAgent,
  startLaunchAgent,
  stopLaunchAgent,
  uninstallLaunchAgent,
  waitForGatewayHealthy,
  waitForGatewayUnavailable
};
