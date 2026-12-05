import base64, os

CACHE = r"C:\Users\achay\.zcode\cli\image-cache\sess_711ce444-ceab-4a5f-8a2d-9a10b41a85e1"
refs = {
    "kettlebell": "image-b0ab7ed465b05a8ee0e1d7a5b78ce5a6.png",
    "crescent": "image-1091abb471be06927df0386740bc1e6f.png",
    "elephant": "image-4dc341a32ead4b6501e75027f03c1cd6.png",
}
imgs = {}
for name, fn in refs.items():
    p = os.path.join(CACHE, fn)
    imgs[name] = base64.b64encode(open(p, "rb").read()).decode() if os.path.exists(p) else None
    print(name, "->", "ok" if imgs[name] else "НЕ НАЙДЕН", len(imgs[name] or "") // 1024, "KB")

# Мои SVG (заполнение currentColor, viewBox 0 0 16 16)
svg_feather = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M13.5 2.5C9.5 2.5 4.5 6.5 3 12c-.3 1.2.6 2 1.8 1.7l2.7-.8-.9 2.6c-.4 1.1.7 1.9 1.7 1.4C11 15 14.5 9 13.5 2.5z M3.5 15.5 11 8l-7.5 5.5z"/></svg>'
svg_kg = '<svg viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" d="M5.5 1.5h5c.7 0 1.2.6 1.2 1.2v2.6c1.9 1 3.1 3 3.1 5.2 0 3.5-2.8 6.2-6.3 6.2S2.2 14 2.2 10.5c0-2.2 1.2-4.2 3.1-5.2V2.7c0-.6.6-1.2 1.2-1.2zm1 1.8c-.3 0-.5.2-.5.5v1.6h3v-1.6c0-.3-.2-.5-.5-.5h-2z"/><text x="8" y="12.6" text-anchor="middle" font-family="Arial" font-size="4.6" font-weight="bold" fill="#fff">KG</text></svg>'
svg_eleph = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M15.5 7.2c0-2.8-2.3-5-5.2-5H6.5C3.4 2.2 1 4.7 1 7.8v4.4c0 .9.7 1.6 1.6 1.6.9 0 1.6-.7 1.6-1.6v-1h1.4v2.2c0 .9.7 1.6 1.6 1.6.9 0 1.6-.7 1.6-1.6v-2.4c.4.1.9.2 1.3.2v2.4c0 .9.7 1.6 1.6 1.6.9 0 1.6-.7 1.6-1.6v-3.2c1.7-.7 2.8-2.3 2.8-4.2zm-3.2 1.5c-.7 0-1.2-.5-1.2-1.2 0-.7.5-1.2 1.2-1.2.7 0 1.2.5 1.2 1.2 0 .7-.5 1.2-1.2 1.2z"/></svg>'
svg_crescent = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M14.5 2.5c-.8 5.5-4.5 9.5-10.5 10.5 3.5 2.5 8.5 1 10.5-3 .9-1.9 1-5.3 0-7.5z M2.5 15.5c3-1 6-3.5 7.5-6.5-2.5 1.5-5 4-7.5 6.5z"/></svg>'

def block(svg, label, dark=False):
    bg = "#1c1e19" if dark else "#ffffff"
    color = "#cfd3c4" if dark else "#1c1e19"
    return f'<div class="cell" style="background:{bg};color:{color}"><div class="ico">{svg}</div><div class="lbl">{label}</div></div>'

def refblock(b64, label):
    if not b64:
        return f'<div class="cell ref"><div class="lbl">нет файла</div></div>'
    return f'<div class="cell"><img src="data:image/png;base64,{b64}"/><div class="lbl">{label}</div></div>'

html = f"""<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><title>Иконки wake-классов — сравнение</title>
<style>
  body {{ font-family: Arial, sans-serif; margin: 24px; background: #f5f5f5; color: #222; }}
  h1 {{ font-size: 20px; }} h2 {{ font-size: 15px; margin-top: 28px; }}
  .row {{ display: flex; gap: 18px; flex-wrap: wrap; align-items: stretch; }}
  .cell {{ width: 170px; text-align: center; border: 1px solid #ccc; border-radius: 8px; padding: 12px; background: #fff; }}
  .cell img, .cell .ico svg {{ width: 110px; height: 110px; display: block; margin: 0 auto; }}
  .lbl {{ margin-top: 8px; font-size: 12px; color: #555; }}
  .note {{ font-size: 12px; color: #777; margin-top: 6px; }}
</style></head><body>
<h1>Иконки wake-классов — сравнение (05.12.2026)</h1>

<h2>Heavy — гиря KG</h2>
<div class="row">
  {block(svg_kg, "мой SVG (вектор)")}
  {refblock(imgs["kettlebell"], "референс (сток, с вотермаркой)")}
  {block(svg_kg, "мой SVG на тёмном", dark=True)}
</div>
<p class="note">Референс с вотермаркой стока — в приложение не годится как есть; мой вектор можно чистить до совпадения формы.</p>

<h2>Jumbo — слон</h2>
<div class="row">
  {block(svg_eleph, "мой SVG (вектор)")}
  {refblock(imgs["elephant"], "референс (плоский логотип)")}
  {block(svg_eleph.replace('fill="currentColor"', 'fill="#1f5c8b"'), "мой SVG в синем, как референс")}
</div>

<h2>Light — перо (вариант)</h2>
<div class="row">
  {block(svg_feather, "мой SVG (вектор)")}
  {block(svg_feather, "мой SVG на тёмном", dark=True)}
</div>
<p class="note">Референс для Light не прилагался — proposals welcome.</p>

<h2>Medium — убран из вывода</h2>
<div class="row">
  {block(svg_crescent, "мой SVG (крест-луна) — снят")}
  {refblock(imgs["crescent"], "твой референс-форма")}
</div>

<h2>В контексте таблицы (тёмная тема приложения)</h2>
<div class="cell" style="background:#1c1e19;color:#cfd3c4;width:420px">
  <table style="margin:0 auto;border-collapse:collapse">
    <tr><td style="padding:6px;border:none">AFL214</td><td style="padding:6px;border:none;color:#d9a441">{svg_feather}</td><td style="padding:6px;border:none">A320 <span style="color:#888">/L</span></td></tr>
    <tr><td style="padding:6px;border:none">SDM515</td><td style="padding:6px;border:none;color:#d9a441">{svg_kg}</td><td style="padding:6px;border:none">B744 <span style="color:#888">/H</span></td></tr>
    <tr><td style="padding:6px;border:none">DLH363</td><td style="padding:6px;border:none;color:#d9a441">{svg_eleph}</td><td style="padding:6px;border:none">A388 <span style="color:#888">/J</span></td></tr>
    <tr><td style="padding:6px;border:none">SBI204</td><td style="padding:6px;border:none;color:#888">—</td><td style="padding:6px;border:none">T204 <span style="color:#888">/M</span></td></tr>
  </table>
</div>

</body></html>"""

out = r"D:\AI-Workspace\personal\games\vatsim\uuwv-stands\app\dist\icons-compare.html"
open(out, "w", encoding="utf-8").write(html)
print("written:", out, len(html), "bytes")
