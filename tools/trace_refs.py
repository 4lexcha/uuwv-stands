import os, sys
import numpy as np
from PIL import Image
import potrace
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

CACHE = r"C:\Users\achay\.zcode\cli\image-cache\sess_711ce444-ceab-4a5f-8a2d-9a10b41a85e1"
OUT = r"D:\AI-Workspace\personal\games\vatsim\uuwv-stands\scratch"

# (имя, файл, полу-кроп, порог тёмных)
JOBS = [
    ("feather",   "image-1091abb471be06927df0386740bc1e6f.png", None,        200),
    ("kettlebell","image-b0ab7ed465b05a8ee0e1d7a5b78ce5a6.png", "left-half", 200),
    ("elephant",  "image-4dc341a32ead4b6501e75027f03c1cd6.png", None,        170),
]

def mask_from(img, thr):
    rgba = img.convert("RGBA")
    bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    flat = Image.alpha_composite(bg, rgba).convert("L")
    g = np.asarray(flat)
    return g < thr  # True = форма

def crop_mask(mask):
    ys, xs = np.where(mask)
    if not len(xs): return None
    return mask[ys.min():ys.max()+1, xs.min():xs.max()+1]

def mask_to_path(mask, size=24):
    m = crop_mask(mask)
    h, w = m.shape
    # potracer инвертирует вход и порогит только не-bool: передаём bool-инверсию
    bm = potrace.Bitmap(~m.astype(bool))
    plist = bm.trace(turdsize=max(4, min(h, w) // 60), alphamax=1.0, opticurve=1)
    scale = size / max(w, h)
    ox, oy = w / 2, h / 2

    def pt(p):
        return f"{(p.x - ox) * scale + size / 2:.2f} {(p.y - oy) * scale + size / 2:.2f}"

    parts = []
    for curve in plist:
        parts.append(f"M{pt(curve.start_point)}")
        for seg in curve:
            if seg.is_corner:
                parts.append(f"L{pt(seg.c)}L{pt(seg.end_point)}")
            else:
                parts.append(f"C{pt(seg.c1)} {pt(seg.c2)} {pt(seg.end_point)}")
        parts.append("Z")
    return " ".join(parts), w, h

results = {}
for name, fn, crop, thr in JOBS:
    img = Image.open(os.path.join(CACHE, fn))
    print(name, "оригинал:", img.size)
    mask = mask_from(img, thr)
    if crop == "left-half":
        w = mask.shape[1] // 2
        mask = mask[:, :w]   # светлая половина (чёрная гиря)
    p, w, h = mask_to_path(mask)
    # кропнутый референс в PNG для страницы
    cm = crop_mask(mask)
    ref = Image.fromarray(np.where(cm, 0, 255).astype(np.uint8))
    ref_path = os.path.join(OUT, f"ref-{name}.png")
    ref.save(ref_path)
    results[name] = (p, ref_path)
    print(f"  {name}: контур {len(p)} символов, маска {cm.shape[1]}x{cm.shape[0]} -> {ref_path}")

# сравнительная страница
def cell(svg, label, dark=False):
    bg = "#1c1e19" if dark else "#ffffff"
    color = "#cfd3c4" if dark else "#1c1e19"
    return (f'<div class="cell" style="background:{bg};color:{color}">'
            f'<div class="ico">{svg}</div><div class="lbl">{label}</div></div>')

def refcell(png, label):
    return (f'<div class="cell"><img src="data:image/png;base64,{base64(png)}"/>'
            f'<div class="lbl">{label}</div></div>')

def base64(png):
    import base64
    return base64.b64encode(open(png, "rb").read()).decode()

svg_feather = f'<svg viewBox="0 0 24 24" fill="currentColor">{results["feather"][0]}</svg>'
svg_kg      = f'<svg viewBox="0 0 24 24" fill="currentColor">{results["kettlebell"][0]}</svg>'
svg_eleph   = f'<svg viewBox="0 0 24 24" fill="currentColor">{results["elephant"][0]}</svg>'

html = f"""<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><title>Иконки из референсов — трассировка</title>
<style>
 body {{ font-family: Arial, sans-serif; margin: 24px; background: #f5f5f5; color: #222; }}
 h1 {{ font-size: 20px; }} h2 {{ font-size: 15px; margin-top: 28px; }}
 .row {{ display: flex; gap: 18px; flex-wrap: wrap; }}
 .cell {{ width: 190px; text-align: center; border: 1px solid #ccc; border-radius: 8px; padding: 12px; background: #fff; }}
 .cell img, .cell .ico svg {{ width: 140px; height: 140px; display: block; margin: 0 auto; }}
 .lbl {{ margin-top: 8px; font-size: 12px; color: #555; }}
</style></head><body>
<h1>Иконки wake-классов, векторизованные из твоих референсов</h1>

<h2>Heavy — гиря (половина референса, светлая)</h2>
<div class="row">
  {refcell(results["kettlebell"][1], "референс (кроп)")}
  {cell(svg_kg, "SVG-трассировка")}
  {cell(svg_kg, "на тёмном", dark=True)}
</div>

<h2>Jumbo — слон</h2>
<div class="row">
  {refcell(results["elephant"][1], "референс (кроп)")}
  {cell(svg_eleph, "SVG-трассировка")}
  {cell(svg_eleph, "на тёмном", dark=True)}
</div>

<h2>Light — перо</h2>
<div class="row">
  {refcell(results["feather"][1], "референс (кроп)")}
  {cell(svg_feather, "SVG-трассировка")}
  {cell(svg_feather, "на тёмном", dark=True)}
</div>

<h2>В контексте таблицы приложения</h2>
<div class="cell" style="background:#1c1e19;color:#cfd3c4;width:480px">
  <table style="margin:0 auto;border-collapse:collapse">
    <tr><td style="padding:8px;border:none">AFL214</td><td style="padding:8px;border:none;color:#d9a441">{svg_feather}</td><td style="padding:8px;border:none">A320 <span style="color:#888">/L</span></td></tr>
    <tr><td style="padding:8px;border:none">SDM515</td><td style="padding:8px;border:none;color:#d9a441">{svg_kg}</td><td style="padding:8px;border:none">B744 <span style="color:#888">/H</span></td></tr>
    <tr><td style="padding:8px;border:none">DLH363</td><td style="padding:8px;border:none;color:#d9a441">{svg_eleph}</td><td style="padding:8px;border:none">A388 <span style="color:#888">/J</span></td></tr>
    <tr><td style="padding:8px;border:none">SBI204</td><td style="padding:8px;border:none;color:#888">—</td><td style="padding:8px;border:none">T204 <span style="color:#888">/M</span></td></tr>
  </table>
</div>

</body></html>"""

out = r"D:\AI-Workspace\personal\games\vatsim\uuwv-stands\app\dist\icons-compare.html"
open(out, "w", encoding="utf-8").write(html)
print("page written:", out, len(html), "bytes")
