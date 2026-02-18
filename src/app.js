const STORAGE_KEY = 'songbook.v2';

const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTE_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const NUMERIC = ['1', '#1', '2', '#2', '3', '4', '#4', '5', '#5', '6', '#6', '7'];

const state = {
  songs: loadSongs(),
  selectedSongId: null,
  setlist: [],
  mode: 'edit'
};

render();
registerSW();

function loadSongs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  } catch {
    return [];
  }
}

function saveSongs() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.songs));
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function getSelectedSong() {
  return state.songs.find((s) => s.id === state.selectedSongId) ?? null;
}

function createSongBase(title, type = 'score') {
  return {
    id: uid(),
    title,
    type,
    key: 'C',
    tempo: 120,
    midiMeta: null,
    notes: [],
    sections: [],
    chart: [],
    lyrics: '',
    chords: []
  };
}

function parseMidi(buffer) {
  const view = new DataView(buffer);
  let offset = 0;

  const readStr = (len) => {
    let s = '';
    for (let i = 0; i < len; i += 1) {
      s += String.fromCharCode(view.getUint8(offset));
      offset += 1;
    }
    return s;
  };

  const readU16 = () => {
    const value = view.getUint16(offset);
    offset += 2;
    return value;
  };

  const readU32 = () => {
    const value = view.getUint32(offset);
    offset += 4;
    return value;
  };

  const readVar = () => {
    let value = 0;
    while (true) {
      const b = view.getUint8(offset);
      offset += 1;
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return value;
  };

  const header = readStr(4);
  if (header !== 'MThd') {
    throw new Error('Archivo MIDI inválido: no contiene header MThd');
  }
  const headerLength = readU32();
  const format = readU16();
  const tracks = readU16();
  const division = readU16();
  offset += Math.max(0, headerLength - 6);

  let tempo = 500000;
  const events = [];

  for (let t = 0; t < tracks; t += 1) {
    const trackName = readStr(4);
    if (trackName !== 'MTrk') throw new Error('Track MIDI inválido');
    const trackLength = readU32();
    const trackEnd = offset + trackLength;
    let runningStatus = 0;
    let ticks = 0;
    const activeNotes = new Map();

    while (offset < trackEnd) {
      ticks += readVar();
      let status = view.getUint8(offset);
      if (status < 0x80) {
        status = runningStatus;
      } else {
        offset += 1;
        runningStatus = status;
      }

      if (status === 0xff) {
        const type = view.getUint8(offset);
        offset += 1;
        const length = readVar();
        if (type === 0x51 && length === 3) {
          tempo = (view.getUint8(offset) << 16) | (view.getUint8(offset + 1) << 8) | view.getUint8(offset + 2);
        }
        offset += length;
      } else if ((status & 0xf0) === 0x90 || (status & 0xf0) === 0x80) {
        const note = view.getUint8(offset);
        const velocity = view.getUint8(offset + 1);
        offset += 2;
        const isNoteOn = (status & 0xf0) === 0x90 && velocity > 0;
        if (isNoteOn) {
          activeNotes.set(note, { tick: ticks, velocity });
        } else {
          const start = activeNotes.get(note);
          if (start) {
            events.push({ note, startTick: start.tick, endTick: ticks, velocity: start.velocity });
            activeNotes.delete(note);
          }
        }
      } else {
        const high = status & 0xf0;
        if (high === 0xc0 || high === 0xd0) {
          offset += 1;
        } else {
          offset += 2;
        }
      }
    }
  }

  return { format, tracks, division, tempo, events: events.sort((a, b) => a.startTick - b.startTick) };
}

function ticksToMeasure(ticks, division) {
  const beat = ticks / division;
  return Math.floor(beat / 4) + 1;
}

function noteName(midiNote, preferFlats = false, notation = 'american', keyOffset = 0) {
  const pitchClass = (midiNote + keyOffset + 1200) % 12;
  if (notation === 'numeric') return NUMERIC[pitchClass];
  return (preferFlats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP)[pitchClass];
}

function extractChords(notes, division) {
  const grouped = new Map();
  notes.forEach((n) => {
    const bucket = Math.round(n.startTick / (division / 2));
    const current = grouped.get(bucket) ?? [];
    current.push(n.note);
    grouped.set(bucket, current);
  });

  const chords = [];
  grouped.forEach((bucketNotes, bucket) => {
    const uniq = [...new Set(bucketNotes)].sort((a, b) => a - b);
    if (uniq.length >= 3) {
      chords.push({
        atMeasure: ticksToMeasure(bucket * (division / 2), division),
        notes: uniq
      });
    }
  });
  return chords;
}

function buildScorePreview(song, { preferFlats = false, notation = 'american', transpose = 0 } = {}) {
  const lines = [];
  lines.push(`Título: ${song.title}`);
  lines.push(`Tempo: ${song.tempo} BPM · Tonalidad: ${song.key}`);
  const byMeasure = new Map();
  song.notes.forEach((n) => {
    const measure = ticksToMeasure(n.startTick, song.midiMeta?.division ?? 480);
    const arr = byMeasure.get(measure) ?? [];
    arr.push(noteName(n.note, preferFlats, notation, transpose));
    byMeasure.set(measure, arr);
  });

  [...byMeasure.entries()]
    .sort((a, b) => a[0] - b[0])
    .forEach(([m, notes]) => {
      const section = song.sections.find((s) => m >= s.startMeasure && m <= s.endMeasure);
      const sectionLabel = section ? ` [${section.name}]` : '';
      lines.push(`Compás ${m}${sectionLabel}: ${notes.join(' ')}`);
    });

  if (song.chords.length) {
    lines.push('');
    lines.push('Acordes detectados:');
    song.chords.forEach((ch) => {
      lines.push(`Compás ${ch.atMeasure}: ${ch.notes.map((n) => noteName(n, preferFlats, notation, transpose)).join('-')}`);
    });
  }

  return lines.join('\n');
}

function render() {
  const app = document.getElementById('app');
  const selected = getSelectedSong();

  app.innerHTML = `
    <header>
      <h1>🎼 Gestor de Canciones PWA</h1>
      <p>Editor y visor offline para partituras/chart con MIDI, acordes, transposición y setlists.</p>
    </header>

    <nav class="tabs">
      <button class="${state.mode === 'edit' ? 'active' : ''}" data-tab="edit">Modo edición</button>
      <button class="${state.mode === 'view' ? 'active' : ''}" data-tab="view">Modo visualización</button>
    </nav>

    <main>
      ${state.mode === 'edit' ? renderEdit(selected) : renderView(selected)}
    </main>
  `;

  wireGlobalEvents();
}

function renderEdit(selected) {
  const songs = state.songs
    .map((s) => `<option value="${s.id}" ${s.id === state.selectedSongId ? 'selected' : ''}>${s.title} (${s.type})</option>`)
    .join('');

  return `
  <section class="panel">
    <h2>Sesión de edición</h2>
    <div class="grid">
      <label>Título nueva canción <input id="song-title" placeholder="Mi canción"/></label>
      <label>Tipo
        <select id="song-type">
          <option value="score">Partitura + MIDI</option>
          <option value="chart">Solo chart (estructura+acordes+letra)</option>
        </select>
      </label>
      <button id="create-song">Crear canción</button>
    </div>

    <div class="grid top-gap">
      <label>Canción activa
        <select id="song-select"><option value="">Selecciona...</option>${songs}</select>
      </label>
      <button id="delete-song" ${selected ? '' : 'disabled'}>Eliminar</button>
      <button id="save-song" ${selected ? '' : 'disabled'}>Guardar cambios</button>
    </div>
  </section>

  ${selected ? renderSongEditor(selected) : '<p class="hint">Crea o selecciona una canción para empezar.</p>'}
  `;
}

function renderSongEditor(song) {
  const sections = song.sections.map((s, i) => `<li>${s.name}: compás ${s.startMeasure}-${s.endMeasure} <button data-remove-section="${i}">x</button></li>`).join('');
  const chartRows = song.chart.map((r, i) => `<li>${r.section}: ${r.chords} <button data-remove-chart="${i}">x</button></li>`).join('');

  return `
  <section class="panel">
    <h3>Configuración musical</h3>
    <div class="grid">
      <label>Tonalidad <input id="song-key" value="${song.key}"/></label>
      <label>Tempo BPM <input id="song-tempo" type="number" min="30" max="320" value="${song.tempo}"/></label>
      ${song.type === 'score' ? '<label>MIDI <input id="midi-file" type="file" accept=".mid,.midi"/></label>' : ''}
    </div>
  </section>

  <section class="panel">
    <h3>Editor de estructura</h3>
    <div class="grid">
      <label>Nombre sección <input id="section-name" placeholder="Intro"/></label>
      <label>Compás inicio <input id="section-start" type="number" value="1"/></label>
      <label>Compás fin <input id="section-end" type="number" value="4"/></label>
      <button id="add-section">Agregar sección</button>
    </div>
    <ul>${sections || '<li>Sin secciones</li>'}</ul>
  </section>

  <section class="panel">
    <h3>Modo chart manual</h3>
    <div class="grid">
      <label>Sección <input id="chart-section" placeholder="Verso"/></label>
      <label>Acordes <input id="chart-chords" placeholder="C - G - Am - F"/></label>
      <button id="add-chart-row">Agregar al chart</button>
    </div>
    <label>Letra
      <textarea id="song-lyrics" rows="4" placeholder="Escribe la letra...">${song.lyrics ?? ''}</textarea>
    </label>
    <ul>${chartRows || '<li>Sin filas de chart</li>'}</ul>
  </section>

  <section class="panel">
    <h3>Importar / Exportar</h3>
    <div class="grid">
      <button id="export-song">Exportar canción (.json)</button>
      <label class="filelike">Importar canción <input id="import-song" type="file" accept="application/json"/></label>
    </div>
  </section>
  `;
}

function renderView(selected) {
  if (!selected) {
    return '<p class="hint">Selecciona una canción en modo edición para visualizarla aquí.</p>';
  }

  const scorePreview = selected.type === 'score'
    ? buildScorePreview(selected, {
        preferFlats: document.getElementById('prefer-flats')?.checked,
        notation: document.getElementById('notation')?.value ?? 'american',
        transpose: Number(document.getElementById('transpose')?.value ?? 0)
      })
    : null;

  return `
  <section class="panel">
    <h2>Visualización: ${selected.title}</h2>
    <div class="grid">
      <label>Transponer (semitonos)
        <input id="transpose" type="number" value="0" min="-11" max="11"/>
      </label>
      <label>Ortografía
        <select id="notation-spell">
          <option value="sharp">Sostenidos</option>
          <option value="flat">Bemoles</option>
        </select>
      </label>
      <label>Cifrado
        <select id="notation">
          <option value="american">Americano</option>
          <option value="numeric">Numérico</option>
        </select>
      </label>
      <button id="refresh-view">Aplicar</button>
      <button id="toggle-setlist">${state.setlist.includes(selected.id) ? 'Quitar de setlist' : 'Agregar a setlist'}</button>
    </div>
  </section>

  <section class="panel">
    <h3>${selected.type === 'score' ? 'Partitura textual' : 'Chart'}</h3>
    ${selected.type === 'score' ? `<pre>${escapeHtml(scorePreview)}</pre>` : renderChartView(selected)}
  </section>

  <section class="panel">
    <h3>Setlist activa</h3>
    <ol>
      ${state.setlist.map((id) => state.songs.find((s) => s.id === id)?.title).filter(Boolean).map((t) => `<li>${t}</li>`).join('') || '<li>Vacía</li>'}
    </ol>
  </section>
  `;
}

function renderChartView(song) {
  const transpose = Number(document.getElementById('transpose')?.value ?? 0);
  const preferFlats = (document.getElementById('notation-spell')?.value ?? 'sharp') === 'flat';
  const numeric = (document.getElementById('notation')?.value ?? 'american') === 'numeric';

  const convertChordLine = (line) => line.replace(/[A-G](#|b)?/g, (token) => {
    const rootIndex = NOTE_NAMES_SHARP.indexOf(token) >= 0 ? NOTE_NAMES_SHARP.indexOf(token) : NOTE_NAMES_FLAT.indexOf(token);
    if (rootIndex < 0) return token;
    return noteName(rootIndex, preferFlats, numeric ? 'numeric' : 'american', transpose);
  });

  return `
    <ul>
      ${song.chart.map((r) => `<li><strong>${r.section}</strong>: ${convertChordLine(r.chords)}</li>`).join('') || '<li>Sin acordes de chart</li>'}
    </ul>
    <h4>Letra</h4>
    <pre>${escapeHtml(song.lyrics || 'Sin letra')}</pre>
  `;
}

function wireGlobalEvents() {
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      state.mode = btn.dataset.tab;
      render();
    };
  });

  const createSongBtn = document.getElementById('create-song');
  if (createSongBtn) {
    createSongBtn.onclick = () => {
      const title = document.getElementById('song-title').value.trim();
      const type = document.getElementById('song-type').value;
      if (!title) return alert('Define un título');
      const song = createSongBase(title, type);
      state.songs.push(song);
      state.selectedSongId = song.id;
      saveSongs();
      render();
    };
  }

  const songSelect = document.getElementById('song-select');
  if (songSelect) {
    songSelect.onchange = () => {
      state.selectedSongId = songSelect.value || null;
      render();
    };
  }

  const delBtn = document.getElementById('delete-song');
  if (delBtn) {
    delBtn.onclick = () => {
      if (!state.selectedSongId) return;
      state.songs = state.songs.filter((s) => s.id !== state.selectedSongId);
      state.selectedSongId = null;
      saveSongs();
      render();
    };
  }

  const saveBtn = document.getElementById('save-song');
  if (saveBtn) {
    saveBtn.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      song.key = document.getElementById('song-key')?.value || song.key;
      song.tempo = Number(document.getElementById('song-tempo')?.value || song.tempo);
      song.lyrics = document.getElementById('song-lyrics')?.value || '';
      saveSongs();
      alert('Canción guardada localmente');
    };
  }

  const addSection = document.getElementById('add-section');
  if (addSection) {
    addSection.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      const name = document.getElementById('section-name').value.trim();
      const startMeasure = Number(document.getElementById('section-start').value);
      const endMeasure = Number(document.getElementById('section-end').value);
      if (!name || !startMeasure || !endMeasure) return;
      song.sections.push({ name, startMeasure, endMeasure });
      saveSongs();
      render();
    };
  }

  document.querySelectorAll('[data-remove-section]').forEach((btn) => {
    btn.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      song.sections.splice(Number(btn.dataset.removeSection), 1);
      saveSongs();
      render();
    };
  });

  const addChart = document.getElementById('add-chart-row');
  if (addChart) {
    addChart.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      const section = document.getElementById('chart-section').value.trim();
      const chords = document.getElementById('chart-chords').value.trim();
      if (!section || !chords) return;
      song.chart.push({ section, chords });
      saveSongs();
      render();
    };
  }

  document.querySelectorAll('[data-remove-chart]').forEach((btn) => {
    btn.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      song.chart.splice(Number(btn.dataset.removeChart), 1);
      saveSongs();
      render();
    };
  });

  const midiInput = document.getElementById('midi-file');
  if (midiInput) {
    midiInput.onchange = async () => {
      const song = getSelectedSong();
      const file = midiInput.files?.[0];
      if (!song || !file) return;
      const data = await file.arrayBuffer();
      try {
        const parsed = parseMidi(data);
        song.midiMeta = { format: parsed.format, tracks: parsed.tracks, division: parsed.division };
        song.notes = parsed.events;
        song.tempo = Math.round(60000000 / parsed.tempo);
        song.chords = extractChords(song.notes, parsed.division);
        saveSongs();
        alert(`MIDI cargado: ${song.notes.length} notas y ${song.chords.length} acordes detectados.`);
        render();
      } catch (error) {
        alert(`Error leyendo MIDI: ${error.message}`);
      }
    };
  }

  const exportBtn = document.getElementById('export-song');
  if (exportBtn) {
    exportBtn.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      const blob = new Blob([JSON.stringify(song, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${song.title.replace(/\s+/g, '_')}.json`;
      a.click();
      URL.revokeObjectURL(url);
    };
  }

  const importInput = document.getElementById('import-song');
  if (importInput) {
    importInput.onchange = async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      const text = await file.text();
      try {
        const incoming = JSON.parse(text);
        incoming.id = uid();
        state.songs.push(incoming);
        state.selectedSongId = incoming.id;
        saveSongs();
        render();
      } catch {
        alert('JSON de canción inválido');
      }
    };
  }

  const refreshView = document.getElementById('refresh-view');
  if (refreshView) refreshView.onclick = () => render();

  const setlistBtn = document.getElementById('toggle-setlist');
  if (setlistBtn) {
    setlistBtn.onclick = () => {
      const song = getSelectedSong();
      if (!song) return;
      const i = state.setlist.indexOf(song.id);
      if (i >= 0) state.setlist.splice(i, 1);
      else state.setlist.push(song.id);
      render();
    };
  }
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
