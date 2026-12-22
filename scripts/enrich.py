#!/usr/bin/env python3
"""Enrich flagged auctions with facts from the documents that only logged-in users can open (T1580).

Usage (after a Chave Móvel Digital login, see CLAUDE.md):
    /tmp/pdfenv/bin/python scripts/enrich.py NP1283792026 NP1281172026
    (venv: python3 -m venv /tmp/pdfenv && /tmp/pdfenv/bin/pip install pypdf pypdfium2; needs `tesseract` with "por" for scans)

Steps, all by script (no model reading the PDFs): download the PDFs through Jose's Chrome (port 9222, cookie el_user),
text with pypdf (OCR with tesseract for scans), regex for area / tax value / share / address, then ONE short Haiku call
for the plain-Portuguese sentence "what is this right". The PDFs stay in docs/<ref>/ and are never published.
Writes item["extra"] in data/leiloamos.json. Prints the Haiku cost.
"""
import base64, json, os, re, subprocess, sys, tempfile, time
from urllib.parse import quote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", "leiloamos.json")
DOCS = os.path.join(os.path.dirname(ROOT), "docs")
sys.path.insert(0, os.path.expanduser("~/dev/login-broker"))
import broker, chrome_tab  # noqa: E402

broker.CDP = chrome_tab.CDP = "http://127.0.0.1:9222"
eur = lambda v: f"{v:,.0f} €".replace(",", " ")
num = lambda s: float(s.replace(".", "").replace(",", ".")) if "," in s else float(s)
m2 = lambda s: f"{num(s):,.0f}".replace(",", " ")           # "93,0000" -> "93"
pt = lambda x, d=2: f"{x:,.{d}f}".replace(",", " ").replace(".", ",")


def maps(q):
    return "https://www.google.com/maps/search/?api=1&query=" + quote(q)


# ---------- 1. download through the logged-in Chrome ----------
def download(refs):
    tab = chrome_tab.open_url("https://www.e-leiloes.pt/evento/" + refs[0])
    time.sleep(6)
    js = """window.__f=null;(async()=>{var c=document.cookie.split('; ').find(x=>x.startsWith('el_user='));
    if(!c){window.__f='NOLOGIN';return}var tok=decodeURIComponent(c.slice(8));var out={};
    for(var ref of %s){var j=await (await fetch('/api/Eventos/'+ref+'/',{headers:{Authorization:tok}})).json();var it=j.item;
      var o={item:{morada:it.morada,n:it.moradaNumero,andar:it.moradaAndar,cp:it.moradaCP,conc:it.moradaConcelho,freg:it.moradaFreguesia,
        lat:it.coordenadasLAT,lon:it.coordenadasLON,visitas:it.visitas,descricao:it.descricao,obs:it.observacoes},docs:[]};
      for(var a of (it.anexos||[])){var r=await fetch('/api/FileOpen?file='+a.anexo+'&embed=true',{headers:{Authorization:tok}});
        var b=new Uint8Array(await r.arrayBuffer());var s='';for(var i=0;i<b.length;i+=8192)s+=String.fromCharCode.apply(null,b.subarray(i,i+8192));
        o.docs.push({desc:a.descricao,ok:r.status==200,b64:btoa(s)})}
      out[ref]=o}window.__f=JSON.stringify(out)})().catch(e=>{window.__f='ERR '+e});1""" % json.dumps(refs)
    broker.cdp_eval(tab, js)
    for _ in range(60):
        time.sleep(2)
        ok, n = broker.cdp_eval(tab, "window.__f?window.__f.length:0")
        if ok and n not in ("", "0"):
            break
    n = int(n or 0)
    if not n:
        sys.exit("no answer from the page")
    if broker.cdp_eval(tab, "window.__f.slice(0,7)")[1] == "NOLOGIN":
        sys.exit("NOT LOGGED IN: run the e-leiloes.pt login first (see CLAUDE.md)")
    raw = "".join(broker.cdp_eval(tab, f"window.__f.slice({i},{i + 200000})")[1] for i in range(0, n, 200000))
    if raw.startswith("ERR "):
        sys.exit("page error: " + raw[:300])
    return json.loads(raw)


