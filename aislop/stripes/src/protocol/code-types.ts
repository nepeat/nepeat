/** SNAPI code type numbers. */
const NAMES: Record<number, string> = {
  1: 'Code 39', 2: 'Codabar', 3: 'Code 128', 4: 'Discrete 2 of 5', 5: 'IATA 2 of 5', 6: 'Interleaved 2 of 5', 7: 'Code 93',
  8: 'UPC-A', 9: 'UPC-E0', 10: 'EAN-8', 11: 'EAN-13', 12: 'Code 11', 13: 'Code 49', 14: 'MSI', 15: 'GS1-128', 16: 'UPC-E1',
  17: 'PDF417', 18: 'Code 16K', 19: 'Code 39 Full ASCII', 20: 'UPC-D', 21: 'Code 39 Trioptic', 22: 'Bookland', 23: 'Coupon',
  24: 'NW-7', 25: 'ISBT 128', 26: 'MicroPDF417', 27: 'Data Matrix', 28: 'QR Code', 29: 'MicroPDF417 CCA', 30: 'USPS Postnet',
  31: 'USPS Planet', 32: 'Code 32', 33: 'ISBT 128 Concatenated', 34: 'Japan Postal', 35: 'Australia Post', 36: 'Netherlands KIX',
  37: 'MaxiCode', 38: 'Canada Post', 39: 'UK Postal', 40: 'Macro PDF417', 48: 'GS1 DataBar', 49: 'GS1 DataBar Limited',
  50: 'GS1 DataBar Expanded', 55: 'Scanlet', 72: 'UPC-A + 2', 73: 'UPC-E0 + 2', 74: 'EAN-8 + 2', 75: 'EAN-13 + 2',
  80: 'UPC-E1 + 2', 81: 'CCA GS1-128', 82: 'CCA EAN-13', 83: 'CCA EAN-8', 84: 'CCA GS1 DataBar Expanded', 85: 'CCA GS1 DataBar Limited',
  86: 'CCA GS1 DataBar', 87: 'CCA UPC-A', 88: 'CCA UPC-E', 89: 'CCC GS1-128', 90: 'TLC-39', 97: 'CCB GS1-128', 98: 'CCB EAN-13',
  99: 'CCB EAN-8', 100: 'CCB GS1 DataBar Expanded', 101: 'CCB GS1 DataBar Limited', 102: 'CCB GS1 DataBar', 103: 'CCB UPC-A',
  104: 'CCB UPC-E', 105: 'Signature', 113: 'Matrix 2 of 5', 114: 'Chinese 2 of 5', 136: 'UPC-A + 5', 137: 'UPC-E0 + 5', 138: 'EAN-8 + 5',
  139: 'EAN-13 + 5', 144: 'UPC-E1 + 5', 154: 'Macro MicroPDF417',
};

export const SIGNATURE = 105;

export const codeName = (type: number) => NAMES[type] ?? `Code type ${type}`;
