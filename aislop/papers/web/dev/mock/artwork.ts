export const senders = {
  mossfoot: { name: 'Mossfoot Veterinary', color: '#2f6b46', mark: 'leaf', address: '7 Harrow Lane, Port Ellery' },
  cedarline: { name: 'Cedarline Billing', color: '#6a3f8c', mark: 'bars', address: 'PO Box 2218, Dunmoor' },
  quillmark: { name: 'Quillmark Insurance', color: '#0f5c7a', mark: 'shield', address: '400 Beacon Street, Dunmoor' },
  nutmeg: { name: 'Nutmeg Auto Repair', color: '#a4501c', mark: 'ring', address: '91 Tannery Road, Port Ellery' },
  corvid: { name: 'Corvid Motors', color: '#222a2e', mark: 'chevron', address: '1 Corvid Way, Easthollow' },
  vehicles: { name: 'State Vehicle Office', color: '#31456b', mark: 'seal', address: 'Capitol Annex, Dunmoor' },
  parking: { name: 'Port Ellery Parking', color: '#31456b', mark: 'ring', address: 'City Hall, Port Ellery' },
  tansy: { name: 'Tansy Credit Union', color: '#8a6a00', mark: 'flower', address: '12 Market Square, Port Ellery' },
  cloverline: { name: 'Cloverline Cards', color: '#156455', mark: 'flower', address: '85 Mulberry Lane, Port Ellery' },
  alderfinch: { name: 'Alderfinch Property', color: '#7a2f2a', mark: 'house', address: '3 Juniper Court, Port Ellery' },
  larkspur: { name: 'Larkspur Health Plan', color: '#2c4fa3', mark: 'flower', address: 'PO Box 900, Easthollow' },
  okafor: { name: 'Dr. Ines Okafor, Dentist', color: '#1c7480', mark: 'ring', address: '55 Mill Street, Port Ellery' },
  brightwater: { name: 'Brightwater Utilities', color: '#1565a8', mark: 'wave', address: '20 Pumphouse Road, Port Ellery' },
  pinecone: { name: 'Pinecone Internet', color: '#94531d', mark: 'cone', address: 'PO Box 71, Port Ellery' },
  meridew: { name: 'Meridew Appliances', color: '#b0342b', mark: 'bars', address: '610 Canal Street, Dunmoor' },
  fernhollow: { name: 'Fernhollow Labs', color: '#3c6e2d', mark: 'leaf', address: '88 Glasshouse Way, Easthollow' },
  tax: { name: 'Federal Tax Office', color: '#2b3336', mark: 'seal', address: 'Dunmoor Service Center' },
  halden: { name: 'Halden', color: '#1d5c63', mark: 'ring', address: 'Halden Works, Easthollow' },
  corbel: { name: 'Corbel Heating', color: '#a4461c', mark: 'cone', address: 'Corbel Heating, Dunmoor' },
  quarrel: { name: 'Quarrel', color: '#3b3f8f', mark: 'chevron', address: 'Quarrel Devices, Dunmoor' },
  tindle: { name: 'Tindle Components', color: '#2c6a3f', mark: 'seal', address: 'Tindle Components, Easthollow' },
  registry: { name: 'Port Ellery Registry', color: '#31456b', mark: 'seal', address: 'City Hall, Port Ellery' },
  oxbow: { name: 'Oxbow Outdoor', color: '#5d6b1f', mark: 'chevron', address: 'Oxbow Outdoor, Easthollow' },
  college: { name: 'Easthollow College', color: '#7a2f2a', mark: 'shield', address: 'College Green, Easthollow' },
  fennimore: { name: 'Fennimore Market', color: '#2f6b46', mark: 'leaf', address: '30 Orchard Street, Port Ellery' },
  linden: { name: 'Hotel Lindenhof', color: '#5b4a8a', mark: 'house', address: 'Lindengasse 9, Graz' },
  tanabe: { name: 'Tanabe Knives', color: '#8a2b2b', mark: 'seal', address: '4-2 Kajiya-cho, Sakai' },
};

