/**
 * Search-engine details for the public pages: title, description, canonical
 * URL, robots rule, Open Graph / Twitter tags and Schema.org JSON-LD.
 *
 * The server puts these into index.html for each request (between the
 * <!--seo:start--> and <!--seo:end--> markers), so Google sees them without
 * running the app. One JSON-LD block per page, so nothing is duplicated.
 *
 * Only verified company facts are used: the official name, the website, the
 * logo, Bogoso / Western Region / Ghana, the CEO and Managing Director, and the
 * phone, email and street address the admin entered in Settings (left out when
 * empty). No social profiles are listed: none are verified yet.
 */

const SITE = () => String(process.env.PUBLIC_SITE_URL || 'https://dandorsolar.site').replace(/\/+$/, '');

const COMPANY = {
  name: 'Dan & Dor Solar Company Limited',
  legalName: 'DAN & DOR SOLAR COMPANY LIMITED',
  alternateName: ['Dan & Dor Solar', 'Dan and Dor Solar Company Limited'],
  description: 'Dan & Dor Solar Company Limited is a company based in Bogoso, Western Region, Ghana, providing solar energy products and installations, electrical equipment, CCTV security systems, Starlink and networking solutions, IT services and software development, computer hardware and accessories, Android smartphones, and phone installment plans.',
  locality: 'Bogoso',
  region: 'Western Region',
  country: 'GH',
  services: [
    'Solar energy products and installations',
    'Electrical equipment and accessories',
    'CCTV security systems',
    'Starlink and networking solutions',
    'IT services and software development',
    'Computer hardware and accessories',
    'Android and smartphone sales',
    'Phone installment services',
  ],
};

const LEADERS = [
  { id: 'ceo', name: 'Daniel Kwesi Ayamba', prefix: 'Mr.', jobTitle: 'Chief Executive Officer' },
  { id: 'md', name: 'Michael Atanga', prefix: 'Mr.', jobTitle: 'Managing Director' },
];

