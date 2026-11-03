// Copies lib/*.js into site/lib so the static site works without a build step.
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync(new URL('../site/lib/', import.meta.url), { recursive: true });
for (const f of ['curves.js', 'fees.js']) {
  copyFileSync(new URL(`../lib/${f}`, import.meta.url), new URL(`../site/lib/${f}`, import.meta.url));
}
console.log('site/lib synced');
