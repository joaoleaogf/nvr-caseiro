'use strict';
// WebSocket minimo (RFC 6455) sem dependencias: aceita a conexao e troca frames.
// Usado pelo microfone (navegador -> camera). O ao vivo usa proxy TCP direto.
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1 << 20;

function accept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const hash = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${hash}\r\n\r\n`);
  socket.setNoDelay(true);

  const ws = new EventEmitter();
  let buf = Buffer.alloc(0);
  let parts = [], partsBinary = false;
  let closed = false;

  const frame = (opcode, data) => {
    const len = data.length;
    const head = len < 126 ? Buffer.from([0x80 | opcode, len])
      : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
        : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
    return Buffer.concat([head, data]);
  };

  ws.send = (data) => {
    if (closed) return;
    const bin = Buffer.isBuffer(data);
    socket.write(frame(bin ? 2 : 1, bin ? data : Buffer.from(String(data))));
  };
  ws.close = (code = 1000) => {
    if (closed) return;
    closed = true;
    const b = Buffer.alloc(2); b.writeUInt16BE(code);
    socket.end(frame(8, b));
    ws.emit('close');
  };

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > MAX_FRAME) return ws.close(1009);
      if (!masked) return ws.close(1002); // cliente sempre mascara
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);

      if (opcode === 8) return ws.close();
      if (opcode === 9) { socket.write(frame(10, data)); continue; }
      if (opcode === 10) continue;
      if (opcode === 1 || opcode === 2) { parts = [data]; partsBinary = opcode === 2; }
      else if (opcode === 0) parts.push(data);
      if (fin) {
        const msg = Buffer.concat(parts); parts = [];
        ws.emit('message', partsBinary ? msg : msg.toString('utf8'), partsBinary);
      }
    }
  });
  socket.on('close', () => { if (!closed) { closed = true; ws.emit('close'); } });
  socket.on('error', () => socket.destroy());
  return ws;
}

module.exports = { accept };
