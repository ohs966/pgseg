// Builds one static, crawlable HTML page per product (English + Arabic) from the live Palm OS catalogue.
// Runs in GitHub Actions (.github/workflows/products.yml) every night and on demand. No dependencies, Node 20+.
// Output (repo root): product-<slug>.html, product-<slug>-ar.html, updated sitemap.xml, product links in
// other pages rewritten to the static URLs, tools/product-pages.json (manifest), IndexNow ping for changes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.argv[2] || ".";
const SITE = "https://www.pgseg.com/";
const OFFLINE = process.env.OFFLINE_DIR || ""; // local test: folder holding cat.json, deps.json
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const wr = (f, s) => fs.writeFileSync(path.join(ROOT, f), s);

// ---------- data ----------
const siteJs = rd("site.js");
const SUPA = siteJs.match(/supabaseUrl:\s*"([^"]+)"/)[1];
const KEY = siteJs.match(/supabaseAnonKey:\s*"([^"]+)"/)[1];
async function restAll(q) {
  const out = [];
  for (let off = 0; off < 50000; off += 1000) {
    const r = await fetch(`${SUPA}/rest/v1/${q}${q.includes("?") ? "&" : "?"}limit=1000&offset=${off}`, { headers: { apikey: KEY, Authorization: "Bearer " + KEY } });
    if (!r.ok) throw new Error(q + " " + r.status + " " + (await r.text()));
    const page = await r.json(); out.push(...page); if (page.length < 1000) break;
  }
  return out;
}
let deps, rows, opts;
if (OFFLINE) {
  deps = JSON.parse(fs.readFileSync(path.join(OFFLINE, "deps.json"), "utf8"));
  rows = JSON.parse(fs.readFileSync(path.join(OFFLINE, "cat.json"), "utf8"));
  opts = fs.existsSync(path.join(OFFLINE, "opts.json")) ? JSON.parse(fs.readFileSync(path.join(OFFLINE, "opts.json"), "utf8")) : [];
} else {
  deps = await restAll("public_departments?select=*&order=sort_order");
  rows = await restAll("public_catalogue?select=*&order=sector_sort,category_sort,name_en");
  opts = await restAll("public_product_options?select=*&order=attribute_sort,option_sort").catch(() => []);
}
const codes = new Set(deps.map((d) => d.code));
rows = rows.filter((r) => codes.has(r.sector_code));
if (rows.length < 50) throw new Error("Catalogue looks empty (" + rows.length + " rows), refusing to rebuild");

// photos: own, else category's, else department's (same rule as site.js)
const ph = { dep: {}, cat: {} };
for (const d of deps) if (d.image_url) ph.dep[d.code] = d.image_url;
for (const r of rows) { const im = r.images && r.images[0]; if (!im) continue; ph.cat[r.category_id] ??= im; ph.dep[r.sector_code] ??= im; }
const photo = (p) => (p.images && p.images[0]) || ph.cat[p.category_id] || ph.dep[p.sector_code] || "";

// options grouped per product: [{name_en, name_ar, values:[{en, ar}]}]
const optBy = {};
for (const o of opts) {
  const a = ((optBy[o.product_id] ??= {})[o.attribute_id || o.attribute_en] ??= { en: o.attribute_en, ar: o.attribute_ar, values: [] });
  if (!a.values.some((v) => v.en === o.option_en)) a.values.push({ en: o.option_en, ar: o.option_ar });
}

