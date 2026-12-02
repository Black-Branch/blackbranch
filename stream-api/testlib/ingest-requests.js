'use strict';
// What stream-ingest sends stream-api for a moderation event made ON a platform (task 112), shared by
// the tests that feed it to the current stream-api (platform-events.db.test.js) and to the stream-api
// before task 112 (platform-events-old-api.db.test.js). The ingest's side pins the same requests:
// stream-ingest/platforms/kickLogs.test.js (the unban's route and body) and moderation.test.js.
// What the new stream-ingest sends (pinned on the ingest's side by stream-ingest/platforms/
// moderation.test.js and kickLogs.test.js): a Kick unban goes to its OWN route, so a stream-api that
// does not know it (the code at d8c0f98a: production and every preview.5 install) answers 404 and can
// never take it for a ban; a ban or timeout keeps the old route with fields the old code ignores.
const INGEST_KICK_UNBAN = { path: '/chat/platform-unban', body: { platform: 'kick', platformUserId: 'pe-kb1', username: 'pellold', kind: 'unban', byPlatformUserId: '7', byName: 'Gadget' } };

module.exports = { INGEST_KICK_UNBAN };
