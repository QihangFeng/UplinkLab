// Bundle the static build for a file:// demo, including fonts and recordings.
import { readFileSync, writeFileSync } from 'node:fs'

const read = (path) => readFileSync('dist/' + path, 'utf8')
const data = (path, type) =>
  'data:' + type + ';base64,' + readFileSync('dist/' + path).toString('base64')
const images = (text) => text.replace(/\.\/(mark|network)\.svg/g, (path) => data(path, 'image/svg+xml'))
const replays = ['drop', 'fjordlink', 'shared', 'recovery'].map(
  (name) =>
    '<script type="application/json" id="replay-' +
    name +
    '">' +
    read('replays/' + name + '.json').replaceAll('<', '\\u003c') +
    '</script>',
)
let html = images(read('index.html'))
  .replace(/<link rel="stylesheet" [^>]*href="([^"]+)">/, (_, path) => {
    const styles = read(path).replace(
      /url\(\.\/([^)]+\.woff2)\)/g,
      (_, font) => 'url(' + data('assets/' + font, 'font/woff2') + ')',
    )
    return '<style>' + styles + '</style>'
  })
  .replace(/<script type="module" [^>]*src="([^"]+)"><\/script>/, (_, path) => {
    const js = images(read(path)).replaceAll(
      './replays/recovery.json',
      data('replays/recovery.json', 'application/json'),
    )
    return '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>'
  })
  .replace('</body>', () => replays.join('\n') + '</body>')
if (html.includes('./assets/')) throw Error('Unbundled asset in portable build')
writeFileSync('dist/UplinkLab.html', html)