// ---------- helpers (slug must match Site.purl in site.js) ----------
const slug = (p) => (String(p.name_en || "item").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "item") + "-" + p.id.slice(0, 8);
const dfile = (code, l) => "dept-" + code + (l === "ar" ? "-ar" : "") + ".html";
const file = (p, l) => "product-" + slug(p) + (l === "ar" ? "-ar" : "") + ".html";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const UNIT_AR = { box: "علبة", piece: "قطعة", pair: "زوج", set: "طقم", pack: "عبوة", roll: "رول", can: "جركن", carton: "كرتونة", bundle: "ربطة", metre: "متر", meter: "متر", m: "متر", kg: "كجم", sqm: "م²", m2: "م²", m3: "م³", ton: "طن", drum: "برميل", bag: "شيكارة", sheet: "لوح", coil: "لفة", spool: "بكرة", length: "عود", pallet: "بالتة", dozen: "دستة", kit: "طقم", pail: "جردل", cylinder: "أسطوانة", liter: "لتر", litre: "لتر", meal: "وجبة", trip: "نقلة", day: "يوم", service: "خدمة", visit: "زيارة", shipment: "شحنة", order: "طلب", person: "فرد", seat: "مقعد", bay: "وحدة", core: "شعرة" };
// minimum order quantities: the same rule the live site uses, read straight from site.js
const MOQ = (() => { const src = rd("site.js"); const a = src.indexOf("/* MOQ_START"), b = src.indexOf("/* MOQ_END"); const body = src.slice(a, b); return eval("(" + body.slice(body.indexOf("moq: ") + 5).trim().replace(/,\s*$/, "") + ")"); })();
const OOS = (() => { const src = rd("site.js"); const a = src.indexOf("/* OOS_START"), b = src.indexOf("/* OOS_END"); const body = src.slice(a, b); return eval("(" + body.slice(body.indexOf("oos: ") + 5).trim().replace(/,\s*$/, "") + ")"); })();
const unitN = (u, n, ar) => { if (ar) return UNIT_AR[u] || u || "قطعة"; u = u || "piece"; if (n === 1) return u; if (/^(m|m2|m3|sqm|kg)$/.test(u)) return u; if (u === "metre" || u === "meter") return "metres"; if (u === "liter" || u === "litre") return "litres"; return /(x|s|ch|sh)$/.test(u) ? u + "es" : u + "s"; };
const T = {
  en: { home: "Home", all: "All Products", sku: "Item", unit: "Unit", specs: "Specifications", more: "More", brand: "Palm General Supply", add: "Add to quote list", req: "Request quotation now", wa: "WhatsApp us" },
  ar: { home: "الرئيسية", all: "كل المنتجات", sku: "الصنف", unit: "الوحدة", specs: "المواصفات", more: "المزيد من", brand: "بالم للتوريدات العامة", add: "أضف لقائمة العرض", req: "اطلب عرض سعر الآن", wa: "راسلنا واتساب" },
};
const pk = (r, b, l) => (r && (l === "ar" ? r[b + "_ar"] || r[b + "_en"] : r[b + "_en"] || r[b + "_ar"])) || "";
const clip = (s, n) => { s = String(s).replace(/\s+/g, " ").trim(); return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…"; };

// ---------- template from product.html ----------
const tpl = rd("product.html");
const headRest = tpl.match(/<head>([\s\S]*?)<\/head>/)[1]
  .replace(/<meta charset[^>]*>\s*/, "").replace(/<!--seo-->[\s\S]*?<!--\/seo-->\s*/, "")
  .replace(/<title>[\s\S]*?<\/title>\s*/, "").replace(/<meta name="description"[^>]*>\s*/, "")
  .replace(/<link rel="(canonical|alternate)"[^>]*>\s*/g, "").replace(/\n{3,}/g, "\n");
const script = tpl.match(/<\/main>\s*(<script>[\s\S]*?<\/script>)/)[1];
const extraTail = tpl.slice(tpl.indexOf(script) + script.length).replace(/<\/body>[\s\S]*$/, ""); // anything else after the page script

const byCat = {};
for (const r of rows) (byCat[r.category_id] ??= []).push(r);
const depOf = Object.fromEntries(deps.map((d) => [d.code, d]));

function page(p, l) {
  const t = T[l], ar = l === "ar", name = pk(p, "name", l), cat = pk(p, "category", l), dep = depOf[p.sector_code], depName = pk(dep, "name", l) || pk(p, "sector", l);
  const en = SITE + file(p, "en"), arU = SITE + file(p, "ar"), url = ar ? arU : en;
  const desc0 = pk(p, "description", l);
  const unit = ar ? UNIT_AR[p.unit] || p.unit || "" : p.unit || "";
  const mq = MOQ(p), moqTxt = mq.toLocaleString(ar ? "ar-EG" : "en-US") + " " + unitN(p.unit, mq, ar);
  const meta = clip(desc0 ? `${name}: ${desc0}` : (ar ? `${name} من ${cat}. اطلب عرض سعر من بالم للتوريدات العامة مع التوصيل لكل محافظات مصر.` : `${name}, ${cat}. Request a quotation from Palm General Supply, delivered anywhere in Egypt.`), 158);
  const title = clip(ar ? `${name} | ${cat} | بالم للتوريدات العامة` : `${name} | ${cat} | Palm General Supply`, 90);
  const img = photo(p), sku = "PGS-" + p.id.slice(0, 8).toUpperCase();
  const attrs = Object.values(optBy[p.id] || {});
  const specRows = (p.specs || []).map((s) => [ar ? s.k_ar : s.k_en, ar ? s.v_ar : s.v_en]).concat(attrs.map((a) => [ar ? a.ar : a.en, a.values.map((v) => (ar ? v.ar : v.en)).join(ar ? "، " : ", ")]));
  const catHref = "catalog" + (ar ? "-ar" : "") + ".html";
  const rel = (byCat[p.category_id] || []).filter((x) => x.id !== p.id);
  const i0 = Math.max(0, rel.findIndex((x) => x.id > p.id)); // stable, varied neighbours
  const related = rel.slice(i0, i0 + 12).concat(rel.slice(0, Math.max(0, 12 - (rel.length - i0)))).slice(0, 12);
  const optsTxt = attrs.length ? attrs.map((a) => (ar ? a.ar : a.en)).join(ar ? " و" : ", ") : "";
  const ld = [
    { "@context": "https://schema.org", "@type": "ItemPage", name: ar ? p.name_ar || p.name_en : p.name_en, alternateName: ar ? p.name_en : p.name_ar, description: meta, inLanguage: ar ? "ar-EG" : "en", url, identifier: sku, about: { "@type": "Thing", name: `${p.sector_en} > ${p.category_en}` }, ...(img ? { primaryImageOfPage: { "@type": "ImageObject", url: img } } : {}), publisher: { "@id": "https://www.pgseg.com/#org" } },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [[t.home, SITE + (ar ? "index-ar.html" : "")], [t.all, SITE + catHref], [depName, SITE + dfile(p.sector_code, l)], [cat, SITE + catHref + "?d=" + p.sector_code + "&c=" + p.category_id], [name, url]].map(([n, u], i) => ({ "@type": "ListItem", position: i + 1, name: n, item: u })) },
  ];
  const about = ar
    ? `<h2>توريد ${esc(name)} في مصر</h2><p>توفر بالم للتوريدات العامة (PGS) ${esc(name)} ضمن مجموعة ${esc(cat)} في قسم ${esc(depName)}. نورد للشركات والمصانع والفنادق والمستشفيات والمدارس والمقاولين في القاهرة والجيزة والإسكندرية وكل محافظات مصر.</p><p>أرسل لنا الكمية${optsTxt ? " و" + esc(optsTxt) + " المطلوبة" : ""} ومدينة التوصيل، وسنرسل لك عرض سعر مكتوب. الحد الأدنى للطلب ${esc(moqTxt)}، لأن بالم تورد للشركات بالجملة فقط. يمكنك جمع هذا الصنف مع أصناف أخرى في عرض سعر واحد.</p>
<h3>ما هو الحد الأدنى لطلب ${esc(name)}؟</h3><p>الحد الأدنى للطلب ${esc(moqTxt)}. بالم مورد جملة للشركات، والطلبات الأقل من الحد الأدنى مش بتتقبل.</p>
<h3>هل توصلون ${esc(name)} خارج القاهرة؟</h3><p>نعم، نوصل لكل محافظات مصر، والتكلفة والموعد يظهران في عرض السعر.</p>
<h3>كيف أحصل على سعر ${esc(name)}؟</h3><p>أضف الصنف لقائمة العرض أو أرسله لنا على واتساب مع الكمية والمواصفات، والسعر يعتمد على الكمية والمواصفات والتوصيل.</p>`
    : `<h2>Buying ${esc(name)} in Egypt</h2><p>Palm General Supply (PGS) supplies ${esc(name)} as part of its ${esc(cat)} range in the ${esc(depName)} department. We supply companies, factories, hotels, hospitals, schools and contractors in Cairo, Giza, Alexandria and every governorate of Egypt.</p><p>Send us the quantity${optsTxt ? ", the " + esc(optsTxt) + " you need" : ""} and your delivery city and we will send a written quotation. The minimum order is ${esc(moqTxt)}, as PGS supplies businesses in bulk only. You can combine this item with others on one quotation.</p>
<h3>What is the minimum order for ${esc(name)}?</h3><p>The minimum order quantity (MOQ) is ${esc(moqTxt)}. PGS is a bulk supplier to businesses, so requests below the minimum are not accepted.</p>
<h3>Do you deliver ${esc(name)} outside Cairo?</h3><p>Yes. PGS delivers to all governorates of Egypt; cost and timing are shown on your quotation.</p>
<h3>How do I get a price for ${esc(name)}?</h3><p>Add it to your quote list or send it to us on WhatsApp with the quantity and options. Prices depend on quantity, options and delivery.</p>`;
  const relHtml = related.length ? `<h2>${ar ? "المزيد من " + esc(cat) : "More " + esc(cat)}</h2><ul class="plinks">${related.map((r) => `<li><a href="${file(r, l)}">${esc(pk(r, "name", l))}</a></li>`).join("")}</ul>` : "";
  const crumbs = `<nav class="crumbs" aria-label="Breadcrumb"><a href="${ar ? "index-ar.html" : "index.html"}">${t.home}</a><span aria-hidden="true">›</span><a href="${catHref}">${t.all}</a><span aria-hidden="true">›</span><a href="${dfile(p.sector_code, l)}">${esc(depName)}</a><span aria-hidden="true">›</span><a href="${catHref}?d=${p.sector_code}&amp;c=${p.category_id}">${esc(cat)}</a><span aria-hidden="true">›</span><span>${esc(name)}</span></nav>`;
  const body = `${crumbs}<div class="prod"><div class="prod-media">${img ? `<img src="${esc(img)}" alt="${esc(name)}" />` : ""}</div><div class="prod-info"><div class="pc-cat">${esc(cat)}</div><h1>${esc(name)}</h1><p class="muted small">${t.sku}: ${sku} · ${t.unit}: ${esc(unit)}</p>${OOS(p) ? `<div class="oos-badge"><div><b>${ar ? "غير متوفر حاليا لحين إشعار آخر" : "Out of stock until further notice"}</b></div></div>` : ""}<div class="moq-badge"><div><b>${ar ? "الحد الأدنى للطلب: " : "Minimum order: "}${esc(moqTxt)}</b><small>${ar ? "بالم مورد جملة للشركات، والطلبات الأقل من الحد الأدنى مش بتتقبل." : "PGS is a bulk supplier to businesses. Requests below the minimum are not accepted."}</small></div></div><p class="desc">${esc(desc0)}</p><div class="buy"><a class="btn big" href="${ar ? "quote-ar.html" : "quote.html"}">${t.req}</a></div></div></div>${specRows.length ? `<section class="specs"><h2>${t.specs}</h2><table>${specRows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table></section>` : ""}`;
  const og = `<meta property="og:type" content="product" />
<meta property="og:site_name" content="Palm General Supply" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(meta)}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${esc(img || SITE + "img/og-pgs-v2.jpg")}" />
<meta property="og:locale" content="${ar ? "ar_EG" : "en_US"}" />
<meta property="og:locale:alternate" content="${ar ? "en_US" : "ar_EG"}" />
<meta name="twitter:card" content="summary_large_image" />`;
  return `<!doctype html>
<html lang="${l}"${ar ? ' dir="rtl"' : ""} data-force-lang="${l}" data-alt-${ar ? "en" : "ar"}="${file(p, ar ? "en" : "ar")}">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(meta)}" />
<link rel="canonical" href="${url}" />
<link rel="alternate" hreflang="en" href="${en}" />
<link rel="alternate" hreflang="ar" href="${arU}" />
<link rel="alternate" hreflang="x-default" href="${en}" />
${og}
<script id="pld" type="application/ld+json">${JSON.stringify(ld[0]).replace(/</g, "\\u003c")}</script>
<script type="application/ld+json">${JSON.stringify(ld[1]).replace(/</g, "\\u003c")}</script>
<style>.pextra h3{font-size:1.05em;margin:1.2em 0 .3em}.pextra p{max-width:75ch}ul.plinks{list-style:none;padding:0;columns:2;column-gap:2em}ul.plinks li{margin:.35em 0;break-inside:avoid}@media(max-width:640px){ul.plinks{columns:1}}</style>
${headRest.trim()}
</head>
<body>

<main id="main" class="wrap prod-page">${body}<section class="sec pextra" id="pextra">${about}${relHtml}</section></main>
<script>window.PID = "${p.id}";</script>
${script}
${extraTail.trim()}
</body>
</html>
`;
}

// ---------- write pages ----------
const today = new Date().toISOString().slice(0, 10);
const manPath = "tools/product-pages.json";
const old = fs.existsSync(path.join(ROOT, manPath)) ? JSON.parse(rd(manPath)) : { pages: {} };
const pages = {}; const changed = [];
for (const p of rows) for (const l of ["en", "ar"]) {
  const f = file(p, l), html = page(p, l), h = crypto.createHash("sha1").update(html).digest("hex").slice(0, 12);
  const prev = old.pages[f];
  if (!prev || prev.h !== h || !fs.existsSync(path.join(ROOT, f))) { wr(f, html); changed.push(SITE + f); }
  pages[f] = { id: p.id, l, h, d: prev && prev.h === h ? prev.d : today };
}
let removed = 0;
for (const f of Object.keys(old.pages)) if (!pages[f] && fs.existsSync(path.join(ROOT, f))) { fs.unlinkSync(path.join(ROOT, f)); removed++; }

// ---------- department pages (static, crawlable; the catalogue script still runs on top) ----------
// dept-<code>.html / dept-<code>-ar.html, built from catalog.html, replace catalog.html?d=<code> in the sitemap.
const DT = {
  en: { home: "Home", all: "All products", cats: "Categories", items: "products", lead: (n, d) => `${n} ${d} supplies for businesses in Egypt, with minimum order quantities and delivery to every governorate. Pick items, build a quote list and Palm General Supply sends a quotation.`, title: (d) => `${d} supplies in Egypt`, brand: " | Palm General Supply", short: " | PGS", all_deps: "All departments" },
  ar: { home: "الرئيسية", all: "كل المنتجات", cats: "الفئات", items: "منتج", lead: (n, d) => `${n} منتج في قسم ${d} للشركات في مصر، بحد أدنى للطلب وتوصيل لكل المحافظات. اختر الأصناف وكوّن قائمة عرض السعر وبالم للتوريدات العامة ترسل لك عرض السعر.`, title: (d) => `توريدات ${d} في مصر`, brand: " | بالم للتوريدات العامة", short: " | بالم", all_deps: "كل الأقسام" },
};
const fitTitle = (t, l) => ((t + DT[l].brand).length <= 60 ? t + DT[l].brand : t + DT[l].short);
const byDep = {};
for (const r of rows) (byDep[r.sector_code] ??= []).push(r);
const depList = deps.filter((d) => (byDep[d.code] || []).length);
const deptPages = {};
for (const l of ["en", "ar"]) {
  const ar = l === "ar", t = DT[l];
  const ctpl = rd(ar ? "catalog-ar.html" : "catalog.html");
  const catHref = ar ? "catalog-ar.html" : "catalog.html", home = ar ? "index-ar.html" : "index.html";
  for (const d of depList) {
    const list = byDep[d.code], name = pk(d, "name", l), f = dfile(d.code, l);
    const en = SITE + dfile(d.code, "en"), arU = SITE + dfile(d.code, "ar"), url = ar ? arU : en;
    const blurb = pk(d, "blurb", l) || t.lead(list.length.toLocaleString(ar ? "ar-EG" : "en-US"), name);
    const title = fitTitle(t.title(name), l), meta = clip(blurb, 158);
    const cats = []; const seen = {};
    for (const p of list) { if (!seen[p.category_id]) { seen[p.category_id] = { id: p.category_id, name: pk(p, "category", l), items: [] }; cats.push(seen[p.category_id]); } seen[p.category_id].items.push(p); }
    const img = ph.dep[d.code] || SITE + "img/og-pgs-v2.jpg";
    const ld = [
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [[t.home, SITE + (ar ? "index-ar.html" : "")], [t.all, SITE + catHref], [name, url]].map(([n, u], i) => ({ "@type": "ListItem", position: i + 1, name: n, item: u })) },
      { "@context": "https://schema.org", "@type": "CollectionPage", name: t.title(name), description: meta, url, inLanguage: ar ? "ar-EG" : "en", isPartOf: { "@type": "WebSite", "@id": SITE + "#website", url: SITE }, publisher: { "@type": "Organization", "@id": SITE + "#org", name: "Palm General Supply" },
        mainEntity: { "@type": "ItemList", numberOfItems: list.length, itemListElement: list.map((p, i) => ({ "@type": "ListItem", position: i + 1, url: SITE + file(p, l), name: pk(p, "name", l) })) } },
    ];
    const seo = `<!--seo-->
<link rel="canonical" href="${url}" />
<link rel="alternate" hreflang="en" href="${en}" />
<link rel="alternate" hreflang="ar" href="${arU}" />
<link rel="alternate" hreflang="x-default" href="${en}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${ar ? "بالم للتوريدات العامة" : "Palm General Supply"}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(meta)}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${esc(img)}" />
<meta property="og:locale" content="${ar ? "ar_EG" : "en_US"}" />
<meta property="og:locale:alternate" content="${ar ? "en_US" : "ar_EG"}" />
<meta name="twitter:card" content="summary_large_image" />
${ld.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, "\\u003c")}</script>`).join("\n")}
<!--/seo-->`;
    const crumbs = `<nav class="crumbs" aria-label="Breadcrumb"><a href="${home}">${t.home}</a><span aria-hidden="true">›</span><a href="${catHref}">${t.all}</a><span aria-hidden="true">›</span><span>${esc(name)}</span></nav>`;
    const sub = `<div class="subtiles">${cats.map((c) => `<a class="stile" href="${catHref}?d=${d.code}&amp;c=${c.id}"><span>${esc(c.name)}</span></a>`).join("")}</div>`;
    const grid = cats.map((c) => `<h2>${esc(c.name)}</h2><ul class="plinks">${c.items.map((p) => `<li><a href="${file(p, l)}">${esc(pk(p, "name", l))}</a></li>`).join("")}</ul>`).join("");
    const others = `<h2>${t.all_deps}</h2><ul class="plinks">${depList.filter((x) => x.code !== d.code).map((x) => `<li><a href="${dfile(x.code, l)}">${esc(pk(x, "name", l))}</a></li>`).join("")}</ul>`;
    let html = ctpl
      .replace(/<!--seo-->[\s\S]*?<!--\/seo-->/, seo)
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
      .replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(meta)}" />`)
      .replace(/data-alt-(ar|en)="[^"]*"/, `data-alt-${ar ? "en" : "ar"}="${dfile(d.code, ar ? "en" : "ar")}"`)
      .replace(/(<script src="site\.js[^"]*"><\/script>)/, `<script>window.PGS_DEPT = "${d.code}";</script>\n$1`)
      .replace(/<\/head>/, `<style>ul.plinks{list-style:none;padding:0;columns:3;column-gap:2em}ul.plinks li{margin:.35em 0;break-inside:avoid}@media(max-width:900px){ul.plinks{columns:2}}@media(max-width:600px){ul.plinks{columns:1}}</style>\n</head>`)
      .replace('<div id="crumbs"></div>', `<div id="crumbs">${crumbs}</div>`)
      .replace(/<h1 id="title"[^>]*><\/h1>/, `<h1 id="title">${esc(t.title(name))}</h1>`)
      .replace('<p id="blurb" class="muted"></p>', `<p id="blurb" class="muted">${esc(blurb)}</p>`)
      .replace('<div id="subcats"></div>', `<div id="subcats">${sub}</div>`)
      .replace(/<div id="grid" class="pgrid">[\s\S]*?<\/div><\/div><\/section>/, `<div id="grid" class="pgrid"><div class="static-list">${grid}${others}</div></div></section>`)
      .replace(/<span id="count" class="muted"><\/span>/, `<span id="count" class="muted">${list.length.toLocaleString(ar ? "ar-EG" : "en-US")} ${t.items}</span>`);
    if (!html.includes("window.PGS_DEPT") || !html.includes('class="static-list"')) throw new Error("catalog template changed, department page not built: " + f);
    const h = crypto.createHash("sha1").update(html).digest("hex").slice(0, 12), prev = old.depts && old.depts[f];
    if (!prev || prev.h !== h || !fs.existsSync(path.join(ROOT, f))) { wr(f, html); changed.push(url); }
    deptPages[f] = { code: d.code, l, h, d: prev && prev.h === h ? prev.d : today };
  }
}
for (const f of Object.keys((old.depts) || {})) if (!deptPages[f] && fs.existsSync(path.join(ROOT, f))) { fs.unlinkSync(path.join(ROOT, f)); removed++; }

