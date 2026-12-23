# Interface notes

2026-12-23. What the code does not show. The contract with the engine and the network is in `SPEC.md`.

## Look

- A confession table by candlelight: dark aubergine table, oxblood prompts, paper answers, stained glass for the players and the card backs. Amber means "do this now", teal means swapping and "switched on". Nothing else gets a strong colour.
- Grenze Gotisch is only for the logo and the winner's name. In headings its capital T and N were read as C and U, so headings use Grenze. Card text is Alegreya, buttons are Alegreya Sans.
- The fonts are added from JS after the first paint, so a slow font server cannot hold the page back. Without them the page falls back to system fonts.
- The backs and the rose window (`css/back.svg`, `rose.svg`, `mark.svg`) are original drawings, generated once. The generator is not in the project; edit the SVG files directly.

## Decisions that are easy to undo by accident

- **Nothing covers card text.** In the fan each card's right padding grows with the overlap, so the text stops where the next card begins. When the cards would get too narrow the hand turns into strips, which is also the phone layout.
- **Swapped cards keep their place.** `app.slots` remembers positions; the engine's hand order is not the display order.
- **Drawing is keyed.** Two children of one parent must not share a key. Animations start in `mount`, so an element that keeps its key does not animate again.
- **Drawing waits for an animation frame, signals do not.** Sounds and the tab title are set directly when a state arrives, because players sit in Discord with this tab hidden and a hidden tab gets no frames.
- **Settings show the new value at once** (`app.overlay`) and are sent 220 ms after the last click.
- **A state that does not contain us is ignored.** It is normal before our join is applied and after a takeover from an older copy. Being removed is the `kicked` error, never a guess from the state.
- **`session.leave()` gives up the seat, the score and the saved copy of the room.** Only the Leave button in the menu uses it at the table, with a second click. Cancel while joining and a new `#CODE` in the address bar reload the page instead, which keeps the seat.
- **`sharePack` also sends `addPack`.** Sending it a second time from the interface adds it twice.
- **Notices sit in the top bar, one at a time.** Below the players they covered the prompt. An error is not replaced by ordinary news.
- **A filled blank loses one final period and nothing else.** Letter case is never touched: names and acronyms.
- **Long words get soft hyphens, short hyphenated pairs do not break** ("m-am", "într-un"). `innerText` therefore contains invisible characters; compare against the card data, not the screen.
- `font` shorthand resets the numerals, which is why lining figures are forced with `!important`.

## Trying it

- `npm start`, then `http://localhost:5178/`. The address `/CAH_pe_sleau/` works too, to check the sub-path GitHub Pages uses.
- `?mock=1` runs the real engine with invented players and no network. Useful: `phase=lobby|submit|judge|result|over`, `players=30`, `role=judge`, `me=submitted|paused|waiting|solo|kicked`, `pick=2`, `hand=14`, `long=1`, `secs=60`, `link=offline`, `join=slow|missing`, `owner=bot`, `still=1` (the others do nothing), `pace=0.15` (they play fast).
- `?profile=2` is a second player in the same browser.
- An automated browser draws the pages in the background about once a second. Bring a page to the front before clicking in it, and wait for the button to be enabled; otherwise quick clicks hit an old drawing.

## Checked on 2026-12-23

- Headless Chrome only, at 360x740, 1366x768 and 2560x1440. Not every screen in both languages at every size.
- Every card of the ten boxes, in both languages, measured in the hand at those sizes and at 1366x650: none is cut. The same for every prompt filled with the longest answers.
- A whole simulated game with every state deep-frozen: the interface never changes a received state.
- Real games over the public brokers, three to five pages in one Chrome (`?profile=1` to `6`, and separate browser contexts): join by link before and during a round, import, swap, take back, judge with a timer, judge pauses and returns by reload, own card, winner leaves during the result, same player in two tabs, full room, kick and return, changed address, owner's page closed, nobody in the room and then somebody returning.

## Not checked

- Firefox, Safari, a real phone (keyboard over the inputs, safe areas), a screen reader, and how the sounds feel.
- The import screen was run against an invented sheet with a stubbed `fetch`. Reading a real shared sheet from the published address is **unverified**.
- More than five real pages in one room, and players on different computers; 15 and 30 players were only simulated.

## Ideas left out

- Drag and drop from hand to prompt: tapping is faster and works the same on a phone.
- Automatic font shrinking for long cards: the cards were measured instead, so the size stays the same for everybody.
