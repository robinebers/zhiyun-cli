"use strict";

const COMMANDS = {
  GET_VOLTAGE: 0x2001,
  GET_INFO: 0x2003,
  GET_DEVICE_ID: 0x2005,
  GET_FIRMWARE_VERSION: 0x8001,
  LIGHT: 0x1001,
  COLOR_TEMP: 0x1002,
  SLEEP: 0x1008
};

const DEFAULTS = {
  magic: 0x3c24,
  messageType: 0x0100,
  modeWrite: 0x01,
  modeRead: 0x00
};

const BLE = {
  serviceUuid: "0000fee9-0000-1000-8000-00805f9b34fb",
  writeUuid: "d44bc439-abfd-45a2-b575-925416129600",
  notifyUuid: "d44bc439-abfd-45a2-b575-925416129601"
};

function normalizeUuid(uuid) {
  const compact = uuid.toLowerCase().replace(/-/g, "");
  if (compact.length === 4) {
    return `0000${compact}00001000800000805f9b34fb`;
  }
  if (compact.length === 8) {
    return `${compact}00001000800000805f9b34fb`;
  }
  return compact;
}

function crc16Xmodem(bytes, seed = 0x0000) {
  let crc = seed & 0xffff;
  for (const byte of bytes) {
    crc ^= (byte & 0xff) << 8;
    for (let i = 0; i < 8; i += 1) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

function u16le(value) {
  const buffer = Buffer.allocUnsafe(2);
  buffer.writeUInt16LE(value & 0xffff, 0);
  return buffer;
}

function f32le(value) {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeFloatLE(value, 0);
  return buffer;
}

function encodeFrame({ commandId, payload = Buffer.alloc(0), seq = 0, messageType = DEFAULTS.messageType }) {
  const body = Buffer.concat([
    u16le(messageType),
    u16le(seq),
    u16le(commandId),
    payload
  ]);
  const length = body.length;
  const frameWithoutCrc = Buffer.concat([
    u16le(DEFAULTS.magic),
    u16le(length),
    body
  ]);
  const crc = crc16Xmodem(frameWithoutCrc.subarray(4));
  return Buffer.concat([frameWithoutCrc, u16le(crc)]);
}

function decodeFrame(buffer) {
  const bytes = Buffer.from(buffer);
  if (bytes.length < 10) {
    throw new Error(`frame too short: ${bytes.length}`);
  }

  const magic = bytes.readUInt16LE(0);
  const length = bytes.readUInt16LE(2);
  const expectedTotal = length + 6;

  if (magic !== DEFAULTS.magic) {
    throw new Error(`unexpected magic: 0x${magic.toString(16)}`);
  }

  if (expectedTotal !== bytes.length) {
    throw new Error(`length mismatch: header=${length} total=${bytes.length}`);
  }

  const actualCrc = bytes.readUInt16LE(bytes.length - 2);
  const computedCrc = crc16Xmodem(bytes.subarray(4, bytes.length - 2));
  if (actualCrc !== computedCrc) {
    throw new Error(`crc mismatch: expected=0x${computedCrc.toString(16)} actual=0x${actualCrc.toString(16)}`);
  }

  return {
    magic,
    length,
    messageType: bytes.readUInt16LE(4),
    seq: bytes.readUInt16LE(6),
    commandId: bytes.readUInt16LE(8),
    payload: bytes.subarray(10, bytes.length - 2),
    crc: actualCrc
  };
}

function encodeFunctionalPayload(deviceId, mode, valueBytes) {
  return Buffer.concat([
    u16le(deviceId),
    Buffer.from([mode & 0xff]),
    Buffer.from(valueBytes)
  ]);
}

function encodeDeviceScopedCommand(commandId, deviceId, mode, valueBytes, options = {}) {
  return encodeFrame({
    commandId,
    payload: encodeFunctionalPayload(deviceId, mode, valueBytes),
    ...options
  });
}

function encodeBrightnessSet(deviceId, brightness, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.LIGHT,
    deviceId,
    DEFAULTS.modeWrite,
    f32le(brightness),
    options
  );
}

function encodeBrightnessRead(deviceId, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.LIGHT,
    deviceId,
    DEFAULTS.modeRead,
    Buffer.alloc(4, 0x00),
    options
  );
}

function encodeColorTempSet(deviceId, colorTemp, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.COLOR_TEMP,
    deviceId,
    DEFAULTS.modeWrite,
    u16le(colorTemp),
    options
  );
}

function encodeColorTempRead(deviceId, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.COLOR_TEMP,
    deviceId,
    DEFAULTS.modeRead,
    Buffer.alloc(2, 0x00),
    options
  );
}

function encodeSleepSet(deviceId, sleepValue, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.SLEEP,
    deviceId,
    DEFAULTS.modeWrite,
    Buffer.from([sleepValue & 0xff]),
    options
  );
}

function encodeSleepRead(deviceId, options = {}) {
  return encodeDeviceScopedCommand(
    COMMANDS.SLEEP,
    deviceId,
    DEFAULTS.modeRead,
    Buffer.from([0x00]),
    options
  );
}

function encodeGlobalRead(commandId, options = {}) {
  return encodeFrame({ commandId, ...options });
}

function hex(buffer) {
  return Buffer.from(buffer).toString("hex");
}

function spacedHex(buffer) {
  return Buffer.from(buffer)
    .toString("hex")
    .match(/.{1,2}/g)
    ?.join(" ") ?? "";
}

module.exports = {
  BLE,
  COMMANDS,
  DEFAULTS,
  crc16Xmodem,
  decodeFrame,
  encodeBrightnessRead,
  encodeBrightnessSet,
  encodeColorTempRead,
  encodeColorTempSet,
  encodeDeviceScopedCommand,
  encodeFrame,
  encodeGlobalRead,
  encodeSleepRead,
  encodeSleepSet,
  hex,
  normalizeUuid,
  spacedHex,
  u16le
};
