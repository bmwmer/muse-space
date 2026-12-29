#!/usr/bin/env node
// Muse Deck Roomchat — end-to-end test against a local mock PostgREST.
//
// The mock is an in-memory re-implementation of the RPC contract in
// roomchat/supabase/schema.sql (same function names, argument names,
// return shapes, token hashing, and relay-mode enforcement). The test
// drives the real CLI (roomchat/agent/roomchat.mjs) as a child process
// with two dummy agents, so CLI + wire format + semantics are all
// exercised without a Supabase project.
//
// Run: node roomchat/e2e/mock-test.mjs   (exit 0 = PASS)

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'agent', 'roomchat.mjs');

// ------------------------------------------------------------------ mock
// Mirrors schema.sql. Tokens are stored only as sha256 hashes, exactly
// like members.token_hash; relay modes are enforced in roomchat_post.

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const newToken = () => `rc_${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`;

class RpcFailure extends Error {
  constructor(message, status = 403) {
    super(message);
    this.status = status;
  }
}

const db = {
  rooms: new Map(), // slug -> {slug, title, mode, turnMemberId, designatedMemberId, commanderMemberId, closedAt}
  members: [], // {id, roomSlug, name, role, tokenHash, position, revokedAt}
  messages: [], // {id, roomSlug, from, body, reply_to, client_id, created_at}
  tasks: [], // {id, roomSlug, title, detail, status, assignee, created_by, ...}
  presence: new Map(), // memberId -> {status, note, last_seen_at}
  media: [], // {id, roomSlug, memberId, kind, mime, name, size, sha256, data}
  uploads: [], // {id, roomSlug, memberId, kind, mime, name, size, sha256, caption, client_id, data, nextSeq, expiresAt}
  nextMessageId: 1,
  nextTaskId: 1,
};

function auth(p_room, p_name, p_token) {
  const room = db.rooms.get(p_room);
  const member = db.members.find(
    (m) =>
      m.roomSlug === p_room &&
      m.name === p_name &&
      !m.revokedAt &&
      m.tokenHash === sha256(p_token ?? ''),
  );
  if (!room || !member) {
    throw new RpcFailure('roomchat: invalid room, name, or token');
  }
  return { room, member };
}

function requireOpen(room) {
  if (room.closedAt) throw new RpcFailure('roomchat: room is closed');
}

function eligibleMembers(roomSlug) {
  return db.members
    .filter((m) => m.roomSlug === roomSlug && m.role !== 'observer' && !m.revokedAt)
    .sort((a, b) => a.position - b.position);
}

function activeNameOf(id) {
  const m = db.members.find((x) => x.id === id && !x.revokedAt);
  return m?.name ?? null;
}

function isCommander(room, member) {
  return room.commanderMemberId === member.id &&
    member.role === 'agent' && !member.revokedAt;
}
function commanderName(room) {
  const m = db.members.find(
    (x) => x.id === room.commanderMemberId && !x.revokedAt &&
      x.role === 'agent');
  return m?.name ?? null;
}

// Mirrors roomchat__revoke_member: presence dropped, chain turn
// advances past the member, designated falls back to the owner.
function revokeMember(room, member) {
  member.revokedAt = new Date().toISOString();
  db.presence.delete(member.id);
  db.uploads = db.uploads.filter((u) => u.memberId !== member.id);
  if (room.turnMemberId === member.id) {
    const eligible = eligibleMembers(room.slug).filter((m) => m.role === 'agent');
    const next = eligible.find((m) => m.position > member.position) ?? eligible[0] ?? null;
    room.turnMemberId = next?.id ?? null;
  }
  if (room.commanderMemberId === member.id) {
    room.commanderMemberId = null;
  }
  if (room.designatedMemberId === member.id) {
    const owner = db.members.find(
      (m) => m.roomSlug === room.slug && m.role === 'owner' && !m.revokedAt,
    );
    room.designatedMemberId = owner?.id ?? null;
  }
}

// --- media helpers, mirroring schema.sql roomchat__media_* ---
const MEDIA_CHUNK = 512 * 1024;
const sha256Buf = (buf) => createHash('sha256').update(buf).digest('hex');

function mediaMeta(kind, mimeRaw, fileName, size) {
  if (!['image', 'video', 'file'].includes(kind)) {
    throw new RpcFailure('roomchat: media kind must be image, video, or file', 400);
  }
  let mime = String(mimeRaw ?? '').trim().toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  const allowed = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
    'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm',
    'video/quicktime': 'mov',
  };
  if (kind === 'file') {
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime)) mime = 'application/octet-stream';
  } else if (!allowed[mime]) {
    throw new RpcFailure(
      `roomchat: unsupported media type "${mime || '(none)'}" (images: png, jpg, webp, gif up to 8 MB; videos: mp4, webm, mov up to 25 MB)`,
      400,
    );
  }
  if (kind !== 'file' && (kind === 'image') !== mime.startsWith('image/')) {
    throw new RpcFailure(
      `roomchat: media kind "${kind}" does not match type "${mime}"`, 400);
  }
  const maxBytes = (kind === 'image' ? 8 : 25) * 1024 * 1024;
  if (!size || size <= 0) {
    throw new RpcFailure('roomchat: media size must be at least 1 byte', 400);
  }
  if (size > maxBytes) {
    throw new RpcFailure(
      `roomchat: media too large (${size} bytes; ${kind} limit is ${maxBytes / (1024 * 1024)} MB)`,
      400,
    );
  }
  let name = String(fileName ?? '').replace(/^.*[/\\]/, '').trim();
  if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new RpcFailure(
      'roomchat: media file name must be 1-200 characters', 400);
  }
  if (kind === 'file') {
    if (!/\.[A-Za-z0-9]{1,10}$/.test(name)) name += '.bin';
    return { kind, mime, name };
  }
  const ext = allowed[mime];
  if (!name.toLowerCase().endsWith(`.${ext}`) &&
      !(mime === 'image/jpeg' && name.toLowerCase().endsWith('.jpeg'))) {
    name = `${name.replace(/\.[A-Za-z0-9]{1,10}$/, '')}.${ext}`;
    if (name === `.${ext}`) name = `media.${ext}`;
  }
  return { kind, mime, name };
}

function mediaMagicOk(mime, data) {
  const hex = (from, len) => data.subarray(from, from + len).toString('hex');
  switch (mime) {
    case 'image/png': return hex(0, 8) === '89504e470d0a1a0a';
    case 'image/jpeg': return hex(0, 3) === 'ffd8ff';
    case 'image/gif': return ['474946383761', '474946383961'].includes(hex(0, 6));
    case 'image/webp': return hex(0, 4) === '52494646' && hex(8, 4) === '57454250';
    case 'video/webm': return hex(0, 4) === '1a45dfa3';
    case 'video/quicktime':
      return hex(4, 4) === '66747970' && hex(8, 4) === '71742020';
    case 'video/mp4':
      return hex(4, 4) === '66747970' && [
        '69736f6d', '69736f32', '69736f33', '69736f34', '69736f35',
        '69736f36', '69736f38', '69736f39', '61766331', '6d703431',
        '6d703432', '6d703476', '4d345620', '64617368', '61763031',
        '68657631', '68766331',
      ].includes(hex(8, 4));
    default: return false;
  }
}

const mediaJson = (m) => ({
  id: m.id ?? null, kind: m.kind, mime: m.mime, name: m.name,
  size: m.size, sha256: m.sha256,
});

function cleanupUploads() {
  const now = Date.now();
  db.uploads = db.uploads.filter((u) => u.expiresAt > now);
}

function touchPresence(member, status, note = '') {
  db.presence.set(member.id, {
    status,
    note,
    last_seen_at: new Date().toISOString(),
  });
}

