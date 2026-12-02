import type { Room } from "matrix-js-sdk";

/** Is this room encrypted (it holds an m.room.encryption state event)? Types only from the SDK, so a
 *  module on every page's first load (the live chat's composer, through composerAttachments) can ask
 *  without pulling matrix-js-sdk in (matrixSdkGraph.test.ts). matrixRooms.ts re-exports it. */
export function isEncryptedRoom(room: Room): boolean {
  return (room.currentState.getStateEvents("m.room.encryption") ?? []).length > 0;
}
