import type { Key, Place } from '../../src/shared/types.js';
import { money } from '../../src/client/rules.js';
import { figures, gradients, languages, marks, paragraphs, scenes, senders } from './artwork.js';
import type { Sample } from './fixtures.js';

const date = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const ink = '#1d2426';
const gray = '#5a6669';
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function svg(content: string, pages = 1) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="850" height="${1100 * pages}" viewBox="0 0 850 ${1100 * pages}">
    <rect width="100%" height="100%" fill="white"/>${content}</svg>`;
}

type Spot = { key: Key | 'inside'; place: Place; value?: string };
interface Style {
  fill?: string;
  weight?: number;
  anchor?: 'start' | 'middle' | 'end';
  font?: string;
  max?: number;
  key?: Spot['key'];
  value?: string;
}

/** Where each letter begins when a line is as wide as `text` makes it, and where the last one ends. */
function edges(text: string) {
  let at = 0;
  const ends = Array.from(text, letter => at += /[irlt.,' ]/.test(letter) ? .28 : .59);
  return [0, ...ends.map(end => end / at)];
}

export function draw(doc: Sample, n: number, edition = 0) {
  const p = doc.paper;
  const from = p.from ? senders[p.from] : { name: '', color: ink, address: '', mark: '' };
  const { color } = from;
  const out: string[] = [];
  const spots: Spot[] = [];
  const lines: { text: string; quad: number[][]; edges: number[]; sure: number; row: number }[] = [];
  let row = 0, baseline = NaN;
  function mark(key: Spot['key'], x: number, y: number, w: number, h: number, value?: string) {
    spots.push({ key, value, place: { page: n, box: [x / 850, y / 1100, w / 850, h / 1100] } });
  }
  function text(x: number, y: number, s: string, size = 21, style: Style = {}) {
    if (!s) return;
    const { fill = ink, weight = 400, anchor = 'start', font = 'serif', max = 690, key, value } = style;
    const width = Math.min(max, size * s.replace(/[irlt.,' ]/g, '').length * .31 + size * s.length * .28);
    const left = (x - (anchor === 'end' ? width : anchor === 'middle' ? width / 2 : 0)) / 850;
    const right = left + width / 850, top = (y - size) / 1100, bottom = (y + .28 * size) / 1100;
    if (lines.length && Math.abs(y - baseline) > size / 2) row++;
    baseline = y;
    lines.push({ text: s, quad: [[left, top], [right, top], [right, bottom], [left, bottom]], edges: edges(s), sure: /^(Cumin|Pain relief)/.test(s) ? .88 : 1, row });
    out.push(`<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" textLength="${width}" lengthAdjust="spacingAndGlyphs">${escape(s)}</text>`);
    if (key) mark(key, x - (anchor === 'end' ? width : anchor === 'middle' ? width / 2 : 0) - 7,
      y - size * .94, width + 14, size * 1.28, value ?? s);
  }
  const sans = (x: number, y: number, s: string, size: number, style: Style = {}) =>
    text(x, y, s, size, { font: 'sans-serif', weight: 700, ...style });
  const line = (x: number, y: number, end: number, stroke = '#c9cfd0', width = 1.5) =>
    out.push(`<path d="M${x} ${y}H${end}" stroke="${stroke}" stroke-width="${width}"/>`);
  function flow(y: number, s: string, size = 20, x = 90, style: Style = {}) {
    let row = '';
    for (const word of s.split(' ')) {
      if (row && (row.length + 1 + word.length) * size * .51 > 760 - x) {
        text(x, y, row, size, { max: 760 - x, ...style });
        row = '';
        y += size * 1.45;
      }
      row += (row ? ' ' : '') + word;
    }
    text(x, y, row, size, { max: 760 - x, ...style });
    return y + size * 1.45;
  }
  const logo = (x: number, y: number, scale = 1) =>
    out.push(`<path transform="translate(${x} ${y}) scale(${scale})" d="${marks[from.mark]}" fill="${color}" fill-rule="evenodd"/>`);
  const figure = (name: keyof typeof figures, y: number, scale: number) =>
    out.push(`<g transform="translate(${425 - 150 * scale} ${y}) scale(${scale})" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">${figures[name]}</g>`);
  const right = { anchor: 'end' } as const;
  const center = { anchor: 'middle' } as const;
  const printedDate = doc.date ? date.format(new Date(doc.date)) : '';
  const pageCount = doc.editions?.[edition]?.pages ?? doc.pages;
  const footer = () => sans(425, 1050, `Page ${n} of ${pageCount}`, 16, { ...center, fill: gray, weight: 400 });

  if (p.tpl === 'manual' || p.tpl === 'datasheet') {
    const version = doc.editions?.[edition];
    const language = version?.language ?? 'en';
    const { heads, rows } = languages[language];
    const model = p.tpl === 'manual' ? p.model : p.part;
    if (n > 1) {
      const inside = language === 'en' && doc.inside?.find(row => row.page === n);
      const chapter = language === 'en' && doc.chapters?.find(([, page]) => page === n);
      const head = (inside && inside.head) || (chapter && chapter[0]) || heads[n % heads.length]!;
      sans(90, 84, `${from.name} ${model}`, 19, { fill: color });
      sans(760, 84, head, 19, { ...right, fill: gray, weight: 400 });
      line(90, 104, 760, color, 2);
      sans(90, 186, head, 42);
      let y = 244;
      if (inside) {
        y = flow(y, inside.text, 25, 90, { weight: 600, key: 'inside' }) + 22;
        inside.steps.forEach((step, i) => {
          sans(90, y, `${i + 1}.`, 25, { fill: color });
          y = flow(y, step, 23, 130) + 14;
        });
      } else {
        for (let i = 0; y < (n % 3 === 0 ? 570 : 900); i++) y = flow(y, rows[(n + i) % rows.length]!, 22) + 20;
      }
      if (y < 760) {
        out.push(`<rect x="90" y="${y}" width="670" height="${990 - y}" rx="8" fill="#f0f3f3"/>`);
        figure(p.figure, y + 20, Math.min(.95, (950 - y) / 350));
      }
      sans(n % 2 ? 760 : 90, 1050, String(n), 22, { fill: color, ...(n % 2 ? right : {}) });
    } else if (p.tpl === 'datasheet') {
      logo(70, 60);
      sans(150, 105, from.name, 36, { fill: color, key: 'sender' });
      sans(70, 240, p.part, 92, { key: 'model' });
      sans(70, 292, p.what, 36, { fill: gray, key: 'title' });
      line(70, 330, 780, color, 8);
      figure(p.figure, 380, 1.05);
      p.table.forEach(([label, value], i) => {
        line(70, 724 + i * 52, 780);
        sans(70, 760 + i * 52, label, 28);
        sans(780, 760 + i * 52, value, 28, { ...right, weight: 400 });
      });
    } else if (p.photo) {
      out.push(gradients, scenes[p.photo]);
      text(70, 890, model, 84, { weight: 600, key: 'model' });
      const title = { en: p.cover, de: 'Bedienungsanleitung', es: 'Manual de usuario' }[language];
      sans(70, 946, title, 34, { fill: gray, key: 'title', weight: 500 });
      sans(780, 890, from.name, 46, { ...right, key: 'sender', max: 395 });
      for (let x = 70, i = 0; i < 34; i++) {
        const w = [3, 6, 3, 9, 4][i * 7 % 5]!;
        out.push(`<rect x="${x}" y="990" width="${w}" height="50" fill="${ink}"/>`);
        x += w + [3, 5, 4][i % 3]!;
      }
      sans(780, 1034, version?.name ?? 'English', 24, { ...right, fill: gray, weight: 400 });
    } else {
      sans(70, 100, from.name, 24, { key: 'sender' });
      sans(780, 100, model, 24, { ...right, key: 'model' });
      line(70, 122, 780, ink);
      text(70, 190, `${p.cover} ${model}`, 34, { weight: 600, key: 'title' });
      let y = 240;
      for (const [chapter, page] of doc.chapters ?? []) {
        text(70, y, chapter, 19);
        text(780, y, String(page), 19, right);
        y += 28;
      }
      for (let i = 0; y < 920; i++) {
        text(70, y + 20, heads[i % heads.length]!, 21, { weight: 600 });
        y = flow(y + 50, rows[i % rows.length]!, 18, 70) + 14;
      }
      footer();
    }
  } else if (p.tpl === 'note') {
    out.push('<rect width="850" height="1100" fill="#fdf6d8"/><path d="M110 0v1100" stroke="#e2a3a0" stroke-width="2"/>');
    for (let y = 190; y < 1060; y += 72) line(0, y, 850, '#b9cfdb', 2);
    p.lines.forEach((s, i) => text(140, 180 + i * 72, s, 56, { font: 'cursive', fill: '#23407a', max: 655 }));
  } else if (p.tpl === 'photo') {
    out.push('<rect width="850" height="1100" fill="#7d93a3"/><path d="M0 620h850v480H0z" fill="#b5483f"/><path d="M0 700h850M0 800h850M0 900h850M0 1000h850" stroke="#efd9b0" stroke-width="22"/><ellipse cx="450" cy="700" rx="300" ry="170" fill="#f6f1e7"/><path d="M430 540c110-30 250 10 300 120-90 40-230 0-300-120z" fill="#d9873c"/><path d="M560 850c90 30 200-40 190-150-60 60-120 80-190 150z" fill="#2f2a28"/><circle cx="235" cy="640" r="125" fill="#f6f1e7"/><path d="M130 575l-10-125 95 65z" fill="#2f2a28"/><path d="M265 515l95-55-5 120z" fill="#d9873c"/><path d="M185 655q22 20 44 0M255 655q22 20 44 0M232 700q10 12 20 0" stroke="#2f2a28" stroke-width="7" fill="none" stroke-linecap="round"/>');
  } else if (p.tpl === 'recipe') {
    out.push('<rect width="850" height="1100" fill="#fbf7ee"/>');
    if (n === 1) {
      out.push('<rect width="850" height="470" fill="#b9793a"/><ellipse cx="425" cy="270" rx="270" ry="130" fill="#8a5224"/><ellipse cx="425" cy="250" rx="262" ry="118" fill="#c98d4c"/><path d="M270 220c60-34 90-34 130-10M400 200c60-24 100-20 150 10M330 280c60-30 120-30 180 0" stroke="#f3dcb5" stroke-width="14" fill="none" stroke-linecap="round"/>');
      text(70, 580, p.cover, 82, { weight: 600, key: 'title' });
      sans(70, 636, p.under, 32, { fill: gray });
      line(70, 676, 780, '#a4501c', 4);
      p.items.forEach((item, i) => text(70, 740 + i * 56, item, 34));
    } else {
      let y = 150;
      p.steps.forEach((step, i) => {
        sans(90, y, String(i + 1), 60, { fill: '#a4501c' });
        y = flow(y, step, 28, 160) + 50;
      });
    }
  } else if (p.tpl === 'receipt') {
    out.push(`<rect width="850" height="1100" fill="#b9ad9c"/><rect x="130" y="${n === 1 ? 24 : -48}" width="590" height="1100" fill="#fdfdfb"/>`);
    if (n === 1) {
      sans(425, 92, from.name.toUpperCase(), 38, { ...center, key: 'sender', value: from.name });
      sans(425, 126, from.address, 20, { ...center, weight: 400 });
      sans(165, 172, printedDate, 22, { key: 'date', value: doc.date });
      sans(685, 172, '10:42', 22, right);
    }
    let y = n === 1 ? 220 : 50;
    p.items.forEach(([name, amount, quantity, unread], i) => {
      if ((i < 22 ? 1 : 2) !== n) return;
      sans(165, y, name, 24, { max: quantity ? 244 : 405, weight: 600 });
      if (quantity) sans(585, y, quantity, 20, { ...right, fill: gray, weight: 400, max: 168 });
      if (unread) {
        out.push(`<path d="M589 ${y - 30}l108 -6 8 20 -14 24 -100 6 -12 -22z" fill="#d9d4ca"/><path d="M593 ${y - 8}l104 -12m-100 26l96 -10" stroke="#a79f92" stroke-width="3"/>`);
      } else sans(685, y, amount, 24, right);
      mark(`line:${i}`, 151, y - 27, 548, 38);
      y += 39.5;
    });
    if (n === 2) {
      line(165, y - 10, 685, ink, 2);
      y += 30;
      p.sums?.forEach(([name, amount], i) => {
        sans(165, y, name, 24, { weight: 500 });
        sans(685, y, amount, 24, right);
        mark(`line:${p.items.length + i}`, 151, y - 27, 548, 38);
        y += 42;
      });
      sans(165, y, 'Total', 34);
      sans(685, y, `$${p.total}`, 34, right);
      mark('amount', 151, y - 36, 548, 48);
      sans(425, y + 66, 'VISA 4410   APPROVED', 20, center);
      sans(425, y + 98, 'Thank you!', 22, center);
    }
  } else if (n > 1) {
    sans(90, 90, from.name, 18, { fill: color });
    sans(760, 90, doc.title, 18, { ...right, fill: gray, max: 380 });
    line(90, 108, 760);
    for (let y = 170, i = 0; y < 875; i++) {
      if (i % 2 === 0) {
        sans(90, y, `${n - 1}.${i / 2 + 1}  ${['General', 'Dates and notice', 'Payment', 'Your rights', 'Records'][(i / 2 + n) % 5]}`, 21);
        y += 34;
      }
      y = flow(y, paragraphs[(i + n * 2) % paragraphs.length]!, 19) + 20;
    }
    footer();
  } else if (p.tpl === 'certificate') {
    out.push(`<rect x="44" y="44" width="762" height="1012" fill="none" stroke="${color}" stroke-width="5"/><rect x="58" y="58" width="734" height="984" fill="none" stroke="${color}" stroke-width="1.5"/>`);
    logo(380, 110, 1.5);
    sans(425, 256, from.name, 28, { ...center, fill: color, key: 'sender' });
    text(425, 336, p.subject, 42, { ...center, weight: 600, key: 'title' });
    text(425, 440, p.who, 32, center);
    sans(425, 484, p.about, 21, { ...center, fill: gray, weight: 400 });
    line(240, 520, 610);
    const y = flow(576, doc.summary, 21, 140);
    flow(y + 20, paragraphs[4]!, 19, 140);
    text(140, 930, printedDate, 22, { key: 'date', value: doc.date });
    line(140, 944, 330, ink);
    out.push('<path d="M520 926c18-40 30-34 24-6s18 8 30-14 18 2 14 14 24-4 40-18-6 22 12 16 30-22 52-16" fill="none" stroke="#23407a" stroke-width="3"/>');
    line(510, 944, 710, ink);
  } else {
    logo(80, 62);
    sans(160, 107, from.name, 36, { fill: color, key: 'sender', max: 395 });
    from.address.split(', ').forEach((part, i) => sans(770, 88 + i * 24, part, 18, { ...right, weight: 400, fill: gray, max: 198 }));
    line(80, 146, 770, color, 3);
    const top = p.tpl === 'form' ? 306 : 212;
    ['Robin Vale', '18 Juniper Court, Apt 4B', 'Port Ellery'].forEach((part, i) => text(90, top + i * 27, part, 20));
    if (p.tpl === 'bill') {
      sans(770, 214, p.word ?? 'INVOICE', 40, { ...right, key: 'kind', value: doc.kind });
      if (doc.number) sans(770, 328, doc.number, 24, { ...right, key: 'number' });
      if (p.behalf) {
        sans(90, 330, 'For services by', 18, { weight: 400, fill: gray });
        text(90, 362, p.behalf, 27, { weight: 600, key: 'sender' });
        text(90, 392, `Patient: ${p.forWhom}`, 20);
      }
      p.meta?.forEach(([name, value], i) => {
        const y = (p.behalf ? 298 : 262) + 32 * i;
        sans(590, y, name, 19, { ...right, weight: 400, fill: gray });
        text(770, y, p.stain ? value : date.format(new Date(value)), 20,
          { ...right, key: name === 'Due' ? 'due' : 'date', value: p.stain ? doc.date : value });
      });
      if (p.stain) out.push('<g fill="#8a5a2b"><path opacity=".5" d="M596 236c30-26 96-30 140-12 40 16 58 50 34 74-30 28-118 34-160 12-34-18-40-52-14-74z"/><path opacity=".45" d="M612 244c36-20 88-20 122-4 30 14 42 38 22 56-28 22-104 24-140 6-26-14-28-42-4-58z"/><circle cx="566" cy="318" r="9" opacity=".45"/></g>');
      let y = p.behalf ? 500 : 440;
      text(90, y - 52, p.head ?? doc.title, 28, { weight: 600, key: 'title' });
      line(90, y - 26, 770, ink, 2);
      [...p.items, ...p.sums ?? []].forEach(([name, amount, quantity], i) => {
        text(90, y + 8, name);
        if (quantity) sans(600, y + 8, quantity, 18, { ...right, fill: gray, weight: 400 });
        text(770, y + 8, amount, 21, right);
        line(90, y + 24, 770);
        mark(`line:${i}`, 80, y - 16, 700, 38);
        y += 46;
      });
      sans(90, y + 22, 'Total', 26);
      sans(770, y + 22, (doc.currency === 'EUR' ? '€' : doc.currency === 'JPY' ? '¥' : '$') + p.total, 26, right);
      mark('amount', 80, y - 8, 700, 44);
      y = flow(y + 100, paragraphs[doc.currency ? 4 : 3]!, 18, 90, { fill: gray });
      out.push(`<rect x="90" y="${y + 40}" width="680" height="120" fill="none" stroke="#8b989b" stroke-width="2" stroke-dasharray="8 7"/>`);
      sans(116, y + 84, `Pay to ${from.name}`, 21);
      sans(116, y + 116, from.address, 19, { weight: 400, fill: gray });
    } else if (p.tpl === 'payment') {
      sans(90, 380, doc.title, 40, { key: 'title' });
      sans(90, 464, money(doc.amount!), 54, { fill: color, key: 'amount', value: doc.amount });
      line(90, 506, 760, color, 3);
      sans(90, 568, 'Posted', 24, { fill: gray });
      text(760, 568, printedDate, 24, { ...right, key: 'date', value: doc.date });
      flow(660, doc.summary, 24);
    } else if (p.tpl === 'paystub') {
      sans(770, 214, 'PAYSTUB', 32, { ...right, key: 'kind', value: doc.kind });
      text(770, 253, printedDate, 21, { ...right, key: 'date', value: doc.date });
      sans(90, 340, doc.title, 28, { key: 'title' });
      text(770, 340, `${p.data.start} to ${p.data.end}`, 21, right);
      ['Hours', 'Rate', 'Current', 'Year to date'].forEach((s, i) => sans(380 + 130 * i, 405, s, 17, { ...right, fill: gray }));
      p.data.rows.forEach(({ name, hours, rate, current, ytd }, i) => {
        const y = 448 + i * 43;
        line(90, y - 30, 770);
        text(90, y, name, 20);
        [hours, rate, current?.slice(3), ytd?.slice(3)].forEach((s, j) => text(380 + 130 * j, y, s ?? '', 20, right));
      });
      line(90, 840, 770, color, 3);
      sans(90, 891, 'Gross', 23);
      sans(770, 891, p.gross, 23, { ...right, key: 'gross' });
      sans(90, 940, 'Net', 23);
      sans(770, 940, doc.amount!, 23, { ...right, key: 'amount' });
    } else if (p.tpl === 'form') {
      sans(90, 206, p.subject, 30, { key: 'title' });
      sans(770, 206, p.year, 44, right);
      text(90, 240, printedDate, 18, { key: 'date', value: doc.date });
      p.boxes.forEach(([name, value], i) => {
        const x = 90 + i % 2 * 340;
        const y = 380 + Math.floor(i / 2) * 96;
        out.push(`<rect x="${x}" y="${y}" width="340" height="96" fill="none" stroke="${ink}" stroke-width="2"/>`);
        sans(x + 14, y + 28, name, 18, { weight: 400, fill: gray });
        text(x + 326, y + 74, value, 26, { ...right, weight: 600 });
      });
      flow(430 + Math.ceil(p.boxes.length / 2) * 96, paragraphs[4]!, 18);
    } else if ('subject' in p) {
      text(760, 222, printedDate, 20, { ...right, key: 'date', value: doc.date });
      text(90, 372, p.subject, 28, { weight: 600, key: 'title', max: 525 });
      let y = 428;
      if (p.tpl === 'statement') {
        sans(770, 372, 'STATEMENT', 20, { ...right, fill: gray, key: 'kind', value: doc.kind });
        for (const [day, what, amount] of p.rows) {
          text(90, y, day, 20, { fill: gray });
          text(day ? 190 : 90, y, what);
          text(770, y, amount, 21, right);
          line(90, y + 16, 770);
          y += 48;
        }
      } else if (p.tpl === 'letter') text(90, y, 'Dear Robin Vale,');
      y = flow(y + 44, doc.summary) + 18;
      for (let i = 0; y < (p.tpl === 'letter' ? 790 : 915); i++) y = flow(y, paragraphs[(i + doc.id.length) % paragraphs.length]!) + 18;
      if (p.tpl === 'letter') {
        text(90, y + 10, 'Sincerely,');
        out.push(`<path d="M96 ${y + 62}c18-40 30-34 24-6s18 8 30-14 18 2 14 14 24-4 40-18-6 22 12 16 40-22 62-16" fill="none" stroke="#23407a" stroke-width="3"/>`);
        text(90, y + 104, from.name);
      }
    }
    footer();
  }
  return { svg: svg(out.join('')), spots, lines };
}
