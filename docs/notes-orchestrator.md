# Mea Culpa: status and decisions

Last updated: 2026-12-23

## Status
Complete and tested locally. Target: GitHub Pages from `cretzuwashere/CAH_pe_sleau`, default branch `master`.

## Decisions
- Original game with its own name, look and cards. Imported card text never goes into the repo; importing happens in the browser.
- No child as the subject of an answer card, and no child next to an open blank: any card can meet a sexual prompt from another pack.
- `dictators`: Nazis and tyrants are always the butt, victims never. `jewish`: affectionate, from the inside, no Holocaust, money or conspiracy jokes. `wizards`: generic parody, no names from existing books.
- Prompts in `dictators` must stay harmless with any answer, above all with one from `jewish`.
- Public MQTT relays instead of a server or an account; three at once because none has a guarantee.

## Verified 2026-12-23
- 96 automated tests. A full 12-round game to the final screen, four headless Chrome windows over the real relays: swap, join in round 2,
  phone page reload, judge pausing while answers are open, play again. No page errors. A flip reached the others in 83 ms (median), 178 ms at worst.
- Import screen with a real public Google Sheet of 27 tabs; the second player received the merged box.

## Open
- Firefox, Safari, real phones, players on different networks.
