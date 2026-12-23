import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// The viewer, the sunlight page and the guide.
const PAGES = ['index.html', 'solar.html', 'guide.html'];

// Public address of the deployed site (e.g. https://<user>.github.io/<repo>/). Canonical links, social previews and
// the sitemap need absolute URLs, so they are only emitted when this is set: SITE_URL=https://… npm run build
const siteUrl = process.env.SITE_URL?.replace(/\/?$/, '/');

// Cloudflare Web Analytics site token (cookie-free page-view counts). Only production builds that set it get the
// beacon, so local dev and builds without the variable send nothing anywhere: CF_BEACON_TOKEN=… npm run build
const beaconToken = process.env.CF_BEACON_TOKEN?.trim();
if (beaconToken && !/^[0-9a-f]{32}$/i.test(beaconToken)) {
  throw new Error('CF_BEACON_TOKEN should be the 32-character hex token from Cloudflare Web Analytics');
}

// What the viewer is, for search engines (schema.org).
const appData = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'CityLens',
  url: siteUrl,
  description: 'Free online 3D viewer for CityGML 1.0, 2.0 and 3.0 files.',
  applicationCategory: 'DesignApplication',
  operatingSystem: 'Any',
  browserRequirements: 'Requires JavaScript and WebGL',
  image: `${siteUrl}og-image.png`,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  author: { '@type': 'Person', name: 'Oğuzhan Özdemir', url: 'https://github.com/OzdemirOguzhan' },
};

export default defineConfig({
  // Relative asset URLs, so the built site works from any folder or sub-path
  // (e.g. https://<user>.github.io/<repo>/) without knowing the path at build time.
  base: './',
  build: {
    rolldownOptions: {
      input: PAGES.map((page) => fileURLToPath(new URL(page, import.meta.url))),
    },
  },
  plugins: [{
    name: 'site-address',
    // Everything that names the site's own address. The canonical link makes ?sample=… links count as the viewer.
    transformIndexHtml: (html, ctx) => {
      if (!siteUrl) return [];
      const page = ctx.path.replace(/^\//, '').replace(/^index\.html$/, '');
      return [
        ['link', { rel: 'canonical', href: siteUrl + page }],
        ['meta', { property: 'og:url', content: siteUrl + page }],
        ['meta', { property: 'og:image', content: `${siteUrl}og-image.png` }],
        ['meta', { property: 'og:image:width', content: '1200' }],
        ['meta', { property: 'og:image:height', content: '630' }],
        ['meta', { property: 'og:image:alt', content: 'CityLens showing a furnished CityGML house cut open by a section plane' }],
        ['meta', { name: 'twitter:image', content: `${siteUrl}og-image.png` }],
        ...(page ? [] : [['script', { type: 'application/ld+json' }, JSON.stringify(appData)]]),
      ].map(([tag, attrs, children]) => ({ tag, attrs, children, injectTo: 'head' }));
    },
    generateBundle() {
      if (!siteUrl) return;
      const urls = PAGES.map((page) => `  <url><loc>${siteUrl}${page.replace('index.html', '')}</loc></url>\n`).join('');
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`,
      });
    },
  }, {
    name: 'cloudflare-web-analytics',
    apply: 'build',
    transformIndexHtml: () => (beaconToken ? [{
      tag: 'script',
      attrs: { defer: true, src: 'https://static.cloudflareinsights.com/beacon.min.js', 'data-cf-beacon': JSON.stringify({ token: beaconToken }) },
      injectTo: 'body',
    }] : []),
  }],
});
