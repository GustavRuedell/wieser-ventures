// Nur fuer den Feinschliff (Seite mit ?dev aufrufen): rendert Stellen der Kamerafahrt
// nebeneinander als Kontaktbogen und speichert ihn ueber den lokalen Testserver in 3d/renders/web/.
// Beispiel in der Konsole: await wv.sheet('vorher-desktop')
const STATIONS = [
  0, 0.03, 0.06, 0.1, 0.14, 0.17, 0.21, 0.25, 0.28, 0.31, 0.35, 0.38,
  0.45, 0.52, 0.6, 0.68, 0.75, 0.8, 0.85, 0.9, 0.93, 0.95, 0.97, 1,
];

// Sichtbare Bild-Schilder (HTML) in den Kontaktbogen uebertragen: gleiche Lage, Schrift und Farbe, damit man
// Lesbarkeit und Platz auch ohne sichtbares Browserfenster pruefen kann.
function drawLabels(g, x0, y0, scale) {
  for (const el of document.querySelectorAll('.step-label')) {
    const op = Number(el.style.opacity || 0);
    if (op < 0.01) continue;
    const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(el.style.transform);
    if (!m) continue;
    const cs = getComputedStyle(el);
    const pad = parseFloat(cs.paddingLeft);
    const left = x0 + (Number(m[1]) + pad) * scale;
    let y = y0 + (Number(m[2]) + parseFloat(cs.paddingTop)) * scale;
    const width = (el.clientWidth - 2 * pad) * scale;
    g.save();
    g.globalAlpha = op;
    if (el.classList.contains('is-card')) {
      g.fillStyle = cs.backgroundColor;
      g.fillRect(x0 + Number(m[1]) * scale, y0 + Number(m[2]) * scale, el.offsetWidth * scale, el.offsetHeight * scale);
    }
    for (const child of el.children) {
      const s = getComputedStyle(child);
      const size = parseFloat(s.fontSize) * scale;
      const lh = (parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2) * scale;
      g.font = `${s.fontWeight} ${size}px Jost, sans-serif`;
      g.fillStyle = s.color;
      g.textBaseline = 'top';
      let line = '';
      const lines = [];
      for (const word of child.textContent.trim().split(/\s+/)) {
        const test = line ? `${line} ${word}` : word;
        if (g.measureText(test).width > width && line) {
          lines.push(line);
          line = word;
        } else line = test;
      }
      lines.push(line);
      for (const ln of lines) {
        g.fillText(ln, left, y + (lh - size) / 2);
        y += lh;
      }
      y += parseFloat(s.marginBottom) * scale;
    }
    g.restore();
  }
}

// Eintraege sind Fortschrittswerte oder { t, label, set, view } - set(look) darf Werte fuer dieses Bild
// aendern, view ist der Name einer Blender-Kamera (Bild aus genau dieser Position, zum Vergleich).
export function install(app) {
  async function sheet(name, items = STATIONS, cols = 4, cellW = 420) {
    const src = app.renderer.domElement;
    const cellH = Math.round((cellW * src.height) / src.width);
    const c = document.createElement('canvas');
    c.width = cols * cellW;
    c.height = Math.ceil(items.length / cols) * cellH;
    const g = c.getContext('2d');
    g.font = '600 13px Jost, sans-serif';
    const saved = JSON.stringify(app.look);
    items.forEach((item, i) => {
      const { t, label = t.toFixed(2), set, view } = typeof item === 'number' ? { t: item } : item;
      Object.assign(app.look, JSON.parse(saved));
      set?.(app.look);
      app.update(t, view && app.cams[view]);
      app.render();
      const x = (i % cols) * cellW;
      const y = Math.floor(i / cols) * cellH;
      g.drawImage(src, x, y, cellW, cellH); // gleich nach dem Zeichnen, solange das Bild noch im Puffer liegt
      drawLabels(g, x, y, cellW / innerWidth);
      const veil = Number(app.veil.style.opacity || 0);
      if (veil > 0) {
        g.globalAlpha = veil;
        g.fillStyle = '#fffaf0';
        g.fillRect(x, y, cellW, cellH);
        g.globalAlpha = 1;
      }
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(x, y, g.measureText(label).width + 16, 20);
      g.fillStyle = '#fff';
      g.fillText(label, x + 8, y + 14);
    });
    Object.assign(app.look, JSON.parse(saved));
    app.restore();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const res = await fetch(`/__capture?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
    return res.ok ? `${name}.png (${c.width}x${c.height})` : `Fehler ${res.status}`;
  }

  // Eine einzelne Stelle stehen lassen, z. B. fuer einen Screenshot mit Texten
  function at(t) {
    app.update(t);
    app.render();
  }

  // Alle Bilder der Halle an der Stelle, an der der Blick auf ihnen ruht, z. B. await wv.panelSheet('halle-desktop')
  const panelSheet = (name, cols = 4, cellW = 420) =>
    sheet(name, app.hall.panels.map((p, k) => ({ t: app.panelTime(k), label: `Bild ${k + 1}` })), cols, cellW);

  window.wv = { ...app, sheet, at, panelSheet };
}
