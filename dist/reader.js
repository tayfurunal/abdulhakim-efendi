"use strict";

const $ = (id) => document.getElementById(id);
const data = window.ARVASI;
const modes = { latince: "Latin harfleri", osmanlica: "Osmanlıca", nusha: "Basılı nüsha", karsilastir: "Yan yana" };
const latinAlphabet = "tr";
const readingOrder = data.pages.map((entry) => entry.id);
const pageById = new Map(data.pages.map((entry) => [entry.id, entry]));
const chapterById = new Map(data.chapters.map((entry) => [entry.id, entry]));
const sectionByHash = new Map(data.sections.map((entry) => ["#" + entry.id, entry]));
const scanViewer = window.createArvasiScanViewer();
const wordNotes = window.createReaderWordNotes($("reading"));
const scanPages = data.pages.flatMap(leavesFor);
let current;
let toastTimeout;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function address(id, mode, section) {
  return id ? "?" + new URLSearchParams({ sayfa: id, tip: mode }) + (section ? "#" + section.id : "") : "?";
}

function readerLink(label, id, mode, className, section) {
  const link = element("a", label, className);
  link.href = address(id, mode, section);
  link.dataset.reader = "";
  return link;
}

function stateFromUrl() {
  const query = new URLSearchParams(location.search);
  const page = pageById.get(query.get("sayfa")) ?? null;
  const requestedMode = query.get("tip");
  const mode = page && Object.hasOwn(modes, requestedMode) ? requestedMode : "latince";
  const section = sectionByHash.get(location.hash);
  return { page, mode, section: section?.page === page?.id ? section : undefined };
}

function setLocation(id, mode, scroll = "none", section) {
  const changed = (current.page?.id ?? null) !== id || (id && current.mode !== mode) || current.section !== section;
  if (changed) {
    history.pushState({}, "", address(id, mode, section));
    render();
  }
  if (section && scrollToSection(true)) return;
  if (scroll === "page") scrollToReader();
}

