# MEA CULPA: shared spec (contract between agents)

An ORIGINAL fill-in-the-blank party card game for a group of adult friends who talk on Discord while
playing. Own name, own look, own cards. Do not copy text, names, layout or styling from any existing card game.
Static site (GitHub Pages, served from a sub-path: use RELATIVE urls only). Vanilla ES modules,
no build step, no runtime dependencies, nothing downloaded. Modern Chrome/Edge/Firefox/Safari and phones.

Theme: confession. The round's judge is **the Priest / Popa**. Points are **sins / păcate**.
Swapping cards is **Absolution / Iertare**. The winner is the **Greatest Sinner / Cel mai mare păcătos**.
Theme words are flavour; every button must still be obvious to a first-time player.

## Files and owners
- `js/cards/<pack>.js`: card writers. `js/cards/index.js`, `docs/SPEC.md`, `package.json`: orchestrator.
- `js/engine.js`, `js/net.js`, `js/mqtt.js`, `tests/engine.test.mjs`, `tests/net.test.mjs`: engine agent.
- `index.html`, `css/*`, `js/ui*.js`, `js/i18n.js`, `js/mock.js`, `tools/serve.mjs`: UI agent.

Never edit a file you do not own; put requests in your final report.

## Cards
```js
export default {
  id: 'parents', icon: '👪',
  name: { en: 'Parents', ro: 'Părinți' }, desc: { en: '…', ro: '…' },
  black: [ ['EN prompt with ____.', 'RO prompt cu ____.', 1], … ],   // [en, ro, pick]
  white: [ ['EN answer.', 'RO answer.'], … ],                        // [en, ro]
}
```
Blank = exactly four underscores. `pick` = number of blanks in BOTH languages (1 or 2); a question with no blank has pick 1.
White cards end with a period; the UI strips it when it places the text inside a blank.
Card ids: `parents:b0`, `parents:w17`. `js/cards/index.js` exports:
`PACKS` (array), `registerPack(pack)` (custom packs, id prefix `x-`), `getPack(id)`,
`cardText(cardId, lang)` -> string, `cardPick(cardId)` -> number, `packCards(packIds)` -> `{b:[ids], w:[ids]}`.
A custom card with one language has the same text in both. Every player chooses their own card language; ids are shared.

## State (plain JSON; everyone holds the full state, only the authority changes it)
```js
{ schema:1, room:'ABCDE', epoch:1, ver:0, authority:pid, owner:pid,
  settings:{ packs:['…'], custom:[{id,hash,name,b:12,w:80}], handSize:10, winScore:8 /*0=endless*/,
             maxPlayers:15 /*3..50*/, swap:-1 /*-1 unlimited, 0 off, n = cards per round*/,
             submitSecs:0 /*0=no timer*/, judgeSecs:0 },
  phase:'lobby'|'submit'|'judge'|'result'|'over',
  players:{ [pid]:{ id, name, avatar /*emoji*/, score, hand:[cardId], paused:false /*own choice*/,
                    online:true, swaps:0 /*this round*/ } },
  order:[pid],                       // seating and judge rotation
  round:{ n, judge:pid, black:cardId, players:[pid] /*expected to answer, judge excluded*/,
          subs:{ [pid]:[cardId] }, shuffled:[pid] /*order shown in judge phase*/, opened:0 /*how many revealed*/,
          winner:pid|null, deadline:ms|0 } | null,
  history:[{n, black, cards:[ids], winner, judge}],   // last 30
  draw:{b:[],w:[]}, discard:{b:[],w:[]},
  notice:{key, args, at}|null }      // last event for a toast, e.g. {key:'judgeChanged',args:{name}}
```

## Engine: `apply(state, action, {now, rand}) -> {state, error}`, pure, never mutates its input
Also exports `createRoom({room,pid,name,avatar,settings},ctx)`, `isActive(p)` (online && !paused), `canControl(state,pid)`,
`MIN_PLAYERS = 3`. `error` is a short key (`notYourTurn`, `roomFull`, `needPlayers`, `notEnoughCards`, ...). Every action has `pid` = sender.
- `join{name,avatar}` (also rejoin: same pid keeps hand and score), `leave`, `pause`, `resume`, `rename{name,avatar}`
- `presence{target,online}`: from the authority only
- `settings{patch}` (packs/handSize may change mid-game: new packs are shuffled into the draw piles, removed ones leave the
  draw piles, hands stay), `start`, `backToLobby`, `kick{target}`, `makeOwner{target}`, `skipBlack`, `skipRound`: controllers only
- `submit{cards}` (exactly pick cards, order matters), `unsubmit` (while still in submit phase)
- `swap{cards}`: HOUSE RULE. Discard any cards from hand and draw replacements; allowed in submit phase before submitting,
  in judge and result phases, and for the judge at any time; obeys settings.swap
- `open{}` judge reveals the next answer; `pick{target}` judge chooses (only when all are opened)
- `next{}`: result -> next round (the judge, a controller, or the authority after 12 s)
- `tick{}`: authority, every second. Handles deadlines (submit timer: absent answers are skipped if at least 2 exist;
  judge timer: random winner) and auto-next

