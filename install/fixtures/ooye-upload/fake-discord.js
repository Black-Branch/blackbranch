// A small fake Discord for install/ooye-upload-docker.test.mjs, loaded into every node process of the
// bridge's container (NODE_OPTIONS=--require): the bot's own account (init.js asks it on a first start)
// and Discord's file server (a 1x1 PNG). Every other request (the homeserver) is real.
"use strict"
const realFetch = globalThis.fetch
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex")
globalThis.fetch = (url, opts) => {
  const u = String(url)
  if (u === "https://discord.com/api/v10/users/@me") return Promise.resolve(Response.json({ id: "100000000000000000", username: "testbot" }))
  if (u.startsWith("https://cdn.discordapp.com/")) return Promise.resolve(new Response(PNG, { status: 200, headers: { "content-type": "image/png", "content-length": String(PNG.length) } }))
  return realFetch(url, opts)
}
