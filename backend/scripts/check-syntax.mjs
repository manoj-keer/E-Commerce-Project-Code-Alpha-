import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, '..');

function collectJsFiles(dirPath, results = []) {
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(fullPath, results);
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
      results.push(fullPath);
    }
  }
  return results;
}

const filesToCheck = [
  ...collectJsFiles(path.join(BACKEND_ROOT, 'src')),
  ...collectJsFiles(path.join(BACKEND_ROOT, 'scripts'))
].sort();

for (const filePath of filesToCheck) {
  execFileSync(process.execPath, ['--check', filePath], { stdio: 'inherit' });
}

console.log(`Checked ${filesToCheck.length} backend JavaScript files cleanly.`);
