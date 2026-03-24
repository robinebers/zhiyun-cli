"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { resolveWriteWithoutResponse } = require("../src/ble");

test("resolveWriteWithoutResponse prefers write with response when both modes exist", () => {
  const withoutResponse = resolveWriteWithoutResponse(
    { properties: ["writeWithoutResponse", "write"] }
  );

  assert.equal(withoutResponse, false);
});

test("resolveWriteWithoutResponse falls back to writeWithoutResponse when it is the only mode", () => {
  const withoutResponse = resolveWriteWithoutResponse(
    { properties: ["writeWithoutResponse"] }
  );

  assert.equal(withoutResponse, true);
});

test("resolveWriteWithoutResponse honors explicit write-with-response preference when supported", () => {
  const withoutResponse = resolveWriteWithoutResponse(
    { properties: ["writeWithoutResponse", "write"] },
    false
  );

  assert.equal(withoutResponse, false);
});