# ---------- 2. text (OCR only for scans) ----------
def pdf_text(path):
    import pypdf, pypdfium2
    pages = pypdf.PdfReader(path).pages
    out = []
    for i, p in enumerate(pages):
        t = (p.extract_text() or "").strip()
        if len(t) < 80:  # a scan: render and OCR
            png = tempfile.mktemp(suffix=".png")
            img = pypdfium2.PdfDocument(path)[i].render(scale=3).to_pil()
            if img.width > img.height:  # a rotated scan page
                img = img.rotate(-90, expand=True)
            img.save(png)
            t = subprocess.run(["tesseract", png, "-", "-l", "por", "--psm", "6"], capture_output=True, text=True).stdout
            os.remove(png)
        out.append(t)
    return "\n".join(out)


# ---------- 3. regex ----------
def parse_caderneta(t):
    g = lambda pat, flags=0: (re.search(pat, t, flags) or [None, None])[1]
    urban = "URBANA" in t[:200].upper()
    p = {"kind": "urbano" if urban else "rústico", "artigo": g(r"ARTIGO MATRICIAL\s*(?:N[ºo°])?\s*:?\s*(\d+)")}
    p["freguesia"] = re.sub(r"^UNI[ÃA]O DAS FREGUESIAS DE\s*", "", (g(r"FREGUESIA:\s*\d+\s*-\s*(.+?)\s*(?:SECÇÃO|ARTIGO MATRICIAL)", re.S) or "").replace("\n", " ").strip(), flags=re.I)
    p["concelho"] = g(r"CONCELHO:\s*\d+\s*-\s*([A-ZÀ-Ü ]+?)\s+FREGUESIA")
    p["desc"] = (g(r"Descrição:\s*(.+?)(?:\nAfecta|\nÁREAS|\nELEMENTOS|\nTITULARES|$)", re.S) or "").replace("\n", " ").strip()
    p["parte"] = g(r"Parte:\s*(\d+/\d+)")
    p["entidade"] = g(r"Entidade:\s*([A-ZÇÃÕ .]+)")
    if urban:
        p["lugar"] = g(r"Lugar:\s*([^\n]+?)(?:\s+Código Postal|\n)")
        p["cp"] = g(r"Código Postal:\s*(\d{4}-\d{3}\s*[A-ZÀ-Ü ]*)")
        p["terreno"] = g(r"Área total do terreno:\s*([\d.,]+)")
        p["impl"] = g(r"implantação do edifício:\s*([\d.,]+)")
        p["bruta"] = g(r"Área bruta de construção:\s*([\d.,]+)")
        p["priv"] = g(r"Área bruta privativa:\s*([\d.,]+)")
        p["valor"] = g(r"Valor patrimonial actual \(CIMI\):\s*€\s*([\d.,]+)")
        p["pisos"] = g(r"Nº de pisos:\s*(\d+)")
    else:
        p["lugar"] = (g(r"NOME/LOCALIZAÇÃO PRÉDIO\s*\n([^\n]+)") or "").strip()
        p["ha"] = g(r"Área Total \(ha\):\s*([\d.,]+)")
        p["valor"] = g(r"Valor Patrimonial Actual:\s*€\s*([\d.,]+)")
    return p


