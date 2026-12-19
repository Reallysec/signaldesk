# Third-Party Notices

SignalDesk is distributed with third-party open-source components. Their
licenses are reproduced below, as required by those licenses. Nothing in this
file grants rights to SignalDesk itself: its open-source core is licensed under
the AGPL-3.0-only ([`LICENSE`](./LICENSE)), and the Enterprise Edition under the
[commercial license](./LICENSE-COMMERCIAL.md). See [`NOTICE`](./NOTICE).

This file is generated. Do not edit by hand:

```bash
npm run notices
```

---

## Upstream project attribution

The SignalDesk web interface is derived from **shadcn-admin**
(https://github.com/satnaing/shadcn-admin), used under the MIT License:

```
MIT License

Copyright (c) 2024 Sat Naing

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## ReUI

Parts of the web interface — components under `app/components/reui/`, page
blocks, and the Pulse Helpdesk template the application shell started from —
are derived from ReUI (https://reui.io), used under license from its authors.

## MPL-2.0 components

`lightningcss` and its platform binaries are licensed under the Mozilla Public
License 2.0. They are build-time dependencies, pulled in by `@tailwindcss/vite`,
which is declared under `devDependencies` — the runtime image is installed with
`npm ci --omit=dev`, so these files are neither linked into nor shipped with the
SignalDesk server runtime. Their source is available at
https://github.com/parcel-bundler/lightningcss. SignalDesk does not modify them.

---

## Package licenses

