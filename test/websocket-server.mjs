// A local HTTP server that also answers websocket openings, for the tests of
// the subscribe routes: no dependency, text frames only (RFC 6455).
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { after } from "node:test";

// A test that fails before it closes its subscription leaves it reconnecting
// forever: 5 s after the file's last test, the process exits, so the failure
// is reported instead of hanging. Unref'd: a clean file exits at once.
after(() => {
  setTimeout(() => process.exit(), 5_000).unref();
});

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * An open websocket, server side: send() a text frame, messages() lists what
 * the client sent, close() ends it.
 */
class ServerSocket {
  constructor(socket) {
    this.socket = socket;
    this.received = [];
    this.closed = false;
    this.waiters = [];
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const frame = readFrame(buffer);
        if (frame === undefined) {
          break;
        }
        buffer = buffer.subarray(frame.length);
        if (frame.opcode === 0x8) {
          this.#closed();
          socket.end();
          return;
        }
        if (frame.opcode === 0x1) {
          this.received.push(frame.payload.toString("utf8"));
          this.#wake();
        }
      }
    });
    socket.on("close", () => this.#closed());
    socket.on("error", () => this.#closed());
  }

  /** Sends one text frame. */
  send(text) {
    if (!this.closed) {
      this.socket.write(frame(0x1, Buffer.from(text, "utf8")));
    }
  }

  /** Sends one message of the routes' shape: { type, data_base64 }. */
  sendMessage(type, data) {
    const json = typeof data === "string" ? data : JSON.stringify(data);
    this.send(JSON.stringify({ type, data_base64: Buffer.from(json).toString("base64") }));
  }

  /** Closes the connection with a close frame. */
  close() {
    if (!this.closed) {
      this.socket.write(frame(0x8, Buffer.from([0x03, 0xe8])));
      this.socket.end();
    }
  }

  /** Resolves once the client sent n messages, or closed. */
  async waitForMessages(n) {
    while (this.received.length < n && !this.closed) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    return this.received;
  }

  /** Resolves once the connection is closed. */
  async waitForClose() {
    while (!this.closed) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
  }

  #closed() {
    this.closed = true;
    this.#wake();
  }

  #wake() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) {
      wake();
    }
  }
}

function frame(opcode, payload) {
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x80 | opcode, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** One client frame (always masked), or undefined until it is all there. */
function readFrame(buffer) {
  if (buffer.length < 2) {
    return undefined;
  }
  const opcode = buffer[0] & 0x0f;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) {
      return undefined;
    }
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) {
      return undefined;
    }
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const masked = (buffer[1] & 0x80) !== 0;
  const maskLength = masked ? 4 : 0;
  if (buffer.length < offset + maskLength + length) {
    return undefined;
  }
  const mask = buffer.subarray(offset, offset + maskLength);
  const payload = Buffer.from(buffer.subarray(offset + maskLength, offset + maskLength + length));
  if (masked) {
    for (let i = 0; i < payload.length; i++) {
      payload[i] ^= mask[i % 4];
    }
  }
  return { opcode, payload, length: offset + maskLength + length };
}

/**
 * Starts a server on 127.0.0.1. onRequest(request, body) answers plain
 * requests: { status, body?, headers? }. onUpgrade(request) answers websocket
 * openings: a number refuses with that status, "open" opens the socket and
 * hands it to onSocket(socket, request).
 * Every request (plain or websocket) is kept in `requests` with its URL and
 * headers.
 */
export async function startServer({ onRequest, onUpgrade, onSocket }) {
  const requests = [];
  const sockets = new Set();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    requests.push({
      kind: "http",
      method: request.method,
      url: request.url,
      headers: request.headers,
      body,
    });
    const answer = await onRequest(request, body);
    response.writeHead(answer.status, answer.headers ?? {});
    response.end(answer.body ?? "");
  });
  server.on("upgrade", async (request, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    requests.push({
      kind: "websocket",
      method: request.method,
      url: request.url,
      headers: request.headers,
    });
    const answer = await onUpgrade(request);
    if (answer !== "open") {
      socket.end(`HTTP/1.1 ${answer} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const accept = createHash("sha1")
      .update(request.headers["sec-websocket-key"] + GUID)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    onSocket(new ServerSocket(socket), request);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    host: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
