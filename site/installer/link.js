// SPDX-License-Identifier: GPL-3.0-or-later
// Direct USB variable transfer, adapted from FlowCE site/dusb.js and
// Timendus/ticalc-usb. Directory fields follow tilibs dusb_cmd.cc.
export const TI_USB = { vendorId: 0x0451, productId: 0xe008 };
const raw = { request: 1, allocation: 2, data: 3, last: 4, ack: 5 };
const command = {
  ping: 0x0001, parameters: 0x0007, parameterData: 0x0008, list: 0x0009,
  variableHeader: 0x000a, offer: 0x000b, contents: 0x000d, mode: 0x0012,
  accepted: 0xaa00, delay: 0xbb00, end: 0xdd00, error: 0xee00,
};
const parameter = { product: 2, os: 11, archive: 17 };
const attribute = { type: 2, archive: 3, version: 8 };
const normalMode = [0, 3, 0, 1, 0, 0, 0, 0, 7, 208];
const text = new TextDecoder();
const encode = new TextEncoder();
const be = (number, length) => Array.from({ length }, (_, i) =>
  Math.floor(number / 256 ** (length - i - 1)) & 255);
const number = bytes => bytes.reduce((value, byte) => value * 256 + byte, 0);
const concat = parts => {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

function packet(header, type, bytes) {
  const result = new Uint8Array(header + bytes.length);
  result.set(be(bytes.length, 4));
  result.set(be(type, header - 4), 4);
  result.set(bytes, header);
  return result;
}

function parser(bytes) {
  let offset = 0;
  function take(length) {
    if (offset + length > bytes.length) throw new Error('The calculator returned an incomplete USB message.');
    const value = bytes.subarray(offset, offset + length);
    offset += length;
    return value;
  }
  return {
    take,
    integer: length => number(take(length)),
    name() {
      const length = number(take(1));
      if (!length) return '';
      const value = take(length + 1);
      if (value[length] !== 0) throw new Error('The calculator returned an invalid variable name.');
      return text.decode(value.subarray(0, length));
    },
    fields() {
      const fields = new Map();
      const count = number(take(2));
      for (let index = 0; index < count; index++) {
        const id = number(take(2));
        if (number(take(1)) === 0) fields.set(id, take(number(take(2))));
      }
      return fields;
    },
  };
}

export class DirectUsb {
  constructor(device, signal, timeout = 10000) {
    this.device = device;
    this.signal = signal;
    this.timeout = timeout;
  }

  async bounded(operation, limit = this.timeout) {
    this.signal.throwIfAborted();
    let timer, abort;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          abort = () => reject(this.signal.reason);
          this.signal.addEventListener('abort', abort, { once: true });
          timer = setTimeout(() => reject(new Error('The calculator stopped responding over USB.')), limit);
        }),
        operation(),
      ]);
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
    }
  }

  async open() {
    const device = this.device;
    if (device.vendorId !== TI_USB.vendorId || device.productId !== TI_USB.productId) {
      throw new Error('Choose a TI-84 Plus CE.');
    }
    await this.bounded(() => device.open());
    if (!device.configuration) await this.bounded(() => device.selectConfiguration(1));
    const port = device.configuration.interfaces.find(candidate => {
      const endpoints = candidate.alternate.endpoints.filter(endpoint => endpoint.type === 'bulk');
      return endpoints.some(endpoint => endpoint.direction === 'in') &&
        endpoints.some(endpoint => endpoint.direction === 'out');
    });
    if (!port) throw new Error('The calculator did not expose a USB transfer interface.');
    await this.bounded(() => device.claimInterface(port.interfaceNumber));
    this.input = port.alternate.endpoints.find(endpoint => endpoint.type === 'bulk' && endpoint.direction === 'in');
    this.output = port.alternate.endpoints.find(endpoint => endpoint.type === 'bulk' && endpoint.direction === 'out');
    await this.rawSend(raw.request, [0, 0, 4, 0]);
    const reply = await this.rawReceive();
    this.bufferSize = number(reply.data);
    if (reply.type !== raw.allocation || reply.data.length !== 4 || this.bufferSize < 12 || this.bufferSize > 1024) {
      throw new Error('The calculator could not negotiate Direct USB.');
    }
    await this.ping();
  }

  async close() {
    if (!this.device.opened) return;
    let timer;
    try {
      await Promise.race([this.device.close(), new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
    } catch {
      // Unplugging can close the interface before WebUSB reports it.
    } finally {
      clearTimeout(timer);
    }
  }

  async rawSend(type, data) {
    const bytes = packet(5, type, data);
    const response = await this.bounded(() => this.device.transferOut(this.output.endpointNumber, bytes));
    if (response.status !== 'ok' || response.bytesWritten !== bytes.length) {
      throw new Error('The calculator did not accept the full USB packet.');
    }
  }

  async rawReceive(limit) {
    const parts = [];
    let length = 0;
    let expected = Infinity;
    const deadline = Date.now() + (limit ?? this.timeout);
    while (length < expected) {
      const remaining = Math.max(1, deadline - Date.now());
      const received = await this.bounded(() =>
        this.device.transferIn(this.input.endpointNumber, this.input.packetSize), remaining);
      if (received.status !== 'ok' || !received.data?.byteLength) throw new Error('USB receive failed.');
      const { buffer, byteOffset, byteLength } = received.data;
      parts.push(new Uint8Array(buffer, byteOffset, byteLength));
      length += byteLength;
      if (expected === Infinity && length >= 5) {
        expected = 5 + number(concat(parts).subarray(0, 4));
        if (expected > 1024) throw new Error('The calculator returned an oversized USB packet.');
      }
    }
    if (length !== expected) throw new Error('The calculator returned extra USB data.');
    const bytes = concat(parts);
    return { type: bytes[4], data: bytes.subarray(5) };
  }

  async send(type, data = [], progress) {
    const bytes = packet(6, type, data);
    const chunk = this.bufferSize - 5;
    for (let start = 0; start < bytes.length; start += chunk) {
      const end = Math.min(start + chunk, bytes.length);
      await this.rawSend(end === bytes.length ? raw.last : raw.data, bytes.subarray(start, end));
      if ((await this.rawReceive()).type !== raw.ack) throw new Error('The calculator did not acknowledge a USB packet.');
      progress?.(Math.max(0, end - 6));
    }
  }

  async receive(limit = this.timeout) {
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) {
      const parts = [];
      let length = 0;
      while (true) {
        const reply = await this.rawReceive(Math.max(1, deadline - Date.now()));
        if (reply.type !== raw.data && reply.type !== raw.last) throw new Error('Unexpected calculator USB response.');
        length += reply.data.length;
        if (!reply.data.length || length > 65542) throw new Error('Invalid calculator message length.');
        parts.push(reply.data);
        await this.rawSend(raw.ack, [0xe0, 0]);
        if (reply.type === raw.last) break;
        if (Date.now() >= deadline) throw new Error('The calculator response timed out.');
      }
      const message = concat(parts);
      if (message.length < 6 || number(message.subarray(0, 4)) !== message.length - 6) {
        throw new Error('Incomplete calculator response.');
      }
      const id = number(message.subarray(4, 6));
      const data = message.subarray(6);
      if (id === command.delay) {
        const wait = Math.min(Math.max(10, number(data) / 1000), Math.max(1, deadline - Date.now()));
        await this.bounded(() => new Promise(resolve => setTimeout(resolve, wait)), wait + 100);
        continue;
      }
      if (id === command.error) throw new Error(`The calculator refused the transfer or request (code ${number(data)}).`);
      return { id, data };
    }
    throw new Error('The calculator did not finish responding in time.');
  }

  async expect(id, timeout) {
    const reply = await this.receive(timeout);
    if (reply.id !== id) throw new Error('The calculator returned an unexpected response.');
    return reply.data;
  }

  async ping() {
    await this.send(command.ping, normalMode);
    await this.expect(command.mode);
  }

  async info() {
    const ids = Object.values(parameter);
    await this.send(command.parameters, [...be(ids.length, 2), ...ids.flatMap(id => be(id, 2))]);
    const fields = parser(await this.expect(command.parameterData)).fields();
    const nameBytes = fields.get(parameter.product);
    const model = (nameBytes ? text.decode(nameBytes).replace(/\0+$/, '').trim() : '') || this.device.productName || '';
    const osBytes = fields.get(parameter.os);
    const space = fields.get(parameter.archive);
    const available = space?.length && space.length <= 8 ? number(space) : null;
    return {
      model,
      os: osBytes?.length >= 3 ? [osBytes[1], osBytes[2], osBytes[3] ?? 0].join('.') : null,
      free: Number.isSafeInteger(available) ? available : null,
    };
  }

  async directory() {
    const ids = [attribute.type, attribute.archive];
    await this.send(command.list, [...be(ids.length, 4), ...ids.flatMap(id => be(id, 2)), 0, 1, 0, 1, 0, 1, 1]);
    const entries = [];
    for (let index = 0; index < 4096; index++) {
      const reply = await this.receive();
      if (reply.id === command.end) return entries;
      if (reply.id !== command.variableHeader) throw new Error('Could not read the calculator file list.');
      const reader = parser(reply.data);
      reader.name();
      const name = reader.name();
      const fields = reader.fields();
      const type = fields.get(attribute.type)?.at(-1);
      const archived = fields.get(attribute.archive)?.[0];
      if (name) entries.push({ name, type, archived: archived === undefined ? null : archived === 1 });
    }
    throw new Error('The calculator file list could not be verified.');
  }

  async sendVariable(entry, progress) {
    if (entry.type !== 0x06 && entry.type !== 0x15) throw new Error('Unsupported Graphite file type.');
    const name = encode.encode(entry.name);
    await this.send(command.offer, [
      0, name.length, ...name, 0, ...be(entry.data.length, 4), 1, 0, 3,
      0, attribute.type, 0, 4, 0xf0, 0x0f, 0, entry.type,
      0, attribute.archive, 0, 1, 1,
      0, attribute.version, 0, 4, ...be(entry.version, 4),
    ]);
    await this.expect(command.accepted);
    await this.send(command.contents, entry.data, progress);
    await this.expect(command.accepted, 60000);
    await this.send(command.end);
  }
}
