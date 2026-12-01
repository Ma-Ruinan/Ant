"""Render a portable research dashboard from an explicitly sourced JSON snapshot."""

import argparse
from collections import defaultdict
from datetime import date
from html import escape
import json
from math import isfinite
from pathlib import Path
import re
from statistics import median
from urllib.parse import parse_qs, urlsplit


ASSETS = Path(__file__).resolve().parents[1] / "assets"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value, low=0):
    return type(value) in (int, float) and isfinite(value) and value >= low


def fmt(value):
    return "待核" if value is None else f"{value:,.2f}".rstrip("0").rstrip(".")


def text(value):
    return escape(str(value), quote=True)


def link(url, label):
    return f'<a href="{text(url)}" target="_blank" rel="noopener">{text(label)}</a>'


def validate_url(value):
    parsed = urlsplit(value)
    sensitive = {"key", "token", "access_token", "api_key", "apikey", "secret", "authorization"}
    require(parsed.scheme == "https" and parsed.hostname and not parsed.username
            and not parsed.password and not sensitive.intersection(map(str.lower, parse_qs(parsed.query))),
            "Sources must use public HTTPS URLs without credentials")


def checked_date(value, report_date):
    require(date.fromisoformat(value) <= report_date, f"Future observation: {value}")


def read_snapshot(path):
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    for key in ("district", "date", "sampling", "sources", "homes"):
        require(key in snapshot, f"Missing field: {key}")
    report_date = date.fromisoformat(snapshot["date"])
    require(snapshot["district"].strip() and snapshot["sampling"].strip(), "District and sampling must be explicit")

    sources = snapshot["sources"]
    for source in sources.values():
        validate_url(source["url"])
        require(source["label"].strip(), "Source needs a label")
        checked_date(source["checked_on"], report_date)

    defaults = snapshot.setdefault("defaults", {})
    for field, minimum, maximum in (("budget", 1, 10000), ("rooms", 1, 4), ("area", 1, 1000), ("year", 1800, report_date.year)):
        if defaults.get(field) is not None:
            value = defaults[field]
            require(number(value, minimum) and value <= maximum, f"Invalid default {field}")
            if field in {"year", "rooms"}:
                require(type(value) is int, f"{field} must be an integer")

    required = snapshot.get("required", [])
    require(len(set(required)) == len(required), "Duplicate hard conditions")
    names = set()
    for home in snapshot["homes"]:
        name = home["name"]
        require(name.strip() and home["plate"].strip() and name not in names, f"Ambiguous or repeated name: {name}")
        names.add(name)
        refs = home["sources"]
        require(refs and all(ref in sources for ref in refs), f"{name}: references must resolve")
        for field in ("price", "far", "green", "stock", "households", "buildings"):
            if home.get(field) is not None:
                require(number(home[field], 1 if field == "price" else 0), f"{name}: invalid {field}")
        if home.get("year") is not None:
            require(type(home["year"]) is int and 1800 <= home["year"] <= report_date.year,
                    f"{name}: invalid building year")
        if home.get("profileUrl"):
            validate_url(home["profileUrl"])
        if home.get("stockSource"):
            require(home["stockSource"] in sources, f"{name}: unknown stock source")
        checks = home.get("checks", {})
        require(set(checks).issubset(required) and all(v in {"pass", "fail", "unknown"} for v in checks.values()),
                f"{name}: invalid hard-condition status")
        home["checks"] = {label: checks.get(label, "unknown") for label in required}
        if any(value in {"pass", "fail"} for value in home["checks"].values()):
            require(home.get("locationNote"), f"{name}: verified checks need a source-linked explanation")
        seen = set()
        for sample in home.get("observations", []):
            require(len(sample) == 4, f"{name}: observation needs room count, price, area, source")
            rooms, price, area, ref = sample
            require(type(rooms) is int and rooms > 0 and number(price, 1) and number(area, 1) and ref in sources,
                    f"{name}: invalid observation")
            require((rooms, price, area) not in seen, f"{name}: duplicate observation")
            seen.add((rooms, price, area))

    for point in snapshot.get("market", []):
        require(re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", point["period"]) is not None, "Market period must be YYYY-MM")
        checked_date(point["period"] + "-01", report_date)
        require(number(point["price"], 1) and point["source"] in sources and point["metric"].strip(),
                "Market series needs price, metric and source")
    market = snapshot.get("market", [])
    require(len({(p["source"], p["metric"]) for p in market}) <= 1, "Market series must use one source and metric")
    require(len({p["period"] for p in market}) == len(market), "Repeated market periods")
    return snapshot


def group_communities(homes):
    grouped = defaultdict(list)
    for home in homes:
        grouped[home["plate"]].append(home)
    plates = []
    for name, members in grouped.items():
        prices = [home["price"] for home in members if home.get("price") is not None]
        years = [home["year"] for home in members if home.get("year") is not None]
        plates.append({
            "name": name, "n": len(members), "priceCount": len(prices),
            "median": round(median(prices)) if prices else None,
            "low": min(prices) if prices else None, "high": max(prices) if prices else None,
            "yearLabel": f"{min(years)}–{max(years)} 年" if years and min(years) != max(years)
            else f"{years[0]} 年" if years else None,
        })
    return sorted(plates, key=lambda p: (p["median"] is None, -(p["median"] or 0), p["name"]))


def chart(plates, featured):
    visible = [p for p in plates if p["priceCount"] >= 3 and (not featured or p["name"] in featured)][:10]
    if not visible:
        return '<p class="hint">当前范围缺少可比较的板块样本，已取得的记录在样本索引中。</p>'
    maximum = max(p["high"] for p in visible)
    step = max(10000, ((maximum + 39999) // 40000) * 10000)
    scale = 4 * step
    ticks = "".join(f"<span>{fmt(i*step/10000)}</span>" for i in range(5))
    rows = [f'<div class="range-row scale"><span></span><div>{ticks}</div><span></span></div>']
    for plate in visible:
        name = text(plate["name"])
        low, high, center = [plate[k] / scale * 100 for k in ("low", "high", "median")]
        bounds = f'{fmt(plate["low"]/10000)}–{fmt(plate["high"]/10000)}'
        rows.append(
            f'<div class="range-row"><button type="button" data-plate="{name}">{name}</button>'
            f'<div class="range-track" aria-hidden="true"><i class="range-fill" style="left:{low:.2f}%;width:{high-low:.2f}%"></i>'
            f'<i class="range-dot" style="left:{center:.2f}%"></i></div>'
            f'<span class="range-val">{fmt(plate["median"]/10000)}（{plate["priceCount"]}）'
            f'<small>区间 {bounds}</small></span></div>'
        )
    return "".join(rows)


def bands(rows):
    return "".join(f'<div class="band"><span>{text(label)}</span><b>{text(value)}</b></div>' for label, value in rows)


def market_parts(snapshot):
    points = sorted(snapshot.get("market", []), key=lambda point: point["period"])
    if not points:
        return (
            f'<div class="metric"><strong>{text(snapshot["date"])}</strong><span>报告日期</span></div>',
            '<p class="hint">当前没有可核对的区级价格序列。</p>',
        )
    latest = points[-1]
    metric = (f'<div class="metric"><strong>{fmt(latest["price"])} 元/㎡</strong>'
              f'<span>{latest["period"]} · {text(latest["metric"])}</span></div>')
    items = "".join(f'<div><small>{p["period"]}</small><b>{fmt(p["price"])}</b></div>' for p in points[-6:])
    source = snapshot["sources"][latest["source"]]
    return (metric, f'<div class="trend">{items}</div><p class="hint">{text(latest["metric"])} · 元/㎡。'
            + link(source["url"], source["label"]) + "</p>")


def default_hits(home, defaults):
    if any(state != "pass" for state in home["checks"].values()):
        return []
    return [
        obs for obs in home.get("observations", [])
        if obs[0] >= (defaults.get("rooms") or 0)
        and obs[1] <= (defaults.get("budget") or float("inf"))
        and obs[2] >= (defaults.get("area") or 0)
    ]


def static_rows(homes, defaults):
    rows = []
    visible = [(h, default_hits(h, defaults)) for h in homes]
    for home, hits in sorted(visible, key=lambda pair: min((x[1] for x in pair[1]), default=float("inf"))):
        if not hits:
            continue
        prices = [o[1] for o in hits]
        areas = [o[2] for o in hits]
        rows.append(
            f'<tr><td>{text(home["name"])}</td><td>{text(home["plate"])}</td>'
            f'<td>{len(hits)} 条 · {fmt(min(prices))}–{fmt(max(prices))} 万元'
            f' · {fmt(min(areas))}–{fmt(max(areas))} ㎡</td></tr>'
        )
    return "".join(rows) or '<tr><td colspan="3">当前无已核实的匹配记录。请查看样本索引与待核项。</td></tr>'


def sources_html(sources, ids=None):
    return " · ".join(link(sources[k]["url"], f'{sources[k]["label"]}（{sources[k]["checked_on"]} 核对）')
                      for k in (sources if ids is None else ids))


def research_cards(cards, sources):
    if not cards:
        return '<article class="surface"><p>本次交通、教育与配套资料覆盖有限，具体地址与路径待核。</p></article>'
    return '<div class="split equal">' + "".join(
        f'<article class="surface"><h3>{text(card["title"])}</h3><ul class="text-list">'
        + "".join(f"<li>{text(item)}</li>" for item in card.get("items", []))
        + '</ul><p class="hint">' + sources_html(sources, card.get("sources", [])) + "</p></article>"
        for card in cards
    ) + "</div>"


def options(values, selected, label):
    return '<option value="">不限</option>' + "".join(
        f'<option value="{v}"{" selected" if v == selected else ""}>{label(v)}</option>' for v in values
    )


def render(snapshot):
    homes = snapshot["homes"]
    plates = group_communities(homes)
    plate_names = {plate["name"] for plate in plates}
    compare = [name for name in snapshot.get("compare", []) if name in plate_names][:2]
    compare += [p["name"] for p in plates if p["name"] not in compare][: 2-len(compare)]
    compare += [""] * (2-len(compare))
    district, date_label = snapshot["district"], snapshot["date"]
    defaults = snapshot["defaults"]
    sources = snapshot["sources"]
    summary = snapshot.get("summary", [])
    summary_html = "<ol>" + "".join(
        f'<li>{text(item["text"])} <a href="#{item["section"]}">查看依据</a></li>'
        for item in summary if item["section"] in {"market", "screen", "compare", "living", "sources"}
    ) + "</ol>" if summary else "<p>查看板块样本与候选清单，关注实际覆盖和待核条件。</p>"
    metric, trend = market_parts(snapshot)
    index = "".join(f'<tr><td>{text(h["plate"])}</td><td>{text(h["name"])}</td>'
                    f'<td>{fmt(h.get("price"))}</td><td>{text(h.get("year") or "待核")}</td></tr>'
                    for h in sorted(homes, key=lambda h: (h["plate"], h["name"])))
    price_values = [h["price"] for h in homes if h.get("price") is not None]
    year_values = [h["year"] for h in homes if h.get("year") is not None]
    counts = [
        ("6 万/㎡以下", sum(value < 60000 for value in price_values)),
        ("2000 年以前", sum(year < 2000 for year in year_values)),
        ("6 万至 10 万/㎡", sum(60000 <= value < 100000 for value in price_values)),
        ("2000–2009 年", sum(2000 <= year < 2010 for year in year_values)),
        ("10 万/㎡及以上", sum(value >= 100000 for value in price_values)),
        ("2010 年及以后", sum(year >= 2010 for year in year_values)),
    ]
    coverage = [
        ("参考价 / 建成年代", f"{len(price_values)} / {len(year_values)}"),
        ("可查在售套数", sum(h.get("stock") is not None for h in homes)),
        ("有居室与总价公开样本", sum(bool(h.get("observations")) for h in homes)),
        ("容积率及户数收录", sum(h.get("far") is not None and h.get("households") is not None for h in homes)),
    ]
    price_label = f'房款不超过 {fmt(defaults["budget"])} 万元' if defaults.get("budget") else ""
    room_label = f'至少 {defaults["rooms"]} 居' if defaults.get("rooms") else ""
    area_label = f'至少 {fmt(defaults["area"])} ㎡' if defaults.get("area") else ""
    default_label = " · ".join(v for v in [price_label, room_label, area_label, *snapshot.get("required", [])] if v)
    static_compare = '<div class="compare-cards">' + "".join(
        f'<article class="mcompare"><h3>{text(p["name"])}</h3><p>{p["n"]} 个样本，参考价中位数 {fmt(p["median"])} 元/㎡。</p></article>'
        for p in plates if p["name"] in compare) + "</div>"
    method = (
        f'<p>{text(snapshot["sampling"])}</p><p>板块中位数按有参考价的小区等权计算。'
        '预算折算按房款上限除以参考单价，未计税费。公开挂牌样本用于证明本次观察到的供给。'
        '硬条件缺少证据的小区标为待核。</p>'
    )
    info = {
        "homes": homes, "plates": plates, "plateNotes": snapshot.get("plateNotes", {}),
        "required": snapshot.get("required", []),
        "source": {k: v["url"] for k, v in sources.items()},
        "sourceLabels": {k: f'{v["label"]}（{v["checked_on"]} 核对）' for k,v in sources.items()},
        "defaultComparison": compare,
        "exportName": re.sub(r'[\\/:*?"<>|]', "-", district) + f"小区筛选_{date_label}.csv",
    }
    data = json.dumps(info, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    data = data.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    token = {
        "TITLE": text(f"北京{district}｜二手房区域调研"), "DISTRICT": text(district), "DATE": date_label,
        "SUMMARY": summary_html, "METRIC": metric, "PLACEC": len(plates), "COMMUNITYC": len(homes),
        "RANGES": chart(plates, snapshot.get("featured")), "TREND": trend, "BANDS": bands(counts),
        "BUDGET": defaults.get("budget") or "", "ROOMOPTIONS": options(range(1, 5), defaults.get("rooms"), str),
        "AREA": defaults.get("area") or "",
        "YEAROPTIONS": options(sorted({2000, 2010, 2015, 2020, *([defaults["year"]] if defaults.get("year") else [])}),
                               defaults.get("year"), lambda v: f"{v} 年起"),
        "PLATEOPTIONS": "".join(f'<option value="{text(p["name"])}">{text(p["name"])}（{p["n"]}）</option>' for p in plates),
        "DEFAULTLABEL": text(default_label or "本次小区样本"),
        "STATICROWS": static_rows(homes, defaults), "STATICCOMPARE": static_compare,
        "LIVING": research_cards(snapshot.get("living", []), sources), "COVERAGE": bands(coverage),
        "METHOD": method, "SOURCES": '<div class="evidence-links">' + sources_html(sources) + "</div>"
        + "".join(f'<p class="hint">{text(note)}</p>' for note in snapshot.get("limitations", [])),
        "ALLINDEX": index, "DATA": data, "JS": (ASSETS / "report.js").read_text(encoding="utf-8"),
    }
    template = (ASSETS / "report.html").read_text(encoding="utf-8")
    return re.sub(r"@@([A-Z]+)@@", lambda match: str(token[match[1]]), template)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        snapshot = read_snapshot(args.snapshot)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(render(snapshot), encoding="utf-8")
    except (KeyError, TypeError, ValueError) as error:
        parser.error(f"Invalid snapshot: {error}")
    print(args.output.resolve())


if __name__ == "__main__":
    main()