def parse_selo(t):
    mo = re.search(r"Data:\s*(\d{4}-\d{2}-\d{2})\s*Local:\s*([^\n]+)", t)
    s = {"obito": mo.groups() if mo else (None, None),
         "quotas": re.findall(r"Quota Ideal:\s*(\d+/\d+)", t), "verbas": []}
    for m in re.finditer(r"Verba n[ºo°]?:?\s*\d+.*?Tipo:\s*(.+?)\s+Valor Declarado:\s*€?\s*([\d.,]+)(?:.*?Valor de Aquisi[çc][ãa]o:\s*€?\s*([\d.,]+))?(?:.*?Data de Aquisi[çc][ãa]o:\s*(\d{4}))?.*?Descri[çc][ãa]o:\s*([^\n]+)", t, re.S):
        s["verbas"].append({"tipo": m[1], "declarado": m[2], "aquis": m[3], "ano": m[4],
                            "desc": re.sub(r",?\s*com a matr[ií]cula\s+[\w-]+", "", m[5].strip())})   # never keep a licence plate
    s["imoveis"] = [{"quota": m[1], "tipo": m[2], "artigo": m[3], "freg": m[4].title()} for m in re.finditer(
        r"Verba n[ºo°]?:?\s*\d+\s*Quota Parte Transmitida:\s*(\d+/\d+)\s*Indicador.*?Tipo de Pr[ée]dio:\s*(R[úu]stico|Urbano)\s*Artigo:\s*(\d+)\s*Freguesia:\s*([A-ZÀ-Ü ]+?)\s*Munic", t, re.S)]
    s["direitos"] = re.findall(r"Tipo de Direito:\s*(Nua Propriedade|Outros Direitos sobre Im[óo]veis)", t)
    s["sepulturas"] = len(re.findall(r"Sepultura", t))
    s["moveis"] = re.findall(r"Outros bens m[óo]veis.*?Descri[çc][ãa]o:\s*([^\n]+)", t, re.S)
    s["rel"] = re.findall(r"parentesco com o autor da transmiss[ãa]o:\s*([A-Za-zÀ-ü ]+?)\s*(?:\n|Quota)", t)
    return s


def share_from_text(*texts):
    for t in texts:
        m = re.search(r"quota ideal de (\d+/\d+)|quinh[ãa]o[^.]{0,60}?(\d+/\d+)|(\d+/\d+)\s+(?:indiviso|da heran)", t or "", re.I)
        if m:
            return next(x for x in m.groups() if x)
        if re.search(r"\bmetade\b", t or "", re.I):
            return "1/2"
    return None


