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
        sessions: [],
        seeded: Array.isArray(seed?.threads) && seed.threads.length > 0,
        createdAt: new Date().toISOString(),
      };
      save();
    }
    if (!Array.isArray(state.devices)) state.devices = [];
    if (!Array.isArray(state.sessions)) state.sessions = [];
    if (!Array.isArray(state.calls)) state.calls = [];
    if (!Array.isArray(state.commands)) state.commands = [];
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

  // A paired web session only sees the conversations and calls of its own device.
  function listThreads({ deviceId } = {}) {
    const threads = load().threads;
    if (!deviceId) return threads;
    return threads.filter((t) => t.deviceId === deviceId);
  }

  function getThread(id) {
    return load().threads.find((t) => t.id === id);
  }

  function findThreadByPhone(phone, deviceId) {
    return load()
      .threads.filter((t) => samePhone(t.phone, phone) && (!deviceId || t.deviceId === deviceId))
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))[0];
  }

  function openThread({ id, name, phone, contactId, deviceId }) {
    const existing = load().threads.find(
      (t) =>
        (id && t.id === id) ||
        (phone && samePhone(t.phone, phone) && (!deviceId || t.deviceId === deviceId)) ||
        (!deviceId && contactId && t.contactId === contactId),
    );
    if (existing) return existing;
    const thread = {
      id: id || `th-${randomUUID().slice(0, 8)}`,
      contactId,
      deviceId,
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

  function registerDevice({ token, platform, sandbox, secret, name }) {
    if (!token) return null;
    const devices = load().devices;
    const existing = devices.find((d) => d.token === token);
    if (existing) {
      Object.assign(existing, {
        platform: platform || existing.platform,
        ...(typeof sandbox === 'boolean' ? { sandbox } : {}),
        ...(secret ? { secret } : {}),
        ...(name ? { name } : {}),
        seenAt: new Date().toISOString(),
      });
    } else {
      devices.push({
        token,
        platform: platform || 'ios',
        sandbox: Boolean(sandbox),
        ...(secret ? { secret } : {}),
        ...(name ? { name } : {}),
        seenAt: new Date().toISOString(),
      });
    }
    save();
    return devices;
  }

  function listDevices() {
    return load().devices;
  }

  function getDevice(token) {
    return load().devices.find((d) => d.token === token) || null;
  }

  // ---- paired web sessions --------------------------------------------------

  function createSession(deviceId, name) {
    const s = load();
    const now = Date.now();
    const maxAgeMs = 90 * 24 * 3600 * 1000;
    s.sessions = s.sessions.filter((session) => now - Date.parse(session.createdAt) < maxAgeMs);
    const session = {
      token: randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
      deviceId,
      name: name || '',
      createdAt: new Date(now).toISOString(),
    };
    s.sessions.push(session);
    save();
    return session;
  }

  function getSession(token) {
    if (!token) return null;
    return load().sessions.find((session) => session.token === token) || null;
  }

  function deleteSession(token) {
    const s = load();
    const index = s.sessions.findIndex((session) => session.token === token);
    if (index === -1) return false;
    s.sessions.splice(index, 1);
    save();
    return true;
  }

  function listCalls({ deviceId } = {}) {
    const calls = load().calls;
    if (!deviceId) return calls;
    return calls.filter((c) => c.deviceId === deviceId);
  }

  // Incoming calls reported by the Android app: a "call:incoming" event opens the
  // record and a "call:ended" event closes it as answered or missed.
  function recordCall({ callId, phone, name, startedAt, endedAt, answered, durationSec, deviceId, direction }) {
    const s = load();
    let entry = callId ? s.calls.find((c) => c.id === callId) : null;
    if (!entry) {
      entry = {
        id: callId || `call-${randomUUID().slice(0, 8)}`,
        deviceId,
        phone: phone || 'unknown',
        name: name || phone || 'unknown',
        startedAt: startedAt || new Date().toISOString(),
        direction: direction || 'incoming',
        answered: false,
        durationSec: 0,
      };
      s.calls.unshift(entry);
    } else {
      if (name) entry.name = name;
      if (deviceId && !entry.deviceId) entry.deviceId = deviceId;
      if (direction) entry.direction = direction;
    }
    if (endedAt !== undefined || answered !== undefined || durationSec !== undefined) {
      entry.endedAt = endedAt || new Date().toISOString();
      if (typeof answered === 'boolean') entry.answered = answered;
      if (Number.isFinite(durationSec)) entry.durationSec = Math.max(0, Math.round(durationSec));
      // An outgoing call stays outgoing when it ends, whatever "answered" says.
      if (!direction && entry.direction !== 'outgoing') {
        entry.direction = entry.answered ? 'incoming' : 'missed';
      }
    }
    if (s.calls.length > 500) s.calls.length = 500;
    save();
    return entry;
  }

  function getCall(callId) {
    return load().calls.find((c) => c.id === callId) || null;
  }

  function deleteCall(callId) {
    const s = load();
    const index = s.calls.findIndex((c) => c.id === callId);
    if (index === -1) return false;
    s.calls.splice(index, 1);
    save();
    return true;
  }

  // ---- outbound commands for the paired Android phone -----------------------

  // The web app can ask the phone to send an SMS or place a call. A command waits
  // in the queue until the phone polls for it, then the phone reports the result.
  function enqueueCommand({ deviceId, kind, phone, text, threadId, messageId, callId }) {
    const s = load();
    if (!Array.isArray(s.commands)) s.commands = [];
    const command = {
      id: `cmd-${randomUUID().slice(0, 8)}`,
      deviceId,
      kind,
      phone,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    if (text !== undefined) command.text = text;
    if (threadId) command.threadId = threadId;
    if (messageId) command.messageId = messageId;
    if (callId) command.callId = callId;
    s.commands.push(command);
    if (s.commands.length > 300) {
      const finished = s.commands.filter((c) => c.status === 'done' || c.status === 'failed');
      const drop = new Set(finished.slice(0, s.commands.length - 300).map((c) => c.id));
      if (drop.size) s.commands = s.commands.filter((c) => !drop.has(c.id));
    }
    save();
    return command;
  }

  // Hands the pending commands to the phone and marks them delivered so they run once.
  function takePendingCommands(deviceId) {
    const s = load();
    const list = s.commands.filter((c) => c.deviceId === deviceId && c.status === 'pending');
    if (!list.length) return [];
    const now = new Date().toISOString();
    for (const command of list) {
      command.status = 'delivered';
      command.deliveredAt = now;
    }
    save();
    return list.map((command) => ({
      id: command.id,
      kind: command.kind,
      phone: command.phone,
      ...(command.text !== undefined ? { text: command.text } : {}),
      ...(command.callId ? { callId: command.callId } : {}),
    }));
  }

  function getCommand(id) {
    return load().commands.find((command) => command.id === id) || null;
  }

  function finishCommand(id, patch = {}) {
    const command = getCommand(id);
    if (!command) return null;
    Object.assign(command, patch, { finishedAt: new Date().toISOString() });
    save();
    return command;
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
    getDevice,
    createSession,
    getSession,
    deleteSession,
    listCalls,
    recordCall,
    getCall,
    deleteCall,
    enqueueCommand,
    takePendingCommands,
    getCommand,
    finishCommand,
  };
}