// catalogue landing pages: static department list for crawlers (the script redraws it for people)
for (const l of ["en", "ar"]) {
  const f = l === "ar" ? "catalog-ar.html" : "catalog.html"; let src = rd(f);
  const block = `<!--deps--><div class="subtiles">${depList.map((d) => `<a class="stile" href="${dfile(d.code, l)}"><span>${esc(pk(d, "name", l))}</span></a>`).join("")}</div><!--/deps-->`;
  src = src.replace(/<div id="subcats">(?:<!--deps-->[\s\S]*?<!--\/deps-->)?<\/div>/, `<div id="subcats">${block}</div>`)
    .replace(/<h1 id="title" data-t="all_products"><\/h1>/, `<h1 id="title" data-t="all_products">${l === "ar" ? "كل المنتجات" : "All products"}</h1>`);
  wr(f, src);
}
fs.mkdirSync(path.join(ROOT, "tools"), { recursive: true });
wr(manPath, JSON.stringify({ built: new Date().toISOString(), count: rows.length, pages, depts: deptPages }, null, 0));

// ---------- sitemap ----------
let sm = rd("sitemap.xml").replace(/<url>(?:(?!<\/url>)[\s\S])*?(?:product\.html\?id=|\/product-[a-z0-9-]+\.html)(?:(?!<\/url>)[\s\S])*?<\/url>\s*/g, "");
const smNew = rows.map((p) => { const en = SITE + file(p, "en"), ar = SITE + file(p, "ar"); const alt = `<xhtml:link rel="alternate" hreflang="en" href="${en}"/><xhtml:link rel="alternate" hreflang="ar" href="${ar}"/><xhtml:link rel="alternate" hreflang="x-default" href="${en}"/>`;
  return `<url><loc>${en}</loc><lastmod>${pages[file(p, "en")].d}</lastmod>${alt}</url>\n<url><loc>${ar}</loc><lastmod>${pages[file(p, "ar")].d}</lastmod>${alt}</url>\n`; }).join("");
