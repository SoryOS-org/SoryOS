#!/usr/bin/env python3
# SoryOS identity artwork and PNG renders. Legacy LordOS asset paths remain API-compatible.
import os
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, 'assets/brand')
ICONS = os.path.join(REPO, 'assets/icons')
KIT = os.path.join(REPO, 'docs/brand')
WORD_BOLD = 'PlusJakartaSans-ExtraBold.ttf'
WORD_MEDIUM = 'PlusJakartaSans-Medium.ttf'


def author():
    """Write the canonical SoryOS SVGs; the crown*.svg names are kept for existing consumers."""
    from fontTools.ttLib import TTFont
    from fontTools.pens.svgPathPen import SVGPathPen
    from fontTools.pens.transformPen import TransformPen

    os.makedirs(OUT, exist_ok=True)
    mint, blue, amber = '#55E6C1', '#62A8FF', '#FFC66D'
    s_path = ('M354 137 C319 99 246 94 190 126 C134 158 145 215 213 240 '
              'L301 273 C367 297 368 351 319 382 C272 412 200 407 157 373')
    orbit = 'M101 328 C55 236 97 126 194 76 C279 32 383 61 431 139'

    def svg(w, h, defs, body, title):
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">\n'
                f'<title>{title}</title><defs>{defs}</defs>\n{body}\n</svg>\n')

    def defs(prefix=''):
        return (f'<linearGradient id="{prefix}s" x1=".12" y1=".85" x2=".88" y2=".15">'
                f'<stop offset="0" stop-color="{mint}"/><stop offset="1" stop-color="{blue}"/></linearGradient>'
                f'<linearGradient id="{prefix}o" x1="0" y1="1" x2="1" y2="0">'
                f'<stop offset="0" stop-color="{mint}"/><stop offset="1" stop-color="{blue}"/></linearGradient>')

    def symbol(color=None, prefix=''):
        if color:
            return (f'<path d="{orbit}" fill="none" stroke="{color}" stroke-width="22" stroke-linecap="round" opacity=".58"/>'
                    f'<path d="{s_path}" fill="none" stroke="{color}" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>'
                    f'<circle cx="431" cy="139" r="23" fill="{color}"/>')
        return (f'<path d="{orbit}" fill="none" stroke="url(#{prefix}o)" stroke-width="22" stroke-linecap="round" opacity=".62"/>'
                f'<path d="{s_path}" fill="none" stroke="url(#{prefix}s)" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>'
                f'<circle cx="431" cy="139" r="23" fill="{amber}"/>')

    def write(name, data):
        with open(os.path.join(OUT, name), 'w') as f:
            f.write(data)
        print(name, len(data.encode()), 'bytes')

    fonts = os.path.join(REPO, 'assets/fonts')
    def outline(font_name, text, x, baseline, size):
        font = TTFont(os.path.join(fonts, font_name))
        cmap, glyphs, metrics = font.getBestCmap(), font.getGlyphSet(), font['hmtx']
        scale, result = size / font['head'].unitsPerEm, ''
        for char in text:
            glyph_name = cmap[ord(char)]
            pen = SVGPathPen(glyphs)
            glyphs[glyph_name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, baseline)))
            result += pen.getCommands()
            x += metrics[glyph_name][0] * scale - 0.01 * size
        font.close()
        return result, x

    def lockup(name, ink, mono=False):
        size = 150
        bold, x = outline(WORD_BOLD, 'Sory', 238, 184, size)
        medium, x = outline(WORD_MEDIUM, 'OS', x, 184, size)
        mark_defs = '' if mono else defs('m')
        mark = symbol('#000' if mono else None, 'm')
        body = (f'<g transform="matrix(.437 0 0 .437 -10 19)">{mark}</g>\n'
                f'<path fill="{ink}" d="{bold}{medium}"/>')
        width = round(x + 16)
        write(name, svg(width, 240, mark_defs, body, 'SoryOS'))
        return mark_defs, body, width

    bg = ('<linearGradient id="bg" x1=".08" y1="0" x2=".92" y2="1"><stop offset="0" stop-color="#15233A"/>'
          '<stop offset="1" stop-color="#203B5D"/></linearGradient>'
          '<radialGradient id="gl" cx=".20" cy=".12" r=".9"><stop offset="0" stop-color="#55E6C1" stop-opacity=".20"/>'
          '<stop offset="1" stop-color="#55E6C1" stop-opacity="0"/></radialGradient>')
    write('crown.svg', svg(512, 512, defs('c'), symbol(None, 'c'), 'SoryOS symbol (legacy filename)'))
    write('crown-mono.svg', svg(512, 512, '', symbol('#000'), 'SoryOS monochrome symbol (legacy filename)'))
    icon = ('<rect width="512" height="512" rx="113" fill="url(#bg)"/><rect width="512" height="512" rx="113" fill="url(#gl)"/>'
            f'<g transform="matrix(.88 0 0 .88 31 35)">{symbol(None, "i")}</g>')
    write('app-icon.svg', svg(512, 512, bg + defs('i'), icon, 'SoryOS'))

    lockup('logo-horizontal-light.svg', '#15233A')
    lockup('logo-horizontal-dark.svg', '#FFFFFF')
    lockup('logo-mono-black.svg', '#000000', mono=True)
    lockup('logo-mono-white.svg', '#FFFFFF', mono=True)
    mark_defs, dark_mark, width = lockup('logo-horizontal-dark.svg', '#FFFFFF')
    scale = 820 / width
    social = ('<rect width="1200" height="630" fill="#10182B"/>'
              '<circle cx="220" cy="110" r="500" fill="#55E6C1" opacity=".14"/>'
              f'<g transform="matrix({scale:.5f} 0 0 {scale:.5f} {(1200-820)/2:.2f} {315-128*scale:.2f})">{dark_mark}</g>')
    write('social-card.svg', svg(1200, 630, mark_defs, social, 'SoryOS'))

    small = ('<rect width="32" height="32" rx="7" fill="#172943"/>'
             '<path d="M22.2 8.4C19.8 6.2 14 6.1 10.8 8.2C7.8 10.2 8.4 13.3 12.1 14.7L17.1 16.5C20.9 17.9 21 21 18.2 22.8C15.6 24.5 11.7 24.2 9.3 22.2" '
             'fill="none" stroke="#61DFC4" stroke-width="3.2" stroke-linecap="round"/>'
             '<circle cx="22.6" cy="8" r="1.6" fill="#FFC66D"/>')
    write('app-icon-small.svg', svg(32, 32, '', small, 'SoryOS icon for small sizes'))
    tiny_s = ('<path d="M12.8 4.2C11.4 2.8 7.6 2.8 5.7 4.2C3.9 5.5 4.2 7.7 6.6 8.6L9.8 9.8'
              'C12.3 10.7 12.4 12.9 10.6 14.1C8.9 15.3 5.9 15.2 4.4 13.8" fill="none" stroke="#000" stroke-width="2.8" stroke-linecap="round"/>')
    write('crown-mono-small.svg', svg(16, 16, '', tiny_s, 'SoryOS monochrome symbol for small sizes'))


