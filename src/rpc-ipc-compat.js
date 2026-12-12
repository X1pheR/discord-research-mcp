'use strict';

// Temporary, exact-source correction to discord-rpc 4.0.1. No credential,
// authentication, provider-selection or RPC command changes. Refuse an
// unreviewed dependency version instead of patching arbitrary source.
const fs = require('node:fs');
const crypto = require('node:crypto');
const ORIGINAL = "00c165347303edb40a65340910c2157f79be4e5a9d3440cdef8db0e2e4891dcc";
const PATCHED = "652dcda65d383184f81ceeff8836e6773a58b61f274bdbcd27189eef6788fbba";
const BEFORE = "const working = {\n  full: '',\n  op: undefined,\n};\n\nfunction decode(socket, callback) {\n  const packet = socket.read();\n  if (!packet) {\n    return;\n  }\n\n  let { op } = working;\n  let raw;\n  if (working.full === '') {\n    op = working.op = packet.readInt32LE(0);\n    const len = packet.readInt32LE(4);\n    raw = packet.slice(8, len + 8);\n  } else {\n    raw = packet.toString();\n  }\n\n  try {\n    const data = JSON.parse(working.full + raw);\n    callback({ op, data }); // eslint-disable-line callback-return\n    working.full = '';\n    working.op = undefined;\n  } catch (err) {\n    working.full += raw;\n  }\n\n  decode(socket, callback);\n}\n\n";
const AFTER = "// A partial frame belongs only to its own socket. Never carry it into a reconnect.\nconst pending = new WeakMap();\nconst MAX_FRAME_BYTES = 32 * 1024 * 1024;\n\nfunction decode(socket, callback) {\n  let state = pending.get(socket);\n  if (!state) {\n    state = { header: Buffer.alloc(8), headerUsed: 0, payload: null, used: 0, op: 0 };\n    pending.set(socket, state);\n    if (typeof socket.once === 'function') socket.once('close', () => pending.delete(socket));\n  }\n  const fail = code => {\n    pending.delete(socket);\n    socket.destroy(new Error(code));\n  };\n  let chunk;\n  while ((chunk = socket.read()) !== null) {\n    let offset = 0;\n    while (offset < chunk.length) {\n      if (!state.payload) {\n        const take = Math.min(8 - state.headerUsed, chunk.length - offset);\n        chunk.copy(state.header, state.headerUsed, offset, offset + take);\n        state.headerUsed += take;\n        offset += take;\n        if (state.headerUsed < 8) break;\n        state.op = state.header.readInt32LE(0);\n        const len = state.header.readUInt32LE(4);\n        if (len > MAX_FRAME_BYTES) return fail('RPC_IPC_FRAME_TOO_LARGE');\n        state.payload = Buffer.allocUnsafe(len);\n        state.used = 0;\n      }\n      const take = Math.min(state.payload.length - state.used, chunk.length - offset);\n      chunk.copy(state.payload, state.used, offset, offset + take);\n      state.used += take;\n      offset += take;\n      if (state.used < state.payload.length) break;\n      const op = state.op;\n      let data;\n      try {\n        data = JSON.parse(state.payload.toString('utf8'));\n      } catch {\n        return fail('RPC_IPC_INVALID_FRAME');\n      }\n      state.payload = null;\n      state.headerUsed = 0;\n      state.used = 0;\n      callback({ op, data });\n    }\n  }\n}\n\n";
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
function target() { return require.resolve('discord-rpc/src/transports/ipc'); }
function assertPatched() {
  if (sha(fs.readFileSync(target())) !== PATCHED) {
    throw new Error('RPC IPC compatibility patch missing or unexpected dependency; run npm run prepare:rpc-ipc');
  }
}
function patch() {
  const file = target();
  const original = fs.readFileSync(file, 'utf8');
  if (sha(original) === PATCHED) return;
  if (sha(original) !== ORIGINAL || original.indexOf(BEFORE) < 0 ||
      original.indexOf(BEFORE) !== original.lastIndexOf(BEFORE)) {
    throw new Error('Unexpected discord-rpc IPC source; review dependency before updating');
  }
  const corrected = original.replace(BEFORE, () => AFTER);
  if (sha(corrected) !== PATCHED) throw new Error('RPC IPC patch checksum mismatch');
  fs.writeFileSync(file, corrected);
  assertPatched();
}
module.exports = { assertPatched, patch };
if (require.main === module) patch();