sm = sm.replace(/<url>(?:(?!<\/url>)[\s\S])*?<loc>[^<]*(?:catalog(?:-ar)?\.html\?d=[^<&]*|\/dept-[a-z0-9_]+(?:-ar)?\.html)<\/loc>(?:(?!<\/url>)[\s\S])*?<\/url>\s*/g, "");
const smDep = depList.map((d) => { const en = SITE + dfile(d.code, "en"), ar = SITE + dfile(d.code, "ar"); const alt = `<xhtml:link rel="alternate" hreflang="en" href="${en}"/><xhtml:link rel="alternate" hreflang="ar" href="${ar}"/><xhtml:link rel="alternate" hreflang="x-default" href="${en}"/>`;
  return `<url><loc>${en}</loc><lastmod>${deptPages[dfile(d.code, "en")].d}</lastmod>${alt}</url>\n<url><loc>${ar}</loc><lastmod>${deptPages[dfile(d.code, "ar")].d}</lastmod>${alt}</url>\n`; }).join("");
sm = sm.replace(/<\/urlset>\s*$/, smDep + smNew + "</urlset>\n");
wr("sitemap.xml", sm);

// ---------- rewrite legacy product links in other files ----------
const byId = Object.fromEntries(rows.map((p) => [p.id, p]));
let relinked = 0;
for (const f of fs.readdirSync(ROOT)) {
  if (!/\.(html|txt)$/.test(f) || /^product(-|\.html)/.test(f)) continue;
  const src = rd(f); const isAr = /-ar\.html$/.test(f);
  const out = src.replace(/(https:\/\/www\.pgseg\.com\/)?product\.html\?id=([0-9a-f-]{36})((?:&amp;|&)lang=(ar|en))?/g, (m, abs, id, _q, lg) => {
    const p = byId[id]; if (!p) return m; relinked++; return (abs || "") + file(p, lg ? lg : isAr ? "ar" : "en"); });
  const out2 = out.replace(/(https:\/\/www\.pgseg\.com\/)?catalog(-ar)?\.html\?d=([a-z0-9_]+)(?=["'<\s)#]|$)/gm, (m, abs, a2, code) => {
    if (!byDep[code]) return m; relinked++; return (abs || "") + dfile(code, a2 || isAr ? "ar" : "en"); });
  if (out2 !== src) wr(f, out2);
}

// ---------- IndexNow (Bing, Yandex, Seznam; Google ignores it) ----------
const keyFile = fs.readdirSync(ROOT).find((f) => /^[0-9a-f]{32}\.txt$/.test(f));
if (keyFile && changed.length && !OFFLINE) {
  const key = keyFile.slice(0, 32);
  for (let i = 0; i < changed.length; i += 9000) {
    const r = await fetch("https://api.indexnow.org/indexnow", { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ host: "www.pgseg.com", key, keyLocation: SITE + keyFile, urlList: changed.slice(i, i + 9000) }) }).catch((e) => ({ status: String(e) }));
    console.log("IndexNow", r.status);
  }
}
console.log(`departments ${depList.length}, products ${rows.length}, pages written ${changed.length}, removed ${removed}, links rewritten ${relinked}`);
