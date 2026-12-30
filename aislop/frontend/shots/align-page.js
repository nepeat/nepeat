/* global document, getComputedStyle, Node */
(() => {
  const findings = [];
  const seen = new Set();
  const round = (value) => Math.round(value * 10) / 10;
  const middle = (box) => (box.top + box.bottom) / 2;
  const styles = new Map();
  const style = (node) => {
    let found = styles.get(node);
    if (!found) styles.set(node, found = getComputedStyle(node));
    return found;
  };

  const name = (node) => {
    const own = [...node.classList].slice(0, 3).map(one => '.' + one).join('');
    return node.tagName.toLowerCase() + own;
  };
  const path = (node) => {
    const names = [];
    for (let at = node; at && at !== document.body && names.length < 4; at = at.parentElement) names.unshift(name(at));
    return names.join(' > ');
  };
  const says = (node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28);
  const report = (kind, node, detail) => {
    const where = path(node);
    if (seen.has(kind + where)) return;
    seen.add(kind + where);
    findings.push({ kind, where, detail });
  };

  const drawn = (node) => {
    if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const box = node.getBoundingClientRect();
    return box.width > 1.5 && box.height > 1.5 && style(node).clipPath === 'none';
  };
  const filled = (node) => {
    const { backgroundColor, backgroundImage, borderTopWidth, borderLeftWidth, borderLeftColor, boxShadow } = style(node);
    return !/, 0\)$|^transparent$/.test(backgroundColor) || backgroundImage !== 'none' || boxShadow !== 'none'
      || parseFloat(borderTopWidth) > 0 && parseFloat(borderLeftWidth) > 0 && !/, 0\)$|^transparent$/.test(borderLeftColor);
  };
  const control = (node) => node.matches('button, input, select, textarea, .button');
  const picture = (node) => node.matches('svg, img, canvas, video');

  /* The lines of text directly in an element. A box around it, like a chip, is measured by itself. */
  const lines = (node) => [...node.childNodes].flatMap(child => {
    if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) return [];
    const range = document.createRange();
    const text = child.textContent;
    range.setStart(child, text.length - text.trimStart().length);
    range.setEnd(child, text.trimEnd().length);
    return [...range.getClientRects()].filter(box => box.width > 1);
  });

  /* What the eye takes as the edge: letters, a picture, or a box with a colour or a border. */
  const ink = (node) => {
    if (!drawn(node)) return;
    if (picture(node) || filled(node) || node.matches('input, select, textarea, progress')) return node.getBoundingClientRect();
    const parts = [...lines(node), ...[...node.children].flatMap(child => ink(child) ?? [])];
    if (!parts.length) return;
    return {
      left: Math.min(...parts.map(p => p.left)), right: Math.max(...parts.map(p => p.right)),
      top: Math.min(...parts.map(p => p.top)), bottom: Math.max(...parts.map(p => p.bottom)),
    };
  };
  const texts = (node) => {
    if (!drawn(node) || picture(node)) return [];
    const [box] = lines(node);
    return box ? [{ node, box }] : [...node.children].flatMap(child => texts(child).slice(0, 1)).slice(0, 1);
  };
  const pen = document.createElement('canvas').getContext('2d');
  const baseline = ({ node, box }) => {
    // The shorthand can be empty, so the font is put together from its parts.
    const { fontStyle, fontWeight, fontSize, fontFamily } = style(node);
    pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText('x');
    return middle(box) + (up - down) / 2;
  };

  const open = [...document.querySelectorAll('dialog:modal')].at(-1);
  const root = open ?? document.body;
  for (const node of [root, ...root.querySelectorAll('*')]) {
    if (node.closest('svg, canvas') || !drawn(node)) continue;
    const display = style(node).display;
    const children = [...node.children].filter(child => drawn(child) && !['fixed', 'absolute'].includes(style(child).position));
    const parts = children.flatMap(child => {
      const box = ink(child);
      return box ? [{ node: child, box }] : [];
    });

    if (/block|grid|flex|list-item|table/.test(display)) {
      for (let i = 1; i < parts.length; i++) {
        const [a, b] = [parts[i - 1], parts[i]];
        if (b.box.top < a.box.bottom - 2) continue;
        const below = b.box.top - a.box.bottom;
        if (control(a.node) && control(b.node) && filled(a.node) && filled(b.node) && below > 0.5 && below < 5.5) {
          report('close', b.node, `${round(below)} px below "${says(a.node)}", "${says(b.node)}"`);
        }
        const left = b.box.left - a.box.left;
        if (Math.abs(left) >= 1 && Math.abs(left) <= 6.5) {
          report('left edge', b.node, `${round(left)} px from ${name(a.node)} above, "${says(a.node)}" / "${says(b.node)}"`);
        }
        const solid = (part) => filled(part.node) || part.node.matches('input, select, textarea');
        const right = b.box.right - a.box.right;
        if (solid(a) && solid(b) && Math.abs(right) >= 1 && Math.abs(right) <= 6.5) {
          report('right edge', b.node, `${round(right)} px from ${name(a.node)} above, "${says(a.node)}" / "${says(b.node)}"`);
        }
      }
    }

    for (let i = 1; i < parts.length; i++) {
      const [a, b] = [parts[i - 1], parts[i]];
      const apart = b.box.left - a.box.right;
      if (apart < -1 || b.box.top >= a.box.bottom - 2 || a.box.top >= b.box.bottom - 2) continue;
      const pair = `"${says(a.node)}" / "${says(b.node)}"`;
      if (control(a.node) && control(b.node)) {
        const size = (one) => one.getBoundingClientRect();
        const height = size(b.node).height - size(a.node).height;
        const small = (one) => one.matches('[type=checkbox], [type=radio], [type=range]');
        if (Math.abs(height) > 0.6 && !small(a.node) && !small(b.node)) report('heights', b.node, `${round(size(a.node).height)} and ${round(size(b.node).height)} px, ${pair}`);
        if (apart > 0.5 && apart < 5.5 && filled(a.node) && filled(b.node)) report('close', b.node, `${round(apart)} px between ${pair}`);
      }
      const mark = [a, b].find(one => picture(one.node) || one.node.matches('[type=checkbox], [type=radio]'));
      const other = mark === a ? b : a;
      if (mark && mark.box.bottom - mark.box.top < 40) {
        const [text] = texts(other.node);
        const many = other.box.bottom - other.box.top > 34;
        if (text) {
          const off = middle(mark.box) - middle(text.box);
          const whole = middle(mark.box) - middle(other.box);
          const least = many && Math.abs(whole) < Math.abs(off) ? whole : off;
          if (Math.abs(least) > 1) {
            report(mark.node.matches('input') ? 'checkbox' : 'icon', mark.node, `${round(least)} px below the middle of "${says(other.node)}"`);
          }
        }
      }
      const [first] = texts(a.node);
      const [second] = texts(b.node);
      if (first && second && !filled(a.node) && !filled(b.node)) {
        const off = baseline(second) - baseline(first);
        if (Math.abs(off) > 0.8 && Math.abs(off) <= 6) report('baseline', b.node, `${round(off)} px, ${pair}`);
      }
    }

    const rows = new Set(lines(node).map(line => Math.round(line.top)));
    if (control(node) && rows.size > 1) report('wrapped', node, `"${says(node)}"`);

    if ((filled(node) && node !== document.body && !control(node) || node.matches('dialog')) && parts.length) {
      const box = node.getBoundingClientRect();
      if (box.width > 120 && box.height > 60 && node.scrollHeight <= node.clientHeight + 1 && style(node).position !== 'sticky') {
        const all = [...parts.map(part => part.box), ...lines(node)];
        const edges = {
          top: Math.min(...all.map(p => p.top)) - box.top, right: box.right - Math.max(...children.map(c => c.getBoundingClientRect().right)),
          bottom: box.bottom - Math.max(...all.map(p => p.bottom)), left: Math.min(...all.map(p => p.left)) - box.left,
        };
        const values = Object.values(edges);
        if (Math.min(...values) > 2 && Math.max(edges.top, edges.bottom, edges.left) - Math.min(edges.top, edges.bottom, edges.left) > 4) {
          report('padding', node, Object.entries(edges).map(([side, value]) => `${side} ${round(value)}`).join(', '));
        }
      }
    }

    if (children.length > 1 && node.matches('ul, ol, tbody, dl, [role=list]')) {
      const columns = new Map();
      for (const row of children) {
        const counts = new Map();
        for (const cell of [row, ...row.querySelectorAll('*')]) {
          const [line] = lines(cell);
          if (!line || !/^[^a-z]{0,2}\d[\d.,: ]*[^a-z]{0,2}$/i.test(cell.textContent.trim()) || !drawn(cell)) continue;
          const key = name(cell.parentElement) + ' > ' + name(cell);
          const nth = (counts.get(key) ?? 0) + 1;
          counts.set(key, nth);
          columns.set(key + nth, [...columns.get(key + nth) ?? [], { node: cell, box: line }]);
        }
      }
      for (const cells of columns.values()) {
        const rights = cells.map(cell => cell.box.right);
        const spread = Math.max(...rights) - Math.min(...rights);
        const middles = cells.map(cell => (cell.box.left + cell.box.right) / 2);
        if (cells.length > 1 && spread > 1 && spread < 40 && Math.max(...middles) - Math.min(...middles) > 1) {
          report('numbers', cells[0].node, `right edges ${round(spread)} px apart, ${cells.slice(0, 4).map(cell => says(cell.node)).join(' / ')}`);
        }
      }
    }
  }
  return findings;
})();
