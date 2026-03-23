"use strict";

const { ZhiyunBleSession } = require("./ble");
const { applyKnownPayloadToCache, clampBrightness, decodeNotification, requestToPacket } = require("./commands");
const { ensureAppPaths, readConfig, resolvePaths } = require("./config");
const { createJsonLineServer, removeSocketIfPresent } = require("./ipc");

function pendingKey(seq, commandId) {
  return `${seq}:${commandId}`;
}

function reconnectDelayMs(attempt) {
  return Math.min(1000 * (2 ** Math.max(0, attempt - 1)), 10000);
}

class ZhiyunGateway {
  constructor(options = {}) {
    this.paths = options.paths ?? resolvePaths();
    this.transportFactory = options.transportFactory ?? (() => new ZhiyunBleSession());
    this.requestTimeoutMs = options.requestTimeoutMs ?? 4000;
    this.server = null;
    this.transport = null;
    this.pending = new Map();
    this.connectPromise = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.closing = false;
    this.state = {
      connected: false,
      connecting: false,
      peripheral: null,
      characteristics: [],
      cache: {
        power: null,
        brightness: null,
        colorTemp: null,
        lastResponseAt: null
      },
      lastNotification: null,
      lastError: null,
      seq: 1
    };
  }

  async start() {
    this.closing = false;
    await ensureAppPaths(this.paths);
    await removeSocketIfPresent(this.paths.socketPath);
    this.server = createJsonLineServer((request) => this.handleRequest(request));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.paths.socketPath, () => {
        this.server.removeListener("error", reject);
        resolve();
      });
    });
    await this.maybeConnectInBackground();
  }

  async close() {
    this.closing = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("gateway shutting down"));
    }
    this.pending.clear();
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
    await removeSocketIfPresent(this.paths.socketPath);
  }

  async maybeConnectInBackground() {
    const config = await readConfig(this.paths);
    if (!config.device?.id) {
      return;
    }
    try {
      await this.ensureConnected(config.device);
    } catch (error) {
      this.state.lastError = error.message;
      this.scheduleReconnect();
    }
  }

  scheduleReconnect() {
    if (this.closing || this.reconnectTimer) {
      return;
    }
    this.reconnectAttempts += 1;
    const delay = reconnectDelayMs(this.reconnectAttempts);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        const config = await readConfig(this.paths);
        if (!config.device?.id) {
          return;
        }
        await this.ensureConnected(config.device);
      } catch (error) {
        this.state.lastError = error.message;
        this.scheduleReconnect();
      }
    }, delay);
  }

  async ensureConnected(deviceConfig) {
    if (
      this.state.connected &&
      this.transport &&
      this.state.peripheral?.id?.toLowerCase() === deviceConfig.id?.toLowerCase()
    ) {
      return;
    }
    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }

    this.state.connecting = true;
    this.connectPromise = (async () => {
      if (this.transport) {
        await this.transport.close();
        this.transport = null;
      }

      const transport = this.transportFactory();
      transport.on("notification", (data) => this.handleNotification(data));
      transport.on("disconnect", () => this.handleDisconnect());

      const connection = await transport.connect(deviceConfig);
      this.transport = transport;
      this.state.connected = true;
      this.state.connecting = false;
      this.state.lastError = null;
      this.state.peripheral = connection.peripheral;
      this.state.characteristics = connection.characteristics;
      this.reconnectAttempts = 0;
    })();

    try {
      await this.connectPromise;
    } finally {
      this.state.connecting = false;
      this.connectPromise = null;
    }
  }

  handleDisconnect() {
    this.state.connected = false;
    this.state.peripheral = null;
    this.transport = null;
    for (const [key, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("BLE connection disconnected"));
      this.pending.delete(key);
    }
    this.scheduleReconnect();
  }

  handleNotification(data) {
    const notification = decodeNotification(data);
    this.state.lastNotification = {
      rawHex: notification.rawHex,
      messageType: notification.frame.messageType,
      seq: notification.frame.seq,
      commandId: notification.frame.commandId,
      payloadHex: notification.payloadHex,
      known: notification.known
    };
    this.state.cache = applyKnownPayloadToCache(this.state.cache, notification.frame, notification.known);

    const key = pendingKey(notification.frame.seq, notification.frame.commandId);
    const pending = this.pending.get(key);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(key);
      pending.resolve({
        frame: {
          messageType: notification.frame.messageType,
          seq: notification.frame.seq,
          commandId: notification.frame.commandId,
          payloadHex: notification.payloadHex
        },
        known: notification.known
      });
    }
  }

  async handleRequest(request) {
    const action = request?.action;
    switch (action) {
      case "ping":
        return { ok: true };
      case "status":
        return this.getStatus();
      case "reload-config":
        await this.maybeConnectInBackground();
        return this.getStatus();
      case "power":
        return this.performWrite("power-set", { value: request.params?.enabled ? "on" : "off" });
      case "toggle-power":
        return this.togglePower();
      case "brightness":
        return this.performWrite("light-set", { value: request.params?.value });
      case "adjust-brightness":
        return this.adjustBrightness(request.params?.delta);
      case "temp":
        return this.performWrite("color-temp-set", { value: request.params?.value });
      case "read-power":
        return this.performRead("power-read");
      case "read-light":
        return this.performRead("light-read");
      case "read-temp":
        return this.performRead("color-temp-read");
      default:
        throw new Error(`unsupported gateway action: ${action}`);
    }
  }

  async performWrite(requestName, extra = {}) {
    const config = await readConfig(this.paths);
    if (!config.device?.id || config.device?.deviceNo == null) {
      throw new Error("default device is not configured");
    }
    await this.ensureConnected(config.device);
    const seq = this.nextSeq();
    const packet = requestToPacket(requestName, {
      deviceId: config.device.deviceNo,
      seq,
      ...extra
    });
    await this.transport.write(packet);
    if (requestName === "power-set") {
      this.state.cache.power = extra.value === "on";
    } else if (requestName === "light-set") {
      this.state.cache.brightness = Number(extra.value);
    } else if (requestName === "color-temp-set") {
      this.state.cache.colorTemp = Number(extra.value);
    }
    return {
      sent: requestName,
      seq,
      packetHex: packet.toString("hex"),
      cache: this.state.cache
    };
  }

  async performRead(requestName) {
    const config = await readConfig(this.paths);
    if (!config.device?.id || config.device?.deviceNo == null) {
      throw new Error("default device is not configured");
    }
    await this.ensureConnected(config.device);
    const seq = this.nextSeq();
    const packet = requestToPacket(requestName, {
      deviceId: config.device.deviceNo,
      seq
    });
    const response = this.awaitResponse(seq, packet.readUInt16LE(8));
    await this.transport.write(packet);
    const resolved = await response;
    return {
      sent: requestName,
      seq,
      packetHex: packet.toString("hex"),
      response: resolved,
      cache: this.state.cache
    };
  }

  async adjustBrightness(deltaValue) {
    const delta = Number(deltaValue);
    if (!Number.isFinite(delta)) {
      throw new Error(`invalid brightness delta: ${deltaValue}`);
    }

    const readResult = await this.performRead("light-read");
    const current = readResult.response?.known?.brightness;
    if (!Number.isFinite(current)) {
      throw new Error("could not read current brightness from the light");
    }

    const next = clampBrightness(current + delta);
    if (next === current) {
      return {
        previousBrightness: current,
        brightness: next,
        delta,
        changed: false,
        cache: this.state.cache
      };
    }

    await this.performWrite("light-set", { value: next });
    return {
      previousBrightness: current,
      brightness: next,
      delta,
      changed: true,
      cache: this.state.cache
    };
  }

  async togglePower() {
    const readResult = await this.performRead("power-read");
    const current = readResult.response?.known?.enabled;
    if (typeof current !== "boolean") {
      throw new Error("could not read current power state from the light");
    }

    const next = !current;
    await this.performWrite("power-set", { value: next ? "on" : "off" });
    return {
      previousEnabled: current,
      enabled: next,
      changed: current !== next,
      cache: this.state.cache
    };
  }

  awaitResponse(seq, commandId) {
    return new Promise((resolve, reject) => {
      const key = pendingKey(seq, commandId);
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`timed out waiting for response to seq=${seq} cmd=0x${commandId.toString(16)}`));
      }, this.requestTimeoutMs);
      this.pending.set(key, { resolve, reject, timer });
    });
  }

  nextSeq() {
    const seq = this.state.seq;
    this.state.seq = (this.state.seq + 1) & 0xffff;
    if (this.state.seq === 0) {
      this.state.seq = 1;
    }
    return seq;
  }

  getStatus() {
    return {
      connected: this.state.connected,
      connecting: this.state.connecting,
      peripheral: this.state.peripheral,
      characteristics: this.state.characteristics,
      cache: this.state.cache,
      lastNotification: this.state.lastNotification,
      lastError: this.state.lastError,
      socketPath: this.paths.socketPath,
      configPath: this.paths.configPath
    };
  }
}

async function runGatewayDaemon() {
  const gateway = new ZhiyunGateway();

  const shutdown = async () => {
    await gateway.close();
    process.exitCode = 0;
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await gateway.start();
}

if (require.main === module) {
  const command = process.argv[2];
  if (command === "daemon") {
    runGatewayDaemon().catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.error(`unknown gateway command: ${command ?? ""}`.trim());
    process.exitCode = 1;
  }
}

module.exports = {
  ZhiyunGateway,
  pendingKey,
  reconnectDelayMs,
  runGatewayDaemon
};
