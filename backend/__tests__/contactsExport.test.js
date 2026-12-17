/**
 * Contacts download: customers and guarantors from phone and product sales,
 * one entry per number, valid vCard and safe CSV.
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { buildContacts, toCsv, toVcf } = require('../utils/contactsExport');

const data = {
  customers: [
    { _id: 'c1', full_name: 'Ama  Kyei', phone: '0244123456', user_id: { account_number: 'DBS202600001' }, created_by: { name: 'Wassah' },
      guarantor: { full_name: 'Kofi Kyei', phone: '+233 20 999 9999', relationship: 'Brother' } },
    { _id: 'c2', full_name: 'Kofi Kyei', phone: '0209999999', user_id: { account_number: 'DBS202600002' }, guarantor: { full_name: 'Yaw', phone: '12' } },
  ],
  plans: [{ customer_id: 'c1', status: 'active', createdAt: '2026-01-01' }],
  productSales: [{ sale_no: 'PS-1', product_name: 'Inverter', status: 'paid', customer: { name: 'Ama Kyei', phone: '233244123456', guarantor_name: '=HYPERLINK("x")', guarantor_phone: '0551112222' }, staff_id: { name: 'Wassah' } }],
};

test('one entry per number, with every role; bad numbers skipped', () => {
  const list = buildContacts(data, 'all');
  expect(list.map((c) => [c.name, c.phone, c.roles.join('+')])).toEqual([
    ['=HYPERLINK("x")', '233551112222', 'Guarantor'],
    ['Ama Kyei', '233244123456', 'Customer'],
    ['Kofi Kyei', '233209999999', 'Guarantor+Customer'],
  ]);
  expect(list.find((c) => c.name === 'Ama Kyei').links).toHaveLength(2); // phone sale + product sale
});

test('customers only / guarantors only', () => {
  expect(buildContacts(data, 'customers').map((c) => c.name)).toEqual(['Ama Kyei', 'Kofi Kyei']);
  expect(buildContacts(data, 'guarantors').map((c) => c.name)).toEqual(['=HYPERLINK("x")', 'Kofi Kyei']);
});

test('CSV: local and international numbers, never a formula', () => {
  const csv = toCsv(buildContacts(data, 'all'));
  expect(csv).toContain('Ama Kyei,024 412 3456,233 24 412 3456,Customer');
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  expect(csv).toContain('Guarantor for Ama Kyei (Brother)');
});

test('vCard: one card each, +233 numbers, special characters escaped', () => {
  const vcf = toVcf(buildContacts(data, 'all'));
  expect(vcf.match(/BEGIN:VCARD/g)).toHaveLength(3);
  expect(vcf.match(/END:VCARD/g)).toHaveLength(3);
  expect(vcf).toContain('TEL;TYPE=CELL:+233244123456');
  expect(vcf).toContain('FN:Kofi Kyei (DD Customer)');
  expect(vcf).toContain('FN:=HYPERLINK("x") (DD Guarantor)');
  expect(vcf).toContain('NOTE:Customer\\, phone sale DBS202600001\\; Customer\\, product sale PS-1 (Inverter)');
});
