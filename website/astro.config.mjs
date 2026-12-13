// @ts-check
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

const repo = 'https://github.com/anhtuank7c/expo-pdf-reader';
const url = 'https://anhtuank7c.github.io/expo-pdf-reader/';
// Sister packages by the same author: the sites and READMEs link to each other.
const carousel = 'https://anhtuank7c.github.io/expo-morph-carousel/';
const menu = 'https://anhtuank7c.github.io/expo-morph-menu/';
const stt = 'https://anhtuank7c.github.io/expo-stt/';

/** Share image, sitemap and what the package is (schema.org), for search and link previews. */
const head = [
  { tag: 'meta', attrs: { property: 'og:image', content: `${url}og.png` } },
  { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
  { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
  { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
  { tag: 'meta', attrs: { name: 'twitter:image', content: `${url}og.png` } },
  { tag: 'meta', attrs: { name: 'keywords', content: 'react native pdf, expo pdf viewer, pdfium react native, pdf reader expo, pdf annotations, pdf signing pades, ranged streaming pdf, encrypted pdf cache, drm pdf react native' } },
  { tag: 'link', attrs: { rel: 'sitemap', href: '/expo-pdf-reader/sitemap-index.xml' } },
  {
    tag: 'script',
    attrs: { type: 'application/ld+json' },
    content: JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'SoftwareSourceCode',
      name: 'expo-pdf-reader',
      description: 'A fast PDF reader for Expo on PDFium: tiled rendering, ranged streaming with an encrypted cache, annotations, search, signing and protected books. iOS, Android. Prebuilt PDFium included.',
      url,
      codeRepository: repo,
      programmingLanguage: ['TypeScript', 'Swift', 'Kotlin', 'C++'],
      runtimePlatform: ['React Native', 'Expo', 'iOS', 'Android'],
      license: 'https://opensource.org/licenses/MIT',
      author: { '@type': 'Person', name: 'Tuan Nguyen', url: 'https://github.com/anhtuank7c' },
      sameAs: [repo, 'https://www.npmjs.com/package/expo-pdf-reader'],
    }),
  },
];

export default defineConfig({
  site: 'https://anhtuank7c.github.io',
  base: '/expo-pdf-reader',
  // Demo sources shown on the pages live outside the site folder.
  vite: { server: { fs: { allow: ['..'] } } },
  integrations: [
    starlight({
      title: 'PDF Reader',
      description:
        'A fast PDF reader for Expo on PDFium: tiled rendering, ranged streaming with an encrypted cache, annotations, search, signing and protected books. iOS and Android.',
      logo: { src: './src/assets/logo.svg', alt: 'expo-pdf-reader' },
      favicon: '/favicon.svg',
      head,
      social: [
        { icon: 'github', label: 'GitHub', href: repo },
        { icon: 'npm', label: 'npm', href: 'https://www.npmjs.com/package/expo-pdf-reader' },
      ],
      editLink: { baseUrl: `${repo}/edit/main/website/` },
      defaultLocale: 'root',
      locales: {
        root: { label: 'English', lang: 'en' },
        vi: { label: 'Tiếng Việt', lang: 'vi' },
      },
      customCss: ['./src/styles/custom.css'],
      sidebar: [
        {
          label: 'Start here',
          translations: { vi: 'Bắt đầu' },
          items: [{ slug: 'getting-started' }, { slug: 'usage' }],
        },
        {
          label: 'Guides',
          translations: { vi: 'Hướng dẫn' },
          items: [
            { slug: 'guides/integration' },
            { slug: 'guides/custom-ui' },
            { slug: 'guides/protected-books' },
            { slug: 'guides/performance' },
            { slug: 'guides/architecture' },
          ],
        },
        {
          label: 'Reference',
          translations: { vi: 'Tham khảo' },
          items: [{ slug: 'reference/api' }, { slug: 'reference/platforms' }],
        },
        {
          label: 'Measured',
          translations: { vi: 'Đo đạc' },
          items: [{ slug: 'benchmarks' }, { slug: 'comparison' }],
        },
        {
          label: 'More from the author',
          translations: { vi: 'Cùng tác giả' },
          items: [
            {
              label: 'Morph Carousel: a liquid carousel for Expo',
              translations: { vi: 'Morph Carousel: carousel hiệu ứng liquid cho Expo' },
              link: carousel,
            },
            {
              label: 'Morph Menu: a morphing FAB menu for expo-router',
              translations: { vi: 'Morph Menu: nút FAB biến hình cho expo-router' },
              link: menu,
            },
            {
              label: 'STT: speech to text for Expo',
              translations: { vi: 'STT: chuyển giọng nói thành văn bản cho Expo' },
              link: stt,
            },
          ],
        },
      ],
    }),
  ],
});
