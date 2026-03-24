"use strict";

const EventEmitter = require("node:events");

const { BLE, normalizeUuid } = require("./protocol");

let nobleInstance = null;

function noble() {
  if (!nobleInstance) {
    nobleInstance = require("@abandonware/noble");
  }
  return nobleInstance;
}

async function waitForPoweredOn() {
  const adapter = noble();
  if (adapter.state === "poweredOn") {
    return;
  }

  await new Promise((resolve, reject) => {
    const onStateChange = (state) => {
      if (state === "poweredOn") {
        adapter.removeListener("stateChange", onStateChange);
        resolve();
      } else if (state === "unsupported" || state === "unauthorized") {
        adapter.removeListener("stateChange", onStateChange);
        reject(new Error(`bluetooth state: ${state}`));
      }
    };
    adapter.on("stateChange", onStateChange);
  });
}

async function startScanning(serviceUuids = [], allowDuplicates = false) {
  const adapter = noble();
  await new Promise((resolve, reject) => {
    adapter.startScanning(serviceUuids, allowDuplicates, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function stopScanning() {
  const adapter = noble();
  await new Promise((resolve) => {
    adapter.stopScanning(() => resolve());
  });
}

async function connect(peripheral) {
  await new Promise((resolve, reject) => {
    peripheral.connect((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function disconnect(peripheral) {
  if (!peripheral || peripheral.state !== "connected") {
    return;
  }
  await new Promise((resolve) => {
    peripheral.disconnect(() => resolve());
  });
}

async function discoverAllServicesAndCharacteristics(peripheral) {
  return new Promise((resolve, reject) => {
    peripheral.discoverAllServicesAndCharacteristics((error, services, characteristics) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ services, characteristics });
    });
  });
}

async function subscribe(characteristic) {
  await new Promise((resolve, reject) => {
    characteristic.subscribe((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function write(characteristic, bytes, withoutResponse) {
  await new Promise((resolve, reject) => {
    characteristic.write(Buffer.from(bytes), withoutResponse, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function resolveWriteWithoutResponse(characteristic, preferredWithoutResponse) {
  const properties = Array.isArray(characteristic?.properties) ? characteristic.properties : [];
  const supportsWrite = properties.includes("write");
  const supportsWriteWithoutResponse = properties.includes("writeWithoutResponse");

  if (preferredWithoutResponse === true) {
    if (supportsWriteWithoutResponse) {
      return true;
    }
    if (supportsWrite) {
      return false;
    }
  }

  if (preferredWithoutResponse === false) {
    if (supportsWrite) {
      return false;
    }
    if (supportsWriteWithoutResponse) {
      return true;
    }
  }

  if (supportsWrite) {
    return false;
  }

  if (supportsWriteWithoutResponse) {
    return true;
  }

  throw new Error("write characteristic does not support write or writeWithoutResponse");
}

function describePeripheral(peripheral) {
  return {
    id: peripheral.id,
    address: peripheral.address,
    name: peripheral.advertisement?.localName ?? "",
    rssi: peripheral.rssi
  };
}

function describeCharacteristic(characteristic) {
  return {
    uuid: characteristic.uuid,
    properties: Array.isArray(characteristic.properties) ? characteristic.properties : []
  };
}

async function getZhiyunCharacteristics(peripheral) {
  const { services, characteristics } = await discoverAllServicesAndCharacteristics(peripheral);
  const service = services.find((entry) => normalizeUuid(entry.uuid) === normalizeUuid(BLE.serviceUuid));
  if (!service) {
    const discoveredServices = services.map((entry) => entry.uuid).join(", ");
    throw new Error(`service ${BLE.serviceUuid} not found; discovered services: ${discoveredServices}`);
  }

  const writeChar = characteristics.find((entry) => normalizeUuid(entry.uuid) === normalizeUuid(BLE.writeUuid));
  const notifyChar = characteristics.find((entry) => normalizeUuid(entry.uuid) === normalizeUuid(BLE.notifyUuid));
  if (!writeChar || !notifyChar) {
    const discoveredChars = characteristics.map((entry) => entry.uuid).join(", ");
    throw new Error(`required characteristics not found; discovered characteristics: ${discoveredChars}`);
  }

  return {
    service,
    writeChar,
    notifyChar,
    characteristics: characteristics.map(describeCharacteristic)
  };
}

async function scanPeripherals({ timeoutMs = 8000, nameFilter } = {}) {
  const adapter = noble();
  const seen = new Map();

  const onDiscover = (peripheral) => {
    const details = describePeripheral(peripheral);
    if (nameFilter && !details.name.toLowerCase().includes(nameFilter.toLowerCase())) {
      return;
    }
    if (seen.has(details.id)) {
      return;
    }
    seen.set(details.id, details);
  };

  adapter.on("discover", onDiscover);
  try {
    await waitForPoweredOn();
    await startScanning([], true);
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return [...seen.values()];
  } finally {
    adapter.removeListener("discover", onDiscover);
    await stopScanning();
  }
}

async function findPeripheral({ id, name, timeoutMs = 15000 }) {
  const adapter = noble();
  const targetId = id?.toLowerCase();
  const targetName = name?.toLowerCase();

  if (!targetId && !targetName) {
    throw new Error("missing peripheral id or name");
  }

  return new Promise(async (resolve, reject) => {
    let timer;

    const cleanup = async () => {
      clearTimeout(timer);
      adapter.removeListener("discover", onDiscover);
      await stopScanning();
    };

    const onDiscover = async (peripheral) => {
      const details = describePeripheral(peripheral);
      const idMatch = targetId && details.id.toLowerCase() === targetId;
      const nameMatch = targetName && details.name.toLowerCase().includes(targetName);
      if (!idMatch && !nameMatch) {
        return;
      }
      await cleanup();
      resolve(peripheral);
    };

    timer = setTimeout(async () => {
      await cleanup();
      reject(new Error("scan timed out"));
    }, timeoutMs);

    adapter.on("discover", onDiscover);
    try {
      await waitForPoweredOn();
      await startScanning([], true);
    } catch (error) {
      await cleanup();
      reject(error);
    }
  });
}

class ZhiyunBleSession extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = {
      scanTimeoutMs: options.scanTimeoutMs ?? 15000,
      withoutResponse: options.withoutResponse
    };
    this.peripheral = null;
    this.writeChar = null;
    this.writeWithoutResponse = null;
    this.notifyChar = null;
    this.characteristics = [];
    this.boundNotification = (data) => {
      this.emit("notification", data);
    };
  }

  async connect(deviceConfig) {
    if (!deviceConfig?.id && !deviceConfig?.name) {
      throw new Error("device config is missing peripheral id/name");
    }

    this.peripheral = await findPeripheral({
      id: deviceConfig.id,
      name: deviceConfig.name,
      timeoutMs: this.options.scanTimeoutMs
    });

    this.peripheral.once("disconnect", () => {
      this.emit("disconnect");
    });

    await connect(this.peripheral);
    const { writeChar, notifyChar, characteristics } = await getZhiyunCharacteristics(this.peripheral);
    this.writeChar = writeChar;
    this.writeWithoutResponse = resolveWriteWithoutResponse(writeChar, this.options.withoutResponse);
    this.notifyChar = notifyChar;
    this.characteristics = characteristics;
    this.notifyChar.on("data", this.boundNotification);
    await subscribe(this.notifyChar);
    return {
      peripheral: describePeripheral(this.peripheral),
      characteristics
    };
  }

  async write(packet) {
    if (!this.writeChar) {
      throw new Error("BLE session is not connected");
    }
    await write(this.writeChar, packet, this.writeWithoutResponse);
  }

  async close() {
    if (this.notifyChar) {
      this.notifyChar.removeListener("data", this.boundNotification);
    }
    await disconnect(this.peripheral);
    this.peripheral = null;
    this.writeChar = null;
    this.writeWithoutResponse = null;
    this.notifyChar = null;
    this.characteristics = [];
  }
}

module.exports = {
  BLE,
  ZhiyunBleSession,
  describePeripheral,
  findPeripheral,
  getZhiyunCharacteristics,
  noble,
  resolveWriteWithoutResponse,
  scanPeripherals,
  waitForPoweredOn
};
