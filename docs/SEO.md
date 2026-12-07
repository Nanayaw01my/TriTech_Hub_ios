# Search engines & company identity: dandorsolar.site

How the website tells Google who **DAN & DOR SOLAR COMPANY LIMITED** is, and how to
connect it to Google Search Console.

## 1. How it works (technology)

- The site is a React single-page app (Vite), served by the Node/Express backend on Render.
- Every page used to receive the same `index.html`. The server now fills in each
  public page's own **title, description, canonical URL, robots rule, Open Graph
  and Twitter tags, and Schema.org JSON-LD** before sending it. Google therefore
  sees them in the HTML itself, without running the app.
  - Code: `backend/utils/seo.js`
  - Wiring: `backend/server.js`
  - Default block: `frontend/index.html`, between `<!--seo:start-->` and `<!--seo:end-->`
- `robots.txt` and `sitemap.xml` are served by the backend.

## 2. What changed

| Area | Change |
|---|---|
| Homepage `/` | Shows the login screen **at `/` itself**, instead of jumping to `/login`, so Google indexes the main address. It looks and works the same; signed-in users still go to their dashboards. |
| Homepage title | `Dan & Dor Solar Company Limited \| Solar, CCTV, Starlink, IT & Phones in Bogoso, Ghana` |
| Homepage description | Company name, Bogoso, Western Region, Ghana, and all business activities |
| Homepage content | The company name is now the page's main heading (same look). A short "About Dan & Dor Solar Company Limited" section with a link to About us. |
| New page `/about` | **About Us & Leadership**: who the company is, its services, its commitment, **Company leadership** (CEO Mr. Daniel Kwesi Ayamba, MD Mr. Michael Atanga, at `/about#leadership`) and its location, with the phone, email and address from Settings |
| Footer (all public pages) | Added an "About us" link |
| Canonical URLs | Every public page has its own. `/login` points to `/`, the same screen. |
| Robots | Public pages: `index, follow`. Accounts (`/admin`, `/staff`, `/customer`), payment links (`/p/`, `/ps/`), password pages and unknown URLs: `noindex, nofollow`, with no structured data. |
| `robots.txt` | Allows the public site, blocks private areas, and points to the sitemap |
| `sitemap.xml` | `/`, `/about`, `/terms`, `/privacy`, `/refunds`, `/cookies`, `/data-deletion` |
| Open Graph / Twitter | Title, description, URL and a 1200×630 share image (`/og-image.png`) for WhatsApp, Facebook and X previews |
| Company name | The default name is now "Dan & Dor Solar Company Limited" everywhere. **Also update it in Admin → Settings** (see section 5). |

## 3. Structured data (JSON-LD)

One `@graph` block per public page, following Schema.org and Google's Organization
guidelines:

- **Organization** (`https://dandorsolar.site/#organization`):
  - `name`: Dan & Dor Solar Company Limited
  - `legalName`: DAN & DOR SOLAR COMPANY LIMITED
  - `alternateName`, `url`, `logo` (1024×1024), `description`
  - `address`: Bogoso, Western Region, GH
  - `areaServed`: Ghana
  - `knowsAbout`: the business activities
  - `email`, `telephone` and `contactPoint`, **only when set in Settings**
  - `employee`: links to both leaders
- **Person, CEO**: Mr. Daniel Kwesi Ayamba, `jobTitle` "Chief Executive Officer", `worksFor` the Organization
- **Person, MD**: Mr. Michael Atanga, `jobTitle` "Managing Director", `worksFor` the Organization
- **WebSite**: site name "Dan & Dor Solar Company Limited", published by the Organization
- **WebPage** / **AboutPage** for the page itself; the homepage and About page are `about` the Organization

**Deliberately not included**, because nothing is verified:
- social media profiles (`sameAs`)
- registration or tax numbers
- founding date
- biographies
- a street address beyond what Admin → Settings holds

When the company has official social pages, add their URLs as a `sameAs` list in
`backend/utils/seo.js`, but only real, official accounts.

Checked by `backend/__tests__/seo.test.js`:
- the JSON-LD parses, and every `@id` it references exists;
- exactly one block per page;
- private pages have none;
- empty Settings values are left out;
- a Settings value can't break out of the script tag.

## 4. Google Search Console

1. **Add the site:** go to <https://search.google.com/search-console> → **Add property** →
   **Domain** → `dandorsolar.site`.
2. **Verify ownership (Domain property, recommended):** Google shows a **TXT record**.
   - Add it in the DNS settings where the domain `dandorsolar.site` is managed.
   - Wait a few minutes, then click **Verify**.
   - *If you choose a "URL prefix" property instead* (`https://dandorsolar.site/`), pick **HTML tag**.
     Send the `google-site-verification` tag to your developer to add to the
     `frontend/index.html` head, outside the seo markers, then redeploy and click **Verify**.
3. **Submit the sitemap:** Search Console → **Sitemaps** → enter `sitemap.xml` → **Submit**.
4. **Request indexing:** Search Console → **URL inspection** →
   - `https://dandorsolar.site/` → **Request indexing**
   - `https://dandorsolar.site/about` → **Request indexing**
5. **Test the structured data:**
   - **Rich Results Test**: <https://search.google.com/test/rich-results>. Enter
     `https://dandorsolar.site/` and then `/about`. "Organization" should be detected
     with no errors.
   - **Schema Markup Validator**: <https://validator.schema.org/>. Enter the same URLs.
     Organization, Person (×2), WebSite and WebPage/AboutPage should show with no errors.
6. **Mobile check:** run Lighthouse in Chrome DevTools, or PageSpeed Insights
   (<https://pagespeed.web.dev/>), on `/` and `/about`.

Google decides for itself what to show in results. These changes give it
accurate, consistent and verifiable information. They do **not** guarantee that
the CEO's name, a knowledge panel or a logo will appear. Consistency across
the web (the same company name, address and leaders on any official profiles or
directory listings, such as a Google Business Profile) strengthens the association
over time.

## 5. To do in the admin (not code)

- **Admin → Settings → Business name:** set it to **Dan & Dor Solar Company Limited**.
  It appears in every footer.
- **Admin → Settings:** make sure the **phone number, email and address** are correct.
  They feed the website and the structured data. Leave a field empty rather than guess.
- **Optional:** create a **Google Business Profile** for the company in Bogoso, using
  exactly the same name, address and phone number.
