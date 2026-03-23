#!/usr/bin/env node
"use strict";

const path = require("node:path");

const { scanPeripherals } = require("./ble");
const { clampBrightness, parseInteger, requestToPacket } = require("./commands");
const { DEFAULT_DEVICE_NO, readConfig, resolvePaths, setDefaultDevice } = require("./config");
const { sendIpcRequest } = require("./ipc");
const {
  gatewayStatus,
  installLaunchAgent,
  restartLaunchAgent,
  startLaunchAgent,
  stopLaunchAgent,
  uninstallLaunchAgent
} = require("./service");

const CLI_NAME = "zhuyun-cli";
const PACKAGE_ROOT = path.resolve(__dirname, "..");
const GATEWAY_SCRIPT_PATH = path.join(__dirname, "gateway.js");

function usage() {
  console.log(`Usage:
  ${CLI_NAME} gateway install|uninstall|start|stop|restart|status [--json]
  ${CLI_NAME} device scan [--timeout 8] [--name molus] [--json]
  ${CLI_NAME} device set --id <peripheral-id> [--device-no <n>] [--name <name>] [--json]
  ${CLI_NAME} device show [--json]
  ${CLI_NAME} power on|off [--json]
  ${CLI_NAME} toggle [--json]
  ${CLI_NAME} brightness <0-100> [--json]
  ${CLI_NAME} adjust <delta> [--json]
  ${CLI_NAME} temp <kelvin> [--json]
  ${CLI_NAME} status [--json]
  ${CLI_NAME} read power|light|temp [--json]

Advanced:
  ${CLI_NAME} packet --request <kind> [--device-id <n>] [--value <n>] [--on|--off] [--seq <n>] [--message-type <hex>]
`);
}

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
      continue;
    }
    flags[key] = next;
    i += 1;
  }
  return { positionals, flags };
}

function printResult(result, jsonOutput, humanFormatter) {
  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (humanFormatter) {
    console.log(humanFormatter(result));
    return;
  }
  console.log(result);
}

function requireGatewayHelp(error) {
  if (error.code === "ENOENT" || /connect ENOENT|ECONNREFUSED|ENOENT/.test(error.message)) {
    throw new Error(`gateway is not running; run \`${CLI_NAME} gateway start\` or \`${CLI_NAME} gateway install\``);
  }
  if (/gateway request timed out/i.test(error.message)) {
    throw new Error("the gateway is running, but the light did not answer in time");
  }
  if (/scan timed out/i.test(error.message)) {
    throw new Error("could not find the configured light; make sure it is on and not connected in the mobile app");
  }
  if (/launch agent is not installed/i.test(error.message)) {
    throw new Error(`gateway is not installed; run \`${CLI_NAME} gateway install\``);
  }
  throw error;
}

function humanizeCliError(error) {
  try {
    requireGatewayHelp(error);
  } catch (normalized) {
    error = normalized;
  }
  if (/gateway did not become healthy in time/i.test(error.message)) {
    return new Error("gateway started, but it did not become ready in time");
  }
  if (/Command failed: launchctl/i.test(error.message)) {
    return new Error("could not control the macOS gateway service");
  }
  return error;
}

async function sendGatewayAction(paths, action, params, timeoutMs) {
  try {
    return await sendIpcRequest(paths.socketPath, { action, params }, timeoutMs);
  } catch (error) {
    requireGatewayHelp(error);
  }
}

function formatGatewayStatus(result) {
  const lines = [
    `installed: ${result.installed}`,
    `loaded: ${result.loaded}`,
    `healthy: ${result.healthy}`
  ];
  if (result.gateway) {
    lines.push(`connected: ${result.gateway.connected}`);
    lines.push(`device: ${result.gateway.peripheral?.name ?? result.gateway.peripheral?.id ?? "n/a"}`);
    lines.push(`power: ${result.gateway.cache?.power}`);
    lines.push(`brightness: ${result.gateway.cache?.brightness}`);
    lines.push(`temp: ${result.gateway.cache?.colorTemp}`);
  }
  return lines.join("\n");
}

function formatDeviceConfig(result) {
  if (!result.device) {
    return "default device: not configured";
  }
  return [
    `id: ${result.device.id}`,
    `name: ${result.device.name ?? ""}`,
    `deviceNo: ${result.device.deviceNo} (0x${result.device.deviceNo.toString(16)})`
  ].join("\n");
}

function formatActionResult(result) {
  if (result.response?.known?.enabled != null) {
    return `Power: ${result.response.known.enabled ? "on" : "off"}`;
  }
  if (typeof result.response?.known?.brightness === "number") {
    return `Brightness: ${result.response.known.brightness}`;
  }
  if (typeof result.response?.known?.colorTemp === "number") {
    return `Color temperature: ${result.response.known.colorTemp}K`;
  }
  return "OK";
}

function formatScanResults(results) {
  if (!results.length) {
    return "no devices found";
  }
  return results
    .map((entry) => `${entry.id}\t${entry.address}\t${entry.rssi}\t${entry.name}`)
    .join("\n");
}

function formatGatewayMutation(result) {
  switch (result.action) {
    case "install":
      return "Gateway installed and started.";
    case "start":
      return result.alreadyRunning ? "Gateway is already running." : "Gateway started.";
    case "stop":
      return result.alreadyStopped ? "Gateway was already stopped." : "Gateway stopped.";
    case "restart":
      return "Gateway restarted.";
    case "uninstall":
      return "Gateway uninstalled.";
    default:
      return "OK";
  }
}

function formatPowerWrite(enabled) {
  return enabled ? "Light turned on." : "Light turned off.";
}

function formatToggleResult(result) {
  return formatPowerWrite(result.enabled);
}

