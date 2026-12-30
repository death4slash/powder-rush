# Powder Rush

Low-poly 3D downhill sled racing, made to run as a Discord Activity. Up to 8 friends race down the same
mountain: dodge trees, rocks and snowmen, hop fallen logs, launch off ramps and backflip for a speed boost,
draft behind other riders, and collect coins that unlock new sleds. A race lasts about a minute and a half.

Everything you see and hear is made in code (shapes, colours, Web Audio), so there's nothing to license.
Built on the same setup as Warplanes: Vite + TypeScript + Three.js in the browser, Express + `ws` on the server.

## How it plays

- Every race gets a new course from a random seed: a 2.2 km run with bends, steeper and gentler stretches,
  obstacles, ramps and coin lines. Everyone (and the server's computer racers) builds the same course from the seed.
- Hold jump in the air to backflip. Let go near upright and the rider straightens up; land clean for a boost
  (bigger for double flips). Land upside down and you wipe out.
- A hop only flips if you let go and press again in the air, so a long press on a hop doesn't crash you.
- After a crash you blink for a moment and pass through obstacles, so one mistake doesn't chain into five.
- Ride 2 to 16 m behind someone, in their line, to draft.
- Bumping into another rider slows you both down: the one who runs into the other drops to 70% of the slower speed, the one who gets hit loses 15%, and both get pushed apart.
- Lobby: the first rider in is the host. The race starts when everyone is ready; once two or more riders and half the lobby are ready it starts by itself after 15 s, and the host can press Start now. Anyone who joins mid-race watches and rides the next one.
- Tuck (S, Down or Shift; TUCK on phones) for a higher top speed, but no steering while tucked.
- Every coin gives a small push (+0.6 m/s).
- Coins add up across races (saved in the browser) and unlock 5 more sleds at 60, 150, 300, 500 and 900.

Controls: A / D or the arrow keys steer, Space (or W, Up, a click) hops and flips. Phone: drag the left half
to steer, or turn on tilt in Settings; hold the right half (the JUMP button) to hop and flip.

## Layout

- `shared/course.ts` – the seeded course: slope profile, bends, banks, obstacles, ramps, coins, forest.
- `shared/sled.ts` – sled physics (steering, gravity, ramps, hops, flips, landings, crashes, drafting, coins).
- `shared/bot.ts` – computer racers: pick the clearest lane, go for ramps and coins, hop logs, plan flips.
- `shared/protocol.ts` – constants, sled skins, and the 28-byte binary sled state.
- `shared/room.ts` – one race room: lobby → countdown (3 s) → race → results (12 s) → lobby. The server runs one
  per Discord launch; the page runs one by itself for offline practice.
- `server/src/index.ts` – Discord token exchange (`POST /api/token`), the built page, and race rooms at `/ws`.
- `client/src/` – `main.ts` (game loop, camera, HUD, lobby), `world.ts` (the mountain in 150 m chunks),
  `models.ts` (riders, trees, rocks, snowmen, logs, coins), `controls.ts`, `audio.ts`, `net.ts`, `discord.ts`.

### Networking

Each browser runs its own sled at 60 steps a second (so dodging feels instant) and reports where it is
20 times a second. The server keeps the race clock, runs the computer racers, checks that nobody jumps
further down the hill than a sled could go, decides finishing places, and sends everyone 20 snapshots a second.
Other riders are drawn 120 ms in the past, blended between snapshots. About 3 KB/s per player with 4 racers.
Sleds pass through each other (no bumping), which keeps this simple and fair over a laggy connection.

Rooms: inside Discord the room is the Activity's instance id, so everyone in the same launch races together.
In a normal browser it's `lobby`, or whatever you put after `#` in the address. With no server reachable,
the page falls back to an offline practice race against computer racers.

## Checks

```bash
npm install
npm test          # course + physics + bots on 6 courses, a full room race, and a real server with 2 sockets
npm run typecheck
npm run build
```

## Run it

```bash
npm install
npm run dev:server   # terminal 1: token + race server on port 3001
npm run dev          # terminal 2: http://localhost:5173 (proxies /api and /ws to 3001)
```

Production: `npm install && npm run build`, then `npm start` (serves the page and the race server on `$PORT`).
On Render: build command `npm install && npm run build`, start command `npm start`. Environment:
`VITE_DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` from the Discord Developer Portal.

## Discord setup

Same as Warplanes: a Discord application with Activities enabled, URL Mapping `/` → the server's host,
OAuth2 redirect `https://127.0.0.1`, phones and tablets in landscape, and the two environment values on the server.

## Notes

- Before a public release, the server should confirm each player's room with Discord's Activity Instance API
  (marked TODO in `server/src/index.ts`).
- Phones render at 75% resolution and drop to 60% / 50% when Discord reports the phone is hot.
