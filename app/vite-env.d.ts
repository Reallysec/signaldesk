/// <reference types="vite/client" />

// Vendored ReUI components guard their development-only warnings with
// `process.env.NODE_ENV !== "production"`, which does not exist in a browser
// bundle. Declared this narrowly rather than adding "node" to tsconfig
// `types`, which would also put fs, Buffer and __dirname in scope for client
// code that must never reach for them.
declare const process: { env: { NODE_ENV: string } }
