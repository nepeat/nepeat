import type { Field, Link, Paper } from '../../src/shared/types.js';
import type { figures, scenes, senders } from './artwork.js';

export const today = '2026-12-28';

type Item = [name: string, amount: string, quantity?: string, unread?: 'unread'];
type Rows = [string, string][];
type Print = { from?: keyof typeof senders } & (
  | { tpl: 'bill' | 'receipt'; items: Item[]; sums?: Item[]; total: string; meta?: Rows;
      head?: string; word?: string; behalf?: string; forWhom?: string; stain?: boolean }
  | { tpl: 'letter' | 'contract'; subject: string }
  | { tpl: 'certificate'; subject: string; who: string; about: string }
  | { tpl: 'statement'; subject: string; rows: [string, string, string][] }
  | { tpl: 'payment' }
  | { tpl: 'form'; subject: string; year: string; boxes: Rows }
  | { tpl: 'paystub'; gross: string; data: NonNullable<Paper['paystub']> }
  | { tpl: 'note'; lines: string[] }
  | { tpl: 'photo' }
  | { tpl: 'manual'; model: string; cover: string; figure: keyof typeof figures; photo?: keyof typeof scenes }
  | { tpl: 'datasheet'; part: string; what: string; figure: keyof typeof figures; table: Rows; pictured?: boolean }
  | { tpl: 'recipe'; cover: string; under: string; items: string[]; steps: string[] }
);

export interface Sample {
  id: string;
  title: string;
  short?: string;
  kind: string;
  pages: number;
  date?: string;
  uploaded?: string;
  due?: string;
  ends?: string;
  amount?: string;
  number?: string;
  currency?: 'JPY' | 'EUR';
  unsure?: Field;
  original?: Link;
  thing?: Link;
  editions?: { name: string; pages: number; language?: 'de' | 'es' }[];
  summary: string;
  words: string;
  chapters?: [string, number][];
  inside?: { page: number; head: string; text: string; steps: string[] }[];
  paper: Print;
}

const BLUE = { name: 'Blue folder', tag: '#q7m2xa', path: ['Office', 'Steel shelf', 'Level 3'] };
const BOX = { name: 'Letter tray', tag: '#d3kv9e', path: ['Office', 'Steel shelf', 'Level 2'] };
const WASHER = { name: 'Washing machine', tag: '#h4wz7p', model: 'Halden W7', path: ['Laundry room'] };
const BOILER = { name: 'Boiler', tag: '#b2nq6d', model: 'Corbel B24', path: ['Kitchen closet'] };
const ESPRESSO = { name: 'Espresso machine', tag: '#e8tr3m', model: 'Meridew Brio 2', path: ['Kitchen'] };
const PRINTER = { name: 'Label printer', tag: '#p5xk1c', model: 'Quarrel L2', path: ['Office', 'Steel shelf', 'Level 2'] };
const TENT = { name: 'Tent', tag: '#t6wn2f', model: 'Oxbow Ridge 3', path: ['Basement', 'Metal rack', 'Level 4'] };

const GROCERIES: Item[] = [
  ['Oat milk, 1 l', '7.98', '2 x 3.99'],
  ['Rye bread', '4.50'],
  ['Butter, salted', '5.29'],
  ['Eggs, 12', '4.79'],
  ['Yogurt, plain', '6.58', '2 x 3.29'],
  ['Cheddar, aged', '8.49'],
  ['Feta', '5.99'],
  ['Tofu, firm', '5.38', '2 x 2.69'],
  ['Red lentils, 500 g', '3.19'],
  ['Chickpeas, can', '4.47', '3 x 1.49'],
  ['Tomatoes, can', '5.16', '4 x 1.29'],
  ['Spaghetti', '3.78', '2 x 1.89'],
  ['Rice, basmati', '6.99'],
  ['Flour, rye', '3.49'],
  ['Yeast', '1.29'],
  ['Olive oil, 750 ml', '13.99'],
  ['Vinegar, cider', '4.29'],
  ['Mustard', '2.99'],
  ['Cumin', '3.79'],
  ['Black pepper', '4.99'],
  ['Carrots', '2.35', '1.18 kg x 1.99'],
  ['Onions', '1.87', '0.94 kg x 1.99'],
  ['Potatoes', '4.12', '2.07 kg x 1.99'],
  ['Leeks', '3.98', '2 x 1.99'],
  ['Spinach', '3.49'],
  ['Apples, tart', '5.36', '1.34 kg x 4.00'],
  ['Lemons', '2.97', '3 x 0.99', 'unread'],
  ['Bananas', '1.61', '0.81 kg x 1.99'],
  ['Pears', '3.84', '0.96 kg x 4.00'],
  ['Garlic', '1.49'],
  ['Coffee beans, 1 kg', '18.90'],
  ['Black tea', '5.49'],
  ['Dark chocolate', '7.47', '3 x 2.49'],
  ['Oats', '3.99'],
  ['Honey', '8.29'],
  ['Cat food, trout', '14.28', '12 x 1.19'],
  ['Cat litter, 10 l', '11.99'],
  ['Dish soap', '3.79'],
  ['Paper towels', '6.49'],
  ['Trash bags', '4.99'],
];

