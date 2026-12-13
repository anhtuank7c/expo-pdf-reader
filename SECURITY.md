# Security policy

## Supported versions

Security fixes are released for the latest minor version on npm.

## Reporting a vulnerability

Do not open a public issue. Report it privately through GitHub: on the repository page, open **Security → Report a vulnerability** ([direct link](https://github.com/anhtuank7c/expo-pdf-reader/security/advisories/new)).

Include the affected version, a description of the problem and, if possible, steps to reproduce it. You will get a reply within 7 days. Once a fix is published, the advisory is made public with credit to the reporter unless you ask otherwise.

## Scope

In scope: the published package — the native module (PDF parsing through PDFium, the encrypted cache, device keys, license verification, signed requests, TLS pinning, PDF signing and signature checks) and the JavaScript in `src/`.

PDFium itself is a prebuilt library from [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries), pinned by SHA-256 in `scripts/fetch-pdfium.mjs`. A PDFium bug that this package does not make worse is best reported to [PDFium](https://pdfium.googlesource.com/pdfium/); tell us too, so the pinned build can be updated.

The sample book server in `server/` and the example app are demo code and not part of the published package, but reports about them are welcome: the protection of books depends on the server as much as on the app.
