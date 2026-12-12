'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { decode, encode } = require('discord-rpc/src/transports/ipc');
const RPC = require('discord-rpc');
const { assertPatched } = require('../src/rpc-ipc-compat');

function fake(chunks = []) {
  return { chunks, read() { return this.chunks.shift() ?? null; },
    destroy(error) { this.error = error; } };
}
test('exact pinned compatibility source is installed', assertPatched);
test('fragmented header and UTF8 payload, coalesced frames and independent sockets', () => {
  const first = encode(1, { text: 'synthetic €' });
  const second = encode(3, { ping: true });
  const stale = fake([first.subarray(0, 3)]);
  const fresh = fake([first.subarray(0, 7)]);
  const output = [];
  decode(stale, x => output.push(x));
  decode(fresh, x => output.push(x));
  assert.deepEqual(output, []);
  fresh.chunks.push(Buffer.concat([first.subarray(7, first.length - 2)]));
  decode(fresh, x => output.push(x));
  assert.deepEqual(output, []);
  fresh.chunks.push(Buffer.concat([first.subarray(first.length - 2), second]));
  decode(fresh, x => output.push(x));
  assert.deepEqual(output, [{ op: 1, data: { text: 'synthetic €' } }, { op: 3, data: { ping: true } }]);
  assert.equal(fresh.error, undefined);
});
test('invalid JSON and oversized frames fail closed without poisoning another socket', () => {
  const header = Buffer.alloc(8);
  header.writeInt32LE(1);
  header.writeUInt32LE(0xffffffff, 4);
  const a = fake([header]);
  decode(a, () => assert.fail('unexpected oversized frame'));
  assert.equal(a.error.message, 'RPC_IPC_FRAME_TOO_LARGE');
  const malformed = encode(1, { value: 'bad' }); malformed[8] = 0x78;
  const b = fake([malformed]);
  decode(b, () => assert.fail('unexpected invalid frame'));
  assert.equal(b.error.message, 'RPC_IPC_INVALID_FRAME');
  const c = fake([encode(1, { ok: true })]);
  const out = [];
  decode(c, x => out.push(x));
  assert.deepEqual(out, [{ op: 1, data: { ok: true } }]);
});
test('a real interrupted IPC READY frame cannot poison a new client handshake', { timeout: 5000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-reconnect-test-'));
  const prior = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = dir;
  const ready = encode(1, { cmd: 'DISPATCH', evt: 'READY', data: { user: { id: 'synthetic' } } });
  let calls = 0;
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      if (++calls === 1) {
        socket.write(ready.subarray(0, 20));
        setTimeout(() => socket.destroy(), 20);
      } else {
        socket.write(ready.subarray(0, 5));
        setTimeout(() => socket.write(ready.subarray(5)), 20);
      }
    });
  });
  const bounded = async promise => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('bounded handshake timeout')), 1200);
      })]);
    } finally { clearTimeout(timer); }
  };
  try {
    await new Promise(resolve => server.listen(path.join(dir, 'discord-ipc-0'), resolve));
    const a = new RPC.Client({ transport: 'ipc' }); a.on('error', () => {});
    await assert.rejects(bounded(a.connect('123')), /connection closed/);
    const b = new RPC.Client({ transport: 'ipc' }); b.on('error', () => {});
    await bounded(b.connect('123'));
    assert.equal(b.user.id, 'synthetic');
    assert.equal(calls, 2);
    b.transport.socket.destroy();
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    if (prior === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