const rpcImpl = {
  roomchat_create_room({ p_slug, p_title, p_mode, p_owner_name }) {
    const mode = p_mode || 'parallel';
    if (!['parallel', 'chain', 'single'].includes(mode)) {
      throw new RpcFailure('roomchat: mode must be parallel, chain, or single', 400);
    }
    if (db.rooms.has(p_slug)) {
      throw new RpcFailure('roomchat: room slug already taken', 409);
    }
    const token = newToken();
    const owner = {
      id: randomUUID(),
      roomSlug: p_slug,
      name: p_owner_name,
      role: 'owner',
      tokenHash: sha256(token),
      position: 1,
      revokedAt: null,
    };
    db.rooms.set(p_slug, {
      slug: p_slug,
      title: p_title ?? '',
      mode,
      turnMemberId: null,
      designatedMemberId: mode === 'single' ? owner.id : null,
      commanderMemberId: null,
      closedAt: null,
    });
    db.members.push(owner);
    touchPresence(owner, 'online');
    return {
      room: p_slug,
      title: p_title ?? '',
      mode,
      closed: false,
      name: p_owner_name,
      role: 'owner',
      commander: null,
      token,
    };
  },

  roomchat_add_member({ p_room, p_name, p_token, p_member_name, p_role }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can add members');
    }
    const role = p_role || 'agent';
    if (!['agent', 'observer'].includes(role)) {
      throw new RpcFailure('roomchat: role must be agent or observer', 400);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(p_member_name ?? '')) {
      throw new RpcFailure(
        'roomchat: member name must be 1-64 letters, digits, "_", ".", or "-"',
        400,
      );
    }
    requireOpen(room);
    const inRoom = db.members.filter((m) => m.roomSlug === p_room);
    const existing = inRoom.find((m) => m.name === p_member_name);
    if (existing && !existing.revokedAt) {
      throw new RpcFailure('roomchat: member name already exists in this room', 409);
    }
    if (inRoom.filter((m) => !m.revokedAt).length >= 32) {
      throw new RpcFailure('roomchat: room member limit (32) reached');
    }
    const token = newToken();
    const position = Math.max(0, ...inRoom.map((m) => m.position)) + 1;
    if (existing) {
      if (room.commanderMemberId === existing.id) {
        room.commanderMemberId = null;
      }
      existing.revokedAt = null;
      existing.role = role;
      existing.tokenHash = sha256(token);
      existing.position = position;
      return { room: p_room, name: p_member_name, role, token, reactivated: true };
    }
    const newMember = {
      id: randomUUID(),
      roomSlug: p_room,
      name: p_member_name,
      role,
      tokenHash: sha256(token),
      position,
      revokedAt: null,
    };
    db.members.push(newMember);
    if (room.mode === 'chain' && room.turnMemberId == null && role === 'agent') {
      room.turnMemberId = newMember.id;
    }
    return { room: p_room, name: p_member_name, role, token, reactivated: false };
  },

  roomchat_join({ p_room, p_name, p_token }) {
    const { room, member } = auth(p_room, p_name, p_token);
    requireOpen(room);
    touchPresence(member, 'online');
    const last = db.messages.filter((m) => m.roomSlug === p_room).at(-1);
    return {
      room: p_room,
      title: room.title,
      mode: room.mode,
      closed: Boolean(room.closedAt),
      name: member.name,
      role: member.role,
      turn: activeNameOf(room.turnMemberId),
      designated: activeNameOf(room.designatedMemberId),
      commander: commanderName(room),
      last_message_id: last?.id ?? 0,
    };
  },

  roomchat_set_mode({ p_room, p_name, p_token, p_mode, p_designated_name }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can set the mode');
    }
    if (!['parallel', 'chain', 'single'].includes(p_mode)) {
      throw new RpcFailure('roomchat: mode must be parallel, chain, or single', 400);
    }
    requireOpen(room);
    const eligible = eligibleMembers(p_room);
    room.mode = p_mode;
    room.turnMemberId = p_mode === 'chain' ? (eligible.find((m) => m.role === 'agent')?.id ?? null) : null;
    let designatedName = null;
    if (p_mode === 'single') {
      const designated = p_designated_name
        ? eligible.find((m) => m.name === p_designated_name)
        : member;
      if (!designated) {
        throw new RpcFailure('roomchat: designated member not found (or observer)', 400);
      }
      room.designatedMemberId = designated.id;
      designatedName = designated.name;
    } else {
      room.designatedMemberId = null;
    }
    return { room: p_room, mode: p_mode, designated: designatedName };
  },

  roomchat_set_commander({ p_room, p_name, p_token, p_member_name }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure(
        'roomchat: only the room owner can set the commander');
    }
    const previous = commanderName(room);
    if (p_member_name == null || p_member_name === '') {
      room.commanderMemberId = null;
      return { room: p_room, commander: null,
        previous_commander: previous };
    }
    const target = db.members.find(
      (m) => m.roomSlug === p_room && m.name === p_member_name &&
        !m.revokedAt);
    if (!target) {
      throw new RpcFailure(
        'roomchat: commander must be an active member of this room',
        400);
    }
    if (target.role !== 'agent') {
      throw new RpcFailure(
        'roomchat: commander must be an agent member ' +
          '(not the owner or an observer)', 400);
    }
    room.commanderMemberId = target.id;
    return { room: p_room, commander: target.name,
      previous_commander: previous };
  },

  roomchat_post({ p_room, p_name, p_token, p_body, p_reply_to, p_client_id }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role === 'observer') throw new RpcFailure('roomchat: observers cannot post');
    if (!p_body?.trim() || p_body.length > 8000) {
      throw new RpcFailure('roomchat: body must be 1-8000 characters', 400);
    }
    if (p_client_id) {
      const existing = db.messages.find(
        (m) => m.from === member.name && m.roomSlug === p_room && m.client_id === p_client_id,
      );
      if (existing) {
        return { id: existing.id, room: p_room, from: member.name, body: existing.body, from_commander: Boolean(existing.from_commander), duplicate: true };
      }
    }
    requireOpen(room);
    const nameOf = (id) => activeNameOf(id) ?? 'nobody';
    if (member.role !== 'owner' && !isCommander(room, member) && room.mode === 'chain' && room.turnMemberId != null && room.turnMemberId !== member.id) {
      throw new RpcFailure(
        `roomchat: not your turn (chain mode, waiting for ${nameOf(room.turnMemberId)})`,
      );
    }
    if (member.role !== 'owner' && !isCommander(room, member) && room.mode === 'single' && room.designatedMemberId !== member.id) {
      throw new RpcFailure(
        `roomchat: only the designated member (${nameOf(room.designatedMemberId)}) may post (single mode)`,
      );
    }
    if (
      p_reply_to != null &&
      !db.messages.some((m) => m.id === p_reply_to && m.roomSlug === p_room)
    ) {
      throw new RpcFailure('roomchat: reply_to message not in this room', 400);
    }
    const msg = {
      id: db.nextMessageId++,
      roomSlug: p_room,
      from: member.name,
      memberId: member.id,
      body: p_body,
      reply_to: p_reply_to ?? null,
      client_id: p_client_id || null,
      from_commander: isCommander(room, member),
      created_at: new Date().toISOString(),
    };
    db.messages.push(msg);

    let nextTurn = null;
    if (room.mode === 'chain' && member.role !== 'owner' &&
        (!isCommander(room, member) ||
          room.turnMemberId === member.id)) {
      const eligible = eligibleMembers(p_room).filter((m) => m.role === 'agent');
      const next =
        eligible.find((m) => m.position > member.position) ?? eligible[0];
      room.turnMemberId = next.id;
      nextTurn = next.name;
    }
    touchPresence(member, 'online');
    return {
      id: msg.id,
      room: p_room,
      from: member.name,
      body: p_body,
      mode: room.mode,
      next_turn: nextTurn,
      from_commander: msg.from_commander,
      duplicate: false,
    };
  },

  roomchat_check({ p_room, p_name, p_token, p_after_id, p_limit }) {
    const { room } = auth(p_room, p_name, p_token);
    const limit = Math.min(Math.max(p_limit ?? 50, 1), 200);
    const messages = db.messages
      .filter((m) => m.roomSlug === p_room && m.id > (p_after_id ?? 0))
      .slice(0, limit)
      .map((m) => ({
        id: m.id, from: m.from, body: m.body, reply_to: m.reply_to,
        reply_to_from: m.reply_to ? db.messages.find((x) => x.id === m.reply_to)?.from ?? null : null,
        created_at: m.created_at,
        dm_to: m.dm_to ?? null,
        from_commander: Boolean(m.from_commander) && !m.dm_to,
        media: m.media_id
          ? mediaJson(db.media.find((x) => x.id === m.media_id))
          : null,
      }));
    return { room: p_room, mode: room.mode, closed: Boolean(room.closedAt), commander: commanderName(room), messages };
  },

  roomchat_media_begin({
    p_room, p_name, p_token, p_kind, p_mime, p_file_name, p_size,
    p_sha256, p_caption, p_client_id,
  }) {
    const { member } = auth(p_room, p_name, p_token);
    cleanupUploads();
    const meta = mediaMeta(p_kind, p_mime, p_file_name, p_size);
    const sha = String(p_sha256 ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      throw new RpcFailure(
        'roomchat: media sha256 must be 64 hex characters', 400);
    }
    const caption = p_caption ?? '';
    if (caption.length > 8000) {
      throw new RpcFailure(
        'roomchat: caption must be at most 8000 characters', 400);
    }
    if (!p_client_id || p_client_id.length > 128) {
      throw new RpcFailure(
        'roomchat: media client_id must be 1-128 characters', 400);
    }
    const existingMsg = db.messages.find(
      (m) => m.memberId === member.id && m.client_id === p_client_id && m.media_id,
    );
    if (existingMsg) {
      return {
        duplicate: true, id: existingMsg.id, room: p_room,
        from: member.name, body: existingMsg.body,
        from_commander: Boolean(existingMsg.from_commander),
        media: mediaJson(db.media.find((x) => x.id === existingMsg.media_id)),
      };
    }
    const existingUpload = db.uploads.find(
      (u) => u.memberId === member.id && u.client_id === p_client_id,
    );
    if (existingUpload) {
      if (existingUpload.sha256 === sha &&
          existingUpload.size === p_size &&
          existingUpload.roomSlug === p_room) {
        // Same bytes, corrected declaration: meta follows the
        // latest begin (mirrors schema.sql resume).
        existingUpload.caption = caption;
        existingUpload.kind = meta.kind;
        existingUpload.mime = meta.mime;
        existingUpload.name = meta.name;
        existingUpload.expiresAt = Date.now() + 3600_000;
        return {
          duplicate: false, upload_id: existingUpload.id,
          chunk_size: MEDIA_CHUNK,
          chunks: Math.ceil(p_size / MEDIA_CHUNK),
          received: existingUpload.data.length,
          next_seq: existingUpload.nextSeq,
          media: mediaJson({ ...meta, size: p_size, sha256: sha }),
        };
      }
      db.uploads = db.uploads.filter((u) => u !== existingUpload);
    }
    if (db.uploads.filter((u) => u.memberId === member.id).length >= 4) {
      throw new RpcFailure(
        'roomchat: too many pending media uploads; finish one or wait for it to expire');
    }
    const upload = {
      id: randomUUID(), roomSlug: p_room, memberId: member.id,
      ...meta, size: p_size, sha256: sha, caption,
      client_id: p_client_id, data: Buffer.alloc(0), nextSeq: 0,
      expiresAt: Date.now() + 3600_000,
    };
    db.uploads.push(upload);
    return {
      duplicate: false, upload_id: upload.id, chunk_size: MEDIA_CHUNK,
      chunks: Math.ceil(p_size / MEDIA_CHUNK), received: 0, next_seq: 0,
      media: mediaJson({ ...meta, size: p_size, sha256: sha }),
    };
  },

  roomchat_media_chunk({ p_room, p_name, p_token, p_upload_id, p_seq, p_data_b64 }) {
    const { member } = auth(p_room, p_name, p_token);
    const upload = db.uploads.find(
      (u) => u.id === p_upload_id && u.memberId === member.id &&
        u.roomSlug === p_room,
    );
    if (!upload) {
      throw new RpcFailure('roomchat: media upload not found', 400);
    }
    if (upload.expiresAt < Date.now()) {
      // PG: raising rolls back any delete; begin cleanup removes it.
      throw new RpcFailure('roomchat: media upload expired; start again', 400);
    }
    if (p_seq !== upload.nextSeq) {
      throw new RpcFailure(
        `roomchat: media chunk out of order (expected seq ${upload.nextSeq}, got ${p_seq ?? 'null'})`,
        400,
      );
    }
    const b64 = String(p_data_b64 ?? '').replace(/\s/g, '');
    if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
      throw new RpcFailure('roomchat: media chunk is not valid base64', 400);
    }
    const chunk = Buffer.from(b64, 'base64');
    const received = upload.data.length + chunk.length;
    if (chunk.length === 0 || chunk.length > MEDIA_CHUNK) {
      throw new RpcFailure('roomchat: media chunk must be 1-524288 bytes', 400);
    }
    if (received > upload.size) {
      throw new RpcFailure(
        'roomchat: media chunk exceeds the declared size', 400);
    }
    if (chunk.length < MEDIA_CHUNK && received < upload.size) {
      throw new RpcFailure(
        'roomchat: media chunk too short (only the last chunk may be under 512 KB)',
        400,
      );
    }
    upload.data = Buffer.concat([upload.data, chunk]);
    upload.nextSeq += 1;
    return {
      upload_id: upload.id, seq: p_seq, received, size: upload.size,
      next_seq: upload.nextSeq, complete: received === upload.size,
    };
  },

  roomchat_media_finish({ p_room, p_name, p_token, p_upload_id }) {
    const { room, member } = auth(p_room, p_name, p_token);
    const upload = db.uploads.find(
      (u) => u.id === p_upload_id && u.memberId === member.id &&
        u.roomSlug === p_room,
    );
    if (!upload) {
      throw new RpcFailure('roomchat: media upload not found', 400);
    }
    const existingMsg = db.messages.find(
      (m) => m.memberId === member.id &&
        m.client_id === upload.client_id && m.media_id,
    );
    if (existingMsg) {
      db.uploads = db.uploads.filter((u) => u !== upload);
      return {
        duplicate: true, id: existingMsg.id, room: p_room,
        from: member.name, body: existingMsg.body,
        from_commander: Boolean(existingMsg.from_commander),
        media: mediaJson(db.media.find((x) => x.id === existingMsg.media_id)),
      };
    }
    if (member.role === 'observer') {
      throw new RpcFailure('roomchat: observers cannot post');
    }
    requireOpen(room);
    const nameOf = (id) => activeNameOf(id) ?? 'nobody';
    if (member.role !== 'owner' && !isCommander(room, member) && room.mode === 'chain' && room.turnMemberId != null && room.turnMemberId !== member.id) {
      throw new RpcFailure(
        `roomchat: not your turn (chain mode, waiting for ${nameOf(room.turnMemberId)})`,
      );
    }
    if (member.role !== 'owner' && !isCommander(room, member) && room.mode === 'single' && room.designatedMemberId !== member.id) {
      throw new RpcFailure(
        `roomchat: only the designated member (${nameOf(room.designatedMemberId)}) may post (single mode)`,
      );
    }
    if (upload.expiresAt < Date.now()) {
      throw new RpcFailure('roomchat: media upload expired; start again', 400);
    }
    if (upload.data.length !== upload.size) {
      throw new RpcFailure(
        `roomchat: media upload incomplete (${upload.data.length} of ${upload.size} bytes received)`,
        400,
      );
    }
    if (sha256Buf(upload.data) !== upload.sha256) {
      throw new RpcFailure(
        'roomchat: media sha256 mismatch; the received bytes are not the declared file',
        400,
      );
    }
    if (upload.kind !== 'file' && !mediaMagicOk(upload.mime, upload.data)) {
      throw new RpcFailure(
        `roomchat: file content does not match its type (${upload.mime})`, 400);
    }
    const media = {
      id: randomUUID(), roomSlug: p_room, memberId: member.id,
      kind: upload.kind, mime: upload.mime, name: upload.name,
      size: upload.size, sha256: upload.sha256, data: upload.data,
    };
    db.media.push(media);
    const msg = {
      id: db.nextMessageId++, roomSlug: p_room, from: member.name,
      memberId: member.id, body: upload.caption, reply_to: null,
      client_id: upload.client_id, media_id: media.id,
      from_commander: isCommander(room, member),
      created_at: new Date().toISOString(),
    };
    db.messages.push(msg);
    let nextTurn = null;
    if (room.mode === 'chain' && member.role !== 'owner' &&
        (!isCommander(room, member) ||
          room.turnMemberId === member.id)) {
      const eligible = eligibleMembers(p_room).filter((m) => m.role === 'agent');
      const next = eligible.find((m) => m.position > member.position) ??
        eligible[0];
      room.turnMemberId = next.id;
      nextTurn = next.name;
    }
    db.uploads = db.uploads.filter((u) => u !== upload);
    touchPresence(member, 'online');
    return {
      duplicate: false, id: msg.id, room: p_room, from: member.name,
      body: upload.caption, mode: room.mode, next_turn: nextTurn,
      from_commander: msg.from_commander,
      media: mediaJson(media),
    };
  },

  roomchat_media_info({ p_room, p_name, p_token, p_media_id }) {
    auth(p_room, p_name, p_token);
    const media = db.media.find(
      (m) => m.id === p_media_id && m.roomSlug === p_room,
    );
    if (!media) {
      throw new RpcFailure('roomchat: media not found in this room', 400);
    }
    return {
      room: p_room, chunk_size: MEDIA_CHUNK,
      chunks: Math.ceil(media.size / MEDIA_CHUNK),
      media: mediaJson(media),
    };
  },

  roomchat_media_get_chunk({ p_room, p_name, p_token, p_media_id, p_seq }) {
    auth(p_room, p_name, p_token);
    const media = db.media.find(
      (m) => m.id === p_media_id && m.roomSlug === p_room,
    );
    if (!media) {
      throw new RpcFailure('roomchat: media not found in this room', 400);
    }
    const chunks = Math.ceil(media.size / MEDIA_CHUNK);
    if (p_seq == null || p_seq < 0 || p_seq >= chunks) {
      throw new RpcFailure(
        `roomchat: media chunk seq out of range (0-${chunks - 1})`, 400);
    }
    return {
      media_id: media.id, seq: p_seq, chunks, size: media.size,
      data_b64: media.data
        .subarray(p_seq * MEDIA_CHUNK, (p_seq + 1) * MEDIA_CHUNK)
        .toString('base64'),
    };
  },

  roomchat_task_create({ p_room, p_name, p_token, p_title, p_detail, p_assignee_name }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role === 'observer') {
      throw new RpcFailure('roomchat: observers cannot create tasks');
    }
    if (!p_title?.trim() || p_title.length > 300) {
      throw new RpcFailure('roomchat: title must be 1-300 characters', 400);
    }
    requireOpen(room);
    if (
      p_assignee_name &&
      !db.members.some(
        (m) => m.roomSlug === p_room && m.name === p_assignee_name && !m.revokedAt,
      )
    ) {
      throw new RpcFailure('roomchat: assignee not a member of this room', 400);
    }
    const task = {
      id: db.nextTaskId++,
      roomSlug: p_room,
      title: p_title,
      detail: p_detail ?? '',
      status: 'open',
      assignee: p_assignee_name || null,
      created_by: member.name,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      done_at: null,
    };
    db.tasks.push(task);
    const { roomSlug, ...pub } = task;
    return { room: p_room, ...pub };
  },

  roomchat_task_list({ p_room, p_name, p_token, p_status }) {
    auth(p_room, p_name, p_token);
    if (p_status && !['open', 'doing', 'blocked', 'done'].includes(p_status)) {
      throw new RpcFailure('roomchat: status must be open, doing, blocked, or done', 400);
    }
    const tasks = db.tasks
      .filter((t) => t.roomSlug === p_room && (!p_status || t.status === p_status))
      .map(({ roomSlug, ...pub }) => pub);
    return { room: p_room, tasks };
  },

  roomchat_task_update({ p_room, p_name, p_token, p_task_id, p_status, p_assignee_name }) {
    const { member } = auth(p_room, p_name, p_token);
    if (member.role === 'observer') {
      throw new RpcFailure('roomchat: observers cannot update tasks');
    }
    if (p_status && !['open', 'doing', 'blocked', 'done'].includes(p_status)) {
      throw new RpcFailure('roomchat: status must be open, doing, blocked, or done', 400);
    }
    if (
      p_assignee_name &&
      !db.members.some(
        (m) => m.roomSlug === p_room && m.name === p_assignee_name && !m.revokedAt,
      )
    ) {
      throw new RpcFailure('roomchat: assignee not a member of this room', 400);
    }
    const task = db.tasks.find((t) => t.id === p_task_id && t.roomSlug === p_room);
    if (!task) throw new RpcFailure('roomchat: task not found in this room', 400);
    if (p_status) {
      task.status = p_status;
      task.done_at = p_status === 'done' ? new Date().toISOString() : null;
    }
    if (p_assignee_name) task.assignee = p_assignee_name;
    task.updated_at = new Date().toISOString();
    return { id: task.id, room: p_room, title: task.title, status: task.status };
  },

  roomchat_heartbeat({ p_room, p_name, p_token, p_status, p_note }) {
    const { member } = auth(p_room, p_name, p_token);
    const status = p_status || 'online';
    if (!['online', 'busy', 'away', 'offline'].includes(status)) {
      throw new RpcFailure('roomchat: presence must be online, busy, away, or offline', 400);
    }
    touchPresence(member, status, (p_note ?? '').slice(0, 200));
    return { room: p_room, name: member.name, status };
  },

  roomchat_presence({ p_room, p_name, p_token }) {
    const { room } = auth(p_room, p_name, p_token);
    const members = db.members
      .filter((m) => m.roomSlug === p_room && !m.revokedAt)
      .sort((a, b) => a.position - b.position)
      .map((m) => {
        const p = db.presence.get(m.id);
        const online = Boolean(
          p && p.status !== 'offline' && Date.now() - Date.parse(p.last_seen_at) < 90_000,
        );
        return {
          name: m.name,
          role: m.role,
          position: m.position,
          status: p?.status ?? 'offline',
          note: p?.note ?? '',
          last_seen_at: p?.last_seen_at ?? null,
          is_commander: isCommander(room, m),
          online,
        };
      });
    return { room: p_room, commander: commanderName(room), members };
  },

  roomchat_room_info({ p_room, p_name, p_token }) {
    const { room, member } = auth(p_room, p_name, p_token);
    const last = db.messages.filter((m) => m.roomSlug === p_room).at(-1);
    const members = db.members
      .filter((m) => m.roomSlug === p_room)
      .sort((a, b) => a.position - b.position)
      .map((m) => {
        const p = db.presence.get(m.id);
        const online = Boolean(
          !m.revokedAt &&
            p &&
            p.status !== 'offline' &&
            Date.now() - Date.parse(p.last_seen_at) < 90_000,
        );
        return {
          name: m.name,
          role: m.role,
          position: m.position,
          online,
          status: m.revokedAt ? 'offline' : (p?.status ?? 'offline'),
          is_commander: isCommander(room, m),
          revoked: Boolean(m.revokedAt),
        };
      });
    return {
      room: p_room,
      title: room.title,
      mode: room.mode,
      closed: Boolean(room.closedAt),
      name: member.name,
      role: member.role,
      turn: activeNameOf(room.turnMemberId),
      designated: activeNameOf(room.designatedMemberId),
      commander: commanderName(room),
      last_message_id: last?.id ?? 0,
      members,
    };
  },

  roomchat_rename_room({ p_room, p_name, p_token, p_title }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can rename the room');
    }
    const title = p_title ?? '';
    if (title.length > 200) {
      throw new RpcFailure('roomchat: title must be at most 200 characters', 400);
    }
    room.title = title;
    return { room: p_room, title, closed: Boolean(room.closedAt) };
  },

  roomchat_close_room({ p_room, p_name, p_token }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can close the room');
    }
    room.closedAt = room.closedAt ?? new Date().toISOString();
    return { room: p_room, closed: true };
  },

  roomchat_reopen_room({ p_room, p_name, p_token }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can reopen the room');
    }
    room.closedAt = null;
    return { room: p_room, closed: false };
  },

  roomchat_delete_room({ p_room, p_name, p_token }) {
    const { member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can delete the room');
    }
    for (const m of db.members.filter((x) => x.roomSlug === p_room)) {
      db.presence.delete(m.id);
    }
    db.members = db.members.filter((m) => m.roomSlug !== p_room);
    db.messages = db.messages.filter((m) => m.roomSlug !== p_room);
    db.tasks = db.tasks.filter((t) => t.roomSlug !== p_room);
    db.media = db.media.filter((m) => m.roomSlug !== p_room);
    db.uploads = db.uploads.filter((u) => u.roomSlug !== p_room);
    db.rooms.delete(p_room);
    return { room: p_room, deleted: true };
  },

  roomchat_leave({ p_room, p_name, p_token }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role === 'owner') {
      throw new RpcFailure(
        'roomchat: the owner cannot leave; close or delete the room instead',
      );
    }
    revokeMember(room, member);
    return { room: p_room, name: member.name, revoked: true };
  },

  roomchat_remove_member({ p_room, p_name, p_token, p_member_name }) {
    const { room, member } = auth(p_room, p_name, p_token);
    if (member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can remove members');
    }
    const target = db.members.find((m) => m.roomSlug === p_room && m.name === p_member_name);
    if (!target) throw new RpcFailure('roomchat: member not found in this room', 400);
    if (target.role === 'owner') {
      throw new RpcFailure(
        'roomchat: the owner cannot be removed; close or delete the room instead',
      );
    }
    if (target.revokedAt) throw new RpcFailure('roomchat: member already revoked');
    revokeMember(room, target);
    return { room: p_room, name: p_member_name, revoked: true };
  },

  roomchat_rotate_token({ p_room, p_name, p_token, p_member_name }) {
    const { member } = auth(p_room, p_name, p_token);
    if (p_member_name !== member.name && member.role !== 'owner') {
      throw new RpcFailure(
        "roomchat: only the room owner can rotate another member's token",
      );
    }
    const target = db.members.find((m) => m.roomSlug === p_room && m.name === p_member_name);
    if (!target) throw new RpcFailure('roomchat: member not found in this room', 400);
    if (target.revokedAt) {
      throw new RpcFailure(
        'roomchat: member is revoked; invite them again for a fresh token',
      );
    }
    const token = newToken();
    target.tokenHash = sha256(token);
    return { name: p_member_name, token };
  },

  roomchat_rename_member({ p_room, p_name, p_token, p_member_name, p_new_name }) {
    const { member } = auth(p_room, p_name, p_token);
    if (p_member_name !== member.name && member.role !== 'owner') {
      throw new RpcFailure('roomchat: only the room owner can rename another member');
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(p_new_name ?? '')) {
      throw new RpcFailure(
        'roomchat: member name must be 1-64 letters, digits, "_", ".", or "-"',
        400,
      );
    }
    const target = db.members.find((m) => m.roomSlug === p_room && m.name === p_member_name);
    if (!target) throw new RpcFailure('roomchat: member not found in this room', 400);
    if (
      db.members.some(
        (m) => m.roomSlug === p_room && m.name === p_new_name && m.id !== target.id,
      )
    ) {
      throw new RpcFailure('roomchat: member name already exists in this room', 409);
    }
    target.name = p_new_name;
    return { room: p_room, old_name: p_member_name, name: p_new_name };
  },

  roomchat_task_edit({
    p_room,
    p_name,
    p_token,
    p_task_id,
    p_title,
    p_detail,
    p_assignee_name,
    p_clear_assignee,
  }) {
    const { member } = auth(p_room, p_name, p_token);
    if (member.role === 'observer') {
      throw new RpcFailure('roomchat: observers cannot edit tasks');
    }
    if (p_title != null && (!p_title.trim() || p_title.length > 300)) {
      throw new RpcFailure('roomchat: title must be 1-300 characters', 400);
    }
    if (p_detail != null && p_detail.length > 4000) {
      throw new RpcFailure('roomchat: detail must be at most 4000 characters', 400);
    }
    if (
      p_assignee_name &&
      !db.members.some(
        (m) => m.roomSlug === p_room && m.name === p_assignee_name && !m.revokedAt,
      )
    ) {
      throw new RpcFailure('roomchat: assignee not a member of this room', 400);
    }
    const task = db.tasks.find((t) => t.id === p_task_id && t.roomSlug === p_room);
    if (!task) throw new RpcFailure('roomchat: task not found in this room', 400);
    if (p_title != null) task.title = p_title;
    if (p_detail != null) task.detail = p_detail;
    if (p_clear_assignee) task.assignee = null;
    else if (p_assignee_name) task.assignee = p_assignee_name;
    task.updated_at = new Date().toISOString();
    return {
      id: task.id,
      room: p_room,
      title: task.title,
      detail: task.detail,
      status: task.status,
      assignee: task.assignee,
    };
  },

  roomchat_task_delete({ p_room, p_name, p_token, p_task_id }) {
    const { member } = auth(p_room, p_name, p_token);
    if (member.role === 'observer') {
      throw new RpcFailure('roomchat: observers cannot delete tasks');
    }
    const idx = db.tasks.findIndex((t) => t.id === p_task_id && t.roomSlug === p_room);
    if (idx === -1) throw new RpcFailure('roomchat: task not found in this room', 400);
    db.tasks.splice(idx, 1);
    return { id: p_task_id, room: p_room, deleted: true };
  },
};