function scrollToReader() {
  $("okur").focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function scrollToSection(focus = false) {
  const target = current.section && $(current.section.id);
  if (!target) return false;
  if (focus) target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start", behavior: "instant" });
  return true;
}

function sectionLinks(mode) {
  const list = element("ol", "", "section-links");
  for (const section of data.sections) {
    const item = element("li");
    const link = readerLink("", section.page, mode, "section-link", section);
    link.append(element("span", section.title), element("small", "s. " + section.folio));
    if (current.section === section) link.setAttribute("aria-current", "location");
    item.append(link);
    list.append(item);
  }
  return list;
}

function renderContents() {
  const overviewLink = $("overview-link");
  if (current.page) overviewLink.removeAttribute("aria-current");
  else overviewLink.setAttribute("aria-current", "page");
  const previousIndex = $("sidebar-sections");
  const groups = new Map();
  for (const chapter of data.chapters) {
    if (!groups.has(chapter.group)) {
      const group = element("section", "", "chapter-group");
      group.append(element("h3", chapter.group));
      groups.set(chapter.group, group);
    }
    const link = readerLink(chapter.label, chapter.start, current.mode, "chapter-link");
    link.dataset.chapter = chapter.id;
    if (chapter.margin) link.append(element("small", chapter.margin));
    if (chapter.byline) link.append(element("small", chapter.byline));
    if (current.page?.chapter === chapter.id) link.setAttribute("aria-current", "page");
    groups.get(chapter.group).append(link);
    if (chapter.id === "rabita") {
      const index = element("details", "", "section-index");
      index.id = "sidebar-sections";
      const readingRisale = current.page?.chapter === chapter.id;
      index.open = current.section || previousIndex?.dataset.active !== String(readingRisale) ? readingRisale : previousIndex.open;
      index.dataset.active = String(readingRisale);
      index.append(element("summary", "Risâlenin bölümleri"), sectionLinks(current.mode));
      groups.get(chapter.group).append(index);
    }
  }
  $("chapter-list").replaceChildren(...groups.values());
  const active = $("sidebar-sections").querySelector('[aria-current="location"]');
  if (active) {
    const list = active.closest("ol");
    const obscured = active.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    if (obscured > 0) list.scrollTop += Math.ceil(obscured);
  }
}

function renderToolbar() {
  for (const link of $("modes").querySelectorAll("[data-mode]")) {
    const mode = link.dataset.mode;
    link.href = address(current.page.id, mode, current.section);
    link.toggleAttribute("data-reader", true);
    if (mode === current.mode) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

function languageFor(text) {
  return /^\s*[\u0600-\u06ff\[﴿«(]/u.test(text) && !/[A-Za-zçğıöşüâîû]/i.test(text)
    ? "ota-Arab" : "";
}

function insertText(node, text, notes) {
  const parts = text.split(/([\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff](?:[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\s]*[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff])?)/gu);
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    if (!part) continue;
    if (!(index % 2)) {
      wordNotes.append(node, part, notes, offset);
    } else {
      const clause = element("bdi", part);
      clause.lang = "ar";
      clause.dir = "rtl";
      node.append(clause);
    }
    offset += part.length;
  }
}

function paragraphs(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return value.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
}

function formatParagraph(line, isOttoman, notes) {
  const source = typeof line === "string" ? { text: line } : line;
  const style = source.kind ? {
    basmala: "basmala", title: "source-heading", signature: "signature",
    break: "transcript-break", script: "script-quote",
    epigraph: "epigraph", verse: "verse"
  }[source.kind] : "";
  const paragraph = element("p", "", style);
  const script = source.lang || languageFor(source.text);
  if (source.lang) paragraph.lang = source.lang;
  if (source.kind === "break") {
    paragraph.dir = "ltr";
    paragraph.lang = "tr";
  }
  if (script && !isOttoman && source.kind !== "break") {
    paragraph.lang = script;
    paragraph.dir = "rtl";
    paragraph.classList.add("rtl-line");
  }
  if (source.kind === "epigraph" && source.text.includes("\n")) {
    const [intro, ...verse] = source.text.split("\n");
    paragraph.append(intro, element("br"), element("span", verse.join("\n"), "rubric"));
  } else if (isOttoman) {
    const parts = source.text.split(/(﴿[^﴾]+﴾|«هم [^»]+»|\[(?=\p{L})\p{Script=Arabic}[^\[\]]+\])/u);
    let offset = 0;
    for (const [index, part] of parts.entries()) {
      if (index % 2) {
        const quote = element("span", "", "rubric");
        wordNotes.append(quote, part, notes, offset);
        paragraph.append(quote);
      } else {
        wordNotes.append(paragraph, part, notes, offset);
      }
      offset += part.length;
    }
  } else if (!script) {
    insertText(paragraph, source.text, notes);
  } else {
    paragraph.textContent = source.text;
  }
  return paragraph;
}

function textView(mode) {
  const page = current.page;
  const isOttoman = mode === "osmanlica";
  const text = paragraphs(page[mode]?.text);
  if (!text.length) {
    const empty = element("p", "", "empty");
    empty.append(isOttoman ? "Bu sayfa için seçilebilir Osmanlıca metin yok. " : "Bu sayfanın Latin harfli çevriyazısı henüz eklenmedi. ");
    if (page.scan) empty.append(readerLink("Basılı nüshayı aç", page.id, "nusha"));
    return empty;
  }
  const block = element("div", "", "reading-text" + (isOttoman ? " ottoman" : ""));
  if (isOttoman) {
    block.lang = "ota-Arab";
    block.dir = "rtl";
  }
  const section = current.section;
  for (const [index, line] of text.entries()) {
    const paragraph = formatParagraph(line, isOttoman, wordNotes.notesFor(page.id, mode, index));
    if (section && (!isOttoman ? index === section.paragraph :
      current.mode === "osmanlica" && line.kind === "break" && line.text === "Matbu s. " + section.folio)) {
      setSectionTarget(paragraph, section);
    }
    block.append(paragraph);
  }
  wordNotes.enable(block);
  return block;
}

function setSectionTarget(node, section) {
  node.id = section.id;
  node.tabIndex = -1;
  node.classList.add("section-target");
}

function leavesFor(page) {
  return page.leaves || [{ id: page.id, ownerId: page.id, label: page.label, scan: page.scan, size: page.size }];
}

function navigateScan(leaf) {
  setLocation(leaf.ownerId, "nusha");
  const leafOnPage = $("reading").querySelector(`[data-facsimile-page="${CSS.escape(leaf.id)}"]`);
  leafOnPage?.scrollIntoView({ block: "start", behavior: "instant" });
}

function scanView() {
  const page = current.page;
  const leaves = leavesFor(page);
  const container = element("div", "", "scan-pages");
  for (const leaf of leaves) {
    const section = element("section");
    section.dataset.facsimilePage = leaf.id;
    if (current.section && leaf.label === "Matbu s. " + current.section.folio) setSectionTarget(section, current.section);
    if (leaves.length > 1) section.append(element("p", leaf.label, "scan-folio"));
    section.append(scanViewer.createPreview(leaf, () => scanViewer.open(scanPages, leaf.id, navigateScan)));
    container.append(section);
  }
  if (page.spread) {
    const spread = element("button", "Karşılıklı iki sayfa", "text-button scan-spread-link");
    spread.type = "button";
    spread.addEventListener("click", () => {
      scanViewer.open([{ id: page.id, label: "Matbu s. 10–11", scan: page.spread, size: [2420, 1695] }], page.id);
    });
    container.append(spread);
  }
  return container;
}

function comparisonView() {
  const pair = element("div", "", "comparison");
  for (const mode of ["latince", "osmanlica"]) {
    const section = element("section");
    section.append(element("h2", modes[mode]), textView(mode));
    pair.append(section);
  }
  return pair;
}

function renderPagination() {
  const { page, mode } = current;
  const select = $("page-select");
  select.replaceChildren(...data.pages.map((entry) => {
    const option = element("option", entry.label);
    option.value = entry.id;
    return option;
  }));
  select.value = page.id;
  const index = readingOrder.indexOf(page.id);
  for (const [buttonId, offset] of [["previous", -1], ["next", 1]]) {
    const button = $(buttonId);
    const id = readingOrder[index + offset];
    if (id) {
      button.href = address(id, mode);
      button.dataset.reader = "";
      button.removeAttribute("aria-disabled");
    } else {
      button.removeAttribute("href");
      button.setAttribute("aria-disabled", "true");
    }
  }
}

function render() {
  wordNotes.dismiss();
  current = stateFromUrl();
  const { page, mode } = current;
  $("overview").hidden = Boolean(page);
  $("reader-body").hidden = !page;
  renderContents();
  if (!page) {
    document.title = "Risâle ve Mektuplar · Seyyid Abdülhakîm-i Arvâsî";
    const overviewIndex = $("overview-sections");
    if (overviewIndex.hidden) {
      overviewIndex.append(sectionLinks("latince"));
      overviewIndex.hidden = false;
    }
    const editionCover = $("edition-cover");
    if (editionCover.hidden) {
      const cover = data.cover;
      const titlePages = [cover, ...leavesFor(pageById.get("2")), ...leavesFor(pageById.get("8"))];
      editionCover.append(scanViewer.createPreview(cover, () => scanViewer.open(titlePages, cover.id)));
      editionCover.hidden = false;
    }
    return;
  }
  const chapter = chapterById.get(page.chapter);
  $("author").textContent = chapter.author || "";
  $("author").hidden = !chapter.author;
  $("title").textContent = chapter.title;
  $("subtitle").textContent = chapter.subtitle;
  $("reply-byline").textContent = chapter.byline || "";
  $("reply-byline").hidden = !chapter.byline;
  $("page-label").textContent = page.label;
  $("silsile-open").hidden = chapter.id !== "hatm";
  document.title = chapter.title + " · Risâle ve Mektuplar";
  renderToolbar();
  const content = mode === "karsilastir" ? comparisonView()
    : mode === "nusha" ? scanView() : textView(mode);
  $("reading").replaceChildren(content);
  renderPagination();
}

function renderNotes(page, noteId) {
  const content = $("sources-content");
  const fragment = document.createDocumentFragment();
  if (page) {
    fragment.append(element("h3", chapterById.get(page.chapter).label + " · " + page.label));
    fragment.append(element("p", page.source || data.imprint));
    if (page.scan) fragment.append(readerLink("Bu sayfanın basılı nüshası", page.id, "nusha"));
    if (page.latince?.credit) fragment.append(element("p", page.latince.credit, "citation"));
    if (page.osmanlica?.credit && page.osmanlica.credit !== page.latince?.credit) {
      fragment.append(element("p", page.osmanlica.credit, "citation"));
    }
    const readings = new Set([page.latince?.note, page.osmanlica?.status === "ocr" ? "Osmanlıca dizgi · OCR" : page.osmanlica?.note]);
    for (const note of readings) {
      if (note) fragment.append(element("p", note, "citation"));
    }
  }
  const notes = noteId ? data.notes.filter((note) => note.id === noteId) : data.notes;
  for (const note of notes) {
    fragment.append(element("h3", note.title));
    for (const item of note.body) fragment.append(element("p", item));
    if (note.quote) fragment.append(element("blockquote", note.quote));
    if (note.citation) fragment.append(element("p", note.citation, "citation"));
    if (note.sourceLink) {
      const link = element("a", note.sourceLink.label);
      link.href = note.sourceLink.url;
      fragment.append(link);
    }
    const scans = (note.scans || []).map((scan) => ({ id: scan.src, label: scan.caption, scan: scan.src, alt: scan.alt }));
    for (const scan of scans) {
      const figure = element("figure");
      const preview = element("button", "", "note-image");
      preview.type = "button";
      preview.setAttribute("aria-label", scan.label + " görselini büyüt");
      preview.addEventListener("click", () => scanViewer.open(scans, scan.id));
      const img = new Image();
      img.src = scan.scan;
      img.alt = scan.alt;
      img.loading = "lazy";
      preview.append(img);
      figure.append(preview, element("figcaption", scan.label));
      fragment.append(figure);
    }
  }
  content.replaceChildren(fragment);
  const dialog = $("sources-dialog");
  dialog.showModal();
  dialog.scrollTop = 0;
}

function normalized(value) {
  return value.toLocaleLowerCase(latinAlphabet).normalize("NFKD")
    .replace(/[\p{M}\u0640\u200c-\u200f\u202a-\u202e’‘ʼ'ʻ]/gu, "")
    .replace(/[ىی]/g, "ي").replace(/ک/g, "ك").replace(/ı/g, "i")
    .replace(/\s+/g, " ").trim();
}

const searchIndex = data.pages.flatMap((page) => ["latince", "osmanlica"].flatMap((mode) => {
  const lines = paragraphs(page[mode]?.text).filter((line) => line.kind !== "break")
    .map((line) => typeof line === "string" ? line : line.text);
  if (!lines.length) return [];
  return [{
    page,
    mode,
    lines: lines.map((line) => ({ text: line, key: normalized(line) })),
    chapter: chapterById.get(page.chapter)
  }];
}));

function excerpt(text, match) {
  if (text.length <= 145) return text;
  const start = Math.max(0, match - 38);
  return (start ? "…" : "") + text.slice(start, start + 135).trim() + (text.length > start + 135 ? "…" : "");
}

function runSearch() {
  const term = normalized($("query").value);
  const results = $("results");
  const summary = $("search-summary");
  if (term.length < 2) {
    results.replaceChildren();
    summary.textContent = "En az iki harf girin.";
    return;
  }
  const found = [];
  for (const entry of searchIndex) {
    const line = entry.lines.find((line) => line.key.includes(term));
    const matchesTitle = entry.chapter.start === entry.page.id && normalized(entry.chapter.title).includes(term);
    if (!line && !matchesTitle) continue;
    const li = element("li");
    const link = readerLink("", entry.page.id, entry.mode);
    link.append(element("strong", entry.chapter.title + " · " + entry.page.label + " · " + modes[entry.mode]));
    if (line) {
      const preview = element("span", excerpt(line.text, line.key.indexOf(term)));
      if (entry.mode === "osmanlica") {
        preview.dir = "rtl";
        preview.lang = "ota-Arab";
      }
      link.append(preview);
    }
    li.append(link);
    found.push(li);
  }
  results.replaceChildren(...found.slice(0, 40));
  summary.textContent = found.length === 0 ? "Eşleşme bulunamadı."
    : found.length > 40 ? found.length + " eşleşmeden ilk 40’ı gösteriliyor." : found.length + " eşleşme";
}

function getPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem("arvasi.okuma-ayarlari"));
    if (saved && Number.isInteger(saved.size) && saved.size >= 16 && saved.size <= 32) return saved;
  } catch {
    // Okur, tarayıcı depolaması olmadan da çalışır.
  }
  return { size: 21, theme: "paper" };
}

function applyPreferences(preferences, save) {
  document.documentElement.style.setProperty("--reading-size", preferences.size + "px");
  document.documentElement.dataset.theme = preferences.theme === "night" ? "night" : "paper";
  $("font-size").value = preferences.size;
  $("font-size-value").textContent = preferences.size + " px";
  $("theme-choice").value = document.documentElement.dataset.theme;
  if (save) {
    try {
      localStorage.setItem("arvasi.okuma-ayarlari", JSON.stringify(preferences));
    } catch {
      // Ayarlar bu sayfa açıkken geçerli kalır.
    }
  }
}

function announce(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3000);
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-reader]");
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!link.hasAttribute("href")) return;
  event.preventDefault();
  const next = new URL(link.href);
  const id = next.searchParams.get("sayfa");
  const mode = next.searchParams.get("tip");
  const section = sectionByHash.get(next.hash);
  const isMode = !!link.dataset.mode;
  document.querySelector("dialog[open]")?.close();
  if (!isMode) $("contents-toggle").setAttribute("aria-expanded", "false");
  const sameTextView = isMode && current.mode !== "nusha" && mode !== "nusha";
  setLocation(id, mode, sameTextView && !section ? "none" : "page", section);
});

