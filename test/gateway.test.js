"use strict";

const EventEmitter = require("node:events");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { writeConfig, resolvePaths } = require("../src/config");
const { ZhiyunGateway, reconnectDelayMs } = require("../src/gateway");
const { COMMANDS, encodeFrame, u16le } = require("../src/protocol");

class FakeTransport extends EventEmitter {
  constructor() {
    super();
    this.writes = [];
    this.connectedDevice = null;
    this.autoReply = null;
  }

  async connect(deviceConfig) {
    this.connectedDevice = deviceConfig;
    return {
      peripheral: {
        id: deviceConfig.id,
        name: deviceConfig.name ?? "",
        rssi: -50,
        address: ""
      },
      characteristics: []
    };
  }

  async write(packet) {
    this.writes.push(Buffer.from(packet));
    if (this.autoReply) {
      await this.autoReply(Buffer.from(packet), this);
    }
  }

  async close() {
    return;
  }
}

async function withGatewayConfig(fn) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhiyun-gateway-"));
  const paths = resolvePaths({ homeDir });
  await writeConfig({
    device: {
      id: "0123456789abcdef0123456789abcdef",
      name: "MOLUS G60_DEMO",
      deviceNo: 0x8003
    }
  }, paths);
  return fn(paths);
}

test("gateway correlates read replies by seq and command and updates cache", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.SLEEP,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00, 0x01])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    const result = await gateway.handleRequest({ action: "read-power" });
    assert.equal(result.response.known.enabled, true);
    assert.equal(gateway.state.cache.power, true);
    assert.equal(transport.connectedDevice.deviceNo, 0x8003);
  });
});

test("gateway read requests time out cleanly when no reply arrives", async () => {
  await withGatewayConfig(async (paths) => {
    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => new FakeTransport(),
      requestTimeoutMs: 25
    });

    await assert.rejects(
      () => gateway.handleRequest({ action: "read-light" }),
      /timed out waiting for response/
    );
  });
});

test("gateway adjust-brightness reads current brightness and writes the adjusted value", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const commandId = packet.readUInt16LE(8);
      if (commandId !== COMMANDS.LIGHT || packet[12] !== 0x00) {
        return;
      }
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.LIGHT,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00]), Buffer.from([0x00, 0x00, 0x20, 0x42])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    const result = await gateway.handleRequest({ action: "adjust-brightness", params: { delta: 10 } });
    assert.equal(result.previousBrightness, 40);
    assert.equal(result.brightness, 50);
    assert.equal(result.changed, true);
    assert.equal(transport.writes.length, 2);
    assert.equal(transport.writes[1].readFloatLE(13), 50);
  });
});

test("gateway adjust-brightness clamps to 0 and skips writes when delta is 0", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const commandId = packet.readUInt16LE(8);
      if (commandId !== COMMANDS.LIGHT || packet[12] !== 0x00) {
        return;
      }
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.LIGHT,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00]), Buffer.from([0x00, 0x00, 0x80, 0x3f])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    const decreased = await gateway.handleRequest({ action: "adjust-brightness", params: { delta: -10 } });
    assert.equal(decreased.previousBrightness, 1);
    assert.equal(decreased.brightness, 0);
    assert.equal(transport.writes[1].readFloatLE(13), 0);

    transport.writes.length = 0;
    const unchanged = await gateway.handleRequest({ action: "adjust-brightness", params: { delta: 0 } });
    assert.equal(unchanged.changed, false);
    assert.equal(unchanged.brightness, 1);
    assert.equal(transport.writes.length, 1);
  });
});

test("gateway adjust-brightness fails if current brightness cannot be read", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const commandId = packet.readUInt16LE(8);
      if (commandId !== COMMANDS.LIGHT || packet[12] !== 0x00) {
        return;
      }
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.LIGHT,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    await assert.rejects(
      () => gateway.handleRequest({ action: "adjust-brightness", params: { delta: 10 } }),
      /could not read current brightness/
    );
    assert.equal(transport.writes.length, 1);
  });
});

test("gateway toggle-power reads current power state and flips it", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const commandId = packet.readUInt16LE(8);
      if (commandId !== COMMANDS.SLEEP || packet[12] !== 0x00) {
        return;
      }
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.SLEEP,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00, 0x01])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    const result = await gateway.handleRequest({ action: "toggle-power" });
    assert.equal(result.previousEnabled, true);
    assert.equal(result.enabled, false);
    assert.equal(result.changed, true);
    assert.equal(transport.writes.length, 2);
    assert.equal(transport.writes[1][13], 0x00);
  });
});

test("gateway toggle-power fails if current power state cannot be read", async () => {
  await withGatewayConfig(async (paths) => {
    const transport = new FakeTransport();
    transport.autoReply = async (packet, self) => {
      const seq = packet.readUInt16LE(6);
      const commandId = packet.readUInt16LE(8);
      if (commandId !== COMMANDS.SLEEP || packet[12] !== 0x00) {
        return;
      }
      const response = encodeFrame({
        seq,
        commandId: COMMANDS.SLEEP,
        payload: Buffer.concat([u16le(0x8003), Buffer.from([0x00])])
      });
      process.nextTick(() => self.emit("notification", response));
    };

    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => transport,
      requestTimeoutMs: 100
    });

    await assert.rejects(
      () => gateway.handleRequest({ action: "toggle-power" }),
      /could not read current power state/
    );
    assert.equal(transport.writes.length, 1);
  });
});

test("gateway schedules reconnect with bounded backoff", () => {
  assert.equal(reconnectDelayMs(1), 1000);
  assert.equal(reconnectDelayMs(2), 2000);
  assert.equal(reconnectDelayMs(5), 10000);
});

test("gateway write requests do not mutate cache without a device notification", async () => {
  await withGatewayConfig(async (paths) => {
    const gateway = new ZhiyunGateway({
      paths,
      transportFactory: () => new FakeTransport(),
      requestTimeoutMs: 100
    });

    const result = await gateway.handleRequest({ action: "brightness", params: { value: 49 } });

    assert.equal(result.sent, "light-set");
    assert.equal(gateway.state.cache.brightness, null);
    assert.equal(gateway.state.cache.power, null);
    assert.equal(gateway.state.cache.colorTemp, null);
  });
});
