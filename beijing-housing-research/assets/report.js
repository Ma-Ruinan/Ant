(function dashboard() {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const report = JSON.parse(byId("reportData").textContent);
  const homes = report.homes;
  const intFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const decimalFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const fmt = (value) => value == null ? "待核" : intFormat.format(value);
  const decimal = (value) => value == null ? "待核" : decimalFormat.format(value);
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
  const reference = (url, label) => url
    ? `<a href="${escape(url)}" target="_blank" rel="noopener">${escape(label)}</a>` : "";
  const communities = new Map(homes.map((home) => [home.name, home]));
  const plates = new Map(report.plates.map((plate) => [plate.name, plate]));
  const pageSize = 12;
  let limit = pageSize;
  let results = [];
  let filters;
  let compared = [...report.defaultComparison];
  let recordName;
  const statusText = { seen: "有符合样本", pending: "待核", over: "已见样本未命中", out: "有明确未满足项" };
  const statusClass = { seen: "good", pending: "wait", over: "out", out: "out" };

  function readFilters() {
    return {
      budget: Number(byId("budget").value) || null,
      rooms: Number(byId("rooms").value) || null,
      area: Number(byId("area").value) || null,
      plate: byId("placeselect").value,
      year: Number(byId("year").value) || null,
      query: byId("query").value.trim()
    };
  }

  function matchesSample(sample, current) {
    return (!current.budget || sample[1] <= current.budget)
      && (!current.rooms || sample[0] >= current.rooms)
      && (!current.area || sample[2] >= current.area);
  }

  function range(values, formatter, suffix) {
    if (!values.length) return "待核";
    const min = Math.min(...values);
    const max = Math.max(...values);
    return (min === max ? formatter(min) : `${formatter(min)}–${formatter(max)}`) + suffix;
  }

  function inspect(home, current) {
    const all = home.observations || [];
    const hits = all.filter((sample) => matchesSample(sample, current));
    return {
      home,
      hits,
      status: Object.values(home.checks).includes("fail") ? "out"
        : Object.values(home.checks).includes("unknown") ? "pending"
        : hits.length ? "seen" : all.length ? "over" : "pending",
      purchaseArea: current.budget && home.price ? current.budget * 10000 / home.price : null,
      estimatedCost: current.area && home.price ? current.area * home.price / 10000 : null
    };
  }

  function scopeMatches(home, current) {
    return (!current.plate || home.plate === current.plate)
      && (!current.query || home.name.includes(current.query) || home.plate.includes(current.query));
  }

  function calculation(current) {
    return homes.filter((home) => scopeMatches(home, current)).map((home) => inspect(home, current));
  }

  function searchDescription(current) {
    const rules = [current.plate || "全样本"];
    if (current.budget) rules.push(`房款 ≤ ${decimal(current.budget)} 万`);
    if (current.rooms) rules.push(`至少 ${current.rooms} 居`);
    if (current.area) rules.push(`面积 ≥ ${decimal(current.area)} ㎡`);
    if (current.year) rules.push(`优先 ${current.year} 年及以后`);
    if (current.query) rules.push(`搜索「${current.query}」`);
    if (report.required.length) rules.push("其他硬条件 " + report.required.join("、"));
    return rules.join(" · ");
  }

  function budgetEffect(baseRows, current) {
    if (!baseRows.length) return "当前范围没有小区样本。可更换板块或缩短搜索词。";
    const seen = baseRows.filter((row) => row.status === "seen").length;
    if (seen) return "按证据状态、年代偏好和参考价排序。打开小区可看报价区间、档案与出处。";
    const allObserved = baseRows.flatMap((row) => row.home.observations || []);
    if (!allObserved.length) return "所选小区暂无逐项筛过的居室和房款证据。可先按参考价折算面积，随后查各小区实际供给。";
    const options = [
      ["预算", "budget", current.budget],
      ["居室", "rooms", current.rooms],
      ["面积", "area", current.area]
    ].filter(([, , value]) => value);
    const hints = options.map(([label, key]) => {
      const wider = { ...current, [key]: null };
      const recovered = baseRows.map(({ home }) => inspect(home, wider)).filter((row) => row.status === "seen");
      if (!recovered.length) return null;
      if (key === "budget") {
        const smallest = Math.min(...recovered.flatMap((row) => row.hits.map((sample) => sample[1])));
        return `保留其他条件，所见样本最少约需 ${decimal(smallest)} 万元`;
      }
      return `暂放宽${label}可看到 ${recovered.length} 个有样本的小区`;
    }).filter(Boolean);
    return hints.length
      ? `当前公开样本零命中。${hints.join("。")}。现有条件保留。`
      : "当前公开样本零命中。只有部分小区有逐项核过的报价，建议先查待核小区。";
  }

  function sortResults(a, b, current) {
    const rank = { seen: 0, pending: 1, over: 2, out: 3 };
    const favA = current.year && a.home.year >= current.year ? 1 : 0;
    const favB = current.year && b.home.year >= current.year ? 1 : 0;
    return rank[a.status] - rank[b.status]
      || favB - favA
      || (a.home.price ?? Infinity) - (b.home.price ?? Infinity)
      || a.home.name.localeCompare(b.home.name, "zh-CN");
  }

  function marker(row) {
    return `<span class="pill ${statusClass[row.status]}">${statusText[row.status]}</span>`;
  }

  function seenSummary(row) {
    if (!row.hits.length) return "";
    return `${row.hits.length} 条可见报价 · ${range(row.hits.map((sample) => sample[1]), decimal, " 万")}`;
  }

  function renderResults() {
    const baseRows = calculation(filters).sort((a, b) => sortResults(a, b, filters));
    const selectedStatus = byId("statusfilter").value;
    results = baseRows.filter((row) => selectedStatus === "all" || row.status === selectedStatus);
    const shown = results.slice(0, limit);
    const seen = baseRows.filter((row) => row.status === "seen").length;
    const pending = baseRows.filter((row) => row.status === "pending").length;
    const other = baseRows.length - seen - pending;
    byId("scope").textContent = searchDescription(filters);
    byId("count").textContent = `${baseRows.length} 个观察对象 · ${seen} 个有符合样本 · ${pending} 个待核 · ${other} 个未命中或未满足`;
    byId("relax").textContent = budgetEffect(baseRows, filters);
    byId("resultRows").innerHTML = shown.map((row) => {
      const home = row.home;
      return `<tr><td><button class="row-link" data-record="${escape(home.name)}">${escape(home.name)}</button><small>${escape(home.plate)}</small></td>
        <td class="nowrap mono">${fmt(home.price)}</td><td class="nowrap mono">${row.purchaseArea == null ? "—" : fmt(row.purchaseArea)}</td>
        <td>${home.stock == null ? "—" : fmt(home.stock)}</td><td>${home.year ?? "待核"}</td>
        <td>${marker(row)}<small>${seenSummary(row)}</small></td>
        <td><button class="button secondary small" data-add="${escape(home.name)}">加入</button></td></tr>`;
    }).join("") || '<tr><td colspan="7" class="muted">当前视图无匹配小区。</td></tr>';
    byId("mobileRows").innerHTML = shown.map((row) => {
      const home = row.home;
      const areaText = row.purchaseArea == null ? "" : ` · 折算约 ${fmt(row.purchaseArea)} ㎡`;
      return `<article class="mini-row"><header><h3><button class="row-link" data-record="${escape(home.name)}">${escape(home.name)}</button></h3>${marker(row)}</header>
        <p>${escape(home.plate)} · ${home.year || "年代待核"} · ${fmt(home.price)} 元/㎡${areaText}</p>
        ${row.hits.length ? `<p>${seenSummary(row)}</p>` : ""}
        <button class="button secondary small" data-add="${escape(home.name)}">加入对比</button></article>`;
    }).join("") || '<p class="hint">当前视图无匹配小区。</p>';
    byId("more").hidden = results.length <= limit;
    if (recordName) renderRecord(recordName);
  }

  function evidence(home) {
    const links = [
      [home.profileUrl, "小区档案"],
      [home.stockSource && report.source[home.stockSource], "小区列表和在售套数"]
    ];
    for (const referenceKey of home.sources) links.push([report.source[referenceKey], report.sourceLabels[referenceKey]]);
    const used = new Set(links.map(([url]) => url).filter(Boolean));
    for (const sample of home.observations || []) {
      const url = report.source[sample[3]] || sample[3];
      if (!used.has(url)) {
        links.push([url, report.sourceLabels[sample[3]] || "挂牌样本来源"]);
        used.add(url);
      }
    }
    const unique = new Map(links.filter(([url]) => url));
    return [...unique].map(([url, label]) => reference(url, label)).join(" ");
  }

  function definition(label, value) {
    return `<div><dt>${escape(label)}</dt><dd>${escape(value ?? "待核")}</dd></div>`;
  }

  function recordSummary(row) {
    const failed = Object.entries(row.home.checks).filter(([, check]) => check === "fail").map(([label]) => label);
    const pending = Object.entries(row.home.checks).filter(([, check]) => check === "unknown").map(([label]) => label);
    const note = failed.length ? `明确未满足 ${failed.join("、")}。` : pending.length ? `待核 ${pending.join("、")}。` : "";
    if (row.hits.length) {
      return `${note}本次可见 ${row.hits.length} 条满足所选房款、居室与面积条件的挂牌样本。报价 ${range(row.hits.map((sample) => sample[1]), decimal, " 万元")}，面积 ${range(row.hits.map((sample) => sample[2]), decimal, " ㎡")}。`;
    }
    if (row.home.observations?.length) return note + "已看到该小区部分挂牌，房款、居室及面积条件未命中。";
    return note + "本次未取得可按总价、居室和面积核对的挂牌样本。";
  }

  function renderRecord(name, jump = false) {
    const home = communities.get(name);
    if (!home) return;
    recordName = name;
    const row = inspect(home, filters);
    const facts = [
      ["参考单价", home.price && `${fmt(home.price)} 元/㎡`],
      ["平台在售", home.stock == null ? null : `${fmt(home.stock)} 套`],
      ["平台标注建成年代", home.year],
      ["住区规模", home.households == null ? null : `${fmt(home.households)} 户 / ${fmt(home.buildings)} 栋`],
      ["容积率", home.far],
      ["平台绿化字段", home.green == null ? null : `${home.green}%`],
      ["物业费", home.fee == null ? null : `${home.fee} 元/㎡·月`],
      ["物业公司", home.pm],
      ["建筑类型", home.btype],
      ["产权档案", home.tenure],
      ["地址", home.address],
      ["出行与招生核查", home.locationNote || "具体步行路径与当年门牌归属待核"]
    ];
    const note = home.plate && report.plateNotes[home.plate]?.[2];
    byId("record").innerHTML = `<h3><span>${escape(home.name)} · ${escape(home.plate)}</span><button class="button secondary small" data-close="true">收起</button></h3>
      <p>${escape(recordSummary(row))}</p>
      <dl>${facts.map(([k, v]) => definition(k, v)).join("")}</dl>
      ${note ? `<p class="hint">${escape(note)}</p>` : ""}
      <div class="evidence-links">${evidence(home) || '<span class="muted small">该行无独立小区档案链接，请查看报告来源。</span>'}</div>
      <button class="button secondary small" data-add="${escape(name)}">加入对比</button>`;
    if (jump) {
      byId("record").scrollIntoView({ block: "center" });
      byId("record").querySelector("button").focus({ preventScroll: true });
    }
  }

  function closeRecord() {
    const name = recordName;
    recordName = undefined;
    byId("record").textContent = "";
    const visibleTrigger = [...document.querySelectorAll("[data-record]")].find(
      (button) => button.dataset.record === name && button.getClientRects().length
    );
    visibleTrigger?.focus();
  }

  function plateCard(name, current) {
    const plate = plates.get(name);
    if (!plate) return "";
    const rows = homes.filter((home) => home.plate === name);
    const seen = rows.filter((home) => inspect(home, current).status === "seen").length;
    const note = report.plateNotes[name];
    const facts = [
      ["小区样本", `${plate.n} 个${plate.n < 3 ? " · 样本较薄" : ""}`],
      ["参考单价中位数", plate.median == null ? null : `${fmt(plate.median)} 元/㎡`],
      ["本次条件下有符合样本", `${seen} 个小区`],
      ["预算折算中位数面积", current.budget && plate.median ? `约 ${fmt(current.budget * 10000 / plate.median)} ㎡` : null],
      ["建成年代范围", plate.yearLabel || "待核"],
      ["区域轨道参照", note?.[0] || "待核"]
    ];
    return compareCard(name, facts, note?.[1] || "优先核对预算内的居室供给、物业档案与步行路径。", rows.length ? `<button class="button secondary small" data-plate="${escape(name)}">查看板块样本</button>` : "");
  }

  function homeCard(name, current) {
    const home = communities.get(name);
    if (!home) return "";
    const row = inspect(home, current);
    const facts = [
      ["所属板块", home.plate],
      ["参考单价", home.price == null ? null : `${fmt(home.price)} 元/㎡`],
      ["挂牌证据", row.hits.length ? seenSummary(row) : statusText[row.status]],
      ["建成年代", home.year],
      ["平台在售", home.stock == null ? null : `${fmt(home.stock)} 套`],
      ["容积率", home.far],
      ["物业费", home.fee == null ? null : `${home.fee} 元/㎡·月`],
      ["产权档案", home.tenure]
    ];
    return compareCard(name, facts, recordSummary(row), evidence(home));
  }

  function compareCard(name, facts, summary, link) {
    return `<article class="mcompare"><h3>${escape(name)}</h3>
      <dl>${facts.map(([label, value]) => definition(label, value)).join("")}</dl>
      <p class="hint">${escape(summary)}</p><div class="evidence-links small">${link}</div></article>`;
  }

  function renderCompareOptions() {
    const plateMode = byId("compareType").value === "plate";
    const names = (plateMode ? [...plates.keys()] : [...communities.keys()]).sort(
      (a, b) => a.localeCompare(b, "zh-CN")
    );
    const options = '<option value="">选择对象</option>' + names.map(
      (name) => `<option value="${escape(name)}">${escape(name)}</option>`
    ).join("");
    ["left", "right"].forEach((id, index) => {
      byId(id).innerHTML = options;
      byId(id).value = compared[index] || "";
    });
  }

  function renderCompare() {
    const plateMode = byId("compareType").value === "plate";
    byId("compareOutput").innerHTML = `<div class="compare-cards">${compared.map((name) => {
      if (!name) return '<article class="mcompare"><p class="hint">请选择一个对比对象。</p></article>';
      return plateMode ? plateCard(name, filters) : homeCard(name, filters);
    }).join("")}</div>${compared[0] && compared[0] === compared[1] ? '<p class="hint">两个位置选择了同一对象，换一个即可对比。</p>' : ""}`;
  }

  function selectPlate(name) {
    byId("placeselect").value = name;
    byId("query").value = "";
    byId("statusfilter").value = "all";
    apply();
    byId("screen").scrollIntoView();
  }

  function addComparison(name) {
    if (byId("compareType").value !== "community") {
      byId("compareType").value = "community";
      compared = [name, ""];
    } else if (!compared.includes(name)) {
      compared = compared[1] ? [compared[1], name] : [compared[0] || name, compared[0] ? name : ""];
    }
    renderCompareOptions();
    renderCompare();
    byId("compare").scrollIntoView();
  }

  function csvCell(value) {
    const cell = String(value ?? "");
    const literal = typeof value === "string" && /^[\s]*[=+@-]/.test(cell) ? "'" + cell : cell;
    return literal.replace(/"/g, '""');
  }

  function download() {
    const headings = ["小区", "商圈", "参考价元每平米", "预算折算面积平方米", "平台在售套数", "建成年代", "证据状态", "命中报价样本数"];
    const values = results.map((row) => [
      row.home.name, row.home.plate, row.home.price, row.purchaseArea == null ? "" : Math.round(row.purchaseArea),
      row.home.stock, row.home.year, statusText[row.status], row.hits.length
    ]);
    const csv = [headings, ...values].map((line) => line.map((value) => (
      '"' + csvCell(value) + '"'
    )).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = report.exportName;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function apply() {
    filters = readFilters();
    limit = pageSize;
    recordName = undefined;
    byId("record").textContent = "";
    renderResults();
    renderCompare();
  }

  byId("filters").addEventListener("submit", (event) => {
    event.preventDefault();
    apply();
  });
  byId("filters").addEventListener("reset", () => {
    window.setTimeout(() => {
      byId("statusfilter").value = "all";
      apply();
    }, 0);
  });
  byId("statusfilter").addEventListener("change", () => {
    limit = pageSize;
    renderResults();
  });
  byId("more").addEventListener("click", () => {
    limit += pageSize;
    renderResults();
  });
  byId("compareType").addEventListener("change", () => {
    compared = byId("compareType").value === "plate" ? [...report.defaultComparison] : homes.slice(0, 2).map((home) => home.name);
    renderCompareOptions();
    renderCompare();
  });
  ["left", "right"].forEach((id, index) => byId(id).addEventListener("change", () => {
    compared[index] = byId(id).value;
    renderCompare();
  }));
  byId("export").addEventListener("click", download);

  document.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.plate) selectPlate(button.dataset.plate);
    if (button.dataset.record) renderRecord(button.dataset.record, true);
    if (button.dataset.add) addComparison(button.dataset.add);
    if (button.dataset.close) closeRecord();
  });

  renderCompareOptions();
  apply();
  byId("fallback-styles").remove();
})();