import { createCanvas } from '@napi-rs/canvas';

const items = [
  'FENNEL BULB', 'LEMONS', 'ROSEMARY BUNCH', 'RICE FLOUR', 'BROWN SUGAR', 'BREAD YEAST',
  'MANGO SORBET', 'CASHEWS', 'SHALLOTS', 'TOMATO PASTE', 'CURRY LEAVES', 'MUSTARD SEEDS',
  'OAT MILK', 'PUMPKIN SEEDS', 'SPICED TEA', 'FIG JAM', 'RYE LOAF', 'SEA SALT',
  'RED PEPPERS', 'CARROTS', 'CRISP APPLES', 'SOUR CHERRIES', 'TORTILLAS', 'CUMIN SEEDS',
  'PLUMS', 'GINGER ROOT', 'HERB MIX', 'GARLIC', 'PEARS', 'CABBAGE', 'MIXED NUTS',
  'APPLE CIDER', 'DRIED MUSHROOMS', 'STRAWBERRIES', 'SMOKED TOFU', 'RED LENTILS',
  'WHITE BEANS', 'GREEN OLIVES', 'DARK CHOCOLATE', 'OAT BISCUITS', 'SODA WATER',
  'TANGERINES', 'CINNAMON STICKS', 'PEACHES', 'HONEY', 'PIE CRUST', 'WALNUTS', 'PARSLEY',
];

export function receiptPhotos() {
  const paper = createCanvas(940, 4380);
  const print = paper.getContext('2d');
  print.fillStyle = '#f5f1e9';
  print.fillRect(0, 0, paper.width, paper.height);
  print.fillStyle = '#2b2529';
  print.font = 'bold 78px monospace';
  print.textAlign = 'center';
  print.fillText('NORTH PIER', 470, 145);
  print.font = '44px monospace';
  print.fillText('MARKET  /  STORE 07', 470, 218);
  print.fillText('2026-06-17   11:39   TILL 4', 470, 320);
  print.fillText('------------------------------', 470, 390);
  print.textAlign = 'left';
  let total = 0;
  const amount = (cents: number) => (cents / 100).toFixed(2).padStart(6);
  for (const [i, name] of items.entries()) {
    const price = 98 + i * 127 % 785;
    total += price;
    print.fillText(`${3103 + i * 47}  ${name.padEnd(17)}${amount(price)}`, 72, 465 + i * 67);
  }
  print.fillText('------------------------------', 72, 3690);
  print.font = 'bold 54px monospace';
  print.fillText(`TOTAL             ${amount(total)}`, 72, 3790);
  print.font = '44px monospace';
  print.fillText(`CASH      300.00  CHANGE ${amount(30000 - total)}`, 72, 3890);
  for (let x = 135; x < 805; x += 12) print.fillRect(x, 4000, 3 + x * 7 % 11, 130);
  print.textAlign = 'center';
  print.fillText('THANK YOU', 470, 4260);
  for (const [y, slope] of [[745, .08], [1695, -.05], [2290, .022], [3450, -.064]] as const) {
    const crease = print.createLinearGradient(0, y - 76, -152 * slope, y + 76);
    for (const [at, color] of [[0, '#604e4200'], [.44, '#604e4230'], [.5, '#604e4260'], [.55, '#ffffffa6'], [1, '#ffffff00']] as const) {
      crease.addColorStop(at, color);
    }
    print.fillStyle = crease;
    print.fillRect(0, y - 190, 940, 380);
  }
  const shade = print.createLinearGradient(0, 0, 940, 0);
  ['#59374a44', '#664c4b10', '#ffffff20', '#62514d22', '#fff6ef00', '#b540701e'].forEach((c, i) => shade.addColorStop(i / 5, c));
  print.fillStyle = shade;
  print.fillRect(0, 0, 940, 4380);

  return [-135, 1190, 2510].map((start, i) => {
    const canvas = createCanvas(1500, 2000);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#666967';
    ctx.fillRect(0, 0, 1500, 2000);
    ctx.save();
    ctx.rotate(-.07);
    for (let y = -start - 600; y < 2250; y += 610) {
      for (const [n, color] of ['#34373a', '#a5adb0', '#434947', '#939a9a', '#454743', '#757672'].entries()) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(-195 + 8 * n, y + 8 * n, 442 - n * 16, 590 - n * 16, 68 - n * 7);
        ctx.fill();
      }
    }
    ctx.restore();
    for (let y = -350; y < 2400; y += 230) {
      const film = ctx.createLinearGradient(1150, y, 1210, y + 230);
      ['#da699d', '#ffacd7', '#c74179', '#ff94bf', '#e476a9'].forEach((c, j) => film.addColorStop(j / 4, c));
      ctx.fillStyle = film;
      ctx.beginPath();
      ctx.moveTo(850, y);
      ctx.lineTo(1540, y - 120);
      ctx.lineTo(1540, y + 120);
      ctx.lineTo(850, y + 270);
      ctx.fill();
    }
    ctx.translate(750 + 24 * Math.sin(i * 5), 1000);
    ctx.rotate([-.029, .021, -.014][i]!);
    ctx.translate(0, -1000 - start);
    for (let y = 0; y < 4380; y += 4) {
      const w = 950 + (i - 1) * (y - start - 1000) * .03;
      const x = -w / 2 + 4 * Math.sin(y / 104);
      ctx.fillStyle = '#281c2677';
      ctx.fillRect(x - 16, y + 14, w, 4);
      ctx.drawImage(paper, 0, y, 940, 4, x, y, w, 4);
    }
    return { name: `North Pier ${i + 1}.jpg`, mimeType: 'image/jpeg', buffer: canvas.toBuffer('image/jpeg', 92) };
  });
}
