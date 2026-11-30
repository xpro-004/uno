/* ==========================================================================
   chat.js — realtime room chat over the shared WebSocket connection
   ========================================================================== */

import { formatClock, toast } from './utils.js';

const EMOJIS = ['😀', '😂', '😎', '🤔', '😱', '🔥', '👍', '👏', '🎉', '💥', '🃏', '🎯'];
const MAX_RENDERED = 200;

export class ChatUI {
  constructor({ socket, root, onUnreadChange } = {}) {
    this.socket = socket;
    this.root = root;
    this.messagesEl = root?.querySelector('[data-chat-messages]');
    this.form = root?.querySelector('[data-chat-form]');
    this.input = root?.querySelector('[data-chat-input]');
    this.emojiBar = root?.querySelector('[data-chat-emoji]');
    this.playerId = null;
    this.seen = new Set();
    this.open = false;
    this.unread = 0;
    this.onUnreadChange = onUnreadChange;

    this.buildEmojiBar();
    this.bind();
    this.renderEmpty();
  }

  setPlayerId(playerId) {
    this.playerId = playerId;
  }

  buildEmojiBar() {
    if (!this.emojiBar) return;
    for (const emoji of EMOJIS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'emoji-btn';
      button.textContent = emoji;
      button.setAttribute('aria-label', `Insert ${emoji}`);
      button.addEventListener('click', () => this.insertEmoji(emoji));
      this.emojiBar.appendChild(button);
    }
  }

  insertEmoji(emoji) {
    if (!this.input) return;
    const start = this.input.selectionStart ?? this.input.value.length;
    const end = this.input.selectionEnd ?? this.input.value.length;
    this.input.value = this.input.value.slice(0, start) + emoji + this.input.value.slice(end);
    this.input.focus();
    const caret = start + emoji.length;
    this.input.setSelectionRange(caret, caret);
  }

  bind() {
    if (this.form) {
      this.form.addEventListener('submit', (event) => {
        event.preventDefault();
        this.send();
      });
    }
  }

  async send() {
    if (!this.input) return;
    const text = this.input.value.trim();
    if (!text) return;
    this.input.value = '';
    try {
      await this.socket.request('chat:send', { text });
    } catch (error) {
      this.input.value = text;
      toast(error.message || 'Message could not be sent.', 'error');
    }
  }

  setOpen(open) {
    this.open = open;
    if (open) {
      this.unread = 0;
      this.onUnreadChange?.(0);
      requestAnimationFrame(() => {
        this.scrollToBottom();
        this.input?.focus();
      });
    }
  }

  onMessage(message) {
    if (!message || !message.id) return;
    if (this.seen.has(message.id)) return;
    this.seen.add(message.id);
    this.removeEmpty();
    this.appendMessage(message);
    if (!this.open && message.kind !== 'system') {
      this.unread += 1;
      this.onUnreadChange?.(this.unread);
    }
  }

  renderHistory(messages = []) {
    if (!this.messagesEl) return;
    this.messagesEl.innerHTML = '';
    this.seen.clear();
    for (const message of messages) {
      if (!message || !message.id || this.seen.has(message.id)) continue;
      this.seen.add(message.id);
      this.appendMessage(message, { skipScroll: true });
    }
    if (!messages.length) this.renderEmpty();
    this.scrollToBottom();
  }

  appendMessage(message, { skipScroll = false } = {}) {
    if (!this.messagesEl) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'chat-msg';
    if (message.kind === 'system') {
      wrapper.classList.add('is-system');
      if (message.tone) wrapper.dataset.tone = message.tone;
    } else {
      if (message.playerId && message.playerId === this.playerId) wrapper.classList.add('is-mine');
      const author = document.createElement('span');
      author.className = 'chat-author';
      author.textContent = message.name || 'Player';
      wrapper.appendChild(author);
    }

    const text = document.createElement('span');
    text.className = 'chat-text';
    text.textContent = message.text || '';
    wrapper.appendChild(text);

    const time = document.createElement('span');
    time.className = 'chat-time';
    time.textContent = formatClock(message.at || Date.now());
    wrapper.appendChild(time);

    this.messagesEl.appendChild(wrapper);
    while (this.messagesEl.children.length > MAX_RENDERED) {
      this.messagesEl.firstElementChild.remove();
    }
    if (!skipScroll) this.scrollToBottom();
  }

  scrollToBottom() {
    if (!this.messagesEl) return;
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  renderEmpty() {
    if (!this.messagesEl) return;
    this.removeEmpty();
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.dataset.chatEmpty = 'true';
    empty.textContent = 'No messages yet — say hi to the table.';
    this.messagesEl.appendChild(empty);
  }

  removeEmpty() {
    this.messagesEl?.querySelector('[data-chat-empty]')?.remove();
  }
}