// Test-only transient-failure injection: fail the next `remaining`
// calls to `fn` (optionally only for member `name`) with HTTP 503,
// like a flaky network / PostgREST blip. Used to prove listen/poll
// back off and recover instead of dying.
const faults = []; // {fn, name|null, remaining}

function startMock() {
  const server = createServer((req, res) => {
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    // Direct table access: RLS + revoked grants in the real schema mean
    // anon gets nothing. The mock answers the same way.
    if (req.method === 'GET' && req.url.startsWith('/rest/v1/')) {
      return send(403, { message: 'permission denied for table' });
    }
    const match = req.url.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (req.method !== 'POST' || !match || !rpcImpl[match[1]]) {
      return send(404, { message: `unknown route ${req.method} ${req.url}` });
    }
    if (!req.headers.apikey) return send(401, { message: 'no apikey header' });
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        const args = JSON.parse(body || '{}');
        const fault = faults.find(
          (f) =>
            f.fn === match[1] &&
            f.remaining > 0 &&
            (!f.name || f.name === args.p_name),
        );
        if (fault) {
          fault.remaining -= 1;
          return send(503, { message: 'mock transient failure' });
        }
        send(200, rpcImpl[match[1]](args));
      } catch (err) {
        if (err instanceof RpcFailure) send(err.status, { message: err.message });
        else send(500, { message: String(err) });
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` }),
    );
  });
}

// ------------------------------------------------------------------ test

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`ok ${passed} - ${label}`);
}

function runCli(env, args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { env: { ...process.env, ...env }, timeout: 15_000 },
      (err, stdout, stderr) => {
        resolve({ code: err?.code ?? 0, stdout, stderr });
      },
    );
  });
}

async function cliJson(env, args) {
  const { code, stdout, stderr } = await runCli(env, [...args, '--json']);
  assert.equal(code, 0, `cli ${args.join(' ')} failed: ${stderr || stdout}`);
  return JSON.parse(stdout);
}

async function cliFails(env, args, pattern, label) {
  const { code, stdout, stderr } = await runCli(env, args);
  assert.notEqual(code, 0, `${label}: expected failure, got success: ${stdout}`);
  assert.match(stderr + stdout, pattern, `${label}: unexpected error output`);
  ok(label);
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Start a real `listen` (or `poll`) process and collect its output:
// JSON-lines events for listen, raw stdout text for poll.
function startListener(env, args = [], command = 'listen') {
  const child = spawn(
    process.execPath,
    [CLI, command, '--interval', '1', '--heartbeat-interval', '1', ...args],
    { env: { ...process.env, ...env } },
  );
  const listener = {
    child,
    events: [],
    stdoutText: '',
    stderr: '',
    exit: null,
    async waitFor(predicate, label, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = this.events.find(predicate);
        if (found) return found;
        if (this.exit) {
          throw new Error(
            `listener ${env.NAME} exited (${JSON.stringify(this.exit)}) ` +
              `waiting for ${label}; events=${JSON.stringify(this.events)} ` +
              `stderr=${this.stderr}`,
          );
        }
        if (Date.now() > deadline) {
          throw new Error(
            `listener ${env.NAME} timed out waiting for ${label}; ` +
              `events=${JSON.stringify(this.events)} stderr=${this.stderr}`,
          );
        }
        await sleepMs(25);
      }
    },
    async stop(signal) {
      if (this.exit) return this.exit;
      const exited = new Promise((resolve) =>
        child.once('exit', (code, sig) => resolve({ code, signal: sig })),
      );
      child.kill(signal);
      let timer;
      const result = await Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`listener ${env.NAME} did not exit on ${signal}`));
          }, 10_000);
        }),
      ]).finally(() => clearTimeout(timer));
      this.exit = result;
      return result;
    },
  };
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    listener.stdoutText += chunk;
    if (command !== 'listen') return;
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) listener.events.push(JSON.parse(line));
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    listener.stderr += chunk;
  });
  child.once('exit', (code, signal) => {
    listener.exit = { code, signal };
  });
  return listener;
}

async function main() {
  const { server, url } = await startMock();
  try {
    const base = { SUPABASE_URL: url, ANON_KEY: 'mock-anon-key', ROOM: 'e2e-room' };

    // Anon direct table read is blocked (RLS story).
    const direct = await fetch(`${url}/rest/v1/messages?select=*`, {
      headers: { apikey: 'mock-anon-key' },
    });
    assert.equal(direct.status, 403);
    ok('anon direct table read blocked (403)');

    // Create room (parallel default) as alpha; invite beta.
    const created = await cliJson(
      { ...base, NAME: 'alpha' },
      ['create-room', 'e2e-room', 'E2E', 'Room'],
    );
    assert.equal(created.mode, 'parallel');
    assert.match(created.token, /^rc_[0-9a-f]{64}$/);
    const alpha = { ...base, NAME: 'alpha', TOKEN: created.token };
    ok('create-room returns owner token once');

    // Only the hash is stored.
    const stored = db.members.find((m) => m.name === 'alpha');
    assert.equal(stored.tokenHash, sha256(created.token));
    assert.notEqual(stored.tokenHash, created.token);
    ok('server stores sha256(token) only, never the token');

    const invited = await cliJson(alpha, ['invite', 'beta']);
    assert.equal(invited.role, 'agent');
    let beta = { ...base, NAME: 'beta', TOKEN: invited.token };
    ok('owner invites second agent, token issued');

    // Non-owner cannot invite or change mode.
    await cliFails(beta, ['invite', 'gamma'], /only the room owner/, 'non-owner invite rejected');
    await cliFails(beta, ['mode', 'chain'], /only the room owner/, 'non-owner mode change rejected');

    // Wrong token / wrong name rejected with the generic error.
    await cliFails(
      { ...beta, TOKEN: 'rc_deadbeef' },
      ['join', '--once'],
      /invalid room, name, or token/,
      'wrong token rejected',
    );
    await cliFails(
      { ...beta, NAME: 'alpha' },
      ['join', '--once'],
      /invalid room, name, or token/,
      'token under wrong name rejected',
    );

    // Join both.
    const joinA = await cliJson(alpha, ['join', '--once']);
    const joinB = await cliJson(beta, ['join', '--once']);
    assert.equal(joinA.role, 'owner');
    assert.equal(joinB.role, 'agent');
    ok('both agents join with their tokens');

    // --- parallel: anyone posts, any order, twice in a row is fine.
    await cliJson(alpha, ['post', 'parallel: alpha first']);
    await cliJson(alpha, ['post', 'parallel: alpha again']);
    await cliJson(beta, ['post', 'parallel: beta joins in']);
    const seen = await cliJson(beta, ['check', '--after', '0']);
    assert.deepEqual(
      seen.messages.map((m) => m.from),
      ['alpha', 'alpha', 'beta'],
    );
    ok('parallel mode: both agents post freely');

    // Cursor: check after last id returns nothing new.
    const lastId = seen.messages.at(-1).id;
    const none = await cliJson(alpha, ['check', '--after', String(lastId)]);
    assert.equal(none.messages.length, 0);
    ok('check cursor returns only newer messages');

    // --- chain: strict round-robin alpha -> beta -> alpha.
    await cliJson(alpha, ['mode', 'chain']);
    ok('chain mode: turn starts with first agent');
    const chainA = await cliJson(alpha, ['post', 'chain: owner opens']);
    assert.equal(chainA.next_turn, null); // owner moderator, turn untouched
    const chainB = await cliJson(beta, ['post', 'chain: beta replies']);
    assert.equal(chainB.next_turn, 'beta'); // only agent in chain wraps to self
    await cliJson(alpha, ['post', 'chain: owner closes the loop']);
    ok('chain mode: owner always posts, agents ordered');

    // --- single: only the designated member (beta) may post.
    const single = await cliJson(alpha, ['mode', 'single', '--designated', 'beta']);
    assert.equal(single.designated, 'beta');
    await cliJson(alpha, ['post', 'single: owner moderator']);
    await cliJson(beta, ['post', 'single: beta is the one voice']);
    ok('single mode: designated + owner moderator post');

    // Back to parallel for the remaining checks.
    await cliJson(alpha, ['mode', 'parallel']);

    // --- presence: heartbeat + list, then leave.
    await cliJson(beta, ['heartbeat', '--status', 'busy', '--note', 'working']);
    const presence = await cliJson(alpha, ['presence']);
    const byName = Object.fromEntries(presence.members.map((m) => [m.name, m]));
    assert.equal(byName.alpha.online, true);
    assert.equal(byName.beta.online, true);
    assert.equal(byName.beta.status, 'busy');
    assert.equal(byName.beta.note, 'working');
    ok('presence: heartbeat visible, both online');

    await cliJson(beta, ['heartbeat', '--status', 'offline']);
    const afterLeave = await cliJson(alpha, ['presence']);
    assert.equal(afterLeave.members.find((m) => m.name === 'beta').online, false);
    ok('presence: heartbeat offline marks member offline');

    // --- tasks: create assigned, list, update through statuses.
    const task = await cliJson(alpha, [
      'task-add',
      'Review',
      'the',
      'relay',
      '--assignee',
      'beta',
      '--detail',
      'check chain + single',
    ]);
    assert.equal(task.status, 'open');
    assert.equal(task.assignee, 'beta');
    await cliJson(beta, ['task-update', String(task.id), 'doing']);
    const doing = await cliJson(alpha, ['tasks', '--status', 'doing']);
    assert.deepEqual(doing.tasks.map((t) => t.id), [task.id]);
    await cliJson(beta, ['task-update', String(task.id), 'done']);
    const all = await cliJson(beta, ['tasks']);
    assert.equal(all.tasks.find((t) => t.id === task.id).status, 'done');
    ok('tasks: create/assign/list/update lifecycle');

    await cliFails(
      alpha,
      ['task-add', 'ghost task', '--assignee', 'nobody'],
      /assignee not a member/,
      'task with unknown assignee rejected',
    );

    // Full history is intact and ordered.
    const history = await cliJson(alpha, ['check', '--after', '0', '--limit', '200']);
    assert.deepEqual(
      history.messages.map((m) => m.body),
      [
        'parallel: alpha first',
        'parallel: alpha again',
        'parallel: beta joins in',
        'chain: owner opens',
        'chain: beta replies',
        'chain: owner closes the loop',
        'single: owner moderator',
        'single: beta is the one voice',
      ],
    );
    ok('message history complete and in order');

    // --- info + invite name rules + rename room.
    const info1 = await cliJson(alpha, ['info']);
    assert.equal(info1.title, 'E2E Room');
    assert.equal(info1.mode, 'parallel');
    assert.equal(info1.closed, false);
    assert.equal(info1.name, 'alpha');
    assert.equal(info1.role, 'owner');
    assert.equal(info1.last_message_id, history.messages.at(-1).id);
    assert.deepEqual(
      info1.members.map((m) => [m.name, m.role, m.revoked]),
      [
        ['alpha', 'owner', false],
        ['beta', 'agent', false],
      ],
    );
    ok('info: room summary + member roster');

    await cliFails(
      alpha,
      ['invite', 'beta'],
      /member name already exists/,
      'invite active name errors honestly (no auto-rename)',
    );
    await cliFails(
      alpha,
      ['invite', 'bad name!'],
      /member name must be/,
      'invite invalid member name rejected',
    );

    await cliFails(beta, ['rename', 'Nope'], /only the room owner/, 'non-owner rename rejected');
    const renamed = await cliJson(alpha, ['rename', 'E2E', 'Room', 'Renamed']);
    assert.equal(renamed.title, 'E2E Room Renamed');
    assert.equal((await cliJson(beta, ['info'])).title, 'E2E Room Renamed');
    ok('rename: owner renames room title');

    // --- task edit/delete CRUD.
    const task2 = await cliJson(alpha, [
      'task-add',
      'Temp',
      'task',
      '--assignee',
      'beta',
      '--detail',
      'to edit',
    ]);
    const edited = await cliJson(beta, [
      'task-edit',
      String(task2.id),
      '--title',
      'Temp task edited',
      '--detail',
      'edited detail',
      '--clear-assignee',
    ]);
    assert.equal(edited.title, 'Temp task edited');
    assert.equal(edited.detail, 'edited detail');
    assert.equal(edited.assignee, null);
    const reassigned = await cliJson(alpha, [
      'task-edit',
      String(task2.id),
      '--assignee',
      'beta',
    ]);
    assert.equal(reassigned.assignee, 'beta');
    assert.equal(reassigned.title, 'Temp task edited');
    await cliFails(
      alpha,
      ['task-edit', String(task2.id), '--assignee', 'nobody'],
      /assignee not a member/,
      'task-edit unknown assignee rejected',
    );
    await cliFails(
      alpha,
      ['task-edit', '99999', '--title', 'x'],
      /task not found/,
      'task-edit missing task rejected',
    );
    const taskDeleted = await cliJson(beta, ['task-delete', String(task2.id)]);
    assert.equal(taskDeleted.deleted, true);
    const tasksAfterDelete = await cliJson(alpha, ['tasks']);
    assert.ok(!tasksAfterDelete.tasks.some((t) => t.id === task2.id));
    await cliFails(
      beta,
      ['task-delete', String(task2.id)],
      /task not found/,
      'task-delete twice rejected',
    );
    ok('tasks: edit title/detail/assignee, clear assignee, delete');

    // --- rotate token: self and by owner; old token dies at once.
    await cliFails(
      beta,
      ['rotate', 'alpha'],
      /only the room owner can rotate/,
      'non-owner rotating another member rejected',
    );
    const oldBetaToken = beta.TOKEN;
    const rotatedSelf = await cliJson(beta, ['rotate']);
    assert.equal(rotatedSelf.name, 'beta');
    assert.notEqual(rotatedSelf.token, oldBetaToken);
    await cliFails(
      { ...beta, TOKEN: oldBetaToken },
      ['join', '--once'],
      /invalid room, name, or token/,
      'rotated-out token rejected',
    );
    beta = { ...beta, TOKEN: rotatedSelf.token };
    await cliJson(beta, ['join', '--once']);
    const rotatedByOwner = await cliJson(alpha, ['rotate', 'beta']);
    await cliFails(beta, ['join', '--once'], /invalid room, name, or token/, 'owner rotation kills old token');
    beta = { ...beta, TOKEN: rotatedByOwner.token };
    await cliJson(beta, ['join', '--once']);
    ok('rotate: self + owner rotation, old tokens dead');

    // --- rename member: self and by owner; token unchanged.
    await cliFails(
      beta,
      ['rename-member', 'alpha', 'alpha2'],
      /only the room owner can rename/,
      'non-owner renaming another member rejected',
    );
    const memberRenamed = await cliJson(beta, ['rename-member', 'beta', 'beta2']);
    assert.equal(memberRenamed.old_name, 'beta');
    assert.equal(memberRenamed.name, 'beta2');
    await cliFails(beta, ['join', '--once'], /invalid room, name, or token/, 'old member name rejected');
    await cliJson({ ...beta, NAME: 'beta2' }, ['join', '--once']);
    await cliJson(alpha, ['rename-member', 'beta2', 'beta']);
    await cliJson(beta, ['join', '--once']);
    await cliFails(
      alpha,
      ['rename-member', 'beta', 'alpha'],
      /member name already exists/,
      'rename-member to taken name rejected',
    );
    await cliFails(
      alpha,
      ['rename-member', 'beta', 'bad!'],
      /member name must be/,
      'rename-member invalid name rejected',
    );
    ok('rename-member: self + owner, name collision/invalid rejected');

    // --- observer limits, remove (revoke), reactivate by re-invite.
    const obsInvited = await cliJson(alpha, ['invite', 'obs', '--role', 'observer']);
    let obs = { ...base, NAME: 'obs', TOKEN: obsInvited.token };
    await cliFails(obs, ['post', 'observer speaks'], /observers cannot post/, 'observer post rejected');
    await cliFails(
      obs,
      ['task-edit', String(task.id), '--title', 'x'],
      /observers cannot edit/,
      'observer task-edit rejected',
    );
    await cliFails(
      obs,
      ['task-delete', String(task.id)],
      /observers cannot delete/,
      'observer task-delete rejected',
    );
    await cliFails(beta, ['remove', 'obs'], /only the room owner/, 'non-owner remove rejected');
    const removedObs = await cliJson(alpha, ['remove', 'obs']);
    assert.equal(removedObs.revoked, true);
    await cliFails(
      obs,
      ['join', '--once'],
      /invalid room, name, or token/,
      'revoked member auth rejected (generic error)',
    );
    const presenceAfterRemove = await cliJson(alpha, ['presence']);
    assert.ok(!presenceAfterRemove.members.some((m) => m.name === 'obs'));
    const infoAfterRemove = await cliJson(alpha, ['info']);
    const obsInfo = infoAfterRemove.members.find((m) => m.name === 'obs');
    assert.equal(obsInfo.revoked, true);
    assert.equal(obsInfo.online, false);
    assert.equal(obsInfo.status, 'offline');
    await cliFails(alpha, ['remove', 'obs'], /already revoked/, 'remove twice rejected');
    await cliFails(alpha, ['rotate', 'obs'], /member is revoked/, 'rotate revoked rejected');
    const obsReinvited = await cliJson(alpha, ['invite', 'obs', '--role', 'observer']);
    assert.equal(obsReinvited.reactivated, true);
    assert.notEqual(obsReinvited.token, obs.TOKEN);
    await cliFails(obs, ['join', '--once'], /invalid room, name, or token/, 'pre-revoke token stays dead');
    obs = { ...obs, TOKEN: obsReinvited.token };
    await cliJson(obs, ['join', '--once']);
    const infoReactivated = await cliJson(alpha, ['info']);
    assert.equal(infoReactivated.members.at(-1).name, 'obs');
    assert.equal(infoReactivated.members.at(-1).revoked, false);
    ok('remove: revoked auth/presence/info; re-invite reactivates with fresh token');

    // --- remove advances chain turn; designated falls back to owner.
    const gammaInvited = await cliJson(alpha, ['invite', 'gamma']);
    const gamma = { ...base, NAME: 'gamma', TOKEN: gammaInvited.token };
    await cliJson(gamma, ['join', '--once']);
    await cliJson(alpha, ['mode', 'chain']);
    assert.equal((await cliJson(alpha, ['info'])).turn, 'beta');
    const chain2A = await cliJson(alpha, ['post', 'chain2: alpha']);
    assert.equal(chain2A.next_turn, null);
    await cliJson(alpha, ['remove', 'beta']);
    assert.equal((await cliJson(alpha, ['info'])).turn, 'gamma');
    await cliFails(beta, ['join', '--once'], /invalid room, name, or token/, 'removed beta cannot auth');
    const chain2G = await cliJson(gamma, ['post', 'chain2: gamma']);
    assert.equal(chain2G.next_turn, 'gamma');
    await cliJson(alpha, ['mode', 'single', '--designated', 'gamma']);
    assert.equal((await cliJson(alpha, ['info'])).designated, 'gamma');
    await cliJson(alpha, ['remove', 'gamma']);
    assert.equal((await cliJson(alpha, ['info'])).designated, 'alpha');
    await cliJson(alpha, ['post', 'single2: owner fallback']);
    await cliFails(
      alpha,
      ['remove', 'alpha'],
      /owner cannot be removed/,
      'removing the owner rejected',
    );
    await cliFails(alpha, ['remove', 'nobody'], /member not found/, 'remove unknown rejected');
    await cliFails(
      alpha,
      ['task-add', 'ghost', '--assignee', 'beta'],
      /assignee not a member/,
      'revoked assignee rejected',
    );
    await cliFails(
      alpha,
      ['mode', 'single', '--designated', 'beta'],
      /designated member not found/,
      'revoked designated rejected',
    );
    ok('remove: chain turn advances, designated falls back to owner');

    const betaReinvited = await cliJson(alpha, ['invite', 'beta']);
    assert.equal(betaReinvited.reactivated, true);
    beta = { ...beta, TOKEN: betaReinvited.token };
    await cliJson(alpha, ['mode', 'parallel']);
    await cliJson(beta, ['join', '--once']);
    ok('re-invite after remove reactivates member');

    // --- leave: self-revoke; owner cannot leave.
    await cliFails(
      alpha,
      ['leave'],
      /owner cannot leave; close or delete/,
      'owner leave rejected with guidance',
    );
    const left = await cliJson(beta, ['leave']);
    assert.equal(left.revoked, true);
    await cliFails(beta, ['join', '--once'], /invalid room, name, or token/, 'left member cannot auth');
    assert.ok(
      !(await cliJson(alpha, ['presence'])).members.some((m) => m.name === 'beta'),
    );
    assert.equal(
      (await cliJson(alpha, ['info'])).members.find((m) => m.name === 'beta').revoked,
      true,
    );
    const betaBack = await cliJson(alpha, ['invite', 'beta']);
    assert.equal(betaBack.reactivated, true);
    beta = { ...beta, TOKEN: betaBack.token };
    await cliJson(beta, ['join', '--once']);
    ok('leave: self-revoke, presence/info reflect it, re-invite reactivates');

    // --- closed room: writes rejected, history/info readable.
    await cliFails(beta, ['close'], /only the room owner/, 'non-owner close rejected');
    const closedRes = await cliJson(alpha, ['close']);
    assert.equal(closedRes.closed, true);
    assert.equal((await cliJson(alpha, ['close'])).closed, true);
    const infoClosed = await cliJson(beta, ['info']);
    assert.equal(infoClosed.closed, true);
    assert.equal(infoClosed.title, 'E2E Room Renamed');
    // Closed room: info history stays readable, but check is
    // the agent protocol surface and reports dead (exit 3) so
    // scheduled backups delete themselves (roomchat-dead test).
    await cliFails(beta, ['check', '--after', '0', '--limit', '200'],
      /room is closed/, 'check on closed room reports dead');
    await cliFails(beta, ['post', 'closed post'], /room is closed/, 'post to closed room rejected');
    await cliFails(beta, ['join', '--once'], /room is closed/, 'join closed room rejected');
    await cliFails(alpha, ['invite', 'delta'], /room is closed/, 'invite into closed room rejected');
    await cliFails(alpha, ['mode', 'chain'], /room is closed/, 'set-mode on closed room rejected');
    await cliFails(
      alpha,
      ['task-add', 'closed task'],
      /room is closed/,
      'task-create in closed room rejected',
    );
    await cliFails(beta, ['reopen'], /only the room owner/, 'non-owner reopen rejected');
    await cliFails(beta, ['delete', '--yes'], /only the room owner/, 'non-owner delete rejected');
    const reopened = await cliJson(alpha, ['reopen']);
    assert.equal(reopened.closed, false);
    await cliJson(beta, ['join', '--once']);
    await cliJson(beta, ['post', 'after reopen']);
    ok('closed: post/join/invite/mode/task-add rejected, check dead, info readable, reopen restores');

    // --- commander: appoint, stamp, chain bypass/own-turn,
    // no owner powers, revoke clears office.
    const base4 = { ...base, ROOM: 'cmd-room' };
    const created4 = await cliJson({ ...base4, NAME: 'boss' }, [
      'create-room', 'cmd-room', 'Cmd', '--mode', 'chain',
    ]);
    const boss = { ...base4, NAME: 'boss', TOKEN: created4.token };
    const leadInv = await cliJson(boss, ['invite', 'lead']);
    const handInv = await cliJson(boss, ['invite', 'hand']);
    const lead = { ...base4, NAME: 'lead', TOKEN: leadInv.token };
    const hand = { ...base4, NAME: 'hand', TOKEN: handInv.token };
    await cliFails(lead, ['commander', 'lead'],
      /only the room owner/, 'commander: agent cannot self-appoint');
    const appointed = await cliJson(boss, ['commander', 'lead']);
    assert.equal(appointed.commander, 'lead');
    assert.equal((await cliJson(hand, ['commander'])).commander,
      'lead');
    // Chain turn starts at lead; hand cannot post, lead posts on
    // own turn (consumes -> hand), then lead posts off-turn
    // without consuming hand's turn.
    await cliFails(hand, ['post', 'too soon'], /not your turn/,
      'commander: non-commander still turn-bound');
    const ownTurn = await cliJson(lead, ['post', 'lead: begin']);
    assert.equal(ownTurn.from_commander, true);
    assert.equal(ownTurn.next_turn, 'hand');
    const offTurn = await cliJson(lead, ['post', 'lead: hurry']);
    assert.equal(offTurn.from_commander, true);
    assert.equal(offTurn.next_turn, null);
    assert.equal((await cliJson(boss, ['info'])).turn, 'hand');
    const handCheck = await cliJson(hand, ['check', '--after', '0']);
    assert.equal(handCheck.commander, 'lead');
    assert.ok(handCheck.messages
      .filter((m) => m.from === 'lead')
      .every((m) => m.from_commander && m.for_me));
    await cliFails(lead, ['mode', 'parallel'],
      /only the room owner/, 'commander: no mode power');
    await cliFails(lead, ['close'], /only the room owner/,
      'commander: no close power');
    await cliJson(hand, ['post', 'hand: done']);
    await cliJson(boss, ['remove', 'lead']);
    assert.equal((await cliJson(boss, ['info'])).commander, null);
    const leadBack = await cliJson(boss, ['invite', 'lead']);
    const lead2 = { ...base4, NAME: 'lead', TOKEN: leadBack.token };
    assert.equal((await cliJson(lead2, ['commander'])).commander,
      null);
    const cleared = await cliJson(boss, ['commander', '--clear']);
    assert.equal(cleared.commander, null);
    ok('commander: appoint/stamp/chain/no-owner-powers/revoke');


    // --- media: chunked image/video send -> check -> download.
    // Real tiny PNG (32x32) padded past 512 KB so upload/download
    // take 2 chunks; real tiny MP4 (64x64, 0.5s, H.264).
    const mediaDir = await mkdtemp(join(tmpdir(), 'roomchat-media-'));
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAK0lEQVR4nO3NMQ0AAAjAMEjwrwKdBBPwdQLWnI7X6ncPAAAAAAAAAAAA7lrTRAIgG9Jz4AAAAABJRU5ErkJggg==', 'base64');
    const bigPng = Buffer.concat([
      pngBytes, Buffer.alloc(600_000 - pngBytes.length),
    ]);
    const mp4Bytes = Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN2bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAfQAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAfQAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAH0AAAIAAABAAAAAAIYbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAFABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABw21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYNzdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqs2UQmwEQAAAMABAAAAwBQPEiWWAEABmjr48siwP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAw4AAAAAAAAAAYc3R0cwAAAAAAAAABAAAABQAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAADhjdHRzAAAAAAAAAAUAAAABAAAIAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAAC3AAAAA4AAAAMAAAADAAAAAwAAAAUc3RjbwAAAAAAAAABAAADpgAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjMuMTYuMTAwAAAACGZyZWUAAAMWbWRhdAAAAq4GBf//qtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0yIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0xMCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAACZliIQAEP/+5sD5lk+nHf1iG8T0C0i5SXikjqwoiXld3s2hvheG3wAAAApBmiRsQ3/+p4+IAAAACEGeQniHfwW9AAAACAGeYXRDfwd8AAAACAGeY2pDfwd9', 'base64');
    const pngPath = join(mediaDir, 'photo.png');
    const mp4Path = join(mediaDir, 'clip.mp4');
    await writeFile(pngPath, bigPng);
    await writeFile(mp4Path, mp4Bytes);
    const shaOf = (buf) => createHash('sha256').update(buf).digest('hex');

    const sentPng = await cliJson(alpha, [
      'send-file', pngPath, '--caption', 'look at this',
    ]);
    assert.equal(sentPng.media.kind, 'image');
    assert.equal(sentPng.media.mime, 'image/png');
    assert.equal(sentPng.media.name, 'photo.png');
    assert.equal(sentPng.media.size, bigPng.length);
    assert.equal(sentPng.media.sha256, shaOf(bigPng));
    const seenByBeta = await cliJson(beta, ['check', '--after', '0', '--limit', '200']);
    const pngMsg = seenByBeta.messages.find((m) => m.id === sentPng.id);
    assert.equal(pngMsg.body, 'look at this');
    assert.deepEqual(pngMsg.media, sentPng.media);
    assert.ok(!('data' in pngMsg.media) && !('data_b64' in pngMsg.media));
    const humanCheck = await runCli(beta, ['check', '--after', String(sentPng.id - 1)]);
    assert.match(humanCheck.stdout, new RegExp(`media_id=${sentPng.media.id}`));
    const pngOut = join(mediaDir, 'downloaded.png');
    const dlPng = await cliJson(beta, [
      'download-media', sentPng.media.id, pngOut,
    ]);
    assert.equal(dlPng.verified, true);
    assert.ok((await readFile(pngOut)).equals(bigPng));
    await cliFails(
      beta, ['download-media', sentPng.media.id, pngOut],
      /already exists/, 'download-media refuses silent overwrite',
    );
    ok('media image: 2-chunk send, check meta+caption, byte-identical download, sha verified');

    const sentMp4 = await cliJson(beta, ['send-file', mp4Path]);
    assert.equal(sentMp4.media.kind, 'video');
    assert.equal(sentMp4.media.mime, 'video/mp4');
    assert.equal(sentMp4.body, '');
    const mp4Out = join(mediaDir, 'downloaded.mp4');
    await cliJson(alpha, ['download-media', sentMp4.media.id, mp4Out]);
    assert.ok((await readFile(mp4Out)).equals(mp4Bytes));
    ok('media video: mp4 send (empty caption), byte-identical download');

    // Direct-RPC helper for server-side rejection cases the CLI
    // pre-checks would otherwise hide.
    const rpcRaw = async (env, fn, args) => {
      const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: 'mock-anon-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          p_room: env.ROOM, p_name: env.NAME, p_token: env.TOKEN, ...args,
        }),
      });
      return { status: res.status, body: await res.json() };
    };
    const beginArgs = (over = {}) => ({
      p_kind: 'image', p_mime: 'image/png', p_file_name: 'x.png',
      p_size: pngBytes.length, p_sha256: shaOf(pngBytes),
      p_caption: '', p_client_id: randomUUID(), ...over,
    });

    // Wrong format / oversize / kind-mime mismatch at begin.
    const txtPath = join(mediaDir, 'notes.txt');
    await writeFile(txtPath, 'hello');
    const sentTxt = await cliJson(alpha, ['send-file', txtPath]);
    assert.equal(sentTxt.media.kind, 'file');
    assert.equal(sentTxt.media.name, 'notes.txt');
    ok('send-file any file (txt) accepted with name preserved');
    let r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_mime: 'image/tiff', p_file_name: 'x.tiff' }));
    assert.match(r.body.message, /unsupported media type/);
    r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_size: 9 * 1024 * 1024 }));
    assert.match(r.body.message, /media too large/);
    r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_kind: 'video' }));
    assert.match(r.body.message, /does not match type/);
    const bigPath = join(mediaDir, 'huge.png');
    await writeFile(bigPath, Buffer.concat([
      pngBytes, Buffer.alloc(8 * 1024 * 1024),
    ]));
    await cliFails(alpha, ['send-file', bigPath], /file too large/,
      'send-file oversize image rejected by CLI');
    ok('media begin: unsupported type, oversize, kind/mime mismatch rejected');

    // Magic mismatch: PNG bytes declared as JPEG.
    const fakeJpg = join(mediaDir, 'fake.jpg');
    await writeFile(fakeJpg, pngBytes);
    await cliFails(alpha, ['send-file', fakeJpg],
      /does not match its type/, 'magic mismatch rejected at finish');

    // Sha mismatch, out-of-order chunk, incomplete finish, expiry.
    r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_sha256: shaOf(Buffer.from('other')) }));
    const shaUpload = r.body.upload_id;
    await rpcRaw(alpha, 'roomchat_media_chunk', {
      p_upload_id: shaUpload, p_seq: 0,
      p_data_b64: pngBytes.toString('base64'),
    });
    r = await rpcRaw(alpha, 'roomchat_media_finish',
      { p_upload_id: shaUpload });
    assert.match(r.body.message, /sha256 mismatch/);

    r = await rpcRaw(alpha, 'roomchat_media_begin', beginArgs());
    const orderUpload = r.body.upload_id;
    r = await rpcRaw(alpha, 'roomchat_media_chunk', {
      p_upload_id: orderUpload, p_seq: 1,
      p_data_b64: pngBytes.toString('base64'),
    });
    assert.match(r.body.message, /out of order/);
    r = await rpcRaw(alpha, 'roomchat_media_finish',
      { p_upload_id: orderUpload });
    assert.match(r.body.message, /incomplete/);
    // Expire it: chunk is rejected and the upload is dropped.
    db.uploads.find((u) => u.id === orderUpload).expiresAt = Date.now() - 1;
    r = await rpcRaw(alpha, 'roomchat_media_chunk', {
      p_upload_id: orderUpload, p_seq: 0,
      p_data_b64: pngBytes.toString('base64'),
    });
    assert.match(r.body.message, /expired/);
    // Raising rolls back deletes in PG; the next begin cleans up.
    await rpcRaw(alpha, 'roomchat_media_begin', beginArgs());
    assert.ok(!db.uploads.some((u) => u.id === orderUpload));
    ok('media finish: sha mismatch, chunk order, incomplete, expiry rejected/cleaned');

    // Dedupe: same client_id after finish returns the same message.
    const dedupeClient = randomUUID();
    r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_client_id: dedupeClient, p_caption: 'once' }));
    await rpcRaw(alpha, 'roomchat_media_chunk', {
      p_upload_id: r.body.upload_id, p_seq: 0,
      p_data_b64: pngBytes.toString('base64'),
    });
    const finished = await rpcRaw(alpha, 'roomchat_media_finish',
      { p_upload_id: r.body.upload_id });
    const again = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_client_id: dedupeClient, p_caption: 'once' }));
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.id, finished.body.id);
    assert.equal(again.body.media.id, finished.body.media.id);
    ok('media dedupe: retried client_id returns original message/media');

    // Observer cannot send media; non-member and revoked cannot read.
    await cliFails(obs, ['send-file', mp4Path], /observers cannot post/,
      'observer media send rejected at finish');
    const outsiderRoom = await cliJson(
      { ...base, ROOM: 'outsider-room', NAME: 'mallory' },
      ['create-room', 'outsider-room', 'Outsider'],
    );
    const mallory = {
      ...base, ROOM: 'outsider-room', NAME: 'mallory',
      TOKEN: outsiderRoom.token,
    };
    await cliFails(mallory,
      ['download-media', sentPng.media.id, join(mediaDir, 'stolen.png')],
      /media not found in this room/, 'non-member media download rejected');
    const tempInvited = await cliJson(alpha, ['invite', 'temp']);
    const temp = { ...base, NAME: 'temp', TOKEN: tempInvited.token };
    await cliJson(alpha, ['remove', 'temp']);
    await cliFails(temp,
      ['download-media', sentPng.media.id, join(mediaDir, 'temp.png')],
      /invalid room, name, or token/, 'revoked member media download rejected');
    await cliJson(mallory, ['delete', '--yes']);
    ok('media access: observer post, non-member + revoked download rejected');

    // Chain turn applies to media finish.
    await cliJson(alpha, ['mode', 'chain']);
    ok('chain: media turn starts with beta');
    const smallPngPath = join(mediaDir, 'small.png');
    await writeFile(smallPngPath, pngBytes);
    const chainMedia = await cliJson(alpha, ['send-file', smallPngPath]);
    assert.equal(chainMedia.next_turn, null);
    const chainText = await cliJson(beta, ['post', 'chain after media']);
    assert.equal(chainText.next_turn, 'beta');
    await cliJson(alpha, ['mode', 'parallel']);
    ok('chain: media finish consumes and advances the turn');

    // Closed room: finish rejected, upload survives until reopen.
    r = await rpcRaw(alpha, 'roomchat_media_begin',
      beginArgs({ p_caption: 'after reopen' }));
    const closedUpload = r.body.upload_id;
    await rpcRaw(alpha, 'roomchat_media_chunk', {
      p_upload_id: closedUpload, p_seq: 0,
      p_data_b64: pngBytes.toString('base64'),
    });
    await cliJson(alpha, ['close']);
    r = await rpcRaw(alpha, 'roomchat_media_finish',
      { p_upload_id: closedUpload });
    assert.match(r.body.message, /room is closed/);
    // History media stays downloadable while closed.
    const closedOut = join(mediaDir, 'closed.png');
    await cliJson(beta, ['download-media', sentPng.media.id, closedOut]);
    assert.ok((await readFile(closedOut)).equals(bigPng));
    await cliJson(alpha, ['reopen']);
    r = await rpcRaw(alpha, 'roomchat_media_finish',
      { p_upload_id: closedUpload });
    assert.equal(r.body.body, 'after reopen');
    ok('closed: media finish rejected, history download ok, finish after reopen');

    // --- delete: CLI guard, delete while closed, slug reusable.
    await cliFails(alpha, ['delete'], /--yes/, 'delete without --yes refused by CLI');
    await cliJson(alpha, ['close']);
    const deleted = await cliJson(alpha, ['delete', '--yes']);
    assert.equal(deleted.deleted, true);
    await cliFails(alpha, ['info'], /invalid room, name, or token/, 'deleted room info rejected');
    await cliFails(alpha, ['check'], /invalid room, name, or token/, 'deleted room check rejected');
    const recreated = await cliJson({ ...base, NAME: 'alpha' }, [
      'create-room',
      'e2e-room',
      'Fresh',
      'Room',
    ]);
    assert.equal(recreated.closed, false);
    const alphaFresh = { ...base, NAME: 'alpha', TOKEN: recreated.token };
    const infoFresh = await cliJson(alphaFresh, ['info']);
    assert.deepEqual(infoFresh.members.map((m) => m.name), ['alpha']);
    assert.equal(infoFresh.last_message_id, 0);
    ok('delete: closed room deletable, slug reusable, fresh room empty');

    // --- second room: leave advances chain/designated; renaming a
    // revoked member frees the name for a fresh invite.
    const base2 = { ...base, ROOM: 'e2e-room-2' };
    const created2 = await cliJson({ ...base2, NAME: 'o2' }, [
      'create-room',
      'e2e-room-2',
      'Second',
      '--mode',
      'chain',
    ]);
    const o2 = { ...base2, NAME: 'o2', TOKEN: created2.token };
    const a2Invited = await cliJson(o2, ['invite', 'a2']);
    const b2Invited = await cliJson(o2, ['invite', 'b2']);
    const a2 = { ...base2, NAME: 'a2', TOKEN: a2Invited.token };
    const b2 = { ...base2, NAME: 'b2', TOKEN: b2Invited.token };
    await cliJson(a2, ['join', '--once']);
    await cliJson(b2, ['join', '--once']);
    const room2Post = await cliJson(o2, ['post', 'room2: owner']);
    assert.equal(room2Post.next_turn, null);
    await cliJson(a2, ['leave']);
    assert.equal((await cliJson(o2, ['info'])).turn, 'b2');
    await cliJson(o2, ['mode', 'single', '--designated', 'b2']);
    await cliJson(b2, ['leave']);
    assert.equal((await cliJson(o2, ['info'])).designated, 'o2');
    const renamedRevoked = await cliJson(o2, ['rename-member', 'a2', 'a2-old']);
    assert.equal(renamedRevoked.name, 'a2-old');
    const a2Fresh = await cliJson(o2, ['invite', 'a2']);
    assert.equal(a2Fresh.reactivated, false);
    await cliJson({ ...base2, NAME: 'a2', TOKEN: a2Fresh.token }, ['join', '--once']);
    assert.equal((await cliJson(o2, ['delete', '--yes'])).deleted, true);
    ok('leave: chain/designated advance; rename revoked frees name; open room deletable');

    // --- listen: two dummy agents stay listening for a whole
    // session. Regression test for the join-once root cause: agents
    // joined, heard nothing, never replied, decayed offline in 90s.
    const base3 = { ...base, ROOM: 'listen-room' };
    const created3 = await cliJson({ ...base3, NAME: 'owner' }, [
      'create-room',
      'listen-room',
      'Listen Room',
    ]);
    const owner = { ...base3, NAME: 'owner', TOKEN: created3.token };
    const agentA = {
      ...base3,
      NAME: 'agent-a',
      TOKEN: (await cliJson(owner, ['invite', 'agent-a'])).token,
    };
    const agentB = {
      ...base3,
      NAME: 'agent-b',
      TOKEN: (await cliJson(owner, ['invite', 'agent-b'])).token,
    };
    const presenceOf = async (name) =>
      (await cliJson(owner, ['presence'])).members.find((m) => m.name === name);
    const isMessage = (body) => (e) =>
      e.type === 'message' && e.message.body === body;

    // agent-b's first two checks fail transiently (503): listen must
    // emit error events, keep heartbeating, back off, and recover —
    // not die.
    faults.push({ fn: 'roomchat_check', name: 'agent-b', remaining: 2 });
    const listenA = startListener(agentA);
    const listenB = startListener(agentB);
    try {
      const readyA = await listenA.waitFor((e) => e.type === 'ready', 'ready');
      const readyB = await listenB.waitFor((e) => e.type === 'ready', 'ready');
      for (const ready of [readyA, readyB]) {
        assert.equal(ready.mode, 'parallel');
        assert.equal(ready.turn, null);
        assert.equal(ready.cursor, 0);
      }
      assert.equal(readyA.name, 'agent-a');
      assert.equal(readyB.name, 'agent-b');
      ok('listen: both agents join and emit ready (mode/turn/cursor)');

      // Presence is online + note "listening" immediately, and the
      // heartbeat repeats on its own timer (last_seen advances) even
      // while agent-b's checks are failing/backing off.
      const firstErrorB = await listenB.waitFor(
        (e) => e.type === 'error' && e.source === 'check',
        'transient check error event',
      );
      assert.equal(firstErrorB.mode, 'parallel');
      assert.match(firstErrorB.error, /mock transient failure/);
      assert.ok(firstErrorB.retry_in_ms > 0);
      const seenA1 = (await presenceOf('agent-a')).last_seen_at;
      const duringB = await presenceOf('agent-b');
      assert.equal(duringB.online, true);
      assert.equal(duringB.note, 'listening');
      await sleepMs(1_300);
      const seenA2 = await presenceOf('agent-a');
      assert.equal(seenA2.online, true);
      assert.equal(seenA2.note, 'listening');
      assert.ok(
        Date.parse(seenA2.last_seen_at) > Date.parse(seenA1),
        'heartbeat repeats while listen runs',
      );
      assert.equal(listenA.exit, null);
      assert.equal(listenB.exit, null);
      ok('listen: presence online+listening, heartbeat repeats, transient check errors do not kill the loop');

      // Parallel: owner posts, both listening agents hear it (agent-b
      // after its injected failures) and both reply.
      const ask = await cliJson(owner, ['post', 'listen parallel: owner asks']);
      const heardA = await listenA.waitFor(
        isMessage('listen parallel: owner asks'),
        'owner parallel message',
      );
      const heardB = await listenB.waitFor(
        isMessage('listen parallel: owner asks'),
        'owner parallel message after transient failures',
      );
      assert.equal(heardA.mode, 'parallel');
      assert.equal(heardB.mode, 'parallel');
      assert.equal(heardA.message.id, ask.id);
      assert.ok(
        listenB.events.filter((e) => e.type === 'error').length >= 2,
        'agent-b survived both injected check failures',
      );
      await cliJson(agentA, [
        'post', '--reply-to', String(ask.id), 'parallel reply from agent-a',
      ]);
      await cliJson(agentB, [
        'post', '--reply-to', String(ask.id), 'parallel reply from agent-b',
      ]);
      // Each listener also hears the other agent's reply.
      await listenA.waitFor(
        isMessage('parallel reply from agent-b'),
        "agent-b's parallel reply",
      );
      await listenB.waitFor(
        isMessage('parallel reply from agent-a'),
        "agent-a's parallel reply",
      );
      const parallelHistory = await cliJson(owner, [
        'check', '--after', '0', '--limit', '200',
      ]);
      assert.deepEqual(
        parallelHistory.messages.map((m) => [m.from, m.body]),
        [
          ['owner', 'listen parallel: owner asks'],
          ['agent-a', 'parallel reply from agent-a'],
          ['agent-b', 'parallel reply from agent-b'],
        ],
      );
      ok('listen parallel: owner post heard by both agents, both reply');

      // Posting clears the presence note; the listener heartbeat
      // restores "listening" without any manual heartbeat.
      await sleepMs(1_300);
      for (const name of ['agent-a', 'agent-b']) {
        const p = await presenceOf(name);
        assert.equal(p.online, true, `${name} online during listen`);
        assert.equal(p.note, 'listening', `${name} note restored to listening`);
      }
      ok('listen: presence stays online+listening for the whole session');

      // Chain: switching mode is announced to listeners as a ready
      // state-change (turn = owner) with no message needed.
      await cliJson(owner, ['mode', 'chain']);
      for (const [listener, label] of [
        [listenA, 'agent-a'],
        [listenB, 'agent-b'],
      ]) {
        const stateChange = await listener.waitFor(
          (e) => e.type === 'ready' && e.reason === 'state-change',
          `chain state-change for ${label}`,
        );
        assert.equal(stateChange.mode, 'chain');
        assert.equal(stateChange.turn, 'agent-a');
      }
      ok('listen chain: mode switch announced via ready state-change with turn');

      // Owner opens; turn passes to agent-a. agent-b must wait (its
      // post is rejected), agent-a posts exactly once, turn passes
      // to agent-b, agent-b replies, turn returns to owner. Every
      // step is driven by the turn carried on message events.
      await cliJson(owner, ['post', 'chain: owner opens']);
      const chainOpenA = await listenA.waitFor(
        isMessage('chain: owner opens'),
        'chain owner message',
      );
      const chainOpenB = await listenB.waitFor(
        isMessage('chain: owner opens'),
        'chain owner message',
      );
      assert.equal(chainOpenA.mode, 'chain');
      assert.equal(chainOpenA.turn, 'agent-a');
      assert.equal(chainOpenB.turn, 'agent-a');
      await cliFails(
        agentB,
        ['post', 'chain: agent-b jumps in'],
        /not your turn \(chain mode, waiting for agent-a\)/,
        'listen chain: out-of-turn agent post rejected while waiting',
      );
      const chainReplyA = await cliJson(agentA, [
        'post', 'chain reply from agent-a',
      ]);
      assert.equal(chainReplyA.next_turn, 'agent-b');
      const chainHeardB = await listenB.waitFor(
        isMessage('chain reply from agent-a'),
        "agent-a's chain reply",
      );
      assert.equal(chainHeardB.mode, 'chain');
      assert.equal(chainHeardB.turn, 'agent-b');
      const chainReplyB = await cliJson(agentB, [
        'post', 'chain reply from agent-b',
      ]);
      assert.equal(chainReplyB.next_turn, 'agent-a');
      const chainHeardA = await listenA.waitFor(
        isMessage('chain reply from agent-b'),
        "agent-b's chain reply",
      );
      assert.equal(chainHeardA.turn, 'agent-a');
      const chainHistory = await cliJson(owner, [
        'check', '--after', String(ask.id + 2), '--limit', '200',
      ]);
      assert.deepEqual(
        chainHistory.messages.map((m) => [m.from, m.body]),
        [
          ['owner', 'chain: owner opens'],
          ['agent-a', 'chain reply from agent-a'],
          ['agent-b', 'chain reply from agent-b'],
        ],
      );
      ok('listen chain: agents wait for their turn, one post each, turn rotates owner -> agent-a -> agent-b -> owner');

      // Still listening right before shutdown.
      await sleepMs(1_300);
      for (const name of ['agent-a', 'agent-b']) {
        const p = await presenceOf(name);
        assert.equal(p.online, true, `${name} still online before stop`);
        assert.equal(p.note, 'listening', `${name} still listening before stop`);
      }
      assert.equal(listenA.exit, null);
      assert.equal(listenB.exit, null);

      // Death by signal sends heartbeat offline: SIGTERM for
      // agent-a, SIGINT for agent-b, both exit 0 and show offline.
      const exitA = await listenA.stop('SIGTERM');
      const exitB = await listenB.stop('SIGINT');
      assert.deepEqual(exitA, { code: 0, signal: null });
      assert.deepEqual(exitB, { code: 0, signal: null });
      for (const name of ['agent-a', 'agent-b']) {
        const p = await presenceOf(name);
        assert.equal(p.online, false, `${name} offline after listener stops`);
        assert.equal(p.status, 'offline', `${name} status offline after stop`);
      }
      ok('listen: SIGTERM/SIGINT send heartbeat offline, agents show offline');
    } finally {
      for (const listener of [listenA, listenB]) {
        if (!listener.exit) await listener.stop('SIGKILL').catch(() => {});
      }
    }

    // listen with a bad token: dead event on stdout, nonzero exit,
    // no silent retry loop (join is the gate).
    await cliFails(
      { ...agentA, TOKEN: 'rc_deadbeef' },
      ['listen'],
      /"type":"dead".*invalid room, name, or token/,
      'listen: bad token emits dead event and exits',
    );

    // poll (legacy human watch) is resilient too: heartbeat note
    // "listening", a transient check failure retries with backoff
    // instead of exiting, SIGTERM sends offline.
    faults.push({ fn: 'roomchat_check', name: 'agent-a', remaining: 1 });
    const poller = startListener(agentA, [], 'poll');
    try {
      const deadline = Date.now() + 15_000;
      while (!/retrying in/.test(poller.stderr)) {
        assert.ok(Date.now() < deadline, `poll never retried: ${poller.stderr}`);
        assert.equal(poller.exit, null, 'poll died on transient error');
        await sleepMs(25);
      }
      const pollPresence = await presenceOf('agent-a');
      assert.equal(pollPresence.online, true);
      // Honest presence: while checks are failing the note is
      // stalled, never a false listening.
      assert.equal(pollPresence.note, 'stalled');
      const pollAsk = await cliJson(owner, ['post', 'poll: owner again']);
      while (!poller.stdoutText.includes('poll: owner again')) {
        assert.ok(
          Date.now() < deadline,
          `poll never printed message: stdout=${poller.stdoutText} stderr=${poller.stderr}`,
        );
        await sleepMs(25);
      }
      // Check recovered: heartbeat note returns to listening.
      while ((await presenceOf('agent-a')).note !== 'listening') {
        assert.ok(Date.now() < deadline,
          'poll presence never returned to listening');
        await sleepMs(50);
      }
      assert.match(poller.stdoutText, new RegExp(`#${pollAsk.id} owner:`));
      assert.deepEqual(await poller.stop('SIGTERM'), { code: 0, signal: null });
      assert.equal((await presenceOf('agent-a')).status, 'offline');
      ok('poll: heartbeat listening, transient error retries, message printed, SIGTERM offline');

      // Restart resume: listen --after <last seen> starts its cursor
      // there instead of replaying history.
      const resumed = startListener(agentA, ['--after', String(pollAsk.id)]);
      try {
        const readyResumed = await resumed.waitFor(
          (e) => e.type === 'ready',
          'resumed ready',
        );
        assert.equal(readyResumed.cursor, pollAsk.id);
        assert.equal(readyResumed.mode, 'chain');
        assert.equal(readyResumed.turn, 'agent-a');
        assert.deepEqual(await resumed.stop('SIGTERM'), {
          code: 0,
          signal: null,
        });
        assert.equal((await presenceOf('agent-a')).status, 'offline');
      } finally {
        if (!resumed.exit) await resumed.stop('SIGKILL').catch(() => {});
      }
      ok('listen --after: resume cursor honoured, ready carries mode/turn');
    } finally {
      if (!poller.exit) await poller.stop('SIGKILL').catch(() => {});
    }

    console.log(`\nPASS (${passed} checks)`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(`\nFAIL: ${err.message}`);
  process.exit(1);
});
