import { build } from 'esbuild'
import { writeFileSync, cpSync, mkdirSync } from 'node:fs'
mkdirSync('web', { recursive: true })
cpSync('public', 'web', { recursive: true })
await build({
  stdin: {
    contents:
      "import React from 'react';import {createRoot} from 'react-dom/client';import App from './app/page.jsx';import './app/globals.css';createRoot(document.getElementById('root')).render(<App/>)",
    resolveDir: process.cwd(),
    loader: 'jsx',
  },
  bundle: true,
  external: ['/inter.woff2', '/stadium.webp'],
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: 'web/client.js',
  jsx: 'automatic',
})
writeFileSync(
  'web/index.html',
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CricPulse • Live Match Centre</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.png"><link rel="stylesheet" href="/client.css"><script defer src="/client.js"></script></head><body><div id="root"></div></body></html>',
)