export const payment: Sample = {
  id: 'payment', title: 'Card payment posted', date: '2026-11-14', kind: 'Payment', pages: 1, amount: 'USD486.25',
  summary: 'Payment from checking ending in 4410 applied to the card ending in 2874.', words: 'credit card balance',
  paper: { tpl: 'payment', from: 'cloverline' },
};

export const samples: Sample[] = [
  { id: 'vet', title: 'Dental cleaning, Biscuit', unsure: 'sender', date: '2026-12-17', kind: 'Bill', pages: 2, due: '2027-01-16', original: BOX,
    summary: 'Services by Mossfoot Veterinary for Biscuit, cat. Dental cleaning under anesthesia, one premolar taken out.', words: 'vet cat biscuit teeth',
    paper: { tpl: 'bill', from: 'cedarline', behalf: 'Mossfoot Veterinary', forWhom: 'Biscuit, cat, 6 years', head: 'Dental cleaning', meta: [['Invoice date', '2026-12-17'], ['Visit', '2026-12-11'], ['Due', '2027-01-16']], items: [['Dental cleaning under anesthesia', '215.00'], ['Extraction, one premolar', '48.00'], ['Pain relief, 5 days', '23.40']], total: '286.40' } },
  { id: 'pay', title: 'December pay', date: '2026-12-16', kind: 'Paystub', pages: 1, amount: 'USD1834.30',
    summary: 'Four hours of overtime. Split deposit to checking and savings.', words: 'wages payroll',
    paper: { tpl: 'paystub', from: 'fernhollow', gross: 'USD2332.75', data: {
      start: '2026-12-01', end: '2026-12-14', failed: [], adp: false, rows: [
        { group: 'earnings', name: 'Regular', hours: '80', rate: '27.125', current: 'USD2170.00', ytd: 'USD54250.00' },
        { group: 'earnings', name: 'Overtime', hours: '4', rate: '40.6875', current: 'USD162.75', ytd: 'USD651.00' },
        { group: 'statutory', name: 'Federal income tax', current: 'USD-240.00', ytd: 'USD-5712.00' },
        { group: 'statutory', name: 'Social Security', current: 'USD-144.63', ytd: 'USD-3403.86' },
        { group: 'statutory', name: 'Medicare', current: 'USD-33.82', ytd: 'USD-796.06' },
        { group: 'other', name: 'Health insurance', current: 'USD-80.00', ytd: 'USD-2000.00' },
        { group: 'benefits', name: 'Employer match', current: 'USD54.25', ytd: 'USD1356.25' },
        { group: 'payments', name: 'Checking', current: 'USD1534.30' },
        { group: 'payments', name: 'Savings', current: 'USD300.00' },
      ],
    } } },
  { id: 'rent', title: 'Rent from March 2027', date: '2026-12-14', kind: 'Letter', pages: 1, original: BOX,
    summary: 'From March 1, 2027 the monthly rent for Apartment 4B will be $1,865. It is $1,790 today.', words: 'landlord apartment increase flat',
    paper: { tpl: 'letter', from: 'alderfinch', subject: 'Rent from March 2027' } },
  { id: 'benefits', title: 'What your plan paid, November', date: '2026-12-09', kind: 'Statement', pages: 4, original: BOX,
    summary: 'Dr. Ines Okafor, Dentist. Billed $640.00, plan paid $448.00, you owe $192.00.', words: 'explanation of benefits dentist crown',
    paper: { tpl: 'statement', from: 'larkspur', subject: 'What your plan paid', rows: [['Nov 4', 'Crown, upper left', '640.00'], ['', 'Plan discount', '-0.00'], ['', 'Plan paid', '-448.00'], ['', 'You owe', '192.00']] } },
  payment,
  { id: 'bank11', title: 'Checking, November', date: '2026-12-01', kind: 'Statement', pages: 3,
    summary: 'Opening balance $2,418.07, closing balance $2,960.55.', words: 'account balance money',
    paper: { tpl: 'statement', from: 'tansy', subject: 'Everyday Checking, November', rows: [['Nov 2', 'Fernhollow Labs, payroll', '2,104.18'], ['Nov 3', 'Alderfinch Property', '-1,790.00'], ['Nov 9', 'Brightwater Utilities', '-68.90'], ['Nov 14', 'Transfer to savings', '-150.00'], ['Nov 16', 'Fernhollow Labs, payroll', '2,104.18'], ['Nov 21', 'Quillmark Insurance', '-97.00']] } },
  { id: 'crown', title: 'Crown, upper left', date: '2026-11-04', kind: 'Bill', pages: 1, original: BLUE,
    summary: 'Porcelain crown, upper left. Total $640.00, sent to Larkspur Health Plan.', words: 'tooth teeth dentist',
    paper: { tpl: 'bill', from: 'okafor', head: 'Crown, upper left', meta: [['Date', '2026-11-04']], items: [['Porcelain crown', '590.00'], ['X-ray', '50.00']], total: '640.00' } },
  { id: 'water', title: 'No water on October 6', date: '2026-10-01', kind: 'Letter', pages: 1,
    summary: 'The water will be off on Tuesday, October 6, from 9 AM to 2 PM while the riser is replaced.', words: 'landlord building plumbing',
    paper: { tpl: 'letter', from: 'alderfinch', subject: 'No water on October 6' } },
  { id: 'brakes', title: 'Brake pads, front and rear', date: '2026-09-22', kind: 'Bill', pages: 2, original: BLUE,
    summary: '2019 Corvid hatchback, 61,204 miles. Pads front and rear, brake fluid.', words: 'car garage repair vehicle',
    paper: { tpl: 'bill', from: 'nutmeg', head: 'Brake pads, front and rear', meta: [['Date', '2026-09-22']], items: [['Pads, front', '128.00'], ['Pads, rear', '112.00'], ['Brake fluid', '32.80'], ['Labor, 1.4 h', '140.00']], total: '412.80' } },
  { id: 'terms', title: 'Changes to the terms and conditions of your Everyday Checking and Round-Up Savings accounts', date: '2026-08-12', kind: 'Letter', pages: 6,
    summary: 'The new terms begin on October 1, 2026. The fee for paper statements is now $2 a month.', words: 'account fee',
    paper: { tpl: 'letter', from: 'tansy', subject: 'Changes to your terms and conditions' } },
  { id: 'refund', title: 'Refund for 2025', date: '2026-06-18', kind: 'Letter', pages: 1, original: BLUE,
    summary: 'We paid your refund of $731.00 to the account ending in 4410.', words: 'tax return money',
    paper: { tpl: 'letter', from: 'tax', subject: 'Your refund for 2025' } },
  { id: 'rabies', title: 'Rabies certificate, Biscuit', date: '2026-06-11', kind: 'Certificate', pages: 1, ends: '2029-06-11', original: BLUE,
    summary: 'Biscuit, cat, gray tabby. Valid through June 11, 2029.', words: 'vet cat shot vaccine',
    paper: { tpl: 'certificate', from: 'mossfoot', subject: 'Certificate of Rabies Vaccination', who: 'Biscuit', about: 'Cat, gray tabby, chip 985 1120 0471' } },
  { id: 'shots', title: 'Yearly check and vaccines, Biscuit', date: '2026-06-11', kind: 'Bill', pages: 1,
    summary: 'Yearly check $52.00, rabies vaccine $42.00. Paid by card.', words: 'vet cat shot',
    paper: { tpl: 'bill', from: 'mossfoot', head: 'Yearly check, Biscuit', meta: [['Date', '2026-06-11']], items: [['Yearly check', '52.00'], ['Rabies vaccine', '42.00']], sums: [['Veterinary services', '94.00'], ['Paid by card', '94.00']], total: '94.00' } },
  { id: 'registration', title: 'Registration card, through April 2027', date: '2026-04-27', kind: 'Certificate', pages: 1, ends: '2027-04-30', original: BLUE,
    summary: '2019 Corvid hatchback, plate 7KDR204. Keep this card in the vehicle.', words: 'car plate dmv vehicle',
    paper: { tpl: 'certificate', from: 'vehicles', subject: 'Vehicle Registration', who: '2019 Corvid hatchback', about: 'Plate 7KDR204, through April 30, 2027' } },
  { id: 'return', title: 'Federal return, 2025', date: '2026-04-11', kind: 'Tax form', pages: 14, original: BLUE,
    summary: 'Return for 2025, filed electronically on April 11, 2026.', words: 'taxes income',
    paper: { tpl: 'form', from: 'tax', subject: 'Income Tax Return', year: '2025', boxes: [['1 Wages', '50,502.00'], ['2 Interest', '61.12'], ['3 Total income', '50,563.12'], ['4 Deduction', '15,000.00'], ['5 Tax', '4,029.00'], ['6 Withheld', '4,760.00'], ['7 Refund', '731.00'], ['8 Account', '...4410']] } },
  { id: 'premium', title: 'Car insurance goes up in May', date: '2026-04-09', kind: 'Letter', pages: 2, original: BLUE,
    summary: 'The premium for your car, a 2019 Corvid hatchback, goes from $84 to $97 a month on May 1.', words: 'premium policy vehicle price',
    paper: { tpl: 'letter', from: 'quillmark', subject: 'Your premium from May 1' } },
  { id: 'interest', title: 'Interest earned in 2025', date: '2026-01-28', kind: 'Tax form', pages: 1,
    summary: 'Form 1099-INT. Interest income $61.12.', words: '1099 bank savings',
    paper: { tpl: 'form', from: 'tansy', subject: '1099-INT Interest Income', year: '2025', boxes: [['1 Interest income', '61.12'], ['2 Early withdrawal', '0.00'], ['3 Savings bonds', '0.00'], ['4 Tax withheld', '0.00']] } },
  { id: 'wages', title: 'Wages for 2025', date: '2026-01-22', kind: 'Tax form', pages: 1, original: BLUE,
    summary: 'Form W-2. Wages $50,502.00, federal tax withheld $4,760.00.', words: 'w-2 w2 job salary employer',
    paper: { tpl: 'form', from: 'fernhollow', subject: 'W-2 Wage and Tax Statement', year: '2025', boxes: [['1 Wages, tips', '50,502.00'], ['2 Federal tax withheld', '4,760.00'], ['3 Social security wages', '50,502.00'], ['4 Social security tax', '3,131.12'], ['5 Medicare wages', '50,502.00'], ['6 Medicare tax', '732.28']] } },
  { id: 'policy', title: 'Car policy, 12 months', date: '2025-11-02', kind: 'Contract', pages: 12, original: BLUE,
    summary: 'Policy QM-20-88314 for a 2019 Corvid hatchback. Liability, collision, glass.', words: 'insurance vehicle',
    paper: { tpl: 'contract', from: 'quillmark', subject: 'Automobile Policy QM-20-88314' } },
  { id: 'blood', title: 'Blood test, Biscuit', date: '2025-10-07', kind: 'Statement', pages: 2,
    summary: 'All values within the normal range. Next test in two years.', words: 'vet cat result lab',
    paper: { tpl: 'statement', from: 'mossfoot', subject: 'Blood test, Biscuit', rows: [['', 'Glucose', '94'], ['', 'Creatinine', '1.4'], ['', 'ALT', '41'], ['', 'Hematocrit', '39']] } },
  { id: 'note', title: 'How to restart the boiler', short: 'Restart, by hand', thing: BOILER, kind: 'Note', pages: 1, original: BOX,
    summary: 'Hold the red button for 10 s, wait for the click, then turn to 3.', words: 'handwritten heating',
    paper: { tpl: 'note', lines: ['Boiler won\'t start?', '1. Hold the red button, 10 s', '2. Wait for the click', '3. Turn to 3', '', 'Call Theo if it leaks!'] } },
  { id: 'recall', title: 'Recall: passenger airbag', date: '2025-05-14', kind: 'Letter', pages: 2,
    summary: 'Your car, a 2019 Corvid hatchback, is part of recall 25-117. The repair is free.', words: 'vehicle safety',
    paper: { tpl: 'letter', from: 'corvid', subject: 'Safety recall 25-117' } },
  { id: 'warranty', short: '5-year warranty', title: 'Washing machine, 5-year warranty', date: '2025-03-14', kind: 'Warranty', pages: 4, ends: '2030-03-14', original: BLUE, thing: WASHER,
    summary: 'Halden W7, serial HW7-2291-0846. Parts and labor for five years from March 14, 2025.', words: 'washer laundry guarantee',
    paper: { tpl: 'certificate', from: 'meridew', subject: 'Five-Year Warranty', who: 'Halden W7 washing machine', about: 'Serial HW7-2291-0846, through March 14, 2030' } },
  { id: 'washer', short: 'Receipt', title: 'Receipt, washing machine', number: 'MW-2074', date: '2025-03-14', kind: 'Receipt', pages: 1, original: BLUE, thing: WASHER,
    summary: 'Halden W7 $699.00, delivery and removal $50.00. Paid by card.', words: 'washer laundry bought',
    paper: { tpl: 'bill', from: 'meridew', word: 'RECEIPT', head: 'Halden W7 washing machine', meta: [['Date', '2025-03-14']], items: [['Halden W7', '699.00']], sums: [['Delivery and removal', '50.00']], total: '749.00' } },
  { id: 'lease', title: 'Lease, Apartment 4B', date: '2025-02-20', kind: 'Contract', pages: 18, original: BLUE,
    summary: 'Two years from March 1, 2025, then month to month. Rent $1,790, deposit $1,790.', words: 'landlord rent flat',
    paper: { tpl: 'contract', from: 'alderfinch', subject: 'Residential Lease, Apartment 4B' } },
  { id: 'internet', title: 'Internet, 24 months', date: '2025-02-26', kind: 'Contract', pages: 5,
    summary: '500 Mbit/s for $49 a month until February 2027.', words: 'wifi fiber',
    paper: { tpl: 'contract', from: 'pinecone', subject: 'Service Agreement' } },
  { id: 'glasses', title: 'Glasses prescription', date: '2024-10-15', kind: 'Letter', unsure: 'kind', pages: 1, original: BLUE,
    summary: 'Right -1.75, left -2.25. Valid for two years.', words: 'eyes optician',
    paper: { tpl: 'letter', from: 'larkspur', subject: 'Your prescription' } },
  { id: 'carsale', title: 'Bill of sale, Corvid hatchback', date: '2024-08-30', kind: 'Contract', pages: 3, amount: 'USD13400.00', original: BLUE,
    summary: '2019 Corvid hatchback, 38,950 miles, sold as seen for $13,400.', words: 'car vehicle bought purchase',
    paper: { tpl: 'contract', from: 'corvid', subject: 'Bill of Sale' } },
  { id: 'opened', title: 'New account', date: '2024-07-08', kind: 'Letter', pages: 2,
    summary: 'Welcome. Your Everyday Checking account ending in 4410 is open.', words: 'bank account',
    paper: { tpl: 'letter', from: 'tansy', subject: 'Your new account' } },
  { id: 'power24', title: 'Power and water, June 2024', date: '2024-07-02', kind: 'Bill', pages: 2,
    summary: 'Power 412 kWh, water 9 units. Total $81.20.', words: 'electricity utility',
    paper: { tpl: 'bill', from: 'brightwater', head: 'Power and water, June', meta: [['Date', '2024-07-02']], items: [], total: '81.20' } },
  { id: 'power10', title: 'Power and water, October', date: '2026-11-03', kind: 'Bill', pages: 2,
    summary: 'Power 301 kWh, water 8 units. Total $68.90.', words: 'electricity utility',
    paper: { tpl: 'bill', from: 'brightwater', head: 'Power and water, October', meta: [['Date', '2026-11-03']], items: [['Power, 301 kWh', '43.90'], ['Water, 8 units', '25.00']], total: '68.90' } },
  { id: 'w-manual', title: 'Washing machine, user manual', short: 'User manual', uploaded: '2025-03-16', kind: 'Manual', pages: 212, thing: WASHER,
    editions: [{ name: 'English', pages: 212 }, { name: 'Deutsch', pages: 212, language: 'de' }, { name: 'Español', pages: 208, language: 'es' }],
    summary: 'Installation, programs, care and error codes of the Halden W7.', words: 'washer laundry guide instructions',
    chapters: [['Installation', 12], ['Programs', 27], ['Cleaning the filter', 43], ['Descaling', 48], ['Error codes', 118], ['Spare parts', 164]],
    inside: [
      { page: 43, head: 'Cleaning the filter', text: 'Clean the filter of the drain pump every three months, or when the machine shows E18.', steps: ['Switch the machine off and pull the plug.', 'Open the small door at the bottom right.', 'Put a flat bowl below it and let the water run out.', 'Turn the filter to the left and pull it out.', 'Rinse it, put it back, and turn it to the right until it stops.'] },
      { page: 48, head: 'Descaling', text: 'Descale the drum twice a year with the empty 90 °C program.', steps: ['Take all laundry out.', 'Put the powder in the middle tray.', 'Start the program Cotton 90 °C.'] },
      { page: 118, head: 'Error codes', text: 'E18: the water does not run out. Clean the filter (page 43) and check the hose for a bend.', steps: ['E12: no water comes in. Open the tap.', 'E18: the water does not run out.', 'E23: the door is open. Close it until it clicks.', 'E40: too much foam. Use half the powder.'] },
    ],
    paper: { tpl: 'manual', from: 'halden', cover: 'User manual', model: 'W7', figure: 'washer', photo: 'washer' } },
  { id: 'w-quick', title: 'Washing machine, quick start', short: 'Quick start', uploaded: '2025-03-16', kind: 'Manual', pages: 2, thing: WASHER, original: BLUE,
    summary: 'From unpacking to the first wash, on one sheet.', words: 'washer laundry begin',
    paper: { tpl: 'manual', from: 'halden', cover: 'Quick start', model: 'W7', figure: 'washer' } },
  { id: 'b-manual', title: 'Boiler, installation and service', short: 'Installation and service', uploaded: '2025-01-12', kind: 'Manual', pages: 96, thing: BOILER,
    summary: 'For the Corbel B24: mounting, pressure, yearly service, faults.', words: 'heating hot water',
    chapters: [['Mounting', 8], ['Water pressure', 22], ['Restart after a fault', 31], ['Yearly service', 40], ['Wiring', 77]],
    inside: [{ page: 31, head: 'Restart after a fault', text: 'Hold the red button for ten seconds to restart the boiler after a fault.', steps: ['Check that the water pressure is above 1 bar.', 'Hold the red button for ten seconds.', 'Wait for the click, then set the dial to 3.', 'If the fault comes back, call your service.'] }],
    paper: { tpl: 'manual', from: 'corbel', cover: 'Installation and service', model: 'B24', figure: 'boiler' } },
  { id: 'e-card', title: 'Espresso machine, cleaning card', short: 'Cleaning card', uploaded: '2025-06-02', kind: 'Manual', pages: 2, thing: ESPRESSO, original: BLUE,
    summary: 'What to clean each day, each week and each month.', words: 'coffee brio',
    paper: { tpl: 'manual', from: 'meridew', cover: 'Cleaning card', model: 'Brio 2', figure: 'espresso' } },
  { id: 'p-guide', title: 'Label printer, user guide', short: 'User guide', uploaded: '2025-08-20', kind: 'Manual', pages: 64, thing: PRINTER,
    editions: [{ name: 'Rev. C', pages: 64 }, { name: 'Rev. B', pages: 60 }],
    summary: 'Loading rolls, network, print quality, commands.', words: 'labels',
    chapters: [['Loading a roll', 9], ['Network', 17], ['Print quality', 26], ['Commands', 38]],
    inside: [{ page: 17, head: 'Network', text: 'Hold both buttons for five seconds to print the network address.', steps: ['Connect the cable before you switch the printer on.', 'Hold both buttons for five seconds.', 'Type the printed address into a browser.'] }],
    paper: { tpl: 'manual', from: 'quarrel', cover: 'User guide', model: 'L2', figure: 'printer', photo: 'printer' } },
  { id: 'tent', title: 'Tent, how to pitch it', short: 'How to pitch it', uploaded: '2026-05-30', kind: 'Manual', pages: 4, thing: TENT, original: BLUE,
    summary: 'Poles, pegs and lines, in seven steps.', words: 'camping',
    paper: { tpl: 'manual', from: 'oxbow', cover: 'How to pitch it', model: 'Ridge 3', figure: 'book' } },
  { id: 'p-rolls', title: 'Label rolls, sizes and glue', short: 'Label rolls', uploaded: '2025-08-20', kind: 'Datasheet', pages: 2, thing: PRINTER,
    summary: 'Widths 25 to 62 mm, glue for -20 to 80 °C.', words: 'labels adhesive',
    paper: { tpl: 'datasheet', from: 'quarrel', part: 'LR series', what: 'Label rolls', figure: 'roll', table: [['Width', '25, 38, 50, 62 mm'], ['Core', '25.4 mm'], ['Glue', 'acrylic, -20 to 80 °C'], ['Labels on a roll', '1,000']] } },
  { id: 't-step', title: 'HX-2140 step-down converter', uploaded: '2026-02-07', kind: 'Datasheet', pages: 14,
    summary: '4.5 to 40 V in, 1.2 to 35 V out, 3 A.', words: 'voltage regulator module electronics power supply',
    chapters: [['Limits', 3], ['Pins', 4], ['Example circuit', 9]],
    inside: [{ page: 4, head: 'Pins', text: 'Pin 5 (EN) switches the output on. Leave it open to keep the converter running.', steps: ['VIN, 4.5 to 40 V', 'OUT', 'GND', 'FB, 1.23 V', 'EN'] }],
    paper: { tpl: 'datasheet', from: 'tindle', part: 'HX-2140', what: 'Step-down converter, 3 A', figure: 'chip', table: [['Input', '4.5 to 40 V'], ['Output', '1.2 to 35 V'], ['Current', '3 A'], ['Frequency', '150 kHz'], ['Temperature', '-40 to 125 °C']] } },
  { id: 't-relay', title: 'R4 relay board', uploaded: '2026-02-07', kind: 'Datasheet', pages: 6,
    summary: 'Four relays, 10 A each, switched with 3.3 or 5 V.', words: 'electronics module',
    paper: { tpl: 'datasheet', from: 'tindle', part: 'R4', what: 'Relay board, 4 x 10 A', figure: 'relay', pictured: true, table: [['Relays', '4'], ['Load', '10 A, 250 V'], ['Control', '3.3 or 5 V'], ['Size', '76 x 56 mm']] } },
  { id: 'soup', title: 'Lentil soup', uploaded: '2026-12-12', kind: 'Recipe', pages: 1, original: BOX,
    summary: '300 g red lentils, 2 carrots, cumin, lemon at the end.', words: 'cooking dinner handwritten',
    paper: { tpl: 'note', lines: ['Lentil soup', '300 g red lentils', '2 carrots, 1 onion', 'cumin, a lot', '40 min, then lemon', '', 'Freeze half!'] } },
  { id: 'cat', title: 'Calico cat on a blanket', uploaded: '2026-10-03', kind: 'Photo', pages: 1,
    summary: 'A calico cat sleeps on a striped blanket.', words: 'pet animal kitten nap',
    paper: { tpl: 'photo' } },
  { id: 'bread', title: 'Rye bread, 24 hours', uploaded: '2026-11-21', kind: 'Recipe', pages: 2,
    summary: '500 g rye flour, 400 ml water, 10 g salt, 2 g yeast.', words: 'baking dough',
    paper: { tpl: 'recipe', cover: 'Rye bread', under: '24 hours, 1 loaf', items: ['500 g rye flour', '400 ml water', '10 g salt', '2 g yeast'], steps: ['Stir everything together, no kneading.', 'Cover it and wait for 20 hours.', 'Fold it twice and put it in a pot.', 'Bake at 230 °C, 30 minutes with the lid, 20 without.'] } },
  { id: 'birth', title: 'Birth certificate, Robin Vale', short: 'Birth certificate', uploaded: '2024-10-20', kind: 'Certificate', pages: 1, original: BLUE,
    summary: 'Certified copy, register number 1991-0388.', words: 'born identity',
    paper: { tpl: 'certificate', from: 'registry', subject: 'Certificate of Birth', who: 'Robin Vale', about: 'Register number 1991-0388' } },
  { id: 'diploma', title: 'Diploma, Robin Vale', short: 'Diploma', uploaded: '2024-10-20', kind: 'Certificate', pages: 1, original: BLUE,
    summary: 'Bachelor of Science, with honors.', words: 'degree study',
    paper: { tpl: 'certificate', from: 'college', subject: 'Bachelor of Science', who: 'Robin Vale', about: 'With honors' } },
  { id: 'glass', title: 'Windshield, one chip filled', unsure: 'date', date: '2026-07-15', kind: 'Bill', pages: 1, original: BOX,
    summary: '2019 Corvid hatchback. One chip in the windshield filled, $68.00.', words: 'car garage glass vehicle',
    paper: { tpl: 'bill', from: 'nutmeg', head: 'Windshield, one chip filled', stain: true, meta: [['Date', 'J']], items: [['Filling one chip', '58.00'], ['Resin', '10.00']], total: '68.00' } },
  { id: 'groceries', title: 'Groceries', date: '2026-12-19', kind: 'Receipt', pages: 2,
    summary: '40 lines, paid by card ending in 4410.', words: 'food supermarket shopping',
    paper: { tpl: 'receipt', from: 'fennimore', items: GROCERIES, sums: [['Member discount', '-6.50'], ['Tax', '2.31']], total: '219.99' } },
  { id: 'hotel', title: 'Hotel Lindenhof, 2 nights', date: '2026-10-17', kind: 'Bill', pages: 1, currency: 'EUR', original: BOX,
    summary: 'Double room, October 15 to 17, with breakfast. Paid by card.', words: 'trip travel graz austria',
    paper: { tpl: 'bill', from: 'linden', head: 'Double room, 2 nights', word: 'RECHNUNG', meta: [['Date', '2026-10-17']], items: [['Double room', '236.00', '2 x 118.00'], ['Breakfast', '58.00', '4 x 14.50'], ['City tax', '10.00', '4 x 2.50']], total: '312.00' } },
  { id: 'knife', title: 'Knife and whetstone', date: '2026-12-15', kind: 'Bill', pages: 1, currency: 'JPY', due: '2027-01-22',
    summary: 'Santoku knife with engraving, and a whetstone. Sent from Sakai.', words: 'kitchen japan order',
    paper: { tpl: 'bill', from: 'tanabe', head: 'Order 5518', meta: [['Date', '2026-12-15'], ['Due', '2027-01-22']], items: [['Santoku knife, 165 mm', '19,800'], ['Whetstone, grit 1000', '4,600'], ['Engraving', '1,500']], sums: [['Discount', '-1,500'], ['Shipping', '2,400']], total: '26,800' } },
];

