/** The /app download page: the app file's version and size, and a share preview kept out of Google. */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { latestApk } = require('../controllers/appController');
const seo = require('../utils/seo');

test('reports the committed app file', () => {
  let body;
  latestApk({}, { json: (b) => { body = b; } });
  expect(body.data).toMatchObject({ available: true, url: '/downloads/dandorsolar-app.apk' });
  expect(body.data.size_bytes).toBeGreaterThan(1000000);
  expect(body.data.version).toMatch(/^\d+\.\d+/);
});

test('/app has a WhatsApp preview but is not in the sitemap', () => {
  const head = seo.seoHead('/app', {});
  expect(head).toContain('og:title');
  expect(head).toContain('noindex');
  expect(seo.sitemapXml()).not.toContain('/app<');
});
