/**
 * Search-engine tags: valid JSON-LD with the company, its CEO and Managing
 * Director; one block per page; private pages never indexed; only verified
 * contact details (empty settings are left out); robots.txt and sitemap.
 */
const fs = require('fs');
const path = require('path');
const seo = require('../utils/seo');

const ldOf = (html) => {
  const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
  return m.map((s) => JSON.parse(s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')));
};
const node = (ld, type) => ld['@graph'].find((n) => n['@type'] === type);

test('homepage: title, canonical, Open Graph and one valid JSON-LD block', () => {
  const head = seo.seoHead('/', { contact_email: 'support@dandorsolar.site', contact_phone: '' });
  expect(head).toMatch(/<title>Dan &amp; Dor Solar Company Limited \|/);
  expect(head).toContain('<link rel="canonical" href="https://dandorsolar.site/" />');
  expect(head).toContain('property="og:image" content="https://dandorsolar.site/og-image.png"');
  const lds = ldOf(head);
  expect(lds).toHaveLength(1);
  const org = node(lds[0], 'Organization');
  expect(org).toMatchObject({
    name: 'Dan & Dor Solar Company Limited',
    legalName: 'DAN & DOR SOLAR COMPANY LIMITED',
    url: 'https://dandorsolar.site/',
    email: 'support@dandorsolar.site',
    address: { addressLocality: 'Bogoso', addressRegion: 'Western Region', addressCountry: 'GH' },
  });
  expect(org.telephone).toBeUndefined();
  expect(org.sameAs).toBeUndefined();
  expect(org.logo.url).toBe('https://dandorsolar.site/logo.png');
});

test('CEO and Managing Director are linked to the company both ways', () => {
  const ld = seo.structuredData('/about', seo.PAGES['/about'], {});
  const people = ld['@graph'].filter((n) => n['@type'] === 'Person');
  expect(people.map((p) => [p.name, p.jobTitle])).toEqual([
    ['Daniel Kwesi Ayamba', 'Chief Executive Officer'],
    ['Michael Atanga', 'Managing Director'],
  ]);
  const org = node(ld, 'Organization');
  for (const p of people) {
    expect(p.worksFor['@id']).toBe(org['@id']);
    expect(org.employee.map((e) => e['@id'])).toContain(p['@id']);
  }
  expect(node(ld, 'AboutPage').mainEntity['@id']).toBe(org['@id']);
  // Every @id that is referenced exists in the graph.
  const ids = new Set(ld['@graph'].map((n) => n['@id']).concat(org.logo['@id']));
  const refs = JSON.stringify(ld).match(/"@id":"[^"]+"/g).map((s) => s.slice(7, -1));
  for (const r of refs) expect(ids.has(r)).toBe(true);
});

test('phone and street address only when set in Settings; a bare "Bogoso" is not repeated', () => {
  const a = node(seo.structuredData('/', seo.PAGES['/'], { contact_phone: '0244000000', contact_address: 'Main Street, Bogoso' }), 'Organization');
  expect(a.telephone).toBe('0244000000');
  expect(a.contactPoint[0]).toMatchObject({ telephone: '0244000000', contactType: 'customer service' });
  expect(a.address.streetAddress).toBe('Main Street, Bogoso');
  const b = node(seo.structuredData('/', seo.PAGES['/'], { contact_address: 'Bogoso, Western Region' }), 'Organization');
  expect(b.address.streetAddress).toBeUndefined();
  expect(b.contactPoint).toBeUndefined();
});

test('private and unknown pages are noindex with no structured data; /login points to /', () => {
  for (const p of ['/admin/dashboard', '/staff/products', '/customer/payments', '/p/abc123', '/ps/xyz', '/reset-password', '/no-such-page']) {
    const h = seo.seoHead(p, {});
    expect(h).toContain('noindex');
    expect(h).not.toContain('ld+json');
    expect(h).not.toContain('canonical');
  }
  expect(seo.seoHead('/login', {})).toContain('<link rel="canonical" href="https://dandorsolar.site/" />');
  expect(seo.seoHead('/about/', {})).toContain('<link rel="canonical" href="https://dandorsolar.site/about" />');
});

test('a Settings value cannot break out of the script tag', () => {
  const h = seo.seoHead('/', { contact_address: '</script><script>alert(1)</script>' });
  expect(h.match(/<\/script>/g)).toHaveLength(1);
  expect(ldOf(h)[0]['@graph'][0].address.streetAddress).toBe('</script><script>alert(1)</script>');
});

test('the page template has exactly one marker block and it gets replaced', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../frontend/index.html'), 'utf8');
  expect(html.match(/<!--seo:start-->/g)).toHaveLength(1);
  expect(html.match(/<title>/g)).toHaveLength(1);
  const about = seo.applySeo(html, '/about', {});
  expect(about).toContain('<title>About Us &amp; Leadership | Dan &amp; Dor Solar Company Limited</title>');
  expect(about.match(/<title>/g)).toHaveLength(1);
  expect(about.match(/ld\+json/g)).toHaveLength(1);
  expect(about.match(/name="description"/g)).toHaveLength(1);
});

test('robots.txt and sitemap.xml', () => {
  expect(seo.robotsTxt()).toContain('Sitemap: https://dandorsolar.site/sitemap.xml');
  expect(seo.robotsTxt()).toContain('Disallow: /admin');
  const xml = seo.sitemapXml(new Date('2026-12-07'));
  expect(xml).toContain('<loc>https://dandorsolar.site/</loc>');
  expect(xml).toContain('<loc>https://dandorsolar.site/about</loc>');
  expect(xml).not.toContain('/login');
  expect(xml).not.toContain('/admin');
  expect(xml).toContain('<lastmod>2026-12-07</lastmod>');
});
