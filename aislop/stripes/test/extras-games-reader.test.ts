import { expect, test } from 'vitest';
import { read } from '../src/extras/reader.js';
import { elements, gs1Date } from '../src/extras/reader-gs1.js';
import { isbn10, issn, parcels, retail } from '../src/extras/reader-numbers.js';

const values = (text: string, codeType?: number) => Object.fromEntries(read(text, codeType)[0]!.fields.map(one => [one.name, one.value]));
const titles = (text: string, codeType?: number) => read(text, codeType).map(card => card.title);

test('GS1 element strings, with FNC1 and fixed lengths', () => {
  expect(values('\x1d0109501101530003172805001012AB\x1d2198765\x1d3103000189')).toEqual({
    '(01) GTIN': '09501101530003', 'Check digit': 'Correct', '(17) Expiry': '2028-05-31', '(10) Batch or lot': '12AB',
    '(21) Serial number': '98765', '(3103) Net weight': '0.189 kg',
  });
  expect(values('(00)106141411234567897', 15)['Check digit']).toBe('Correct');
  expect(values(']C10109501101530004')['Check digit']).toBe('Wrong, expected 3');
  expect(elements('3922149')).toEqual([{ name: '(3922) Price', value: '1.49' }]);
  expect(elements('hello')).toBeUndefined();
  expect(titles('just words')).toEqual(['Text']);
});

test('GS1 dates', () => {
  const now = new Date(2026, 0, 1);
  expect(gs1Date('240200', now)).toBe('2024-02-29');
  expect(gs1Date('990101', now)).toBe('1999-01-01');
  expect(gs1Date('250230', now)).toBeUndefined();
});

test('GS1 digital link, followed by the address itself', () => {
  const link = 'https://id.gs1.org/01/09506000134352/10/ABC123?17=271231';
  expect(titles(link)).toEqual(['GS1 digital link', 'Web address', 'Text']);
  expect(values(link)).toMatchObject({ '(01) GTIN': '09506000134352', '(10) Batch or lot': 'ABC123', '(17) Expiry': '2027-12-31' });
});

test('books, magazines and UPC', () => {
  expect(isbn10('9780306406157')).toBe('0306406152');
  expect(issn('9770317847001')).toBe('0317-8471');
  expect(values('978030640615751995', 139)).toMatchObject({ 'ISBN-10': '0306406152', 'Add-on': '51995 (19.95 USD)' });
  expect(values('036000291452', 8)).toMatchObject({ 'As EAN-13': '0036000291452', 'Check digit': 'Correct' });
  expect(retail('4006381333932', 13).fields.at(-1)).toMatchObject({ bad: true, value: 'Wrong, expected 1' });
});

test('parcel numbers with check digits', () => {
  expect(parcels('1Z999AA10123456784')[0]!.fields.at(-1)!.value).toBe('Correct');
  expect(parcels('1Z999AA10123456785')[0]!.fields.at(-1)!.bad).toBe(true);
  expect(parcels('3318810025').map(card => card.title)).toEqual(['DHL Express parcel']);
  expect(parcels('986578788855').map(card => card.title)).toEqual(['FedEx Express parcel']);
  expect(parcels('3318810024')).toEqual([]);
});

test('Wi-Fi, contacts, places and addresses', () => {
  expect(values('WIFI:T:WPA;S:Cafe\\;2;P:pa\\\\ss;H:true;;')).toEqual({ Network: 'Cafe;2', Security: 'WPA', Password: 'pa\\ss', Hidden: 'Yes' });
  expect(values('MECARD:N:Doe,Jane;TEL:5550100;;')).toEqual({ Name: 'Jane Doe', Phone: '5550100' });
  expect(values('BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;Jane\r\nFN:Jane Doe\r\nTEL;TYPE=CELL:5550100\r\nNOTE:a\r\n  b\r\nEND:VCARD')).toEqual({ Name: 'Jane Doe', Phone: '5550100', Note: 'a b' });
  expect(values('geo:37.786971,-122.399677;u=35')).toMatchObject({ Latitude: '37.786971', Longitude: '-122.399677' });
  expect(values('http://user@xn--exmple-cua.com:8080/a?b=1#c')).toEqual({ Scheme: 'http', User: 'user', Host: 'xn--exmple-cua.com', Port: '8080', Path: '/a', '? b': '1', Fragment: 'c' });
  expect(read('javascript:alert(1)')[0]!.link).toBeUndefined();
});

test('secrets are marked and the raw text is hidden with them', () => {
  const cards = read('otpauth://totp/ACME:jane@example.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME');
  expect(cards[0]!.fields.find(one => one.name === 'secret')).toMatchObject({ secret: true });
  expect(cards.at(-1)!.fields.at(-1)).toMatchObject({ name: 'Content', secret: true });
  const licence = read('@\n\x1e\rANSI 636000090002DL00410054ZV00950006DLDAQT0000000\nDCSSAMPLE\nDACJANE\nDBB01011990\rZVZVA01\r', 17)[0]!;
  expect(licence.title).toBe('Driver licence (AAMVA)');
  expect(licence.fields.slice(0, 4).map(one => [one.name, one.value, one.secret])).toEqual([
    ['Licence number', 'T0000000', true], ['Family name', 'SAMPLE', true], ['First name', 'JANE', true], ['Date of birth', '01011990', true],
  ]);
});

test('Matter and HomeKit setup codes', () => {
  expect(values('MT:-24J042C00KA0648G00')).toMatchObject({ Passcode: '20202021', Discriminator: '3840', 'Vendor ID': '0xfff1', 'Product ID': '0x8001', Discovery: 'Bluetooth' });
  const payload = (5 * 2 ** 31 + 2 * 2 ** 27 + 3145154).toString(36).toUpperCase().padStart(9, '0');
  expect(values(`X-HM://${payload}ABCD`)).toEqual({ 'Setup code': '031-45-154', Category: 'Light', 'Pairing over': 'IP', 'Setup ID': 'ABCD' });
});

test('broken percent escapes do not throw', () => {
  expect(values('otpauth://totp/%E0%A4%A?secret=A').Account).toBe('%E0%A4%A');
  expect(values('geo:1,2?q=%').Query).toBe('%');
});

test('control characters are shown by name', () => {
  expect(values('a\tb')).toMatchObject({ Content: 'a⟨TAB⟩b', 'Control characters': '1' });
});
