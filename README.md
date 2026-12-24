# PDF Toolkit

Free PDF tools that run entirely in the browser: merge, split, rotate, reorder and delete pages, and turn images into a PDF. Six lossless structural jobs. Files never leave the device, there is no daily counter, and the tool works offline after the first visit. It does not compress, OCR, convert to Word, or unlock password-protected files, and it says so.

Live version: https://stealtheye.io/pdf-toolkit?utm_source=github&utm_medium=oss&utm_campaign=pdf-toolkit

## Run it

Serve this folder with any static file server and open it in a browser:

```
python3 -m http.server 8000
```

Then visit http://localhost:8000. The tool uses ES modules, Web Workers and
WebAssembly, so it needs http(s), not a file:// page. Everything runs on the
device. No build step, no backend, no account.

## Licence

StealthEye's own code is MIT — see LICENSE. Bundled third-party components
keep their own licences — see THIRD-PARTY-LICENSES.md.