# ---------- 4. build the item's extra ----------
def build(ref, entry, got):
    it = got["item"]
    texts = {}
    d = os.path.join(DOCS, ref)
    os.makedirs(d, exist_ok=True)
    for n, doc in enumerate(got["docs"], 1):
        if not doc["ok"]:
            continue
        path = os.path.join(d, f"{n}-{re.sub(r'[^A-Za-z0-9]+', '_', doc['desc'])}.pdf")
        open(path, "wb").write(base64.b64decode(doc["b64"]))
        if any(b["b64"] == doc["b64"] for b in got["docs"][: n - 1]):   # the same file twice
            continue
        texts[doc["desc"] + f" #{n}"] = pdf_text(path)
    cad = [parse_caderneta(t) for k, t in texts.items() if "CADERNETA PREDIAL" in t[:400].upper()]
    selo = [parse_selo(t) for k, t in texts.items() if "IMPOSTO DO SELO" in t.upper()]
    facts, props, assets = [], [], []
    conc = (it.get("conc") or "").title()
    for c in sorted(cad, key=lambda c: c["kind"] != "urbano"):
        if c["kind"] == "urbano":
            val = num(c["valor"]) if c.get("valor") else None
            area = f"terreno {m2(c['terreno'])} m², construção {m2(c['bruta'])} m² (privativa {m2(c['priv'])} m²)" if c.get("bruta") else ""
            cp = (c.get("cp") or "").strip().title().replace("Belinho", "Belinho")
            facts.append(f"Casa (artigo {c['artigo']}, {c['lugar'].strip()}, {cp}): {c['pisos']} pisos. {area.capitalize()}. Valor patrimonial (IMI): {eur(val) if val else '?'}.")
            q = f"{c['lugar'].strip()}, {cp}, {conc}, Portugal"
            props.append({"label": f"Casa, {c['lugar']} (art. {c['artigo']})", "maps": maps(q)})
            assets.append((f"da casa de {m2(c['bruta'])} m²", val))
        else:
            ha = num(c["ha"]) if c.get("ha") else None
            val = num(c["valor"]) if c.get("valor") else None
            nm = c["lugar"].title() if c["lugar"].strip().upper() != "LUGAR" else ""
            facts.append(f"Terreno rústico {nm} (artigo {c['artigo']}): {pt(ha * 10000, 0)} m² ({pt(ha, 3).rstrip('0').rstrip(',')} ha), {c['desc'].lower()}. Valor patrimonial: {pt(val)} €.".replace("  ", " "))
            place = c["lugar"].title() if c["lugar"].strip().upper() != "LUGAR" else ""
            q = ", ".join(x for x in [place, c["freguesia"].title(), conc, "Portugal"] if x)
            props.append({"label": f"Terreno {place or c['desc'].lower()} (art. {c['artigo']})", "maps": maps(q)})
            assets.append((f"do terreno ({c['desc'].lower()}, {round(ha * 10000)} m²)", val))
    if cad:
        facts.append("Os prédios estão em nome da herança indivisa (" + (cad[0].get("parte") or "?") + ").")
    share = share_from_text(it.get("descricao"), it.get("obs"))
    for s in selo:
        if s["obito"][0]:
            facts.append(f"Óbito em {s['obito'][0][8:]}/{s['obito'][0][5:7]}/{s['obito'][0][:4]}.")
        for v in s["verbas"]:
            dec = num(v["declarado"])
            facts.append(f"Bem declarado na herança: {v['desc']} (valor declarado {eur(dec)}" + (f", comprado em {v['ano']} por {eur(num(v['aquis']))}" if v.get("aquis") else "") + ").")
            assets.append((f"do bem ({v['desc'].split(',')[0].lower()})", dec))
        if s.get("imoveis"):
            from collections import Counter
            n = len(s["imoveis"])
            tp = Counter(i["tipo"].lower() for i in s["imoveis"])
            fr = Counter(i["freg"] for i in s["imoveis"])
            q = sorted({i["quota"] for i in s["imoveis"]})
            facts.append(f"A herança tem {n} prédios ({', '.join(f'{v} {k}' for k, v in tp.items())}) em " + " e ".join(f"{k} ({v})" for k, v in fr.items()) +
                         f". A herança só tem a quota {' / '.join(q)} de cada prédio. Não há valor declarado para os prédios.")
            for k in fr:
                props.append({"label": f"Prédios em {k}, {conc}", "maps": maps(f"{k}, {conc}, Portugal")})
        if s.get("direitos"):
            facts.append(f"Outros direitos sobre imóveis: {len(s['direitos'])} (nua propriedade vitalícia e " + (f"{s['sepulturas']} sepulturas no cemitério" if s["sepulturas"] else "outros") + ").")
        if s.get("moveis"):
            facts.append("Bens móveis: " + "; ".join(m.strip().rstrip(".") for m in s["moveis"]) + ".")
        if not s["verbas"] and not s.get("imoveis"):
            facts.append("O documento não lista bens (ver a certidão).")
        if s["quotas"]:
            share = share or (s["quotas"][0] if len(set(s["quotas"])) == 1 or len(s["quotas"]) else None)
            facts.append(f"Herdeiros: {len(s['quotas'])}, quotas {' e '.join(s['quotas'])}.")
    for v in it.get("visitas") or []:
        if v.get("contactoTelemovel") or v.get("contactoEmail"):
            facts.append("Visita com marcação: " + " / ".join(x for x in [v.get("contactoTelemovel"), v.get("contactoEmail")] if x) + ".")
    # what the buyer really gets
    buying = []
    estate = [s for s in selo if s.get("imoveis")]
    if entry["type"] == "Direito" and estate:
        n = len(estate[0]["imoveis"])
        buying.append(f"Fração da herança que a executada tem: {share or 'não consta'}.")
        buying.append(f"A herança tem {n} prédios sem valor declarado nos documentos: não dá para dizer quanto vale a tua parte. Só os bens móveis têm valor (pequeno).")
    elif entry["type"] == "Direito":
        if share:
            buying.append(f"Fração da herança que a executada tem: {share}.")
            a, b = map(int, share.split("/"))
            for label, val in assets:
                if val:
                    buying.append(f"≈ {share} {label}: valor {eur(val)} → ≈ {eur(val * a / b)}.")
        else:
            buying.append("Os documentos não dizem que fração da herança está à venda. Não dá para calcular a parte de cada bem.")
            for label, val in sorted(assets, key=lambda a: -(a[1] or 0)):
                if val:
                    buying.append(f"Valor do bem inteiro {label}: {eur(val)} (só uma parte seria tua).")
    # address and map of the item itself
    parts = [it.get("morada"), it.get("n"), it.get("andar")]
    addr = ", ".join(str(x) for x in parts + [it.get("cp"), it.get("conc")] if x) if it.get("morada") else ""
    coords = f"{it['lat']},{it['lon']}" if it.get("lat") and it.get("lon") else None
    extra = {"read": time.strftime("%Y-%m-%d"), "docs": [k.rsplit(" #", 1)[0] for k in texts], "facts": facts, "props": props,
             "address": addr, "maps": maps(coords or addr), "buyingFacts": buying}
    return extra, {"desc": entry["description"][:600], "estate_has_real_estate": bool(estate), "facts": facts, "buying": buying}


