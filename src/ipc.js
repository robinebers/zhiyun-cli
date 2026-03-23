"use strict";

const fs = require("node:fs/promises");
const net = require("node:net");

function createJsonLineServer(handler) {
  return net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";

    socket.on("data", async (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }
        let request;
        try {
          request = JSON.parse(line);
        } catch (error) {
          socket.write(`${JSON.stringify({ ok: false, error: "invalid json" })}\n`);
          socket.end();
          return;
        }

        try {
          const result = await handler(request);
          socket.write(`${JSON.stringify({ ok: true, result })}\n`);
        } catch (error) {
          socket.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
        }
        socket.end();
      }
    });
  });
}

async function sendIpcRequest(socketPath, request, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      if (!settled) {
        settled = true;
        reject(new Error("gateway request timed out"));
      }
    }, timeoutMs);

    const finish = (fn, value) => {
      clearTimeout(timer);
      if (settled) {
        return;
      }
      settled = true;
      fn(value);
    };

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) {
        return;
      }
      const line = buffer.slice(0, newline);
      try {
        const response = JSON.parse(line);
        if (!response.ok) {
          finish(reject, new Error(response.error || "gateway error"));
          return;
        }
        finish(resolve, response.result);
      } catch (error) {
        finish(reject, error);
      } finally {
        socket.end();
      }
    });
    socket.on("error", (error) => finish(reject, error));
  });
}

async function removeSocketIfPresent(socketPath) {
  try {
    await fs.unlink(socketPath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

module.exports = {
  createJsonLineServer,
  removeSocketIfPresent,
  sendIpcRequest
};
