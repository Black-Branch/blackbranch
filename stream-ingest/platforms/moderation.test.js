// Tests for the platform-moderation mirror parsers (Kick realtime events +
// YouTube innertube actions → postPlatformDelete payloads).
// kick.js/youtube.js import ws/playwright, so run after `npm ci`:
//   node --test platforms/moderation.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKickModeration } from './kick.js';
import { ytParseModerationAction } from './youtube.js';
import { twitchModerationPayload } from './twitch.js';

// ── Kick ─────────────────────────────────────────────────────────────────────

test('kick MessageDeletedEvent → single-message payload', () => {
  const data = JSON.stringify({ id: 'evt-1', message: { id: 'abc-123-uuid' } });
  assert.deepEqual(parseKickModeration('App\\Events\\MessageDeletedEvent', data),
    { platform: 'kick', platformMsgId: 'abc-123-uuid' });
});

test('kick MessageDeletedEvent without message.id → null (never guesses the event id)', () => {
  const data = JSON.stringify({ id: 'evt-1' });
  assert.equal(parseKickModeration('App\\Events\\MessageDeletedEvent', data), null);
});

test('kick UserBannedEvent → user-clear payload with id + username', () => {
  const data = JSON.stringify({ id: 'evt-2', user: { id: 42, username: 'Troll', slug: 'troll' }, banned_by: { username: 'ModGuy' } });
  assert.deepEqual(parseKickModeration('App\\Events\\UserBannedEvent', data),
    { platform: 'kick', platformUserId: '42', username: 'Troll', kind: 'ban', byName: 'ModGuy' });
});

test('kick UserBannedEvent with only a slug still resolves a username', () => {
  const data = JSON.stringify({ user: { slug: 'troll' } });
  assert.deepEqual(parseKickModeration('App\\Events\\UserBannedEvent', data),
    { platform: 'kick', platformUserId: undefined, username: 'troll', kind: 'ban' });
});

test('kick unknown event / malformed JSON → null', () => {
  assert.equal(parseKickModeration('App\\Events\\ChatroomClearEvent', '{}'), null);
  assert.equal(parseKickModeration('App\\Events\\MessageDeletedEvent', 'not json'), null);
});

// ── YouTube ──────────────────────────────────────────────────────────────────

test('yt markChatItemAsDeletedAction → single-message payload', () => {
  const a = { markChatItemAsDeletedAction: { targetItemId: 'ChwKGkNQdm0', deletedStateMessage: {} } };
  assert.deepEqual(ytParseModerationAction(a), { platform: 'youtube', platformMsgId: 'ChwKGkNQdm0' });
});

test('yt markChatItemsByAuthorAsDeletedAction → user-clear payload', () => {
  const a = { markChatItemsByAuthorAsDeletedAction: { externalChannelId: 'UCabc123' } };
  assert.deepEqual(ytParseModerationAction(a), { platform: 'youtube', platformUserId: 'UCabc123', kind: 'removed' });
});

test('yt addChatItemAction (a normal message) → null', () => {
  assert.equal(ytParseModerationAction({ addChatItemAction: { item: {} } }), null);
  assert.equal(ytParseModerationAction({}), null);
  assert.equal(ytParseModerationAction(null), null);
});

// ── What each platform says about a ban made THERE (task 112) ───────────────
// The mirror's payload carries the KIND (ban · timeout · unban · removed), how long, who did it when
// the platform says, and the platform's own time: stream-api records it for moderators
// (site.platform_mod_events) and offers a ban made there for Ban everywhere.

test('kick UserBannedEvent permanent → kind ban, with who did it and Kick\'s time', () => {
  const data = JSON.stringify({ id: 'evt-3', user: { id: 42, username: 'Troll', slug: 'troll' }, banned_by: { id: 7, username: 'Gadget', slug: 'gadget' }, permanent: true, created_at: '2026-11-04T08:34:37.500Z' });
  assert.deepEqual(parseKickModeration('App\\Events\\UserBannedEvent', data), {
    platform: 'kick', platformUserId: '42', username: 'Troll', kind: 'ban',
    byPlatformUserId: '7', byName: 'Gadget', at: '2026-11-04T08:34:37.500Z',
  });
});

