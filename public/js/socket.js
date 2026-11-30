/* ==========================================================================
   socket.js — resilient WebSocket client with request/ack correlation
   ========================================================================== */

export class GameSocket {
  constructor({ url, resume = null, autoReconnect = true } = {}) {
    this.handshakeRequestId = null;
    this.url = url;
    this.resume = resume;
    this.autoReconnect = autoReconnect;
    this.ws = null;
    this.listeners = new Map();
    this.pending = new Map();
    this.requestSeq = 0;
    this.serverOffset = 0;
    this.readyPayload = null;
    this.status = 'idle';
    this.closedByUser = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.connectPromise = null;
  }

  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
    return () => this.off(type, handler);
  }

  off(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  emit(type, payload, meta) {
    for (const handler of [...(this.listeners.get(type) || [])]) {
      try {
        handler(payload, meta);
      } catch (error) {
        console.error('[socket] listener error', type, error);
      }
    }
  }

  setStatus(status) {
    this.status = status;
    this.emit('status', { status });
  }

  serverNow() {
    return Date.now() + this.serverOffset;
  }

  isOpen() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  async connect() {
    this.closedByUser = false;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this.runConnect().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  async runConnect() {
    await this.openSocket();
    const ready = await this.handshake();
    this.serverOffset = (ready.serverTime || Date.now()) - Date.now();
    this.readyPayload = ready;
    this.reconnectAttempts = 0;
    this.setStatus('connected');
    this.startPing();
    this.emit('ready', ready);
    return ready;
  }

  openSocket() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch {
        reject(new Error('Unable to reach the game server'));
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error('Connection timed out'));
      }, 10000);

      ws.addEventListener(
        'open',
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error('Unable to reach the game server'));
        },
        { once: true },
      );
      ws.addEventListener('message', (event) => this.handleMessage(event));
      ws.addEventListener('close', () => {
        if (this.ws === ws) this.handleClose();
      });
    });
  }

  handshake() {
    return new Promise((resolve, reject) => {
      const requestId = `hello-${++this.requestSeq}`;
      this.handshakeRequestId = requestId;
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Handshake timed out'));
      }, 10000);

      const cleanup = () => {
        clearTimeout(timer);
        this.off('connection:ready', onReady);
        this.off('connection:error', onError);
        this.off('socket:closed', onClosed);
      };
      const onReady = (payload, meta) => {
        if (meta?.requestId && meta.requestId !== requestId) return;
        cleanup();
        resolve(payload);
      };
      const onError = (payload, meta) => {
        if (meta?.requestId && meta.requestId !== requestId) return;
        cleanup();
        reject(Object.assign(new Error(payload.message || 'Handshake failed'), { code: payload.code }));
      };
      const onClosed = () => {
        cleanup();
        reject(new Error('Connection lost during handshake'));
      };

      this.on('connection:ready', onReady);
      this.on('connection:error', onError);
      this.on('socket:closed', onClosed);

      const payload = this.resume
        ? { token: this.resume.token, roomCode: this.resume.roomCode }
        : {};
      if (!this.sendRaw({ type: 'connection:hello', requestId, payload })) {
        cleanup();
        reject(new Error('Socket is not open'));
      }
    });
  }

  handleMessage(event) {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    const { type, payload = {}, requestId } = message;

    if (type === 'connection:ready' && typeof payload.serverTime === 'number') {
      this.serverOffset = payload.serverTime - Date.now();
    }

    if (requestId && this.pending.has(requestId)) {
      const entry = this.pending.get(requestId);
      this.pending.delete(requestId);
      clearTimeout(entry.timer);
      if (type === 'connection:error') {
        entry.reject(
          Object.assign(new Error(payload.message || 'Request failed'), { code: payload.code }),
        );
      } else {
        entry.resolve(payload);
      }
    }

    this.emit(type, payload, {
      requestId,
      message,
      isHandshake: Boolean(requestId) && requestId === this.handshakeRequestId,
    });
    if (type === 'connection:error' && !requestId) this.emit('error', payload);
  }

  handleClose() {
    this.stopPing();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error('Connection lost'), { code: 'DISCONNECTED' }));
    }
    this.pending.clear();
    this.emit('socket:closed', {});

    if (this.closedByUser || !this.autoReconnect) {
      this.setStatus('offline');
      return;
    }
    this.setStatus('reconnecting');
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.closedByUser) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(700 * 2 ** (this.reconnectAttempts - 1), 8000);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
        this.emit('reconnected', {});
      } catch {
        if (!this.closedByUser) this.scheduleReconnect();
      }
    }, delay);
  }

  sendRaw(message) {
    if (!this.isOpen()) return false;
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  send(type, payload = {}) {
    return this.sendRaw({ type, payload });
  }

  request(type, payload = {}, { timeout = 12000 } = {}) {
    if (!this.isOpen()) {
      return Promise.reject(
        Object.assign(new Error('You are offline. Reconnecting…'), { code: 'OFFLINE' }),
      );
    }
    const requestId = `r-${Date.now().toString(36)}-${++this.requestSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(Object.assign(new Error('The server did not respond in time.'), { code: 'TIMEOUT' }));
      }, timeout);
      this.pending.set(requestId, { resolve, reject, timer });
      this.sendRaw({ type, requestId, payload });
    });
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send('connection:ping', { t: Date.now() });
    }, 25000);
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  close() {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'client closing');
      } catch {
        /* ignore */
      }
    }
    this.setStatus('offline');
  }
}
