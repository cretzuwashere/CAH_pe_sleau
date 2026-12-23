# Notes: engine and net (2026-12-23)

What the code does not show. Contract: `docs/SPEC.md`. Tests: `node --test tests/engine.test.mjs tests/net.test.mjs` (78, about 20 s).
Live check on the real brokers: `node tools/live-smoke.mjs [4-6 players]` (about 40 s, random room).

## Decisions on ambiguous points
- **Draw at random instead of from a shuffled pile.** Piles are unordered sets. Reason: a pile then travels as one digit per card
  (3.6 KB for 13200 cards instead of 39 KB), and looking at the state does not reveal the next card.
- **Leave/kick removes the submitted answer too** (pause/offline keeps it), so no pid in `round` points to a missing player.
  `history` can still name people who left. If the winner leaves during the result, `round.winner` becomes null.
- **Judge timer counts inactivity**: every `open` restarts it, otherwise 14 answers read aloud would be cut off.
- **Submit timer with fewer than 2 answers** restarts instead of staying at zero.
- **maxPlayers counts online people**, so ghosts of closed browsers do not fill the room. Their hands go back into the deck only when it is empty.
- **Lower hand size takes no cards away**; big hands shrink by playing or swapping.
- **Rejoin (page load) ends a pause**: somebody who loads the page is there.
- After winScore the result is shown first; `over` comes with `next` or after 12 s. `round.deadline` is also set in `result`.
- A prompt from a custom pack that the authority has not loaded: 1 or 2 cards are accepted, the first answer decides for the others.
- Actions carry `at: [round.n, round.black]`; a click meant for an earlier round is `stale` and stays silent.

## How the net part thinks
- Our own heartbeats come back from every broker. That echo is the health check: no echo for 6.5 s = our connection is dead, so freeze
  (no presence changes, no takeover), whatever the socket claims. It also gives the latency per broker.
- After sleep or a dead connection a client goes to `seek`: it asks for the game before it speaks. Epoch comparison alone is not enough,
  because a laptop that slept can hold a higher epoch than a room resumed from an older copy (there is a test for this).
- Acks travel with the state (`acks[session] = last action number`). After a takeover from a slightly older copy the lost actions become
  pending again by themselves. Acked actions are kept 30 s for this.
- Heartbeats say how long ago the authority was heard. Without this, two players with no common broker take over from each other forever.
  A player who cannot hear the authority directly asks for bridging, and the others copy messages to the brokers that lack them.
- `pagehide` sends a goodbye that was encrypted in advance, because there is no time for async crypto while closing.
- A resumed room accepts a newer saved copy from a later arrival until the first real action.
- Rejected: retained messages (spec), one authority chosen by the server side (there is none), sending the pack with the state (size),
  base64 of one compressed blob per pack (zlib output differs between browsers, so pieces from two people would not fit).

## Broker facts, measured from this machine
Three runs with 4 to 6 players, all in Node on one PC, all three brokers answered each time.

| | there and back, median | worst |
|---|---|---|
| broker.emqx.io | 48, 195, 194 ms | 229 ms |
| broker.hivemq.com | 41 to 42 ms | 83 ms |
| test.mosquitto.org | 39 to 40 ms | 159 ms |

Click to everybody's screen: median 90 to 93 ms, worst 125 ms. Authority dropped silently: 5.3 to 6.2 s (7 s after its last heartbeat).
Polite leave: 0.2 to 0.5 s. State with 15 players and 1230 answers: 1.6 KB. Pack of 1500 cards to everybody: 2.2 s.
In the desktop browser pane (Chromium): worker timers, localStorage, IndexedDB and compression worked; reload of the authority's page: back in 0.7 s.
After that quick reload test.mosquitto.org was still not connected about 6 s later (cause unknown), the other two were.

## Open
- Not tested: Firefox, Safari, phones, a really hidden background tab, several machines on different networks.
- **unverified**: limits of the public brokers for message size and rate. Largest message we send is about 30 KB before compression.
- IndexedDB packs are never deleted.
- Anybody with the room code can read every hand and fake any player. Accepted: friends only.
