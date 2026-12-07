// Compile la version Linux de Fish dans Docker (Docker doit être démarré).
// Usage : npm run build:linux   →   paquets dans dist-linux/
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const projet = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sortie = path.join(projet, 'dist-linux')
mkdirSync(sortie, { recursive: true })

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error('Docker ne répond pas : démarre Docker Desktop puis relance.')
  process.exit(1)
}

// Volumes nommés : outils Rust, Node et compilation gardés en cache entre deux versions
const r = spawnSync('docker', [
  'run', '--rm',
  '-v', `${projet}:/src:ro`,
  '-v', `${sortie}:/out`,
  '-v', 'fish-linux-cargo:/root/.cargo',
  '-v', 'fish-linux-rustup:/root/.rustup',
  '-v', 'fish-linux-node:/opt',
  '-v', 'fish-linux-cible:/cible',
  'ubuntu:22.04', 'bash', '/src/scripts/linux/build.sh',
], { stdio: 'inherit' })
if (r.status !== 0) {
  console.error(`\nLa compilation Linux a échoué (code ${r.status}).`)
  process.exit(r.status || 1)
}

console.log('\nPaquets Linux dans dist-linux :')
for (const f of readdirSync(sortie)) console.log(`  ${f}  (${(statSync(path.join(sortie, f)).size / 1048576).toFixed(1)} Mo)`)
