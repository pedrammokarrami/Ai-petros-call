// Minimal WebSocket relay for live call audio between the paired Android phone
// and the web app. No dependencies: RFC 6455 handshake and framing on raw sockets.
import crypto from 'node:crypto';
import { timingSafeEqual } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + GUID).digest('base64');
}

export function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, body]);
}

// Reads complete frames out of an accumulating buffer; calls onFrame for each.
export function createFrameReader(onFrame) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const first = buffer[0];
      const second = buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < offset + 2) return;
        length = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buffer.length < offset + 8) return;
        length = Number(buffer.readBigUInt64BE(offset));
        offset += 8;
      }
      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      buffer = buffer.subarray(offset + length);
      onFrame(opcode, payload);
    }
  };
}

function writeHttpError(socket, status, reason) {
  try {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.end();
  } catch {
    /* ignore */
  }
}

export function createAudioRooms(logger = console) {
  const rooms = new Map(); // deviceId -> Set<conn>

  function peerSummary(room) {
    const peers = [];
    for (const conn of room) peers.push(conn.role);
    return peers;
  }

  function sendJson(conn, value) {
    try {
      conn.socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(value))));
    } catch {
      /* ignore */
    }
  }

  function broadcast(room, from, opcode, payload) {
    for (const conn of room) {
      if (conn === from) continue;
      try {
        conn.socket.write(encodeFrame(opcode, payload));
      } catch {
        /* ignore */
      }
    }
  }

  function drop(conn) {
    const room = rooms.get(conn.deviceId);
    if (!room) return;
    room.delete(conn);
    if (room.size === 0) rooms.delete(conn.deviceId);
    else broadcast(room, conn, 0x1, Buffer.from(JSON.stringify({ type: 'peer-left', role: conn.role })));
  }

  function attach(req, socket, head, conn) {
    socket.setNoDelay?.(true);
    const room = rooms.get(conn.deviceId) || new Set();
    rooms.set(conn.deviceId, room);
    room.add(conn);
    sendJson(conn, { type: 'ready', role: conn.role, peers: peerSummary(room) });
    broadcast(room, conn, 0x1, Buffer.from(JSON.stringify({ type: 'peer', role: conn.role })));
    logger.log(`audio: ${conn.role} joined room ${conn.deviceId} (${room.size} connected)`);

    const read = createFrameReader((opcode, payload) => {
      if (opcode === 0x2) {
        broadcast(room, conn, 0x2, payload);
      } else if (opcode === 0x1) {
        broadcast(room, conn, 0x1, payload);
      } else if (opcode === 0x9) {
        try {
          socket.write(encodeFrame(0xa, payload));
        } catch {
          /* ignore */
        }
      } else if (opcode === 0x8) {
        try {
          socket.write(encodeFrame(0x8, Buffer.alloc(0)));
        } catch {
          /* ignore */
        }
        socket.destroy();
      }
    });
    socket.on('data', (chunk) => {
      try {
        read(chunk);
      } catch (err) {
        logger.warn('audio: frame error', err?.message || err);
        socket.destroy();
      }
    });
    const heartbeat = setInterval(() => {
      try {
        socket.write(encodeFrame(0x9, Buffer.alloc(0)));
      } catch {
        /* ignore */
      }
    }, 20000);
    heartbeat.unref?.();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      drop(conn);
      logger.log(`audio: ${conn.role} left room ${conn.deviceId}`);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    // HTTP sockets allow half-open connections; a client that just disappears
    // sends FIN, which must end the server side or server.close() would wait.
    socket.on('end', () => {
      try {
        socket.end();
        socket.destroy();
      } catch {
        /* ignore */
      }
      cleanup();
    });
    if (head && head.length) read(head);
  }

  function authorize(store, config, url) {
    const requested = (url.searchParams.get('deviceId') || '').trim();
    const secret = url.searchParams.get('secret') || '';
    const token = url.searchParams.get('token') || '';
    const device = requested ? store.getDevice(requested) : null;
    const authRequired =
      Boolean(config.apiToken) || store.listDevices().some((d) => Boolean(d.secret));
    if (!authRequired) return { ok: true, deviceId: requested || 'open' };
    if (device?.secret && secret && safeEqual(secret, device.secret)) {
      return { ok: true, deviceId: device.token };
    }
    if (token) {
      if (config.apiToken && safeEqual(token, config.apiToken)) {
        return { ok: true, deviceId: requested || 'open' };
      }
      const session = store.getSession(token);
      if (session) {
        if (requested && session.deviceId !== requested) return { ok: false };
        return { ok: true, deviceId: session.deviceId };
      }
    }
    return { ok: false };
  }

  return { attach, authorize, rooms };
}

export function handleAudioUpgrade(req, socket, head, { store, config, url, logger = console, rooms }) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    return writeHttpError(socket, 400, 'Bad Request');
  }
  const auth = rooms.authorize(store, config, url);
  if (!auth.ok) return writeHttpError(socket, 401, 'Unauthorized');
  const role = url.searchParams.get('role') === 'phone' ? 'phone' : 'web';
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  rooms.attach(req, socket, head, { socket, role, deviceId: auth.deviceId });
  return undefined;
}
