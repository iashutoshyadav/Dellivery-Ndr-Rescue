import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Per-brand configuration (G2): tone, allowed actions, languages, ops contact.
// Brands missing from the file inherit "_default".
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'brands.json');
let cache = null;

export function loadBrands() {
  if (!cache) cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cache;
}

export function brandConfig(brand) {
  const all = loadBrands();
  return { ...all._default, ...(all[brand] || {}) };
}

export function saveBrand(brand, patch) {
  const all = loadBrands();
  all[brand] = { ...(all[brand] || {}), ...patch };
  fs.writeFileSync(file, JSON.stringify(all, null, 2));
  return brandConfig(brand);
}

// Pick a reply language the brand supports, falling back to English.
export function allowedLanguage(brand, lang) {
  const cfg = brandConfig(brand);
  return cfg.languages.includes(lang) ? lang : 'en';
}