Rules: anyone may join at any time: in submit phase they get a hand and play at once, otherwise next round. Pausing or going
offline never blocks: the player is removed from round.players if they have not submitted (a submitted answer still counts); if everybody
left has submitted, move on. Judge leaves in submit phase: next active player becomes judge and gets any submission back.
Judge leaves in judge phase: next active player without a submission judges, otherwise the next active one, whose submission is withdrawn.
Fewer than 2 answers possible: return cards to hands and wait/restart with the same black card. Fewer than 3 active: the
round stays put and resumes by itself. Empty draw pile: reshuffle discard. A card never exists in two places (test this
invariant with long random simulations, including join/leave/pause/swap/pack changes with 3 to 30 players).
`canControl`: owner; if the owner is not active, any active player.

## Net: `js/net.js`
```js
const s = createSession({ room, pid, name, avatar, create:boolean, settings })
s.on('state', st => …); s.on('error', key => …); s.on('link', ({status:'connecting'|'online'|'offline', brokers:n, isAuthority}) => …);
s.act({type:'submit', cards})   // fills pid, resends until acknowledged, idempotent by action id
s.sharePack(pack)               // custom pack to all players; receivers registerPack it before the state that uses it is shown
s.leave(); s.state; s.now()     // authority clock estimate for countdowns
```
Transport: tiny own MQTT 3.1.1 client over WebSocket (QoS 0, clean session, ping), connected to ALL of
`wss://broker.emqx.io:8084/mqtt`, `wss://broker.hivemq.com:8884/mqtt`, `wss://test.mosquitto.org:8081/mqtt` at the same time;
publish on all, drop duplicates by message id, reconnect with backoff + jitter. One live broker is enough. Never use retained messages.
Topic = `mc1/` + hash of the room code; payload = deflate-raw (CompressionStream), then AES-GCM with a key derived from the
room code. Anything that does not decrypt is ignored.
Authority model: one client applies actions and broadcasts the state (epoch, ver). Heartbeats every 2 s from all.
Authority silent for 7 s: the first online player in `order` takes over with epoch+1 from their latest state. Conflict: higher epoch
wins, then the smaller pid. A player silent for 12 s: `presence online:false`; back: true.
Newer ver seen in a heartbeat: ask for the state. Each client saves the last state in localStorage, so a room can be resumed
after everybody closed the page. All timers run in a Web Worker made from a Blob: background tabs are throttled and
players sit in Discord. Joining a room nobody answers for within 6 s: error `roomNotFound`.
Room code: 5 chars from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.

## UI entry
`index.html#ABCDE` joins that room. `?profile=2` = separate identity in the same browser (testing).
`?mock=1` = UI runs on `js/mock.js` without network.

## Addendum 2026-12-23: imports and custom cards
The user wants to import their own card data at runtime and to write custom cards. Imported text lives only in the players' browsers.
Never put imported text, or a link to a particular source, in the repo, tests or UI examples; test fixtures use invented lines.

`js/import.js` (owner: orchestrator), no DOM:
```js
parseSheetUrl(url) -> {id, gid|null} | null
await listTabs(sheetId) -> [{gid, name}]             // works from the browser, CORS is open
await loadTab(sheetId, gid) -> [set]                 // one tab can hold several sets
parseAny(text, filename) -> [set]                    // JSON (spec format), CSV/TSV, or plain lines
set = { name, black:[[en, ro, pick]], white:[[en, ro]], skipped:n, guess?:true }   // guess = no Prompt/Response column found, do not tick by default
await toPack(set) -> pack                            // id 'x-' + content hash, name/desc/icon filled; same content = same id
mergeSets(sets, name) -> set                         // removes duplicates
LIMITS = { perPack: 3000, total: 12000, text: 300 }
```
Errors are thrown as Error with a short `.key`: `badUrl`, `sheetPrivate`, `offline`, `noCards`, `tooMany`.

**Custom packs in the engine.** New action `addPack{meta:{id,hash,name,b,w}}`, allowed for ANY active player when `settings.openCards` is true (default),
otherwise controllers only. It adds the meta to settings.custom and the id to settings.packs, and in a running game shuffles its cards into the draw piles.
Same id twice = no-op. Card ids follow from the counts (`x-…:w0` to `x-…:w{w-1}`), so the engine never needs the text. Packs are immutable: an edited pack has a
new hash and therefore a new id. `removePack{id}` is for controllers and works like removing a normal pack.

**Custom packs on the net.** `sharePack(pack)` accepts up to 3000 cards, several packs per room; split into chunks of at most 32 KB, paced; missing chunks are asked for again;
any player who has a pack can serve it to a late joiner. Each client caches packs by id (IndexedDB, memory fallback). A pack that is still
loading must not block the state: `cardText` returns '…' until it arrives, then the session emits `'pack'` with the id.

**My cards.** Players keep a personal collection (localStorage): write answers and prompts, edit, delete, export/import as JSON, add to the room
before or during a game. Quick action at the table: write one answer and shuffle it into the deck.
