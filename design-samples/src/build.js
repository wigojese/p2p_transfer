// Builds the self-contained prototypes: node design-samples/src/build.js
const fs = require('fs'), path = require('path');
const src = __dirname;
const names = ['directions', 'screens', 'variants', 'v1-tiles', 'v2-crossing', 'v3-folio'];
for (const [from, to] of names.map(n => [`${n}.template.html`, `${n}.html`])) {
  if (!fs.existsSync(path.join(src, from))) continue;
  const html = fs.readFileSync(path.join(src, from), 'utf8')
    // {{>file}} pastes in a shared source file; {{name}} embeds fonts/name.woff2
    .replace(/\{\{>([\w.-]+)\}\}/g, (_, file) => fs.readFileSync(path.join(src, file), 'utf8'))
    .replace(/\{\{(\w+)\}\}/g,
    (_, name) => fs.readFileSync(path.join(src, 'fonts', `${name}.woff2`)).toString('base64'));
  fs.writeFileSync(path.join(src, '..', to), html);
  console.log(to, html.length);
}
