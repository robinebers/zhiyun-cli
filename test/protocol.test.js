"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  COMMANDS,
  crc16Xmodem,
  decodeFrame,
  encodeColorTempSet,
  encodeBrightnessSet,
  encodeGlobalRead,
  encodeSleepSet
} = require("../src/protocol");

test("crc16 xmodem matches reference vector", () => {
  const crc = crc16Xmodem(Buffer.from("123456789", "ascii"));
  assert.equal(crc, 0x31c3);
});

test("global read frame round-trips", () => {
  const packet = encodeGlobalRead(COMMANDS.GET_DEVICE_ID, { seq: 7 });
  const decoded = decodeFrame(packet);

  assert.equal(decoded.seq, 7);
  assert.equal(decoded.commandId, COMMANDS.GET_DEVICE_ID);
  assert.equal(decoded.payload.length, 0);
});

test("global read frame matches native header layout", () => {
  const packet = encodeGlobalRead(COMMANDS.GET_DEVICE_ID, { seq: 1 });
  assert.equal(packet.toString("hex"), "243c06000001010005207207");
});

test("brightness write encodes device-scoped payload", () => {
  const packet = encodeBrightnessSet(0x1234, 42.5, { seq: 3 });
  const decoded = decodeFrame(packet);

  assert.equal(decoded.seq, 3);
  assert.equal(decoded.commandId, COMMANDS.LIGHT);
  assert.equal(decoded.payload.readUInt16LE(0), 0x1234);
  assert.equal(decoded.payload[2], 0x01);
  assert.equal(decoded.payload.readFloatLE(3), 42.5);
});

test("power write preserves raw device number like 0x8003", () => {
  const packet = encodeSleepSet(0x8003, 0, { seq: 3 });
  const decoded = decodeFrame(packet);

  assert.equal(decoded.commandId, COMMANDS.SLEEP);
  assert.equal(decoded.payload.readUInt16LE(0), 0x8003);
  assert.equal(decoded.payload[2], 0x01);
  assert.equal(decoded.payload[3], 0x00);
});

test("color temp write encodes integer kelvin payload", () => {
  const packet = encodeColorTempSet(0x8003, 5600, { seq: 9 });
  const decoded = decodeFrame(packet);

  assert.equal(decoded.commandId, COMMANDS.COLOR_TEMP);
  assert.equal(decoded.payload.readUInt16LE(0), 0x8003);
  assert.equal(decoded.payload[2], 0x01);
  assert.equal(decoded.payload.readUInt16LE(3), 5600);
});
