const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, readFile, rmdir, unlink } = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { watchPortAdditions } = require('../src/port-watcher.cjs');
const { MonitorSession } = require('../src/session.cjs');
const { connectionOptions, encodeMessage, listPorts } = require('../src/transport.cjs');

function nextEvent(sessionEvents, predicate) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 4000);
    sessionEvents.push((event) => {
      if (predicate(event)) {
        clearTimeout(timer);
        resolve(event);
      }
    });
  }).then((event) => {
    assert.ok(event, 'Expected monitor event was not emitted');
    return event;
  });
}

test('encodes UTF-8, hexadecimal, and binary payloads with literal line endings', () => {
  assert.deepEqual(encodeMessage({ text: 'あ', encoding: 'text', lineEnding: 'crlf' }),
    Buffer.from([0xe3, 0x81, 0x82, 13, 10]));
  assert.deepEqual(encodeMessage({ text: '00 ff E3', encoding: 'hex', lineEnding: 'lf' }),
    Buffer.from([0, 255, 227, 10]));
  assert.deepEqual(encodeMessage({ text: '00000000 11111111', encoding: 'binary', lineEnding: 'none' }),
    Buffer.from([0, 255]));
  assert.throws(() => encodeMessage({ text: 'A', encoding: 'hex', lineEnding: 'none' }));
  assert.throws(() => encodeMessage({ text: '0101010', encoding: 'binary', lineEnding: 'none' }));
  assert.throws(() => encodeMessage({ text: '', encoding: 'text', lineEnding: 'none' }));
  assert.equal(connectionOptions({ mode: 'tcp', host: '[::1]', port: 8080 }).host, '::1');
});

test('opens TCP, preserves raw receive bytes in the log, and reconnects after a drop', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'simple-serial-test-'));
  const logPath = path.join(directory, 'capture.log');
  const subscribers = [];
  const server = net.createServer();
  const sockets = new Set();
  server.on('connection', (peer) => {
    sockets.add(peer);
    peer.on('close', () => sockets.delete(peer));
    peer.on('error', () => {});
  });
  const session = new MonitorSession((event) => subscribers.forEach((callback) => callback(event)));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const accepted = once(server, 'connection');
    await session.connect({ mode: 'tcp', host: '127.0.0.1', port: server.address().port, autoReconnect: true });
    const [peer] = await accepted;
    assert.equal(session.state, 'connected');

    const logging = await session.startLogging(logPath);
    assert.equal(logging, logPath);
    const receiving = nextEvent(subscribers, ({ type, direction }) => type === 'data' && direction === 'rx');
    const raw = Buffer.from([0, 255, 13, 10]);
    peer.write(raw);
    assert.deepEqual(Buffer.from((await receiving).bytes), raw);
    await session.stopLogging();
    assert.deepEqual(await readFile(logPath), raw);

    const sent = once(peer, 'data');
    await session.send(Buffer.from([24]));
    assert.deepEqual((await sent)[0], Buffer.from([24]));

    const reconnected = once(server, 'connection');
    const connected = nextEvent(subscribers, ({ state }) => state === 'connected');
    peer.destroy();
    await reconnected;
    await connected;
    await session.disconnect();
    assert.equal(session.state, 'disconnected');
  } finally {
    await session.dispose();
    for (const peer of sockets) peer.destroy();
    await new Promise((resolve) => server.close(resolve));
    await unlink(logPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rmdir(directory);
  }
});

test('a cancelled open releases the port before accepting another connection', async () => {
  let finishOpen;
  let finishClose;
  let closeStarted;
  const started = new Promise((resolve) => { closeStarted = resolve; });
  const session = new MonitorSession(() => {}, () => new Promise((resolve) => { finishOpen = resolve; }));
  const config = { mode: 'tcp', host: 'localhost', port: 5000 };
  const opening = session.connect(config);
  const closing = session.disconnect();
  finishOpen({ close: () => new Promise((resolve) => {
    finishClose = resolve;
    closeStarted();
  }) });
  await assert.rejects(session.connect(config), /先に切断/);
  await started;
  assert.equal(session.state, 'connecting');
  finishClose();
  await Promise.all([opening, closing]);
  assert.equal(session.state, 'disconnected');
});

test('only reports newly visible COM ports and retains the baseline after scan failures', async () => {
  const port = (number) => ({ path: `COM${number}` });
  const snapshots = [[port(1)], new Error('scan failed'), [port(1), port(3)], [],
    [port(1), port(3)]];
  const added = [];
  const errors = [];
  let stop;
  let guard;
  try {
    await new Promise((resolve, reject) => {
      guard = setTimeout(() => reject(new Error('Port watcher did not emit')), 2000);
      stop = watchPortAdditions(async () => {
        const snapshot = snapshots.shift();
        if (snapshot instanceof Error) throw snapshot;
        return snapshot ?? [];
      }, (ports) => {
        added.push(ports.map(({ path }) => path));
        if (added.length === 2) resolve();
      }, (error) => errors.push(error.message), 5);
    });
    assert.deepEqual(added, [['COM3'], ['COM1', 'COM3']]);
    assert.deepEqual(errors, ['scan failed']);
  } finally {
    clearTimeout(guard);
    stop?.();
  }
});

test('loads the native Windows serial binding and enumerates COM ports', {
  skip: process.platform !== 'win32'
}, async () => {
  assert.ok((await listPorts()).every(({ path }) => /^COM[1-9]\d*$/.test(path)));
});