$("contents-toggle").addEventListener("click", (event) => {
  const button = event.currentTarget;
  button.setAttribute("aria-expanded", button.getAttribute("aria-expanded") === "false" ? "true" : "false");
});
$("page-select").addEventListener("change", (event) => setLocation(event.target.value, current.mode, "page"));
$("source-open").addEventListener("click", () => renderNotes());
$("page-source").addEventListener("click", () => renderNotes(current.page));
$("silsile-open").addEventListener("click", () => renderNotes(null, "silsile"));
$("search-open").addEventListener("click", () => {
  $("search-dialog").showModal();
  $("query").focus();
  runSearch();
});
$("query").addEventListener("input", runSearch);
$("settings-open").addEventListener("click", () => $("settings-dialog").showModal());
$("settings-dialog").addEventListener("input", () => {
  applyPreferences({ size: Number($("font-size").value), theme: $("theme-choice").value }, true);
});
$("copy-link").addEventListener("click", async () => {
  try {
    const link = new URL(address(current.page?.id, current.mode, current.section), location.href);
    await navigator.clipboard.writeText(link.href);
    announce("Sayfa bağlantısı kopyalandı.");
  } catch {
    announce("Bağlantıyı adres çubuğundan kopyalayabilirsiniz.");
  }
});
function restoreLocation() {
  render();
  if (current.section) requestAnimationFrame(() => scrollToSection());
}

window.addEventListener("popstate", restoreLocation);
applyPreferences(getPreferences(), false);
restoreLocation();
