# Mea Culpa

Un joc de petrecere cu spații goale, pentru prieteni care stau pe Discord. Se joacă în browser, cu un cod de cameră, în română și engleză.
*A fill-in-the-blank party game for friends on a voice call. Runs in the browser with a room code, in English and Romanian. Adults only.*

Joc original: nume, design și cărți proprii (1230 de răspunsuri, 276 de întrebări, 10 cutii).

## Cum se joacă
1. Creezi o cameră și trimiți linkul. Minimum 3 jucători, 15 locuri implicit, până la 50.
2. Popa citește întrebarea, ceilalți trimit câte un răspuns, Popa alege. Câștigătorul ia un păcat.
3. Cărțile proaste se schimbă oricând („Iertarea”). Se poate intra, ieși sau lua pauză în timpul jocului.

„Iau pauză” păstrează locul și scorul. „Ieși din joc” renunță la ele.

## Cărțile tale
- **Import:** link de Google Sheets (partajat public), JSON, CSV, TSV sau text. Coloanele recunoscute: `Prompt` / `Response`, cu rânduri `Set` pentru mai multe seturi.
- **Cărți scrise de tine:** din meniu sau direct de la masă.

Cărțile importate rămân în browserele jucătorilor și nu ajung în acest repo.

## Tehnic
Site static, fără build, dependențe sau server propriu. Mesajele trec criptate prin trei relee MQTT publice, folosite simultan; ajunge unul funcțional.
Un jucător ține evidența jocului, iar dacă pică, altul preia automat. Oricine are codul camerei poate intra și, cu unelte de dezvoltator, poate vedea cărțile celorlalți.

```
npm start    # http://localhost:5178
npm test
```
Detalii: [docs/SPEC.md](docs/SPEC.md), [docs/CARD-GUIDE.md](docs/CARD-GUIDE.md), notele din `docs/`.
