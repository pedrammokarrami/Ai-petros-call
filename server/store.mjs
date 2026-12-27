// JSON file store for Petros Call (threads, messages, push devices).
// No native dependencies: the whole state lives in one JSON document under DATA_DIR.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function digitsOf(raw) {
  return String(raw ?? '').replace(/[^\d]/g, '');
}

function samePhone(a, b) {
  const da = digitsOf(a);
  const db = digitsOf(b);
  if (!da || !db) return false;
  if (da === db) return true;
  const ta = da.length > 10 ? da.slice(-10) : da;
  const tb = db.length > 10 ? db.slice(-10) : db;
  return ta.length >= 7 && ta === tb;
}

export function createStore({ dataDir, seed, logger = console }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'store.json');
  let state = null;

  function load() {
    if (state) return state;
    if (fs.existsSync(file)) {
      try {
        state = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        logger.error('store: unreadable store.json, starting a fresh one', err);
        state = null;
      }
    }
    if (!state || !Array.isArray(state.threads)) {
      state = {
        threads: Array.isArray(seed?.threads)
          ? structuredClone(seed.threads).map((t) => ({ ...t, seeded: true }))
          : [],
        devices: [],
        seeded: Array.isArray(seed?.threads) && seed.threads.length > 0,
        createdAt: new Date().toISOString(),
      };
      save();
    }
    if (!Array.isArray(state.devices)) state.devices = [];
    if (!Array.isArray(state.calls)) state.calls = [];
    return state;
  }

  // When the SMS gateway is wired up, the seeded demo conversations are removed
  // once so the inbox only holds real messages from then on.
  function applyDeploymentMode({ gatewayConfigured }) {
    const s = load();
    if (!gatewayConfigured || s.demoPurged) return false;
    s.threads = s.threads.filter((t) => !t.seeded);
    s.demoPurged = true;
    save();
    return true;
  }

  function save() {
    const tmp = `${file}.tmp`;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  function listThreads() {
    return load().threads;
  }

  function getThread(id) {
    return load().threads.find((t) => t.id === id);
  }

  function findThreadByPhone(phone) {
    return load()
      .threads.filter((t) => samePhone(t.phone, phone))
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))[0];
  }

  function openThread({ id, name, phone, contactId }) {
    const existing = load().threads.find(
      (t) =>
        (id && t.id === id) ||
        (contactId && t.contactId === contactId) ||
        (phone && samePhone(t.phone, phone)),
    );
    if (existing) return existing;
    const thread = {
      id: id || `th-${randomUUID().slice(0, 8)}`,
      contactId,
      name: name || phone || 'Unknown',
      phone: phone || '',
      pinned: false,
      unreadCount: 0,
      lastTimestamp: 'Just now',
      routeMode: 'server-routed',
      messages: [],
    };
    load().threads.unshift(thread);
    save();
    return thread;
  }

  function appendMessage(threadId, message, { unread = false, timestampLabel } = {}) {
    const thread = getThread(threadId);
    if (!thread) return null;
    const msg = {
      id: message.id || `m-${randomUUID().slice(0, 8)}`,
      sender: message.sender === 'me' ? 'me' : 'them',
      text: message.text || '',
      timestamp: message.timestamp || timestampLabel || '',
    };
    if (message.status) msg.status = message.status;
    if (message.attachment) msg.attachment = message.attachment;
    thread.messages.push(msg);
    if (msg.timestamp) thread.lastTimestamp = msg.timestamp;
    if (unread) thread.unreadCount = (thread.unreadCount || 0) + 1;
    save();
    return { thread, message: msg };
  }

  function updateMessage(threadId, messageId, patch) {
    const thread = getThread(threadId);
    if (!thread) return null;
    const msg = thread.messages.find((m) => m.id === messageId);
    if (!msg) return null;
    Object.assign(msg, patch);
    save();
    return { thread, message: msg };
  }

  function markRead(threadId) {
    const thread = getThread(threadId);
    if (!thread) return null;
    if (thread.unreadCount !== 0) {
      thread.unreadCount = 0;
      save();
    }
    return thread;
  }

  function togglePin(threadId) {
    const thread = getThread(threadId);
    if (!thread) return null;
    thread.pinned = !thread.pinned;
    save();
    return thread;
  }

  function deleteThread(threadId) {
    const threads = load().threads;
    const index = threads.findIndex((t) => t.id === threadId);
    if (index === -1) return false;
    threads.splice(index, 1);
    save();
    return true;
  }

  function registerDevice({ token, platform, sandbox }) {
    if (!token) return null;
    const devices = load().devices;
    const existing = devices.find((d) => d.token === token);
    if (existing) {
      Object.assign(existing, {
        platform: platform || existing.platform,
        ...(typeof sandbox === 'boolean' ? { sandbox } : {}),
        seenAt: new Date().toISOString(),
      });
    } else {
      devices.push({
        token,
        platform: platform || 'ios',
        sandbox: Boolean(sandbox),
        seenAt: new Date().toISOString(),
      });
    }
    save();
    return devices;
  }

  function listDevices() {
    return load().devices;
  }

  function listCalls() {
    return load().calls;
  }

  // Incoming calls reported by the Android app: a "call:incoming" event opens the
  // record and a "call:ended" event closes it as answered or missed.
  function recordCall({ callId, phone, name, startedAt, endedAt, answered, durationSec }) {
    const s = load();
    let entry = callId ? s.calls.find((c) => c.id === callId) : null;
    if (!entry) {
      entry = {
        id: callId || `call-${randomUUID().slice(0, 8)}`,
        phone: phone || 'unknown',
        name: name || phone || 'unknown',
        startedAt: startedAt || new Date().toISOString(),
        direction: 'incoming',
        answered: false,
        durationSec: 0,
      };
      s.calls.unshift(entry);
    } else if (name) {
      entry.name = name;
    }
    if (endedAt !== undefined || answered !== undefined || durationSec !== undefined) {
      entry.endedAt = endedAt || new Date().toISOString();
      if (typeof answered === 'boolean') entry.answered = answered;
      if (Number.isFinite(durationSec)) entry.durationSec = Math.max(0, Math.round(durationSec));
      entry.direction = entry.answered ? 'incoming' : 'missed';
    }
    if (s.calls.length > 100) s.calls.length = 100;
    save();
    return entry;
  }

  function deleteCall(callId) {
    const s = load();
    const index = s.calls.findIndex((c) => c.id === callId);
    if (index === -1) return false;
    s.calls.splice(index, 1);
    save();
    return true;
  }

  function updateDevice(token, patch) {
    const device = load().devices.find((d) => d.token === token);
    if (!device) return null;
    Object.assign(device, patch, { seenAt: new Date().toISOString() });
    save();
    return device;
  }

  return {
    file,
    load,
    save,
    applyDeploymentMode,
    listThreads,
    getThread,
    findThreadByPhone,
    openThread,
    appendMessage,
    updateMessage,
    markRead,
    togglePin,
    deleteThread,
    registerDevice,
    updateDevice,
    listDevices,
    listCalls,
    recordCall,
    deleteCall,
  };
}