function formatBrightnessWrite(value) {
  return `Brightness set to ${value}.`;
}

function formatTempWrite(value) {
  return `Color temperature set to ${value}K.`;
}

function formatAdjustResult(result) {
  if (!result.changed) {
    return `Brightness remains at ${result.brightness}.`;
  }
  return `Brightness adjusted from ${result.previousBrightness} to ${result.brightness}.`;
}

async function gatewayCommand(subcommand, flags, paths) {
  switch (subcommand) {
    case "install":
      return installLaunchAgent({
        paths,
        cwd: PACKAGE_ROOT,
        nodePath: process.execPath,
        gatewayScriptPath: GATEWAY_SCRIPT_PATH
      });
    case "uninstall":
      return uninstallLaunchAgent({ paths });
    case "start":
      return startLaunchAgent({ paths });
    case "stop":
      return stopLaunchAgent({ paths });
    case "restart":
      return restartLaunchAgent({ paths });
    case "status":
      return gatewayStatus(paths);
    default:
      throw new Error(`unknown gateway command: ${subcommand ?? ""}`.trim());
  }
}

async function deviceCommand(subcommand, flags, paths) {
  switch (subcommand) {
    case "scan":
      return scanPeripherals({
        timeoutMs: parseInteger(flags.timeout, 8) * 1000,
        nameFilter: flags.name
      });
    case "set": {
      if (!flags.id) {
        throw new Error("device set requires --id");
      }
      const deviceNo = flags["device-no"] == null ? DEFAULT_DEVICE_NO : parseInteger(flags["device-no"], DEFAULT_DEVICE_NO);
      const result = await setDefaultDevice({
        id: flags.id,
        name: flags.name ?? "",
        deviceNo
      }, paths);
      try {
        await sendGatewayAction(paths, "reload-config", {}, 1000);
      } catch {
      }
      return result;
    }
    case "show":
      return readConfig(paths);
    default:
      throw new Error(`unknown device command: ${subcommand ?? ""}`.trim());
  }
}

function legacyPacketCommand(flags) {
  if (!flags.request) {
    throw new Error("packet requires --request");
  }
  const packet = requestToPacket(flags.request, flags);
  console.log(packet.toString("hex").match(/.{1,2}/g)?.join(" ") ?? "");
}

async function main() {
  const { positionals, flags } = parseArgv(process.argv.slice(2));
  const jsonOutput = Boolean(flags.json);
  const paths = resolvePaths();
  const [command, subcommand] = positionals;

  if (!command || command === "help" || command === "--help" || command === "-h" || flags.help) {
    usage();
    return;
  }

  switch (command) {
    case "gateway": {
      const result = await gatewayCommand(subcommand, flags, paths);
      printResult(result, jsonOutput, subcommand === "status" ? formatGatewayStatus : formatGatewayMutation);
      return;
    }
    case "device": {
      const result = await deviceCommand(subcommand, flags, paths);
      printResult(result, jsonOutput, subcommand === "scan" ? formatScanResults : formatDeviceConfig);
      return;
    }
    case "power": {
      if (subcommand !== "on" && subcommand !== "off") {
        throw new Error("power requires `on` or `off`");
      }
      const result = await sendGatewayAction(paths, "power", { enabled: subcommand === "on" }, 5000);
      printResult(result, jsonOutput, () => formatPowerWrite(subcommand === "on"));
      return;
    }
    case "toggle": {
      if (subcommand != null) {
        throw new Error("toggle does not accept extra arguments");
      }
      const result = await sendGatewayAction(paths, "toggle-power", {}, 7000);
      printResult(result, jsonOutput, formatToggleResult);
      return;
    }
    case "brightness": {
      if (subcommand == null) {
        throw new Error("brightness requires a numeric value");
      }
      const value = clampBrightness(Number.parseFloat(subcommand));
      const result = await sendGatewayAction(paths, "brightness", { value }, 5000);
      printResult(result, jsonOutput, () => formatBrightnessWrite(value));
      return;
    }
    case "adjust": {
      if (subcommand == null) {
        throw new Error("adjust requires a numeric delta");
      }
      const delta = Number.parseFloat(subcommand);
      if (!Number.isFinite(delta)) {
        throw new Error(`invalid adjust delta: ${subcommand}`);
      }
      const result = await sendGatewayAction(paths, "adjust-brightness", { delta }, 7000);
      printResult(result, jsonOutput, formatAdjustResult);
      return;
    }
    case "temp": {
      if (subcommand == null) {
        throw new Error("temp requires a numeric value");
      }
      const value = parseInteger(subcommand, Number.NaN);
      if (!Number.isFinite(value)) {
        throw new Error(`invalid temp value: ${subcommand}`);
      }
      const result = await sendGatewayAction(paths, "temp", { value }, 5000);
      printResult(result, jsonOutput, () => formatTempWrite(value));
      return;
    }
    case "status": {
      const result = await sendGatewayAction(paths, "status", {}, 3000);
      printResult(result, jsonOutput, (value) => formatGatewayStatus({ installed: true, loaded: true, healthy: true, gateway: value }));
      return;
    }
    case "read": {
      const actionMap = {
        power: "read-power",
        light: "read-light",
        temp: "read-temp"
      };
      const action = actionMap[subcommand];
      if (!action) {
        throw new Error("read requires one of: power, light, temp");
      }
      const result = await sendGatewayAction(paths, action, {}, 6000);
      printResult(result, jsonOutput, formatActionResult);
      return;
    }
    case "packet":
      legacyPacketCommand(flags);
      return;
    default:
      usage();
      throw new Error(`unknown command: ${command}`);
  }
}

main().catch((error) => {
  const normalized = humanizeCliError(error);
  console.error(normalized.message);
  process.exitCode = 1;
});