test('kick UserBannedEvent with an end → kind timeout, the length from expires_at or duration (minutes)', () => {
  const withEnd = JSON.stringify({ user: { id: 42, username: 'Troll' }, permanent: false, created_at: '2026-11-04T08:00:00Z', expires_at: '2026-11-04T08:10:00Z' });
  const p = parseKickModeration('App\\Events\\UserBannedEvent', withEnd);
  assert.equal(p.kind, 'timeout');
  assert.equal(p.durationSeconds, 600, 'ten minutes from Kick\'s own start and end');
  const withDuration = JSON.stringify({ user: { id: 42 }, permanent: false, duration: 5 });
  const q = parseKickModeration('App\\Events\\UserBannedEvent', withDuration);
  assert.equal(q.kind, 'timeout');
  assert.equal(q.durationSeconds, 300, 'Kick counts a timeout in minutes');
  const unknownLength = parseKickModeration('App\\Events\\UserBannedEvent', JSON.stringify({ user: { id: 42 }, permanent: false }));
  assert.equal(unknownLength.kind, 'timeout', 'permanent:false is a timeout even when Kick gives no length');
  assert.equal(unknownLength.durationSeconds, undefined);
});

test('kick UserBannedEvent with no permanent flag and no end → a ban (the observed shape of a ban)', () => {
  const p = parseKickModeration('App\\Events\\UserBannedEvent', JSON.stringify({ user: { id: 42 }, banned_by: { username: 'Gadget' } }));
  assert.equal(p.kind, 'ban');
});

test('kick UserUnbannedEvent → kind unban, who lifted it', () => {
  const data = JSON.stringify({ id: 'evt-4', user: { id: 42, username: 'Troll' }, unbanned_by: { id: 7, username: 'Gadget' }, permanent: true });
  assert.deepEqual(parseKickModeration('App\\Events\\UserUnbannedEvent', data), {
    platform: 'kick', platformUserId: '42', username: 'Troll', kind: 'unban', byPlatformUserId: '7', byName: 'Gadget',
  });
});

test('yt markChatItemsByAuthorAsDeletedAction → kind removed (YouTube does not say ban, timeout or hide, nor who)', () => {
  const a = { markChatItemsByAuthorAsDeletedAction: { externalChannelId: 'UCabc123', deletedStateMessage: { runs: [{ text: 'x' }] } } };
  assert.deepEqual(ytParseModerationAction(a), { platform: 'youtube', platformUserId: 'UCabc123', kind: 'removed' });
});

test('twitch CLEARCHAT ban / timeout → kind and length; a whole-chat clear and a delete are told apart', () => {
  assert.deepEqual(twitchModerationPayload({ kind: 'ban', username: 'casey', targetUserId: '555', sentAt: '1762245277500' }), {
    platform: 'twitch', platformUserId: '555', username: 'casey', kind: 'ban', at: '2025-11-04T08:34:37.500Z',
  });
  assert.deepEqual(twitchModerationPayload({ kind: 'timeout', username: 'casey', targetUserId: '555', duration: '600' }), {
    platform: 'twitch', platformUserId: '555', username: 'casey', kind: 'timeout', durationSeconds: 600,
  });
  assert.deepEqual(twitchModerationPayload({ kind: 'delete', targetMsgId: 'm-1' }), { platform: 'twitch', platformMsgId: 'm-1' });
  assert.equal(twitchModerationPayload({ kind: 'timeout' }), null, 'no one named: nothing to mirror');
  assert.equal(twitchModerationPayload({ kind: 'delete' }), null);
});
