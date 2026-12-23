// Minimal MQTT 3.1.1 over WebSocket (QoS 0, clean session, one topic), kept open to several brokers at once.

const utf8 = new TextEncoder();
const MAX_PACKET = 4 * 1024 * 1024;

function packet(head, ...parts) {
  const size = parts.reduce((n, p) => n + p.length, 0), length = [];
  let rest = size;
  do { length.push((rest & 127) | (rest > 127 ? 128 : 0)); rest >>>= 7; } while (rest);
  const out = new Uint8Array(1 + length.length + size);
  out[0] = head;
  out.set(length, 1);
  let at = 1 + length.length;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function str(s) {
  const b = utf8.encode(s), out = new Uint8Array(2 + b.length);
  out[0] = b.length >> 8;
  out[1] = b.length & 255;
  out.set(b, 2);
  return out;
}

export const connectPacket = (clientId, keepAlive) =>
  packet(0x10, str('MQTT'), [4, 2, keepAlive >> 8, keepAlive & 255], str(clientId));
export const subscribePacket = (id, topic) => packet(0x82, [id >> 8, id & 255], str(topic), [0]);
export const publishPacket = (topic, payload) => packet(0x30, str(topic), payload);
export const PING = packet(0xc0);
export const DISCONNECT = packet(0xe0);

/** Cuts the byte stream into packets: WebSocket messages may split or merge them anywhere. */
export class PacketReader {
  #buf = new Uint8Array(0);

  push(chunk) {
    let buf = chunk;
    if (this.#buf.length) {
      buf = new Uint8Array(this.#buf.length + chunk.length);
      buf.set(this.#buf);
      buf.set(chunk, this.#buf.length);
    }
    const out = [];
    let at = 0;
    for (;;) {
      let size = 0, p = at + 1, shift = 0, more = true;
      while (more && p < buf.length) {
        if (shift > 21) throw new Error('mqtt: bad length');
        size += (buf[p] & 127) << shift;
        more = buf[p++] > 127;
        shift += 7;
      }
      if (size > MAX_PACKET) throw new Error('mqtt: packet too big');
      if (more || p + size > buf.length) break;
      out.push({ type: buf[at] >> 4, flags: buf[at] & 15, body: buf.slice(p, p + size) });
      at = p + size;
    }
    this.#buf = buf.slice(at);
    return out;
  }
}

export function readPublish({ flags, body }) {
  const size = (body[0] << 8) | body[1];
  const start = 2 + size + (flags & 6 ? 2 : 0);
  return { topic: new TextDecoder().decode(body.subarray(2, 2 + size)), payload: body.slice(start) };
}

function brokerLink(url, topic, { timers, now, rand, WebSocket, onMessage, onStatus }) {
  const KEEP_ALIVE = 60, PING_EVERY = 25000, GIVE_UP = 10000, STABLE = 15000;
  let ws = null, upAt = 0, heardAt = 0, tries = 0, timer = 0, closed = false;

  function arm(fn, ms) { timers.clear(timer); timer = timers.set(fn, ms); }

  function open() {
    if (closed) return;
    let sock;
    try { sock = new WebSocket(url, 'mqtt'); } catch { return retry(); }
    ws = sock;
    ws.binaryType = 'arraybuffer';
    const reader = new PacketReader();
    const mine = fn => e => { if (ws === sock) fn(e); };
    sock.onopen = mine(() => {
      const id = Array.from({ length: 16 }, () => Math.floor(rand() * 36).toString(36)).join('');
      sock.send(connectPacket(`mc${id}`, KEEP_ALIVE));
    });
    sock.onmessage = mine(e => {
      heardAt = now();
      try { for (const p of reader.push(new Uint8Array(e.data))) receive(p); } catch { drop(); }
    });
    sock.onclose = sock.onerror = mine(drop);
    arm(drop, GIVE_UP);
  }

  function receive(p) {
    if (p.type === 3) {
      const m = readPublish(p);
      if (m.topic === topic) onMessage(m.payload);
    } else if (p.type === 2) {
      if (p.body[1]) throw new Error('mqtt: refused');
      ws.send(subscribePacket(1, topic));
    } else if (p.type === 9) {
      if (p.body[2] & 128) throw new Error('mqtt: no subscription');
      upAt = now();
      arm(ping, PING_EVERY);
      onStatus(true);
    }
  }

  function ping() {
    if (now() - heardAt > PING_EVERY + GIVE_UP) return drop();
    send(PING);
    arm(ping, PING_EVERY);
  }

  function send(bytes) {
    if (ws?.readyState !== 1) return false;
    ws.send(bytes);
    return true;
  }

  function drop() {
    const old = ws, wasUp = upAt;
    ws = null;
    upAt = 0;
    try { old?.close(); } catch { /* already gone */ }
    if (wasUp && now() - wasUp > STABLE) tries = 0;
    if (wasUp) onStatus(false);
    retry();
  }

  function retry() {
    if (!closed) arm(open, Math.min(20000, 400 * 2 ** tries++) * (0.5 + rand()));
  }

  open();
  return {
    get upAt() { return upAt; },
    // A socket that stopped draining is dead: feeding it more only wastes memory until it is replaced.
    publish: bytes => !!upAt && ws.bufferedAmount < 1024 * 1024 && send(bytes),
    restart() { if (closed) return; tries = 0; drop(); },
    close() {
      closed = true;
      timers.clear(timer);
      const old = ws;
      ws = null;
      upAt = 0;
      try { if (old?.readyState === 1) old.send(DISCONNECT); old?.close(); } catch { /* already gone */ }
    },
  };
}

/** One topic on all brokers. onMessage(bytes, brokerIndex), onStatus(brokerIndex, up). */
export function createTransport({ urls, topic, timers, now = Date.now, rand = Math.random, WebSocket = globalThis.WebSocket, onMessage, onStatus }) {
  const links = urls.map((url, i) => brokerLink(url, topic, {
    timers, now, rand, WebSocket, onMessage: b => onMessage(b, i), onStatus: up => onStatus(i, up),
  }));
  return {
    size: links.length,
    publish(payload, wanted = () => true) {
      const bytes = publishPacket(topic, payload);
      links.forEach((l, i) => { if (wanted(i)) l.publish(bytes); });
    },
    upAt: i => links[i].upAt,
    count: () => links.filter(l => l.upAt).length,
    restart(i) { if (i === undefined) links.forEach(l => l.restart()); else links[i].restart(); },
    close() { links.forEach(l => l.close()); },
  };
}
