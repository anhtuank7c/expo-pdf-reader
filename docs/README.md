# Documentation

**English** | [Tiếng Việt](README.vi.md)

| Document | Contents |
| --- | --- |
| [Integration guide](en/INTEGRATION.md) | Requirements, installation, the ready screen or the page view alone, sources, APIs, testing, troubleshooting |
| [Custom UI](en/CUSTOM-UI.md) | Features, words and languages, colors, icons, your own buttons, your own screen around `PdfReaderView` |
| [Architecture](en/ARCHITECTURE.md) | Layers, the render thread, where the bytes come from, overlays, text, annotations, signing, links, Android and iOS |
| [Protected books](en/PROTECTED-BOOKS.md) | Device keys, signed requests, licenses, sealed chunks, offline reading, screenshots and leaks, the sample server |
| [Monetization](en/MONETIZATION.md) | Open-core model, the entitlement token, DRM and trusted signing as a subscription, the trust design and standards compliance |
| [Performance](en/PERFORMANCE.md) | Where the cost is, optimizations, measurements, memory, how to measure |

## Diagrams

Generated from one layout with labels in both languages.

| Page | Diagram | SVG |
| --- | --- | --- |
| 0 | Overview (used at the top of the README) | [en](diagrams/svg/en/0-overview.svg), [vi](diagrams/svg/vi/0-overview.svg) |
| 1 | Architecture | [en](diagrams/svg/en/1-architecture.svg), [vi](diagrams/svg/vi/1-architecture.svg) |
| 2 | From a scroll to pixels | [en](diagrams/svg/en/2-rendering.svg), [vi](diagrams/svg/vi/2-rendering.svg) |
| 3 | A protected book | [en](diagrams/svg/en/3-protected-book.svg), [vi](diagrams/svg/vi/3-protected-book.svg) |
| 4 | Notes, undo and backup | [en](diagrams/svg/en/4-annotations.svg), [vi](diagrams/svg/vi/4-annotations.svg) |
| 5 | The Reader screen and its props | [en](diagrams/svg/en/5-reader-ui.svg), [vi](diagrams/svg/vi/5-reader-ui.svg) |

### Editing the diagrams

The SVG files are generated. Edit [`diagrams/build.mjs`](diagrams/build.mjs), then:

```bash
node docs/diagrams/build.mjs        # writes diagrams/svg/{en,vi}/*.svg
```

No draw.io is needed to build them. Each SVG embeds its draw.io model ([`svg-kit.mjs`](diagrams/svg-kit.mjs), shared with expo-morph-menu), so [app.diagrams.net](https://app.diagrams.net) or draw.io desktop open it for editing. They have a white background, readable in GitHub's light and dark themes.
