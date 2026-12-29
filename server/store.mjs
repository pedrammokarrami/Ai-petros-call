// JSON file store for Petros Call (threads, messages, push devices).
// No native dependencies: the whole state lives in one JSON document under DATA_DIR.
import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function digitsOf(raw) {
  return String(raw ?? '').replace(/[^\d]/g, '');
}

function samePhone(a, b) {
  const da = digitsOf(a);
  const db = digitsOf(b);
  // Sender IDs such as "ADLIRAN" or "MCI shop" have no digits; compare them as text.
  if (!da || !db) {
    const sa = String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const sb = String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    return sa.length > 0 && sa === sb;
  }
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
    if (!Array.isArray(state.contacts)) state.contacts = [];
    if (!Array.isArray(state.audioChecks)) state.audioChecks = [];
    if (!Array.isArray(state.voipTokens)) state.voipTokens = [];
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

  let batchDepth = 0;

  function save() {
    // Inside batch() the whole change is written once at the end instead of on
    // every message, which matters when a history import adds hundreds of rows.
    if (batchDepth > 0) return;
    const tmp = `${file}.tmp`;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  function batch(fn) {
    batchDepth += 1;
    try {
      return fn();
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) save();
    }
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
    if (message.e2e) msg.e2e = true;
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

  function registerDevice({
    token,
    platform,
    sandbox,
    secret,
    name,
    hardwareId,
    localUrls,
    bluetoothUrls,
    sims,
    model,
    e2eKey,
  }) {
    if (!token) return null;
    const devices = load().devices;
    const existing = devices.find((d) => d.token === token);
    const details = {
      ...(platform ? { platform } : {}),
      ...(typeof sandbox === 'boolean' ? { sandbox } : {}),
      ...(secret ? { secret } : {}),
      ...(name ? { name } : {}),
      ...(hardwareId ? { hardwareId } : {}),
      ...(localUrls ? { localUrls } : {}),
      ...(bluetoothUrls ? { bluetoothUrls } : {}),
      ...(Array.isArray(sims) ? { sims } : {}),
      ...(model ? { model } : {}),
      ...(e2eKey ? { e2eKey } : {}),
    };
    if (existing) {
      Object.assign(existing, details, { seenAt: new Date().toISOString() });
    } else {
      devices.push({
        token,
        platform: platform || 'ios',
        sandbox: Boolean(sandbox),
        ...details,
        seenAt: new Date().toISOString(),
      });
    }
    save();
    return devices;
  }

  // Remembers the SIM chosen for a conversation so later texts and calls reuse it.
  function setThreadSim(threadId, sim) {
    const thread = getThread(threadId);
    if (!thread) return null;
    if (sim) thread.sim = sim;
    else delete thread.sim;
    save();
    return thread;
  }

  // Messages imported or received live carry their epoch in the id ("m-<ms>-…"), so
  // threads that share a contact can be merged back into real chronological order.
  function mergeMessages(lists) {
    const seen = new Set();
    const epochOf = (message) => {
      const match = /^m-(\d{10,})-/.exec(String(message?.id || ''));
      return match ? Number(match[1]) : null;
    };
    const withEpoch = [];
    const withoutEpoch = [];
    let order = 0;
    for (const list of lists) {
      for (const message of list || []) {
        if (!message || seen.has(message.id)) continue;
        seen.add(message.id);
        const epoch = epochOf(message);
        const entry = { message, epoch, order: order++ };
        if (epoch === null) withoutEpoch.push(entry);
        else withEpoch.push(entry);
      }
    }
    withEpoch.sort((a, b) => a.epoch - b.epoch || a.order - b.order);
    return [...withEpoch, ...withoutEpoch].map((entry) => entry.message);
  }

  function absorbThread(target, source) {
    target.messages = mergeMessages([source.messages, target.messages]);
    target.unreadCount = (target.unreadCount || 0) + (source.unreadCount || 0);
    target.pinned = Boolean(target.pinned || source.pinned);
  }

  // A reinstalled phone gets a fresh device token; the old token's threads, calls,
  // sessions and queued commands follow it so the paired web app keeps working.
  function mergeDevices(oldTokens, newToken) {
    const s = load();
    const tokens = [...new Set(oldTokens)].filter((token) => token && token !== newToken);
    if (!tokens.length || !s.devices.some((d) => d.token === newToken)) {
      return { merged: 0, failedCommands: 0, duplicatesCollapsed: 0 };
    }
    let merged = 0;
    let failedCommands = 0;
    let duplicatesCollapsed = 0;
    const now = Date.now();
    for (const oldToken of tokens) {
      for (const oldThread of s.threads.filter((t) => t.deviceId === oldToken)) {
        const target = s.threads.find(
          (t) => t !== oldThread && t.deviceId === newToken && samePhone(t.phone, oldThread.phone),
        );
        if (target) {
          absorbThread(target, oldThread);
          s.threads.splice(s.threads.indexOf(oldThread), 1);
        } else {
          oldThread.deviceId = newToken;
        }
      }
    // Calls are per-device too: a phone's own contacts follow its paired web app.
    for (const call of s.calls) if (call.deviceId === oldToken) call.deviceId = newToken;
    for (const contact of s.contacts) if (contact.deviceId === oldToken) contact.deviceId = newToken;
    for (const session of s.sessions) if (session.deviceId === oldToken) session.deviceId = newToken;
      for (const command of s.commands) {
        if (command.deviceId !== oldToken) continue;
        const createdAt = Date.parse(command.createdAt || '');
        if (command.status === 'pending' && (!Number.isFinite(createdAt) || now - createdAt > 120_000)) {
          // Nobody ran it before the phone changed identity: fail it instead of
          // sending an old SMS or dialing an old number out of the blue.
          command.status = 'failed';
          command.error = 'The phone was offline when this was sent';
          command.finishedAt = new Date(now).toISOString();
          const thread = command.threadId ? s.threads.find((t) => t.id === command.threadId) : null;
          const message = thread?.messages.find((m) => m.id === command.messageId);
          if (command.kind === 'sms' && message && message.status === 'Sending') {
            message.status = 'Failed';
            message.error = command.error;
          }
          failedCommands += 1;
        } else {
          command.deviceId = newToken;
        }
      }
      const index = s.devices.findIndex((d) => d.token === oldToken);
      if (index !== -1) s.devices.splice(index, 1);
      merged += 1;
    }
    // Older builds started a new thread for sender ids without digits on every sync;
    // fold all threads that now share a contact back into one.
    const kept = [];
    for (const thread of s.threads.filter((t) => t.deviceId === newToken)) {
      const target = kept.find((t) => samePhone(t.phone, thread.phone));
      if (!target) {
        kept.push(thread);
        continue;
      }
      absorbThread(target, thread);
      s.threads.splice(s.threads.indexOf(thread), 1);
      duplicatesCollapsed += 1;
    }
    save();
    return { merged, failedCommands, duplicatesCollapsed };
  }

  function listDevices() {
    return load().devices;
  }

  function getDevice(token) {
    return load().devices.find((d) => d.token === token) || null;
  }

  // ---- paired web sessions --------------------------------------------------

  function createSession(deviceId, name, clientKey) {
    const s = load();
    const now = Date.now();
    const maxAgeMs = 90 * 24 * 3600 * 1000;
    s.sessions = s.sessions.filter((session) => now - Date.parse(session.createdAt) < maxAgeMs);
    const session = {
      token: randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
      deviceId,
      name: name || '',
      ...(clientKey ? { clientKey } : {}),
      createdAt: new Date(now).toISOString(),
    };
    s.sessions.push(session);
    save();
    return session;
  }

  // The web client uploads its E2E public key after pairing; the phone picks it up
  // on its next poll and derives the same AES-GCM session key.
  function updateSessionKey(token, clientKey) {
    const session = getSession(token);
    if (!session || !clientKey) return null;
    session.clientKey = clientKey;
    save();
    return session;
  }

  function latestClientKey(deviceId) {
    const sessions = load().sessions.filter((session) => session.deviceId === deviceId && session.clientKey);
    if (!sessions.length) return null;
    sessions.sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
    return sessions[sessions.length - 1].clientKey;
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
  function recordCall({
    callId,
    phone,
    name,
    startedAt,
    endedAt,
    answered,
    durationSec,
    deviceId,
    direction,
    e2e,
    ended = true,
  }) {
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
      if (e2e) entry.e2e = true;
      s.calls.unshift(entry);
    } else {
      // A later event may carry the caller's real number (e.g. resolved from the call log
      // when the ring broadcast had none), so keep the record current.
      if (phone && phone !== 'unknown') entry.phone = phone;
      if (name) entry.name = name;
      if (deviceId && !entry.deviceId) entry.deviceId = deviceId;
      if (direction) entry.direction = direction;
      if (e2e) entry.e2e = true;
    }
    if (!ended) {
      // "call:answered" updates the live record without closing it.
      if (typeof answered === 'boolean') entry.answered = answered;
    } else if (endedAt !== undefined || answered !== undefined || durationSec !== undefined) {
      if (startedAt && !entry.startedAt) entry.startedAt = startedAt;
      entry.endedAt = endedAt || new Date().toISOString();
      if (typeof answered === 'boolean') entry.answered = answered;
      if (Number.isFinite(durationSec)) entry.durationSec = Math.max(0, Math.round(durationSec));
      // An outgoing call stays outgoing when it ends; an unanswered incoming call is
      // a missed call, whatever the phone reported as its last state.
      if (entry.direction !== 'outgoing') {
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

  // The phone uploads its address book so the web app can show real contacts.
  function importContacts(deviceId, entries) {
    const s = load();
    if (!Array.isArray(s.contacts)) s.contacts = [];
    const byKey = new Map();
    for (const contact of s.contacts) {
      if (contact.deviceId !== deviceId) continue;
      const key = digitsOf(contact.phone) || String(contact.phone).toLowerCase();
      byKey.set(key, contact);
    }
    let imported = 0;
    for (const entry of entries.slice(0, 5000)) {
      const name = String(entry?.name ?? '').trim().slice(0, 120);
      const phone = String(entry?.phone ?? '').trim().slice(0, 60);
      if (!name || !phone) continue;
      const key = digitsOf(phone) || phone.toLowerCase();
      const existing = byKey.get(key);
      if (existing) {
        existing.name = name;
        existing.phone = phone;
      } else {
        const contact = {
          id: `ct-${deviceId}-${crypto.createHash('sha1').update(`${deviceId}|${key}`).digest('hex').slice(0, 12)}`,
          deviceId,
          name,
          phone,
        };
        s.contacts.push(contact);
        byKey.set(key, contact);
      }
      imported += 1;
    }
    save();
    return imported;
  }

  function listContacts({ deviceId } = {}) {
    const contacts = load().contacts || [];
    const scoped = deviceId ? contacts.filter((contact) => contact.deviceId === deviceId) : contacts;
    // One entry per phone number, newest device first.
    const seen = new Set();
    const out = [];
    for (const contact of scoped) {
      const key = digitsOf(contact.phone) || String(contact.phone).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: contact.id, name: contact.name, phone: contact.phone });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  // ---- outbound commands for the paired Android phone -----------------------

  // The web app can ask the phone to send an SMS, place a call or pair its
  // Wireless debugging helper. A command waits in the queue until the phone
  // polls for it, then the phone reports the result.
  function enqueueCommand({ deviceId, kind, phone, text, threadId, messageId, callId, sim, e2e, code, port, host }) {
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
    if (sim) command.sim = sim;
    if (e2e) command.e2e = true;
    if (code) command.code = code;
    if (port !== undefined) command.port = port;
    if (host) command.host = host;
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
      ...(command.sim ? { sim: command.sim } : {}),
      ...(command.e2e ? { e2e: true } : {}),
      ...(command.code ? { code: command.code } : {}),
      ...(command.port !== undefined ? { port: command.port } : {}),
      ...(command.host ? { host: command.host } : {}),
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

  // ---- call audio check results --------------------------------------------

  // The Android app plays a test tone through its speaker and records it with its
  // microphone, then reports whether call audio works on that phone model.
  function recordAudioCheck({ deviceId, model, android, result, rms, at }) {
    const s = load();
    if (!Array.isArray(s.audioChecks)) s.audioChecks = [];
    const entry = {
      id: `audio-${randomUUID().slice(0, 8)}`,
      deviceId,
      model: model || 'Android phone',
      android: android || '',
      result,
      rms: Number.isFinite(Number(rms)) ? Math.round(Number(rms)) : 0,
      at: at || new Date().toISOString(),
    };
    s.audioChecks = s.audioChecks.filter(
      (item) => !(item.deviceId === deviceId && item.model === entry.model && item.android === entry.android),
    );
    s.audioChecks.unshift(entry);
    if (s.audioChecks.length > 100) s.audioChecks.length = 100;
    save();
    return entry;
  }

  function listAudioChecks({ deviceId } = {}) {
    const checks = load().audioChecks || [];
    const scoped = deviceId ? checks.filter((item) => item.deviceId === deviceId) : checks;
    return scoped.map((item) => ({
      id: item.id,
      model: item.model,
      android: item.android,
      result: item.result,
      rms: item.rms,
      at: item.at,
    }));
  }

  // ---- iOS VoIP push tokens (CallKit) ---------------------------------------

  // The iPhone app registers its PushKit token so an incoming call can ring the
  // lock screen through CallKit while the app is not in front.
  function registerVoipToken({ token, deviceId, sandbox, name }) {
    const s = load();
    if (!Array.isArray(s.voipTokens)) s.voipTokens = [];
    const existing = s.voipTokens.find((item) => item.token === token);
    const details = {
      token,
      deviceId: deviceId || existing?.deviceId || null,
      ...(typeof sandbox === 'boolean' ? { sandbox } : {}),
      ...(name ? { name } : {}),
      seenAt: new Date().toISOString(),
    };
    if (existing) Object.assign(existing, details);
    else s.voipTokens.push({ ...details, sandbox: Boolean(sandbox) });
    if (s.voipTokens.length > 50) s.voipTokens.splice(0, s.voipTokens.length - 50);
    save();
    return existing || s.voipTokens[s.voipTokens.length - 1];
  }

  function listVoipTokens({ deviceId } = {}) {
    const tokens = load().voipTokens || [];
    if (!deviceId) return tokens;
    return tokens.filter((item) => item.deviceId === deviceId || item.deviceId === null);
  }

  function updateVoipToken(token, patch) {
    const entry = (load().voipTokens || []).find((item) => item.token === token);
    if (!entry) return null;
    Object.assign(entry, patch);
    save();
    return entry;
  }

  return {
    file,
    load,
    save,
    batch,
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
    setThreadSim,
    mergeDevices,
    listDevices,
    getDevice,
    createSession,
    getSession,
    updateSessionKey,
    latestClientKey,
    deleteSession,
    listCalls,
    recordCall,
    getCall,
    deleteCall,
    importContacts,
    listContacts,
    enqueueCommand,
    takePendingCommands,
    getCommand,
    finishCommand,
    recordAudioCheck,
    listAudioChecks,
    registerVoipToken,
    listVoipTokens,
    updateVoipToken,
  };
}
