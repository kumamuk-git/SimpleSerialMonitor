const { createWriteStream } = require('node:fs');
const { once } = require('node:events');
const { call, connectionOptions, openTransport } = require('./transport.cjs');

const activeLogFiles = new Set();
const RECONNECT_DELAY = 1500;
const MAX_BATCH = 64 * 1024;

class MonitorSession {
  constructor(emit, open = openTransport) {
    this.emit = emit;
    this.open = open;
    this.state = 'disconnected';
  }

  setState(state, message) {
    this.flushData();
    this.state = state;
    this.emit({ type: 'state', state, message });
  }

  async connect(input) {
    const options = connectionOptions(input);
    if (this.disposed || this.state !== 'disconnected') {
      throw new Error('接続中です。先に切断してください。');
    }
    const connection = { options, controller: new AbortController() };
    this.connection = connection;
    this.setState('connecting');
    return this.attempt(connection, false);
  }

  async attempt(connection, isRetry) {
    const { signal } = connection.controller;
    try {
      connection.opening = this.open(connection.options, signal);
      const transport = await connection.opening;
      if (signal.aborted) {
        connection.closing = Promise.resolve().then(() => transport.close());
        await connection.closing;
        return;
      }
      connection.transport = transport;
      const { stream } = transport;
      stream.on('error', (error) => { transport.error = error; });
      stream.once('close', (error) => {
        if (signal.aborted || this.connection !== connection) return;
        connection.transport = null;
        const reason = transport.error ?? (error instanceof Error ? error : null);
        const message = reason ? `接続が切断されました（${reason.message}）` : '接続が切断されました。';
        if (connection.options.autoReconnect) {
          this.setState('reconnecting', message);
          this.scheduleRetry(connection);
        } else {
          this.connection = null;
          this.setState('disconnected', message);
        }
      });
      stream.on('data', (bytes) => {
        if (!signal.aborted) this.receive(stream, bytes);
      });
      this.setState('connected');
      stream.resume();
    } catch (error) {
      if (signal.aborted) return;
      if (isRetry) {
        this.scheduleRetry(connection);
        return;
      }
      this.connection = null;
      this.setState('disconnected');
      throw new Error(`接続できませんでした（${error.message}）`);
    } finally {
      connection.opening = null;
    }
  }

  scheduleRetry(connection) {
    connection.retry = setTimeout(() => {
      connection.retry = null;
      if (!connection.controller.signal.aborted) {
        void this.attempt(connection, true);
      }
    }, RECONNECT_DELAY);
  }

  async disconnect() {
    if (this.disconnecting) return this.disconnecting;
    const connection = this.connection;
    if (!connection) return;
    this.disconnecting = (async () => {
      connection.controller.abort();
      clearTimeout(connection.retry);
      try {
        if (connection.transport) await connection.transport.close();
        else if (connection.opening) {
          // The opening attempt closes the resource if a disconnect won the race.
          const transport = await connection.opening.catch(() => null);
          if (transport) await connection.closing;
        }
      } finally {
        this.connection = null;
        this.setState('disconnected');
      }
    })();
    try {
      await this.disconnecting;
    } finally {
      this.disconnecting = null;
    }
  }

  async send(bytes) {
    const connection = this.connection;
    if (this.state !== 'connected' || !connection?.transport || connection.controller.signal.aborted) {
      throw new Error('送信するには接続してください。');
    }
    const { stream } = connection.transport;
    if (stream.writableLength > 128 * 1024) throw new Error('送信が混み合っています。');
    await call((done) => stream.write(bytes, done));
    if (this.connection === connection && !connection.controller.signal.aborted) {
      this.queueData('tx', bytes);
    }
  }

  receive(stream, bytes) {
    const log = this.log;
    if (log?.ready && !log.stream.write(bytes)) {
      stream.pause();
      log.pausedStream = stream;
    }
    this.queueData('rx', bytes);
  }

  queueData(direction, bytes) {
    if (this.batch && (this.batch.direction !== direction || this.batch.size + bytes.length > MAX_BATCH)) {
      this.flushData();
    }
    if (!this.batch) {
      this.batch = { direction, time: Date.now(), size: 0, chunks: [] };
      this.batchTimer = setTimeout(() => this.flushData(), 16);
    }
    this.batch.size += bytes.length;
    this.batch.chunks.push(bytes);
  }

  flushData() {
    if (!this.batch) return;
    clearTimeout(this.batchTimer);
    const { direction, time, size, chunks } = this.batch;
    this.batch = null;
    this.emit({
      type: 'data', direction, time,
      bytes: new Uint8Array(Buffer.concat(chunks, size))
    });
  }

  async startLogging(path) {
    if (this.disposed || this.log || this.stoppingLog) throw new Error('現在のログ保存を停止してください。');
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (activeLogFiles.has(key)) throw new Error('このファイルは別のモニターで使用中です。');
    const stream = createWriteStream(path);
    const log = { stream, path, ready: false };
    this.log = log;
    activeLogFiles.add(key);
    stream.on('drain', () => this.resumeInput(log));
    stream.on('error', (error) => {
      if (log.ready) {
        this.emit({ type: 'error', message: `ログを保存できませんでした（${error.message}）` });
      }
      this.resumeInput(log);
    });
    stream.once('close', () => {
      activeLogFiles.delete(key);
      if (this.log === log) {
        this.log = null;
        if (log.ready) this.emit({ type: 'logging', path: null });
      }
    });
    try {
      await once(stream, 'open');
    } catch (error) {
      throw new Error(`ログファイルを開けませんでした（${error.message}）`);
    }
    if (this.disposed || this.log !== log) return null;
    log.ready = true;
    this.emit({ type: 'logging', path });
    return path;
  }

  resumeInput(log) {
    const stream = log.pausedStream;
    log.pausedStream = null;
    if (stream && this.connection?.transport?.stream === stream && !this.connection.controller.signal.aborted) {
      stream.resume();
    }
  }

  async stopLogging() {
    if (this.stoppingLog) return this.stoppingLog;
    const log = this.log;
    if (!log) return;
    this.log = null;
    this.resumeInput(log);
    this.stoppingLog = new Promise((resolve) => log.stream.once('close', resolve));
    log.stream.end();
    try {
      await this.stoppingLog;
    } finally {
      this.stoppingLog = null;
    }
    if (log.ready) this.emit({ type: 'logging', path: null });
  }

  async dispose() {
    this.disposed = true;
    await Promise.allSettled([this.disconnect(), this.stopLogging()]);
  }
}

module.exports = { MonitorSession };