RENDERS = [
    ('lordos-crown.png', 'crown.svg', 256, None),
    ('lordos-crown-512.png', 'crown.svg', 512, None),
    *[(f'lordos-icon-{s}.png', 'app-icon-small.svg' if s <= 32 else 'app-icon.svg', s, None)
      for s in (16, 32, 64, 128, 256, 512, 1024)],
    *[(f'lordos-glyph-{tone}-{s}.png', 'crown-mono-small.svg' if s <= 16 else 'crown-mono.svg', s, col)
      for tone, col in (('light', '#f5f5f7'), ('dark', '#1d1d1f')) for s in (16, 32)],
]
KIT_PNG = [
    *[(f'png/app-icon-{s}.png', 'app-icon-small.svg' if s <= 32 else 'app-icon.svg', s) for s in (16, 32, 64, 128, 256, 512, 1024)],
    ('png/crown-256.png', 'crown.svg', 256), ('png/crown-512.png', 'crown.svg', 512),
    *[(f'png/logo-horizontal-{t}-{w}.png', f'logo-horizontal-{t}.svg', w) for t in ('light', 'dark') for w in (400, 800)],
    *[(f'png/logo-mono-{t}-800.png', f'logo-mono-{t}.svg', 800) for t in ('white', 'black')],
    ('png/social-card-1200x630.png', 'social-card.svg', 1200),
    ('favicon/favicon-32.png', 'app-icon-small.svg', 32),
    ('favicon/apple-touch-icon-180.png', 'app-icon.svg', 180), ('favicon/favicon-512.png', 'app-icon.svg', 512),
]
KIT_SVG = ['crown.svg', 'crown-mono.svg', 'crown-mono-small.svg', 'app-icon.svg', 'app-icon-small.svg',
           'logo-horizontal-light.svg', 'logo-horizontal-dark.svg', 'logo-mono-white.svg', 'logo-mono-black.svg', 'social-card.svg']
SWATCHES = [('mint', '#55E6C1'), ('sky', '#62A8FF'), ('amber', '#FFC66D'), ('navy', '#15233A'), ('deep-blue', '#203B5D')]


def render():
    rsvg = shutil.which('rsvg-convert')
    if not rsvg:
        sys.exit('gen-brand: rsvg-convert not found (Debian: apt install librsvg2-bin)')
    for out, source, width, color in RENDERS:
        path = os.path.join(ICONS, out)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        data = open(os.path.join(OUT, source), 'rb').read()
        if color:
            data = data.replace(b'stroke="#000"', f'stroke="{color}"'.encode()).replace(b'fill="#000"', f'fill="{color}"'.encode())
        subprocess.run([rsvg, '-w', str(width), '-o', path], input=data, check=True)
        print(os.path.relpath(path, REPO))
    for out, source, width in KIT_PNG:
        path = os.path.join(KIT, out)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        subprocess.run([rsvg, '-w', str(width), '-o', path, os.path.join(OUT, source)], check=True)
        print(os.path.relpath(path, REPO))
    os.makedirs(os.path.join(KIT, 'svg'), exist_ok=True)
    for name in KIT_SVG:
        shutil.copyfile(os.path.join(OUT, name), os.path.join(KIT, 'svg', name))
    shutil.copyfile(os.path.join(OUT, 'app-icon-small.svg'), os.path.join(KIT, 'favicon/favicon.svg'))
    os.makedirs(os.path.join(KIT, 'swatches'), exist_ok=True)
    for name, color in SWATCHES:
        with open(os.path.join(KIT, 'swatches', name + '.svg'), 'w') as f:
            f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 32" width="64" height="32"><rect x=".5" y=".5" width="63" height="31" rx="6" fill="{color}"/></svg>\n')
    active_swatches = {name + '.svg' for name, _ in SWATCHES}
    for name in os.listdir(os.path.join(KIT, 'swatches')):
        path = os.path.join(KIT, 'swatches', name)
        if name.endswith('.svg') and name not in active_swatches and os.path.isfile(path):
            os.unlink(path)
    print('docs/brand/svg/*.svg, docs/brand/favicon/favicon.svg, docs/brand/swatches/*.svg')


if __name__ == '__main__':
    if '--svg' in sys.argv:
        author()
    render()
