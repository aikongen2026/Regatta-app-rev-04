// Banekart fra bilde: les automatisk (når serveren er satt opp) eller merk punktene selv,
// legg bildet på kartet med to kjente punkter, og send resultatet til forhåndsvisningen.
import { fitImage } from './georef.js';
import { readCourse, warningFor } from './coursetext.js';
import { openPdf, pdfText, pdfPage } from './pdftext.js';

const $ = id => document.getElementById(id);
const CODE = 'regatta36.courseCode';

export function setupCourseImage({ map, showFound }) {
  let image = null; // {data (base64), width, height}
  let marks = [], courses = [], notes = '', align = null, pdf = null; // pdf = {doc, page}

  const note = text => { $('imageNote').textContent = text; };
  function draw() {
    const dots = marks.filter(m => m.x != null).map(m => ({ x: m.x, y: m.y, label: m.name, cls: 'dot' }))
      .concat((align?.pairs || []).map((p, i) => ({ x: p.x, y: p.y, label: `Punkt ${i + 1}`, cls: 'dot ref' })));
    $('imageDots').replaceChildren(...dots.map(d => {
      const el = Object.assign(document.createElement('span'), { className: d.cls, textContent: d.label });
      el.style.left = `${(d.x / image.width) * 100}%`;
      el.style.top = `${(d.y / image.height) * 100}%`;
      return el;
    }));
    $('imageDone').disabled = marks.filter(m => m.lat != null).length < 2;
    $('imageUndo').disabled = !marks.length;
    $('imageAlign').disabled = !marks.some(m => m.x != null);
  }

  function close() {
    image = null; marks = []; courses = []; align = null;
    $('imageNext').hidden = true;
    map.off('click', onMap);
    $('imagePanel').hidden = true;
  }

  /** PDF med koordinater leses rett inn. Uten koordinater vises siden som bilde. */
  async function loadPdf(file) {
    close();
    pdf = null;
    const doc = await openPdf(file);
    const text = await pdfText(doc);
    const result = readCourse(text);
    if (result.marks.length >= 2) return showFound(result, warningFor(text));
    pdf = { doc, page: 1 };
    await load(await pdfPage(doc, 1));
    note(`Fant ingen koordinater i PDF-en, så side 1 av ${doc.numPages} vises som bilde. Trykk på merkene i rundingsrekkefølge, og så «Juster mot kartet».`);
  }

  async function load(file) {
    if (file?.type === 'application/pdf' || /\.pdf$/i.test(file?.name || '')) return loadPdf(file);
    if (!file?.type.startsWith('image/')) return alert('Velg et bilde (JPG eller PNG) eller en PDF.');
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height)); // da trenger ikke koordinatene omregning
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.9);
    close();
    image = { data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height };
    $('imageView').src = url;
    $('imagePanel').hidden = false;
    $('imageNext').hidden = !(pdf?.doc.numPages > 1);
    note('Trykk «Les automatisk», eller trykk på merkene i bildet i den rekkefølgen de skal rundes. Deretter «Juster mot kartet».');
    draw();
    $('imagePanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      const status = await (await fetch('api/course-image')).json();
      $('imageRead').hidden = !status.enabled;
      if (!status.enabled) note('Trykk på merkene i bildet i den rekkefølgen de skal rundes, og så «Juster mot kartet». Vil du slippe å trykke, bruk «Kopier instruks til AI-chat» over.');
    } catch { $('imageRead').hidden = true; }
  }

  async function read() {
    const code = localStorage.getItem(CODE) || prompt('Kode for bildelesing (COURSE_CODE på serveren)');
    if (!code) return;
    $('imageRead').disabled = true;
    note('Leser bildet. Det kan ta opptil et minutt.');
    const sent = image;
    try {
      const res = await fetch('api/course-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, image: sent.data }) });
      const data = await res.json();
      if (res.status === 401) localStorage.removeItem(CODE);
      if (!data.ok) throw new Error(data.error);
      localStorage.setItem(CODE, code);
      if (image !== sent) return;
      const side = s => (s === 'unknown' ? undefined : s);
      marks = data.marks.map(m => ({ ...m, side: side(m.side), source: m.lat == null || m.lon == null ? 'none' : m.source }));
      courses = data.courses;
      notes = data.notes;
      // to eller flere trykte koordinater legger hele bildet på kartet av seg selv
      apply(marks.filter(m => m.source === 'printed' && m.x != null), 'printed');
      const estimated = marks.some(m => m.source === 'estimated');
      note(`Fant ${marks.length} merker og ${courses.length} ${courses.length === 1 ? 'bane' : 'baner'}. ${estimated ? 'Posisjonene er ANSLÅTT: trykk «Juster mot kartet» før du bruker banen. ' : ''}${notes}`);
      draw();
    } catch (err) {
      note(err.message);
    } finally {
      $('imageRead').disabled = false;
    }
  }

  /** Beregner posisjon for alle merker med plass i bildet ut fra kjente punkter. */
  function apply(pairs, source) {
    const at = fitImage(pairs);
    if (!at) return false;
    for (const m of marks) {
      if (m.x == null || m.source === 'printed') continue;
      [m.lat, m.lon] = at(m.x, m.y);
      m.source = source;
    }
    return true;
  }

  function onMap(e) {
    if (!align?.pending) return;
    align.pairs.push({ ...align.pending, lat: e.latlng.lat, lon: e.latlng.lng });
    align.pending = null;
    draw();
    if (align.pairs.length < 2) note('Punkt 1 er satt. Trykk på et annet gjenkjennelig sted i BILDET, gjerne langt fra det første.');
    else {
      const ok = apply(align.pairs, 'aligned');
      align = null;
      map.off('click', onMap);
      note(ok ? 'Bildet er lagt på kartet. Trykk «Kontroller banen» og sjekk at punktene ligger riktig.' : 'Punktene lå for tett. Prøv igjen med to punkter langt fra hverandre.');
      draw();
    }
    $('imagePanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('imageView').onclick = e => {
    const box = $('imageView').getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * image.width, y = ((e.clientY - box.top) / box.height) * image.height;
    if (align) {
      align.pending = { x, y };
      note('Trykk nå på samme sted i KARTET øverst på siden (zoom gjerne inn først).');
      $('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const n = marks.length;
    marks.push({ name: n ? `Merke ${n}` : 'Start', x, y, source: 'none', lat: null, lon: null });
    draw();
  };
  $('imageAlign').onclick = () => {
    align = { pairs: [], pending: null };
    map.off('click', onMap);
    map.on('click', onMap);
    note('Trykk på et gjenkjennelig sted i BILDET (en odde, et skjær, et merke du vet posisjonen til).');
    draw();
  };
  $('imageUndo').onclick = () => { marks.pop(); draw(); };
  $('imageRead').onclick = read;
  $('imageClose').onclick = () => { pdf = null; close(); };
  $('imageNext').onclick = async () => {
    const doc = pdf.doc, page = (pdf.page % doc.numPages) + 1;
    pdf = { doc, page };
    await load(await pdfPage(doc, page));
    note(`Side ${page} av ${doc.numPages}. Trykk på merkene i rundingsrekkefølge, og så «Juster mot kartet».`);
  };
  $('imageDone').onclick = () => {
    const usable = marks.filter(m => m.lat != null);
    const point = m => ({ lat: m.lat, lon: m.lon, name: m.name, side: m.side });
    const byName = name => usable.find(m => m.name.trim().toLowerCase() === name.trim().toLowerCase());
    const list = courses.map(c => ({
      name: c.name,
      points: c.sequence.filter(s => byName(s.mark)).map(s => ({ ...point(byName(s.mark)), ...(s.side !== 'unknown' && { side: s.side }) })),
      missing: c.sequence.filter(s => !byName(s.mark)).map(s => s.mark),
    }));
    const warning = usable.some(m => m.source === 'estimated') ? 'Posisjonene er anslått fra bildet og kan være mange hundre meter feil.' : '';
    showFound({ marks: usable.map(point), courses: list }, warning);
  };
  $('imageFile').onchange = e => { const file = e.target.files[0]; e.target.value = ''; pdf = null; if (file) load(file).catch(err => { console.error(err); alert('Kunne ikke åpne filen.'); }); };
  document.addEventListener('paste', e => {
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    document.querySelector('nav [data-go="bane"]').click();
    pdf = null;
    load(item.getAsFile()).catch(() => alert('Kunne ikke åpne bildet.'));
  });
}
