// Copia il sito in www/ e marca questa build come app clienti
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(__dirname, 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
for (const f of ['manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'tgs.png']) fs.copyFileSync(path.join(root, f), path.join(out, f));
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
html = html.replace('<head>', '<head><script>window.ORAMIA_APP="clienti"</script>');
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('www clienti aggiornata');
