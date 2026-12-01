import urllib.request, urllib.parse, re, json, gzip
from pathlib import Path
out = {}
for q in ['mew ex 158/128', 'pikachu ex 149/128', 'coffret 30e anniversaire mew figurine']:
    for ua in ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36']:
        u = 'https://www.ebay.fr/sch/i.html?' + urllib.parse.urlencode({'_nkw': q, 'LH_Sold': 1, 'LH_Complete': 1, '_ipg': 120})
        try:
            req = urllib.request.Request(u, headers={'User-Agent': ua, 'Accept-Language': 'fr-FR,fr;q=0.9', 'Accept': 'text/html', 'Accept-Encoding': 'gzip'})
            with urllib.request.urlopen(req, timeout=30) as r:
                b = r.read(); b = gzip.decompress(b) if r.headers.get('Content-Encoding') == 'gzip' else b
                h = b.decode('utf-8', 'ignore'); code = r.status
        except Exception as e:
            h = ''; code = str(e)
        Path(f"diag/sold_{len(out)}.html").write_text(h[:3000000])
        out[q] = {'code': code, 'len': len(h), 'sold_marks': len(re.findall(r'Vendu le', h))}
print(json.dumps(out, ensure_ascii=False))
Path('diag/sold.json').write_text(json.dumps(out, ensure_ascii=False))