// Public pages Google may index.
const PAGES = {
  '/': {
    title: 'Dan & Dor Solar Company Limited | Solar, CCTV, Starlink, IT & Phones in Bogoso, Ghana',
    description: 'Dan & Dor Solar Company Limited, Bogoso, Western Region, Ghana: solar products and installations, electrical equipment, CCTV, Starlink and networking, IT services and software, computers, smartphones and phone installment plans.',
    type: 'WebPage',
  },
  '/about': {
    title: 'About Us & Leadership | Dan & Dor Solar Company Limited',
    description: 'About Dan & Dor Solar Company Limited in Bogoso, Ghana: our services, our commitment to reliable products, and our leadership, CEO Mr. Daniel Kwesi Ayamba and Managing Director Mr. Michael Atanga.',
    type: 'AboutPage',
  },
  '/terms': { title: 'Terms & Agreement | Dan & Dor Solar Company Limited', description: 'Terms and agreement for buying from Dan & Dor Solar Company Limited, including phone installment (hire purchase) plans.', type: 'WebPage' },
  '/privacy': { title: 'Privacy Policy | Dan & Dor Solar Company Limited', description: 'How Dan & Dor Solar Company Limited collects, uses and protects your personal information.', type: 'WebPage' },
  '/refunds': { title: 'Refund Policy | Dan & Dor Solar Company Limited', description: 'Refund and returns policy of Dan & Dor Solar Company Limited.', type: 'WebPage' },
  '/cookies': { title: 'Cookie Policy | Dan & Dor Solar Company Limited', description: 'How the Dan & Dor Solar Company Limited website uses cookies.', type: 'WebPage' },
  '/data-deletion': { title: 'Delete Your Data | Dan & Dor Solar Company Limited', description: 'How to ask Dan & Dor Solar Company Limited to delete your personal data.', type: 'WebPage' },
};
// Pages shared as links (WhatsApp etc.) that should show a proper preview but
// stay out of Google.
const SHARE_ONLY = {
  '/app': {
    title: 'Download the Dan & Dor Solar app for Android',
    description: 'Get the Dan & Dor Solar app on your Android phone: check your balance, pay your installments and get help, all in one place.',
  },
  '/track': {
    title: 'Track your vehicle | Dan & Dor Tracker',
    description: 'Log in with your Tracker ID and PIN to see where your vehicle is, its route, and your alerts.',
  },
  '/join': {
    title: 'Join Dan & Dor Solar as a DSR | Dan & Dor Solar Company Limited',
    description: 'Apply to work with Dan & Dor Solar Company Limited as a DSR (sales representative). Fill in your details; we will text you when your application is reviewed.',
  },
};
// The same login screen as the homepage: points Google at "/".
const ALIASES = { '/login': '/' };
// Never indexed: accounts, payment links, password pages.
const PRIVATE = [/^\/(admin|staff|customer)(\/|$)/, /^\/(p|ps)\//, /^\/(forgot-password|reset-password)(\/|$)/, /^\/api(\/|$)/];

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON that can't end the <script> tag early.
const jsonForScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
const clean = (v) => (typeof v === 'string' ? v.trim() : '');
const normPath = (p) => {
  const s = String(p || '/').split('?')[0].split('#')[0].replace(/\/+$/, '');
  return s || '/';
};

/** Which page this path is: { key, page, indexable } */
function resolvePage(pathname) {
  const p = normPath(pathname);
  if (PRIVATE.some((rx) => rx.test(p))) return { key: p, page: null, indexable: false };
  const key = ALIASES[p] || p;
  const page = PAGES[key] || null;
  return { key, page, indexable: !!page, alias: !!ALIASES[p] };
}

function logoUrl(settings) {
  const custom = clean(settings?.logo_url);
  return /^https:\/\//i.test(custom) ? custom : `${SITE()}/logo.png`;
}

/** Schema.org JSON-LD (@graph) for one page. */
function structuredData(key, page, settings = {}) {
  const site = SITE();
  const orgId = `${site}/#organization`;
  const url = key === '/' ? `${site}/` : `${site}${key}`;
  const phone = clean(settings.contact_phone);
  const email = clean(settings.contact_email);
  const street = clean(settings.contact_address);

  const address = { '@type': 'PostalAddress', addressLocality: COMPANY.locality, addressRegion: COMPANY.region, addressCountry: COMPANY.country };
  // The admin's address line, unless it only repeats the town/region.
  if (street && !/^\s*bogoso\s*(,\s*western( region)?)?\s*(,\s*ghana)?\s*$/i.test(street)) address.streetAddress = street;

  const org = {
    '@type': 'Organization',
    '@id': orgId,
    name: COMPANY.name,
    legalName: COMPANY.legalName,
    alternateName: COMPANY.alternateName,
    url: `${site}/`,
    logo: { '@type': 'ImageObject', '@id': `${site}/#logo`, url: logoUrl(settings), width: 1024, height: 1024, caption: COMPANY.name },
    image: { '@id': `${site}/#logo` },
    description: COMPANY.description,
    address,
    areaServed: { '@type': 'Country', name: 'Ghana' },
    knowsAbout: COMPANY.services,
    employee: LEADERS.map((l) => ({ '@id': `${site}/about#${l.id}` })),
  };
  if (email) org.email = email;
  if (phone) org.telephone = phone;
  if (phone || email) {
    org.contactPoint = [{
      '@type': 'ContactPoint', contactType: 'customer service', areaServed: 'GH', availableLanguage: ['English'],
      ...(phone ? { telephone: phone } : {}), ...(email ? { email } : {}),
    }];
  }

  const people = LEADERS.map((l) => ({
    '@type': 'Person',
    '@id': `${site}/about#${l.id}`,
    name: l.name,
    honorificPrefix: l.prefix,
    jobTitle: l.jobTitle,
    worksFor: { '@id': orgId },
    url: `${site}/about#leadership`,
  }));

  const website = {
    '@type': 'WebSite',
    '@id': `${site}/#website`,
    url: `${site}/`,
    name: COMPANY.name,
    alternateName: COMPANY.alternateName,
    publisher: { '@id': orgId },
    inLanguage: 'en',
  };

  const webpage = {
    '@type': page.type || 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: page.title,
    description: page.description,
    isPartOf: { '@id': `${site}/#website` },
    inLanguage: 'en',
    ...(key === '/' || key === '/about' ? { about: { '@id': orgId }, mainEntity: { '@id': orgId } } : { publisher: { '@id': orgId } }),
  };

  return { '@context': 'https://schema.org', '@graph': [org, ...people, website, webpage] };
}

/** The <head> tags for a path. */
function seoHead(pathname, settings = {}) {
  const site = SITE();
  const { key, page, indexable } = resolvePage(pathname);
  const share = SHARE_ONLY[key];
  if (!indexable && share) {
    return [
      `<title>${esc(share.title)}</title>`,
      `<meta name="description" content="${esc(share.description)}" />`,
      '<meta name="robots" content="noindex, follow" />',
      '<meta property="og:type" content="website" />',
      `<meta property="og:site_name" content="${esc(COMPANY.name)}" />`,
      `<meta property="og:title" content="${esc(share.title)}" />`,
      `<meta property="og:description" content="${esc(share.description)}" />`,
      `<meta property="og:url" content="${esc(`${site}${key}`)}" />`,
      `<meta property="og:image" content="${esc(`${site}/og-image.png`)}" />`,
    ].join('\n    ');
  }
  if (!indexable) {
    return [
      '<title>Dan &amp; Dor Solar Company Limited</title>',
      '<meta name="robots" content="noindex, nofollow" />',
    ].join('\n    ');
  }
  const url = key === '/' ? `${site}/` : `${site}${key}`;
  const image = `${site}/og-image.png`;
  return [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    '<meta name="robots" content="index, follow, max-image-preview:large" />',
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(COMPANY.name)}" />`,
    `<meta property="og:title" content="${esc(page.title)}" />`,
    `<meta property="og:description" content="${esc(page.description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(image)}" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${esc(COMPANY.name)}" />`,
    '<meta property="og:locale" content="en_GH" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${esc(page.title)}" />`,
    `<meta name="twitter:description" content="${esc(page.description)}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
    `<script type="application/ld+json">${jsonForScript(structuredData(key, page, settings))}</script>`,
  ].join('\n    ');
}

const MARKERS = /<!--seo:start-->[\s\S]*?<!--seo:end-->/;
/** index.html with this path's tags in place of the default block. */
function applySeo(html, pathname, settings) {
  if (!MARKERS.test(html)) return html;
  return html.replace(MARKERS, () => `<!--seo:start-->\n    ${seoHead(pathname, settings)}\n    <!--seo:end-->`);
}

function robotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /staff',
    'Disallow: /customer',
    'Disallow: /api/',
    'Disallow: /p/',
    'Disallow: /ps/',
    'Disallow: /downloads/',
    'Disallow: /forgot-password',
    'Disallow: /reset-password',
    '',
    `Sitemap: ${SITE()}/sitemap.xml`,
    '',
  ].join('\n');
}

function sitemapXml(lastmod = new Date()) {
  const day = new Date(lastmod).toISOString().slice(0, 10);
  const pri = { '/': '1.0', '/about': '0.9' };
  const urls = Object.keys(PAGES).map((k) => [
    '  <url>',
    `    <loc>${esc(k === '/' ? `${SITE()}/` : `${SITE()}${k}`)}</loc>`,
    `    <lastmod>${day}</lastmod>`,
    `    <changefreq>${k === '/' || k === '/about' ? 'monthly' : 'yearly'}</changefreq>`,
    `    <priority>${pri[k] || '0.3'}</priority>`,
    '  </url>',
  ].join('\n'));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

module.exports = { SITE, COMPANY, LEADERS, PAGES, resolvePage, structuredData, seoHead, applySeo, robotsTxt, sitemapXml };