# ---------- 5. one short Haiku sentence ----------
def haiku(entry, ctx):
    prompt = (f"Tipo do leilão: {entry['type']} / {entry['subType']}. Título: {entry['title']}.\nDados lidos dos documentos: {json.dumps(ctx, ensure_ascii=False)}\n"
              "Escreve em português simples, para uma pessoa que não é advogada, no MÁXIMO 2 frases curtas (50 palavras): "
              "Não uses nomes de pessoas nem matrículas. O que é este direito (ex.: quinhão hereditário = parte de uma herança ainda por dividir, não é a casa em si) "
              "e o que a pessoa realmente compra. Usa só os dados dados; se a fração não consta, di-lo. Sem títulos, sem listas.")
    r = subprocess.run(["claude", "-p", "--model", "haiku", "--output-format", "json", "--tools", "", "--setting-sources", "",
                        "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'], input=prompt, capture_output=True, text=True,
                       cwd=tempfile.gettempdir(), timeout=120)
    j = json.loads(r.stdout)
    return j["result"].strip(), j.get("total_cost_usd", 0)


def local(refs, by):
    """Offline mode (LOCAL=1): reuse the PDFs already in docs/<ref>/ (the site was down); no visit info."""
    out = {}
    for ref in refs:
        e, d = by[ref], os.path.join(DOCS, ref)
        docs = [{"desc": re.sub(r"^\d+-", "", f[:-4]).replace("_", " "), "ok": True, "b64": base64.b64encode(open(os.path.join(d, f), "rb").read()).decode()}
                for f in sorted(os.listdir(d)) if f.endswith(".pdf")]
        out[ref] = {"item": {"lat": e.get("lat"), "lon": e.get("lon"), "conc": e["place"].split(",")[0], "descricao": e["description"], "obs": e.get("notes"),
                             "morada": None, "cp": None, "visitas": []}, "docs": docs}
    return out


def main(refs):
    data = json.load(open(DATA))
    by = {e["id"]: e for e in data}
    dl = local(refs, by) if os.environ.get("LOCAL") else download(refs)
    total = 0
    for ref in refs:
        e = by[ref]
        if e["type"] not in ("Imóvel", "Direito"):
            print(ref, "skipped: only houses and Direitos")
            continue
        extra, ctx = build(ref, e, dl[ref])
        text, cost = haiku(e, ctx)
        total += cost
        extra["what"] = text
        old = (e.get("extra") or {}).get("facts") or []
        if not any(f.startswith("Visita") for f in extra["facts"]):      # offline mode has no visit info: keep what was read before
            extra["facts"] += [f for f in old if f.startswith("Visita")]
        if not extra["address"] and e.get("address"):
            extra["address"] = e["address"]
        e["extra"] = extra
        e.pop("needsLogin", None)
        print(f"{ref}: facts={len(extra['facts'])} props={len(extra['props'])} haiku cost ${cost:.4f}")
        print("  what:", text)
        for b in extra["buyingFacts"]:
            print("  buy:", b)
        for f in extra["facts"]:
            print("  fact:", f)
    json.dump(data, open(DATA, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"Haiku total ${total:.4f} for {len(refs)} items; everything else is free (script).")


if __name__ == "__main__":
    main(sys.argv[1:])