export const marks: Record<string, string> = {
  leaf: 'M4 56C0 20 22 2 58 4 60 40 40 60 12 52 20 36 30 26 42 20 26 24 12 36 4 56z',
  bars: 'M4 34h14v22H4zM23 20h14v36H23zM42 4h14v52H42z',
  shield: 'M30 2l26 9v18c0 16-10 26-26 30C14 55 4 45 4 29V11zM30 14v32c9-3 14-9 14-19V19z',
  ring: 'M30 2a28 28 0 1 1 0 56 28 28 0 0 1 0-56zM30 16a14 14 0 1 0 0 28 14 14 0 0 0 0-28z',
  chevron: 'M2 40L30 6l28 34H42L30 25 18 40zM14 56l16-19 16 19z',
  seal: 'M30 1l7 7 10-2 3 10 9 5-4 9 4 9-9 5-3 10-10-2-7 7-7-7-10 2-3-10-9-5 4-9-4-9 9-5 3-10 10 2zM30 18a12 12 0 1 0 0 24 12 12 0 0 0 0-24z',
  flower: 'M30 27C16 24 16 4 30 4s14 20 0 23zM33 30c3-14 23-14 23 0s-20 14-23 0zM30 33c14 3 14 23 0 23s-14-20 0-23zM27 30c-3 14-23 14-23 0s20-14 23 0z',
  house: 'M30 4L2 28h8v28h40V28h8zM24 56V38h12v18z',
  wave: 'M2 22c10-12 18-12 28 0s18 12 28 0v12c-10 12-18 12-28 0s-18-12-28 0zM2 42c10-12 18-12 28 0s18 12 28 0v10c-10 12-18 12-28 0s-18-12-28 0z',
  cone: 'M30 2c14 10 20 22 20 32 0 14-9 24-20 24S10 48 10 34C10 24 16 12 30 2zM30 14L20 30h20zM16 38l14 14 14-14z',
};

export const figures = {
  book: '<path d="M150 60C110 30 60 24 10 30v230c50-6 100 0 140 30 40-30 90-36 140-30V30c-50-6-100 0-140 30zM150 60v230M46 84c26-2 48 2 70 12M46 130c26-2 48 2 70 12M46 176c26-2 48 2 70 12M254 84c-26-2-48 2-70 12M254 130c-26-2-48 2-70 12M254 176c-26-2-48 2-70 12"/>',
  washer: '<rect width="300" height="340" rx="16"/><path d="M0 70h300M24 36h90M250 36h24"/><circle cx="214" cy="36" r="14"/><circle cx="150" cy="200" r="96"/><circle cx="150" cy="200" r="70"/><path d="M92 216c30-26 50 18 84-6 14-10 24-10 42 0"/>',
  boiler: '<rect x="40" width="220" height="300" rx="14"/><path d="M40 220h220M80 300v50M130 300v50M180 300v50M230 300v50M150 60c34 36 40 58 40 78a40 40 0 1 1-80 0c0-14 8-26 18-36 2 14 8 20 14 22 2-20 0-40 8-64z"/><circle cx="90" cy="256" r="16"/><circle cx="210" cy="256" r="10"/>',
  espresso: '<path d="M20 40h260v70H20zM40 110h90v210H40zM130 320h150M20 340h270M190 110v34h50v-34M200 144h30v20h-30zM196 230h48l-6 60h-36zM244 240h14c14 0 14 28-10 28M60 70h60"/><circle cx="240" cy="74" r="16"/>',
  printer: '<path d="M20 110h260v190H20zM50 110V60c0-20 14-34 34-34h132c20 0 34 14 34 34v50M70 240h160M90 240v90h120v-90M110 262h46v40h-46M172 268h22M172 286h22"/><circle cx="244" cy="140" r="9"/><circle cx="212" cy="140" r="9"/>',
  roll: '<circle cx="130" cy="150" r="120"/><circle cx="130" cy="150" r="42"/><circle cx="130" cy="150" r="92"/><path d="M130 270h170v-56h-66"/>',
  chip: '<rect x="50" y="30" width="200" height="150" rx="6"/><path d="M50 74h200M70 180v110M110 180v110M150 180v110M190 180v110M230 180v110"/><circle cx="150" cy="52" r="10"/>',
  relay: '<rect y="20" width="300" height="230" rx="8"/><path d="M20 50h52v90H20zM88 50h52v90H88zM156 50h52v90h-52zM224 50h52v90h-52zM20 190h256M36 190v34M76 190v34M116 190v34M156 190v34M196 190v34M236 190v34M270 190v34"/>',
};

