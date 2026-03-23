"use strict";

const {
  COMMANDS,
  decodeFrame,
  encodeBrightnessRead,
  encodeBrightnessSet,
  encodeColorTempRead,
  encodeColorTempSet,
  encodeGlobalRead,
  encodeSleepRead,
  encodeSleepSet,
  spacedHex
} = require("./protocol");

function parseInteger(value, fallback) {
  if (value == null) {
    return fallback;
  }
  const normalized = String(value).toLowerCase();
  if (normalized.startsWith("0x")) {
    return Number.parseInt(normalized, 16);
  }
  return Number.parseInt(normalized, 10);
}

function clampBrightness(value) {
  if (!Number.isFinite(value)) {
    throw new Error(`invalid brightness value: ${value}`);
  }
  return Math.min(100, Math.max(0, value));
}

function parseBooleanLike(value, fallback) {
  if (value == null) {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "on", "enable", "enabled", "awake", "wake"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "off", "disable", "disabled", "sleep", "asleep"].includes(normalized)) {
    return false;
  }
  return fallback;
}

function requestToPacket(request, options = {}) {
  const seq = parseInteger(options.seq, 0);
  const messageType = parseInteger(options.messageType ?? options["message-type"], undefined);
  const packetOptions = {
    seq,
    ...(messageType == null ? {} : { messageType })
  };
  const deviceId = parseInteger(options.deviceId ?? options["device-id"], 0);
  const value = options.value;

  switch (request) {
    case "device-id":
      return encodeGlobalRead(COMMANDS.GET_DEVICE_ID, packetOptions);
    case "info":
      return encodeGlobalRead(COMMANDS.GET_INFO, packetOptions);
    case "firmware":
      return encodeGlobalRead(COMMANDS.GET_FIRMWARE_VERSION, packetOptions);
    case "light-read":
      return encodeBrightnessRead(deviceId, packetOptions);
    case "color-temp-read":
      return encodeColorTempRead(deviceId, packetOptions);
    case "power-read":
    case "sleep-read":
      return encodeSleepRead(deviceId, packetOptions);
    case "light-set":
      if (value == null) {
        throw new Error("--value is required for light-set");
      }
      return encodeBrightnessSet(deviceId, Number.parseFloat(value), packetOptions);
    case "color-temp-set":
      if (value == null) {
        throw new Error("--value is required for color-temp-set");
      }
      return encodeColorTempSet(deviceId, parseInteger(value, 0), packetOptions);
    case "power-set": {
      const enabled =
        options.on === true ? true :
        options.off === true ? false :
        parseBooleanLike(value, undefined);
      if (enabled == null) {
        throw new Error("--value is required for power-set and must be one of: on/off, true/false, 1/0");
      }
      return encodeSleepSet(deviceId, enabled ? 1 : 0, packetOptions);
    }
    case "sleep-set":
      if (value == null) {
        throw new Error("--value is required for sleep-set");
      }
      return encodeSleepSet(deviceId, parseInteger(value, 0), packetOptions);
    default:
      throw new Error(`unsupported request: ${request}`);
  }
}

function readNullTerminatedStrings(buffer, count) {
  const fields = [];
  let start = 0;
  for (let i = 0; i < buffer.length && fields.length < count; i += 1) {
    if (buffer[i] !== 0x00) {
      continue;
    }
    fields.push(buffer.subarray(start, i).toString("utf8"));
    start = i + 1;
  }
  if (fields.length < count && start < buffer.length) {
    fields.push(buffer.subarray(start).toString("utf8"));
  }
  while (fields.length < count) {
    fields.push("");
  }
  return fields;
}

function parseFunctionalTarget(rawValue) {
  return {
    rawDeviceId: rawValue,
    deviceNo: rawValue,
    deviceId: rawValue & 0x7fff,
    responseFlag: Boolean(rawValue & 0x8000)
  };
}

function parseKnownPayload(frame) {
  switch (frame.commandId) {
    case COMMANDS.GET_INFO: {
      const [serialNo, version, model, functionMode] = readNullTerminatedStrings(frame.payload, 4);
      return { serialNo, version, model, functionMode };
    }
    case COMMANDS.GET_FIRMWARE_VERSION: {
      const [version] = readNullTerminatedStrings(frame.payload, 1);
      return { version };
    }
    case COMMANDS.LIGHT:
      if (frame.payload.length >= 7) {
        const target = parseFunctionalTarget(frame.payload.readUInt16LE(0));
        return {
          ...target,
          mode: frame.payload[2],
          brightness: frame.payload.readFloatLE(3)
        };
      }
      return null;
    case COMMANDS.COLOR_TEMP:
      if (frame.payload.length >= 5) {
        const target = parseFunctionalTarget(frame.payload.readUInt16LE(0));
        return {
          ...target,
          mode: frame.payload[2],
          colorTemp: frame.payload.readUInt16LE(3)
        };
      }
      return null;
    case COMMANDS.SLEEP:
      if (frame.payload.length >= 4) {
        const target = parseFunctionalTarget(frame.payload.readUInt16LE(0));
        const sleep = frame.payload[3];
        return {
          ...target,
          mode: frame.payload[2],
          sleep,
          enabled: sleep === 1
        };
      }
      return null;
    default:
      return null;
  }
}

function decodeNotification(data) {
  const frame = decodeFrame(data);
  const known = parseKnownPayload(frame);
  return {
    frame,
    known,
    rawHex: spacedHex(data),
    payloadHex: spacedHex(frame.payload)
  };
}

function applyKnownPayloadToCache(cache, frame, known) {
  if (!known) {
    return cache;
  }
  const next = { ...cache, lastResponseAt: new Date().toISOString() };
  if (frame.commandId === COMMANDS.LIGHT && typeof known.brightness === "number") {
    next.brightness = known.brightness;
  }
  if (frame.commandId === COMMANDS.COLOR_TEMP && typeof known.colorTemp === "number") {
    next.colorTemp = known.colorTemp;
  }
  if (frame.commandId === COMMANDS.SLEEP && typeof known.enabled === "boolean") {
    next.power = known.enabled;
  }
  return next;
}

module.exports = {
  applyKnownPayloadToCache,
  clampBrightness,
  decodeNotification,
  parseBooleanLike,
  parseInteger,
  parseKnownPayload,
  requestToPacket
};
