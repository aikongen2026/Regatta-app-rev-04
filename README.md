# Never 2 late Regatta (v36.2)

Taktikkapp for Late NOR 6263 (Nessy 94): raskeste rute mot neste merke med ORC-polar,
vind, strøm, bølger og kystlinje. Ruten regnes ut på telefonen og virker uten dekning
når varselet først er hentet.

```bash
npm test
npm start      # http://localhost:8787
```

| Fil | Innhold |
|---|---|
| `public/js/router.js` | Tidsoptimal ruting (A*) |
| `public/js/polar.js` | ORC-polar |
| `public/js/wind.js` | Varsel i tid og rom + kalibrering |
| `public/js/tactics.js` | Laylines, løft/header, startlinje |
| `public/js/land.js` | Kystlinje som hindring |
| `server.mjs` | Statiske filer og værproxy (MET Norway) |
| `tools/build-coast.mjs` | Bygger kystlinjedata fra OpenStreetMap |

Kystlinjedata dekker 58.7–59.95 N, 9.6–11.35 Ø. Grunner under 2,5 m kommer fra Kartverkets «Sjøkart - Dybdedata» (`tools/build-depth.mjs`), uten tidevann.
Appen erstatter ikke sjøkart.

## Banekart fra bilde

Alt dette er gratis og uten oppsett (Bane → Les inn bane):

- PDF med koordinater leses rett inn på enheten (pdf.js).
- Bilder: trykk på merkene og juster mot kartet med to punkter, eller bruk «Kopier instruks til AI-chat» og lim svaret inn.

Automatisk lesing bruker Claude og koster penger per bilde. Den slås på med to miljøvariabler på serveren (Render → Environment):

- `ANTHROPIC_API_KEY`: API-nøkkel fra https://platform.claude.com
- `COURSE_CODE`: en kode du velger selv. Appen spør etter den, så andre ikke kan bruke nøkkelen din.
- `COURSE_DAILY_LIMIT` (valgfri): maks bilder per døgn, standard 30.