const emailed: Sample = {
  id: 'online', title: 'Halden W7, online receipt', number: 'MW-2074', date: '2025-03-14', kind: 'Receipt', pages: 2,
  summary: 'Paid online. Delivery and removal included.', words: 'online receipt',
  paper: { tpl: 'bill', from: 'meridew', word: 'PAID', head: 'Online receipt', meta: [['Date', '2025-03-14']],
    items: [['Halden W7', '699.00']], sums: [['Delivery and removal', '50.00']], total: '749.00' },
};
export const demoPdfs = new Map<string, Sample>([
  ['online.pdf', emailed],
  ['revised.pdf', { ...emailed, title: 'Halden W7, revised receipt', date: '2025-03-15',
    paper: { tpl: 'bill', from: 'meridew', word: 'REVISED', head: 'Revised receipt', meta: [['Date', '2025-03-15']],
      items: [['Halden W7', '699.00']], sums: [['Express delivery', '80.00']], total: '779.00' } }],
  ['brightwater-nov.pdf', { id: 'power', title: 'Power and water, November', date: '2026-12-21', kind: 'Bill', pages: 2, due: '2027-01-11',
    summary: 'Power 338 kWh, water 8 units. Total $73.15.', words: 'electricity utility',
    paper: { tpl: 'bill', from: 'brightwater', head: 'Power and water, November', meta: [['Date', '2026-12-21'], ['Due', '2027-01-11']], items: [['Power, 338 kWh', '48.15'], ['Water, 8 units', '25.00']], total: '73.15' } }],
  ['brio-2-manual.pdf', { id: 'e-manual', title: 'Espresso machine, user manual', short: 'User manual', kind: 'Manual', pages: 204, thing: ESPRESSO,
    summary: 'Setup, drinks, cleaning and faults of the Meridew Brio 2.', words: 'coffee guide instructions',
    chapters: [['Setup', 9], ['Drinks', 24], ['Descaling', 58], ['Faults', 91]],
    inside: [{ page: 58, head: 'Descaling', text: 'Descale the machine every three months, or when the lamp turns orange.', steps: ['Empty the drip tray.', 'Fill the tank with water and one bag of descaler.', 'Hold the steam button for five seconds.', 'Rinse twice with fresh water.'] }],
    paper: { tpl: 'manual', from: 'meridew', cover: 'User manual', model: 'Brio 2', figure: 'espresso', photo: 'espresso' } }],
]);