export const scenes = {
  printer: '<rect width="850" height="800" fill="#f0b93a"/><path d="M0 610h850v190H0z" fill="#d99a1e"/><circle cx="640" cy="210" r="230" fill="#f7cd66"/><ellipse cx="400" cy="690" rx="270" ry="20" opacity=".25"/><rect x="170" y="330" width="440" height="350" rx="34" fill="url(#cover-steel)"/><path d="M170 430c0-90 40-160 110-160h220c70 0 110 70 110 160z" fill="#2b3539"/><path d="M215 400c6-52 32-92 76-92h198c44 0 70 40 76 92z" fill="#46545a"/><rect x="235" y="500" width="310" height="26" rx="8" fill="#12282b"/><path d="M262 512h256v150H262z" fill="#fff"/><path d="M262 662h256v24H262z" fill="#e9edee"/><path d="M286 540h16v80h-16zM310 540h8v80h-8zM326 540h22v80h-22zM358 540h8v80h-8zM374 540h14v80h-14zM398 540h8v80h-8zM416 540h20v80h-20zM446 540h8v80h-8zM464 540h26v80h-26z" fill="#1d2426"/><circle cx="570" cy="470" r="11" fill="#43b96a"/><circle cx="690" cy="610" r="82" fill="#fff"/><circle cx="690" cy="610" r="82" fill="none" stroke="#d5dcdd" stroke-width="10"/><circle cx="690" cy="610" r="34" fill="#a9733c"/><circle cx="690" cy="610" r="22" fill="#5d3f20"/>',
  washer: '<rect width="850" height="800" fill="url(#cover-wall)"/><rect y="640" width="850" height="160" fill="#8f7a63"/><path d="M0 640h850v8H0z" fill="#6d5b49"/><rect x="560" y="120" width="230" height="250" fill="#dff0f6"/><path d="M675 120v250M560 245h230" stroke="#fff" stroke-width="12"/><rect x="40" y="250" width="180" height="14" fill="#7c6650"/><rect x="60" y="170" width="46" height="80" rx="8" fill="#5d8f8a"/><rect x="118" y="196" width="60" height="54" rx="6" fill="#e8d9b8"/><rect x="235" y="250" width="380" height="450" rx="14" fill="url(#cover-steel)"/><path d="M235 330h380" stroke="#a9b4b6" stroke-width="3"/><rect x="262" y="276" width="120" height="32" rx="5" fill="#d5dcdd"/><rect x="480" y="274" width="104" height="36" rx="5" fill="#12282b"/><circle cx="430" cy="292" r="22" fill="#b9c4c6"/><circle cx="425" cy="510" r="138" fill="#8d9a9d"/><circle cx="425" cy="510" r="112" fill="url(#cover-glass)"/><path d="M340 545c50-46 84 30 140-8 14-10 24-10 36-4" stroke="#7fb3bd" stroke-width="16" fill="none" opacity=".8"/><path d="M360 440c22-24 46-34 74-36" stroke="#fff" stroke-width="9" fill="none" opacity=".55" stroke-linecap="round"/><ellipse cx="425" cy="712" rx="230" ry="14" opacity=".3"/>',
  espresso: '<rect width="850" height="800" fill="url(#cover-night)"/><rect y="650" width="850" height="150" fill="#3a2a20"/><path d="M250 190h360v120H250zM280 310h130v320H280zM410 590h210v40H410z" fill="url(#cover-steel)"/><rect x="250" y="630" width="390" height="34" rx="6" fill="#8b979a"/><rect x="470" y="310" width="90" height="44" fill="#c4cdce"/><path d="M500 354h30v26h-30z" fill="#59676c"/><path d="M560 326h90v16h-90z" fill="#20282b"/><path d="M512 380v96" stroke="#8a4b20" stroke-width="7"/><path d="M464 480h100l-12 108h-76z" fill="#f4f1ea"/><path d="M562 500h26c26 0 26 56-20 56" fill="none" stroke="#f4f1ea" stroke-width="12"/><circle cx="560" cy="250" r="26" fill="#20282b"/><circle cx="560" cy="250" r="9" fill="#ff9a3c"/><rect x="280" y="226" width="150" height="46" rx="6" fill="#20282b"/><path d="M490 460c-14-24 16-34 2-60M530 460c-14-24 16-34 2-60" stroke="#fff" opacity=".35" stroke-width="7" fill="none" stroke-linecap="round"/>',
};

