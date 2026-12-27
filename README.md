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
