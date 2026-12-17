# wieser.ventures – Projekt-Anleitung

Scroll-Webseite für Gregor Wieser (Wieser Ventures GmbH, Österreich): Eine Kamerafahrt vom Zwei-Blätter-Zeichen ins V,
durch einen Galeriegang mit sieben Nischen bis ins Himmelslicht und zum Kontakt. Gebaut von Gustav. Der Seitentext ist
Englisch in der Ich-Form (Gregors Stimme).

## Starten

- Node genügt, es gibt keinen Build: `node tools/dev-server.mjs website 5174`, dann http://localhost:5174/ öffnen.
- Mit `?dev` hinter der Adresse gibt es Prüfwerkzeuge in der Konsole (`wv.sheet('name')`, `wv.timeAt(vh)`,
  `wv.nicheSheet('name')`). Kontaktbögen landen in `3d/renders/web/`. Der Testserver schreibt Dateien: nur lokal laufen lassen,
  nie ins Internet stellen.

## Aufbau

- `website/` – die Seite: reines HTML/CSS/JS mit three.js (lokal in `website/vendor`) und der Schrift Jost (lokal).
  `js/main.js` enthält die Kamerafahrt (Anflug, Galeriegang, Licht); die Schilder an den Nischen sind HTML.
- `website/assets/` – `szene.glb` und `szene.json` (Modell, Kameras, Nischen), `licht/*.webp` (gebackenes Licht),
  `nischen/*.jpg` (Fotos).
- `3d/scripts/` – Blender-Pipeline (Blender 5.3, nur CPU, Windows): `szene.py` baut die Szene, `bake_web.py` backt das Licht,
  `export_web.py` exportiert nach `website/assets`. Ein vollständiges Neubacken dauert 25 bis 40 Minuten und ist nur nötig,
  wenn sich die Geometrie ändert (Nischen, Gang, Zeichen). Die Blender-Dateien und rohen Lichtkarten liegen nicht im Repository.
- `fotos/problemfrei/` – Originale der Nischenfotos, `assets/logo/` – Logo-Paket.

## Regeln für Inhalte

- Nur personenfreie Fotos: keine Porträts, keine Gästefotos, nichts Privates.
- Texte nur mit Freigabe: Was mit „[erst nach meinem Okay]“ markiert ist, nicht einbauen.
- Österreich: Impressum nach § 5 ECG, § 14 UGB und § 25 MedienG; keine Tracking-Cookies; Schrift und Bibliotheken lokal
  hosten (DSGVO), nichts von fremden Servern laden.
- Das Ende (Himmelslicht, Strahlenkranz, Übergang ins Licht) und das Startbild (flaches Zeichen, vom Gang ist nichts zu sehen)
  gefallen Gustav sehr: nicht ohne Absprache ändern.

## Zusammenarbeit

- Nicht direkt auf `main` arbeiten: eigener Zweig (z. B. `name/idee`), kleine Commits, Zusammenführen über einen Pull Request.
  Größere Experimente auf eigenem Zweig; stabile Stände mit einer Markierung sichern (`git tag stand-...`).
- `website/js/main.js` ist groß und wird oft geändert: Änderungen klein halten und vor dem Hochladen den neuesten Stand holen.
- Änderungen im Browser prüfen; bei Änderungen an der Fahrt Desktop und Handy (375 × 812) ansehen.