export const gradients = '<defs><linearGradient id="cover-wall" x2="0" y2="1"><stop stop-color="#e9e2d3"/><stop offset="1" stop-color="#cdbfa6"/></linearGradient><linearGradient id="cover-night" x2="0" y2="1"><stop stop-color="#14181d"/><stop offset="1" stop-color="#4c3a30"/></linearGradient><linearGradient id="cover-steel" x2="1" y2="0"><stop stop-color="#f7f9f9"/><stop offset=".6" stop-color="#e3e8e9"/><stop offset="1" stop-color="#bcc6c8"/></linearGradient><radialGradient id="cover-glass" cx=".4" cy=".35"><stop stop-color="#5f7f88"/><stop offset="1" stop-color="#14282e"/></radialGradient></defs>';

export const languages = {
  en: { heads: ['Before you start', 'Controls', 'Programs', 'Daily use', 'Care', 'If something goes wrong'], rows: ['Keep the machine level. Turn the feet until it no longer rocks, then tighten the nuts against the housing.', 'Only connect it to a grounded outlet. Do not use an extension cord, and keep the plug within reach.', 'The display shows the time that is left. It can change while the machine weighs the load.', 'Wipe the housing with a soft, damp cloth. Never use anything that scratches or contains alcohol.', 'Parts that wear out are not part of the warranty. They can be ordered with the number on the plate.'] },
  de: { heads: ['Vor dem Start', 'Bedienelemente', 'Programme', 'Täglicher Gebrauch', 'Pflege', 'Störungen'], rows: ['Richten Sie das Gerät waagerecht aus. Drehen Sie die Füße, bis es nicht mehr wackelt.', 'Schließen Sie das Gerät nur an eine geerdete Steckdose an. Der Stecker muss erreichbar bleiben.', 'Die Anzeige zeigt die Restzeit. Sie kann sich ändern, während das Gerät die Wäsche wiegt.', 'Wischen Sie das Gehäuse mit einem weichen, feuchten Tuch ab.'] },
  es: { heads: ['Antes de empezar', 'Mandos', 'Programas', 'Uso diario', 'Cuidado', 'Si algo falla'], rows: ['Nivele la máquina. Gire las patas hasta que deje de moverse.', 'Conéctela solo a un enchufe con toma de tierra. El enchufe debe quedar accesible.', 'La pantalla muestra el tiempo que falta. Puede cambiar mientras la máquina pesa la carga.', 'Limpie la carcasa con un paño suave y húmedo.'] },
};

export const paragraphs = [
  'If your address or your phone number has changed, please let us know in writing within 30 days of the date of this letter. You can also call us on weekdays between 8 AM and 5 PM.',
  'This letter replaces what we sent you before on the same matter. All other parts of our agreement stay as they are.',
  'You have the right to object. An objection must reach us in writing no later than four weeks after you have received this letter, together with the number printed at the top.',
  'Amounts are in US dollars. Payments that arrive after the due date are counted for the following month, and a fee may be added.',
  'Please keep this page with your records. A copy can be requested at any time and is free of charge once in a calendar year.',
  'Where the law of the state gives you further rights, this page does not limit them. Questions about it are answered by the office named above.',
];
