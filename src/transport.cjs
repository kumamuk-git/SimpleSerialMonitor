const net = require('node:net');
const { SerialPort } = require('serialport');

const isComPort = (path) => typeof path === 'string' && /^COM[1-9]\d*$/i.test(path);
const validInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

async function listPorts() {
  const ports = await SerialPort.list();
  return ports
    .filter(({ path }) => isComPort(path))
    .map(({ path, manufacturer, friendlyName }) => ({
      path: path.toUpperCase(),
      manufacturer,
      friendlyName
    }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
}

function connectionOptions(input) {
  const autoReconnect = input?.autoReconnect === true;
  if (input?.mode === 'tcp') {
    const host = typeof input.host === 'string' ? input.host.trim().replace(/^\[(.*)\]$/, '$1') : '';
    if (!host || host.length > 253 || /[\s/\\]/.test(host) || !validInteger(input.port, 1, 65535)) {
      throw new Error('ホスト名と TCP ポート番号（1〜65535）を確認してください。');
    }
    return { mode: 'tcp', host, port: input.port, autoReconnect };
  }

  if (input?.mode !== 'serial' || !isComPort(input.path)) {
    throw new Error('COM ポートを選択してください。');
  }
  if (!validInteger(input.baudRate, 1, 0x7fffffff)) {
    throw new Error('ボーレートは正の整数を入力してください。');
  }
  if (![5, 6, 7, 8].includes(input.dataBits) || ![1, 1.5, 2].includes(input.stopBits) ||
      !['none', 'even', 'odd', 'mark', 'space'].includes(input.parity)) {
    throw new Error('データビット、ストップビット、パリティの設定を確認してください。');
  }
  // Windows rejects 1.5 stop bits with 6–8 data bits and 2 stop bits with 5 data bits.
  if ((input.stopBits === 1.5 && input.dataBits !== 5) || (input.stopBits === 2 && input.dataBits === 5)) {
    throw new Error('5 データビットでは 1 または 1.5、6〜8 データビットでは 1 または 2 ストップビットを選択してください。');
  }
  const { baudRate, dataBits, stopBits, parity } = input;
  return {
    mode: 'serial', path: input.path.toUpperCase(), baudRate, dataBits, stopBits, parity,
    dtr: input.dtr === true, rts: input.rts === true, autoReconnect
  };
}

function encodeMessage(input) {
  const endings = new Map([['none', ''], ['lf', '\n'], ['cr', '\r'], ['crlf', '\r\n']]);
  if (typeof input?.text !== 'string' || input.text.length > 65536 || !endings.has(input.lineEnding)) {
    throw new Error('送信内容は 65,536 文字以内で入力してください。');
  }
  let bytes;
  if (input.encoding === 'text') {
    bytes = Buffer.from(input.text, 'utf8');
  } else {
    const hex = input.encoding === 'hex';
    const binary = input.encoding === 'binary';
    const digits = input.text.replace(/\s+/g, '');
    if (!(hex || binary) || (hex && !/^(?:[0-9a-f]{2})*$/i.test(digits)) ||
        (binary && !/^(?:[01]{8})*$/.test(digits))) {
      throw new Error(hex ? 'HEX は 2 桁を 1 バイトとして入力してください。' :
        'BIN は 0 と 1 を 8 桁ずつ入力してください。');
    }
    bytes = hex ? Buffer.from(digits, 'hex') :
      Buffer.from((digits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  }
  const message = Buffer.concat([bytes, Buffer.from(endings.get(input.lineEnding))]);
  if (!message.length) throw new Error('送信するデータを入力してください。');
  return message;
}

function call(operation) {
  return new Promise((resolve, reject) => {
    operation((error) => error ? reject(error) : resolve());
  });
}

async function openSerial({ path, baudRate, dataBits, stopBits, parity, dtr, rts }, signal) {
  // On Windows the binding uses hupcl to choose the initial DTR level.
  const stream = new SerialPort({ path, baudRate, dataBits, stopBits, parity, hupcl: dtr, autoOpen: false });
  stream.on('error', () => {}); // Retain an error sink while opening or closing.
  const close = () => stream.isOpen ? call((done) => stream.close(done)) : Promise.resolve();
  try {
    await call((done) => stream.open(done));
    signal.throwIfAborted();
    await call((done) => stream.set({ dtr, rts }, done));
    signal.throwIfAborted();
    return { stream, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

async function openTcp({ host, port }, signal) {
  signal.throwIfAborted();
  const stream = new net.Socket({ highWaterMark: 64 * 1024 });
  stream.on('error', () => {});
  stream.pause();
  const close = () => { stream.destroy(); };
  const timeout = setTimeout(() => stream.destroy(new Error('TCP 接続がタイムアウトしました。')), 6000);
  try {
    await new Promise((resolve, reject) => {
      const cancel = () => stream.destroy(signal.reason);
      const done = (error) => {
        stream.off('connect', onConnect);
        stream.off('error', done);
        signal.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve();
      };
      const onConnect = () => done();
      stream.once('connect', onConnect);
      stream.once('error', done);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        stream.connect({ host, port });
      } catch (error) {
        done(error);
      }
    });
    stream.setNoDelay(true);
    stream.setKeepAlive(true, 10000);
    return { stream, close };
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function openTransport(options, signal) {
  return options.mode === 'serial' ? openSerial(options, signal) : openTcp(options, signal);
}

module.exports = { isComPort, listPorts, connectionOptions, encodeMessage, openTransport, call };
