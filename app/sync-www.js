// Copia i file del sito (cartella principale del repository) dentro www/ per l'app nativa
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(__dirname, 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
for (const f of ['index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'tgs.png']) fs.copyFileSync(path.join(root, f), path.join(out, f));
console.log('www aggiornata');
