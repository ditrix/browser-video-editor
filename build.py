# Собирает index.html: вставляет src/core.js в src/app.html
import pathlib
root = pathlib.Path(__file__).parent
app = (root / 'src/app.html').read_text(encoding='utf-8')
core = (root / 'src/core.js').read_text(encoding='utf-8').replace("if (typeof module !== 'undefined') module.exports = VCore;", '')
body = app.replace('/*__CORE__*/', core)
html = ('<!doctype html><html lang="ru"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '</head><body>' + body + '</body></html>')
(root / 'index.html').write_text(html, encoding='utf-8')
print('index.html собран')
