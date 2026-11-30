import WebSocket from 'ws';

let requestCounter = 0;

/**
 * Small WebSocket client used by integration tests. It records every message
 * and lets tests await a specific event without polling.
 */
export class TestClient {
  constructor(url, { name = 'Tester' } = {}) {
    this.url = url;
    this.name = name;
    this.messages = [];
    this.waiters = [];
    this.consumed = new Set();
    this.closed = false;
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      this.messages.push(message);
      for (const waiter of [...this.waiters]) {
        if (waiter.match(message)) {
          this.waiters = this.waiters.filter((entry) => entry !== waiter);
          waiter.resolve(message);
        }
      }
    });
    this.ws.on('close', (code, reason) => {
      this.closed = true;
      this.closeCode = code;
      this.closeReason = reason?.toString() || '';
    });
  }

  async connect() {
    await this.opened;
    return this;
  }

  send(type, payload = {}, requestId) {
    const message = { type, payload };
    if (requestId) message.requestId = requestId;
    this.ws.send(JSON.stringify(message));
  }

  matches(message, types, predicate) {
    if (!types.includes(message.type)) return false;
    return predicate ? predicate(message) : true;
  }

  async waitFor(type, { timeout = 5000, predicate, fromIndex = 0 } = {}) {
    return this.waitForAny([type], { timeout, predicate, fromIndex });
  }

  async waitForAny(types, { timeout = 5000, predicate, fromIndex = 0 } = {}) {
    for (let index = fromIndex; index < this.messages.length; index += 1) {
      const message = this.messages[index];
      if (!this.consumed.has(message) && this.matches(message, types, predicate)) {
        this.consumed.add(message);
        return message;
      }
    }
    return new Promise((resolve, reject) => {
      const entry = {
        match: (message) => this.matches(message, types, predicate),
        resolve: (message) => {
          clearTimeout(timer);
          this.consumed.add(message);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item !== entry);
        reject(new Error(`Timed out waiting for ${types.join('|')} (${this.name})`));
      }, timeout);
      this.waiters.push(entry);
    });
  }

  /** Sends a request and waits for its ack or error, returning the response. */
  async request(type, payload = {}, { timeout = 5000 } = {}) {
    requestCounter += 1;
    const requestId = `req-${Date.now()}-${requestCounter}`;
    this.send(type, payload, requestId);
    return this.waitForAny(['ack', 'connection:error'], {
      timeout,
      predicate: (message) => message.requestId === requestId,
    });
  }

  async hello() {
    const ready = this.waitFor('connection:ready');
    this.send('connection:hello', {});
    return ready;
  }

  latestState() {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      if (this.messages[i].type === 'game:state') return this.messages[i].payload;
    }
    return null;
  }

  latestLobby() {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      if (this.messages[i].type === 'room:state') return this.messages[i].payload;
    }
    return null;
  }

  clearMessages() {
    this.messages = [];
    this.consumed = new Set();
  }

  close() {
    if (!this.closed) this.ws.close();
  }
}

export async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
