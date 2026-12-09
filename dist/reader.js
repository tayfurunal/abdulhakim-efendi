"use strict";

const $ = (id) => document.getElementById(id);
const base = window.ARVASI;
const addition = window.ARVASI_RIYAZ || { chapters: [], pages: [], sections: [] };
const data = {
  ...base,
  chapters: [...base.chapters, ...addition.chapters],
  pages: [...base.pages, ...addition.pages],
  sections: [...base.sections, ...addition.sections]
};
const overviewTitle = document.title;
const rabitaTitle = $("overview-title").textContent;
const riyazTitle = $("riyaz-overview-title").textContent;
const authorName = "Seyyid Abdülhakîm-i Arvâsî Hazretleri";
const modes = { latince: "Transkripsiyon", osmanlica: "Osmanlıca", nusha: "Matbu nüsha", karsilastir: "Yan yana" };
const comparisonOptions = ["latince", "osmanlica", "nusha"];
const workOf = (page) => page?.work || "rabita";
const workPages = {
  rabita: base.pages,
  riyaz: addition.pages
};
const pageById = new Map(data.pages.map((entry) => [entry.id, entry]));
const chapterById = new Map(data.chapters.map((entry) => [entry.id, entry]));
const sectionByHash = new Map(data.sections.map((entry) => ["#" + entry.id, entry]));
const rabitaIndex = [
  ...base.sections.filter((section) => section.sidebar !== false),
  ...[["mektup", 3], ["cevap", 11], ["hatm", 76]].map(([id, folio]) => {
    const chapter = chapterById.get(id);
    return { title: chapter.label, page: chapter.start, folio };
  })
].sort((first, second) => first.folio - second.folio);
const narrowContents = matchMedia("(max-width: 900px)");
const narrowComparison = matchMedia("(max-width: 710px)");
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const scanViewer = window.createArvasiScanViewer();
const wordNotes = window.createReaderWordNotes($("reading"));
const readingAnnotations = window.ARVASI_TEXT_ANNOTATIONS || { quran: {}, poems: {} };
const workScans = Object.fromEntries(Object.entries(workPages).map(([work, pages]) => [work, pages.flatMap(leavesFor).map(scanPage)]));
let current;
let toastTimeout;
let searchMode = "all";
let comparisonPair = ["latince", "osmanlica"];
let comparisonSide = 0;
let preferences;
let activeScanLeaf;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function pageLabel(label = "") {
  return label.replace(/^Matbu (?=s\. \d)/, "");
}

function validComparisonPair(left, right) {
  const first = comparisonOptions.includes(left) ? left : comparisonOptions.find((mode) => mode !== right);
  const second = comparisonOptions.includes(right) && right !== first ? right : comparisonOptions.find((mode) => mode !== first);
  return [first, second];
}

function address(id, mode, section, hit, work = null, pair = comparisonPair) {
  const anchor = section?.id || hit;
  const query = id ? new URLSearchParams({ sayfa: id, tip: mode }) : work ? new URLSearchParams({ eser: work }) : "";
  if (id && mode === "karsilastir" && (pair[0] !== "latince" || pair[1] !== "osmanlica")) {
    query.set("sol", pair[0]);
    query.set("sag", pair[1]);
  }
  return "?" + query + (anchor ? "#" + anchor : "");
}

function sectionPage(section, mode) {
  return section?.pageByMode?.[mode] || section?.page;
}

function readerLink(label, id, mode, className, section) {
  const link = element("a", label, className);
  link.href = address(sectionPage(section, mode) || id, mode, section);
  link.dataset.reader = "";
  return link;
}

function stateFromUrl() {
  const query = new URLSearchParams(location.search);
  let page = pageById.get(query.get("sayfa")) ?? null;
  const requestedMode = query.get("tip");
  const requestedWork = query.get("eser");
  const work = page ? workOf(page) : Object.hasOwn(workPages, requestedWork) ? requestedWork : null;
  const mode = page?.scanOnly ? "nusha" : page && Object.hasOwn(modes, requestedMode) ? requestedMode : "latince";
  const section = sectionByHash.get(location.hash);
  let hit = knownAnchor(location.hash);
  const pairRoot = page?.id.replace(/-b$/, "");
  const destination = sectionPage(section, mode);
  if (page && destination?.replace(/-b$/, "") === pairRoot) page = pageById.get(destination);
  if (page && hit?.startsWith("matbu-")) {
    const label = "Matbu s. " + hit.slice(6);
    const secondLeaf = pageById.get(pairRoot + "-b");
    if (secondLeaf?.label === label) page = secondLeaf;
  }
  const legacy = /^metin-(latince|osmanlica)-(\d+)(?:-(\d+))?$/.exec(hit || "");
  if (page && legacy) {
    const [, textMode, index, position] = legacy;
    const offset = Number(position || 0);
    const routes = base.legacyRoutes?.text?.[page.id]?.[textMode]?.[index];
    const route = routes?.find(({ fromOffset, toOffset }) => offset >= fromOffset && offset < toOffset);
    if (route) {
      page = pageById.get(route.pageId);
      const nextOffset = offset + route.offsetDelta;
      hit = `paragraf-${textMode}-${route.index}${nextOffset ? "-" + nextOffset : ""}`;
    }
  }
  const pair = mode === "karsilastir" ? validComparisonPair(query.get("sol"), query.get("sag")) : undefined;
  return { page, mode, work, section: destination === page?.id ? section : undefined, hit, pair };
}

function knownAnchor(hash) {
  return /^#(?:(?:metin|paragraf)-(?:latince|osmanlica)-[0-9]+(?:-[0-9]+)?|matbu-[0-9]+|(?:library-)?(?:rabita|riyaz)-contents)$/.test(hash)
    ? hash.slice(1) : undefined;
}

function setLocation(id, mode, scroll = "none", section, hit, work = null, pair = comparisonPair) {
  const before = scroll === "preserve" && $("reading").getBoundingClientRect();
  const line = before && $("reader-toolbar").getBoundingClientRect().bottom + 8;
  const progress = before && before.height > 0 && before.top < line
    ? Math.min(1, (line - before.top) / before.height) : 0;
  const changed = (current.page?.id ?? null) !== id || (id && current.mode !== mode)
    || (!id && current.work !== work) || current.section !== section || current.hit !== hit
    || (mode === "karsilastir" && pair.some((value, index) => value !== comparisonPair[index]));
  if (changed) {
    history.pushState({}, "", address(id, mode, section, hit, work, pair));
    render();
  }
  if (progress > 0) {
    const after = $("reading").getBoundingClientRect();
    window.scrollBy({ top: after.top + progress * after.height - line, behavior: "instant" });
    return;
  }
  if ((section || hit) && scrollToTarget(true)) return;
  if (scroll === "page") scrollToReader();
}

function scrollToReader() {
  $("okur").focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function scrollToTarget(focus = false) {
  const id = current.hit || current.section?.id;
  const anchor = id && $(id);
  const target = anchor?.getClientRects().length ? anchor : id && $("page-label");
  if (!target) return false;
  if (focus) target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start", behavior: "instant" });
  return true;
}

function syncContents() {
  const docked = Boolean(current.page) && !narrowContents.matches && !preferences.focus;
  const dialog = $("contents-dialog");
  const host = docked ? $("sidebar-inner") : $("contents-drawer");
  const navigation = $("contents");
  if (navigation.parentElement !== host) host.append(navigation);
  if (docked && dialog.open) dialog.close();
  $("sidebar").hidden = !docked;
  $("contents-toggle").hidden = !current.work || docked || (!current.page && !narrowContents.matches);
  const selected = docked && (navigation.querySelector('[aria-current="location"]') || navigation.querySelector('[aria-current="page"]'));
  if (selected) {
    const item = selected.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    if (item.bottom > bounds.bottom) host.scrollTop += item.bottom - bounds.bottom;
    if (item.top < bounds.top) host.scrollTop += item.top - bounds.top;
  }
}

function sectionItem(mode, section, selected = current.section) {
  const page = pageById.get(sectionPage(section, mode));
  const item = element("li");
  const link = readerLink("", page.id, page.scanOnly ? "nusha" : mode, "section-link", section.id ? section : undefined);
  link.append(element("span", section.title));
  if (section.folio) link.append(element("small", "s. " + section.folio));
  if (selected === section) link.setAttribute("aria-current", "location");
  else if (!current.section && current.page?.id === page.id && !section.id) link.setAttribute("aria-current", "page");
  item.append(link);
  return item;
}

function sectionLinks(mode, chapter, filter = (section) => section.sidebar !== false) {
  const list = element("ol", "", "section-links");
  for (const section of data.sections) {
    if (pageById.get(section.page)?.chapter === chapter && filter(section)) list.append(sectionItem(mode, section));
  }
  return list;
}

function rabitaContents(mode) {
  const list = element("ol", "", "section-links");
  const folio = Number(/^Matbu s\. (\d+)$/.exec(current.page?.label || "")?.[1]);
  const selected = current.section || rabitaIndex.findLast((section) => section.folio <= folio);
  list.append(...rabitaIndex.map((section) => sectionItem(mode, section, selected)));
  return list;
}

function riyazContents() {
  const contents = [sectionLinks("latince", "riyaz")];
  for (const [label, first, last] of [
    ["Istılâhât-ı sûfiyye", 27, 93],
    ["Nakşibendiyye’nin on bir kelimesi", 107, 113]
  ]) {
    const details = element("details", "", "section-index");
    details.append(element("summary", label),
      sectionLinks("latince", "riyaz", (section) => section.sidebar === false && section.folio >= first && section.folio <= last));
    contents.push(details);
  }
  return contents;
}

function openLibraryContents(work) {
  const dialog = $("library-contents-dialog");
  $("library-contents-title").textContent = work === "riyaz" ? "Riyâz’ın içindekileri" : "Râbıta-i Şerîfe’nin içindekileri";
  $("library-contents-list").replaceChildren(...(work === "riyaz" ? riyazContents() : [rabitaContents("latince")]));
  dialog.showModal();
  dialog.scrollTop = 0;
}

function renderContents() {
  const overviewLink = $("overview-link");
  overviewLink.href = address(null, null, null, null, current.work);
  if (current.page) overviewLink.removeAttribute("aria-current");
  else overviewLink.setAttribute("aria-current", "page");
  if (current.work === "rabita") {
    $("chapter-list").replaceChildren(rabitaContents(current.mode));
    return;
  }
  const groups = new Map();
  for (const chapter of data.chapters) {
    if ((chapter.work || "rabita") !== current.work) continue;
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
    if (chapter.id === "riyaz") {
      const index = element("details", "", "section-index");
      index.id = "sidebar-sections-" + chapter.id;
      const previousIndex = $(index.id);
      const readingChapter = current.page?.chapter === chapter.id;
      index.open = readingChapter && (Boolean(current.section) || (previousIndex?.open ?? true));
      index.append(element("summary", "Bölümler"), sectionLinks(current.mode, chapter.id));
      groups.get(chapter.group).append(index);
    }
  }
  $("chapter-list").replaceChildren(...groups.values());
}

function renderToolbar() {
  for (const link of $("modes").querySelectorAll("[data-mode]")) {
    const mode = link.dataset.mode;
    link.hidden = Boolean(current.page.scanOnly) && mode !== "nusha";
    link.href = address(sectionPage(current.section, mode) || current.page.id, mode, current.section);
    link.toggleAttribute("data-reader", true);
    if (mode === current.mode) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

function languageFor(text) {
  return /^\s*[\u0600-\u06ff\[﴿«(]/u.test(text) && !/[A-Za-zçğıöşüâîû]/i.test(text)
    ? "ota-Arab" : "";
}

function insertText(node, text, notes, references, startOffset) {
  const arabic = /\[٭\]|[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff](?:[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\s]*[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff])?/gu;
  const ranges = Array.from(text.matchAll(arabic), match => [match.index, match.index + match[0].length]);
  // An annotated passage can span more than one Arabic run when it contains punctuation.
  for (const [start, surface] of references) {
    const local = start - startOffset;
    if (local >= 0 && text.startsWith(surface, local) && /\p{Script=Arabic}/u.test(surface) && !/\p{Script=Latin}/u.test(surface)) {
      ranges.push([local, local + surface.length]);
    }
  }
  const merged = [];
  for (const [start, end] of ranges.sort(([a], [b]) => a - b)) {
    const last = merged[merged.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  let offset = 0;
  for (const [start, end] of merged) {
    annotatedText(node, text.slice(offset, start), notes, references, wordNotes.append, startOffset + offset);
    const clause = element("bdi");
    clause.lang = "ar";
    clause.dir = "rtl";
    annotatedText(clause, text.slice(start, end), notes, references, appendText, startOffset + start);
    node.append(clause);
    offset = end;
  }
  annotatedText(node, text.slice(offset), notes, references, wordNotes.append, startOffset + offset);
}

function appendText(node, text) {
  node.append(text);
}

function insertOttoman(node, text, notes, startOffset) {
  const parts = text.split(/(﴿[^﴾]+﴾|«هم [^»]+»|\[(?=\p{L})\p{Script=Arabic}[^\[\]]+\])/u);
  let offset = startOffset;
  for (const [index, part] of parts.entries()) {
    if (index % 2) {
      const quote = element("span", "", "rubric");
      wordNotes.append(quote, part, notes, offset);
      node.append(quote);
    } else {
      wordNotes.append(node, part, notes, offset);
    }
    offset += part.length;
  }
}

function annotatedText(node, text, notes, references, write, offset = 0) {
  let used = 0;
  for (const [start, surface, label, revision, reading, translation, title = "Hadis nakli"] of references) {
    const local = start - offset;
    if (local < used || !text.startsWith(surface, local)) continue;
    write(node, text.slice(used, local), notes, offset + used);
    if (translation) {
      wordNotes.appendInlineNote(node, surface, { title, description: translation, revision });
    } else {
      const gloss = revision && !label ? notes.find(([index, word]) => index === start && word === surface)?.[2] : undefined;
      wordNotes.appendReference(node, surface, label, revision, reading, gloss);
    }
    used = local + surface.length;
  }
  write(node, text.slice(used), notes, offset + used);
}

function combineReferences(verses, revisions = [], translations = []) {
  if (!revisions.length && !translations.length) return verses;
  const result = verses.map(reference => [...reference]);
  for (const [start, surface, translation, title] of translations) {
    result.push([start, surface, null, null, null, translation, title]);
  }
  for (const [start, surface, reading, note] of revisions) {
    const reference = result.find(([position, quote, label, , , translation]) =>
      (label || translation) && position < start + surface.length && start < position + quote.length);
    if (reference) reference[3] = reference[3] ? `${reference[3]}\n${note}` : note;
    else result.push([start, surface, null, note, reading]);
  }
  return result.sort(([a], [b]) => a - b);
}

function quotationReferences(sourceText, quotations = [], mode) {
  return quotations.flatMap(({ anchor, text, title, translation, modes }) => {
    if (modes && !modes.includes(mode)) return [];
    const surface = sourceText.includes(text) ? text : anchor;
    if (!surface) return [];
    const references = [];
    let start = sourceText.indexOf(surface);
    while (start >= 0) {
      references.push([start, surface, translation, title]);
      start = sourceText.indexOf(surface, start + surface.length);
    }
    return references;
  });
}

function paragraphs(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return value.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
}

function formatParagraph(line, isOttoman, notes, references, startOffset, isPoem, insertion) {
  const source = typeof line === "string" ? { text: line } : line;
  const style = source.kind ? {
    basmala: "basmala", title: "source-heading", signature: "signature",
    break: "transcript-break", script: "script-quote",
    epigraph: "epigraph", verse: "verse", term: "glossary-term"
  }[source.kind] : "";
  const heading = current.mode === "karsilastir" ? "h3" : "h2";
  const paragraph = element(source.kind === "title" ? heading : "p", "", style);
  const script = source.lang?.endsWith("-Latn") ? "" : source.lang || languageFor(source.text);
  if (source.lang) paragraph.lang = source.lang;
  if (source.kind === "verse" && isOttoman) paragraph.classList.add("ottoman-verse");
  if (source.kind === "break") {
    paragraph.dir = "ltr";
    paragraph.lang = "tr";
    paragraph.textContent = pageLabel(source.text);
    return paragraph;
  }
  if (script && !isOttoman) {
    paragraph.lang = script;
    paragraph.dir = "rtl";
    paragraph.classList.add("rtl-line");
  }
  function writeRange(node, text, offset) {
    if (!isOttoman && !script) insertText(node, text, notes, references, offset);
    else annotatedText(node, text, notes, references, isOttoman ? insertOttoman : appendText, offset);
  }
  function writeText(node, text, offset) {
    const position = insertion ? insertion.offset - offset : 0;
    if (position <= 0 || position > text.length) {
      writeRange(node, text, offset);
      return;
    }
    writeRange(node, text.slice(0, position), offset);
    node.append(" ");
    wordNotes.appendInlineNote(node, `[${insertion.text}]`, insertion.note);
    writeRange(node, text.slice(position), offset + position);
  }
  const lineBreak = source.kind === "epigraph" ? source.text.indexOf("\n") : -1;
  if (isPoem && source.text.includes(" / ")) {
    let offset = startOffset;
    for (const [index, part] of source.text.split(" / ").entries()) {
      if (index) paragraph.append(element("br"));
      writeText(paragraph, part, offset);
      offset += part.length + 3;
    }
  } else if (lineBreak >= 0 && !references.some(([start, surface]) =>
    start <= startOffset + lineBreak && start + surface.length > startOffset + lineBreak)) {
    const rest = element("span", "", "rubric");
    writeText(paragraph, source.text.slice(0, lineBreak), startOffset);
    writeText(rest, source.text.slice(lineBreak + 1), startOffset + lineBreak + 1);
    paragraph.append(element("br"), rest);
  } else {
    writeText(paragraph, source.text, startOffset);
  }
  return paragraph;
}

function ottomanParagraphs(line, references, cuts = []) {
  if (typeof line !== "string") return [{ line, offset: 0 }];
  if (cuts.length) {
    const starts = [0, ...cuts];
    return starts.map((offset, index) => ({ line: line.slice(offset, starts[index + 1]), offset }));
  }
  if (line.length < 800) return [{ line, offset: 0 }];
  const chunks = [];
  let start = 0;
  for (const boundary of line.matchAll(/[.!؟]\s+/gu)) {
    const end = boundary.index + boundary[0].length;
    if (end - start < 425 || line.length - end < 160 ||
        references.some(([offset, surface]) => end > offset && end < offset + surface.length)) continue;
    chunks.push({ line: line.slice(start, end), offset: start });
    start = end;
  }
  chunks.push({ line: line.slice(start), offset: start });
  return chunks;
}

function inlineQuotation(line, next) {
  if (line.kind !== "script" || line.lang !== "ar" || line.text.includes("\n") || typeof next !== "string") return false;
  return /^\s*(?:[’‘']|ile\s|cümlesinin\s|âyet-i\s)/u.test(next);
}

function readingAside(note, mode) {
  const aside = element("aside", "", "reading-aside");
  aside.lang = "tr";
  aside.dir = "ltr";
  if (note.description) aside.append(element("p", note.description, "reading-aside-description"));
  if (note.source) {
    const link = element("a", note.source.label);
    link.href = note.source.href;
    const source = element("p", "", "reading-aside-source");
    source.append(link);
    aside.append(source);
  }
  if (note.backTo) {
    const section = sectionByHash.get(note.backTo);
    const navigation = element("p", "", "reading-aside-source");
    navigation.append(readerLink("Mektubun başı ve tercümeleri", section.page, mode, "", section));
    aside.append(navigation);
  }
  for (const translation of note.translations || []) {
    const disclosure = element("details");
    disclosure.append(element("summary", translation.title));
    const body = element("div", "", "reading-aside-translation");
    for (const text of translation.paragraphs) body.append(element("p", text));
    disclosure.append(body);
    aside.append(disclosure);
  }
  return aside;
}

function comparisonAnchorMode() {
  return narrowComparison.matches ? comparisonPair[comparisonSide] : comparisonPair.find((mode) => mode !== "nusha");
}

function textView(mode, comparisonCuts) {
  const page = current.page;
  const isOttoman = mode === "osmanlica";
  const text = paragraphs(page[mode]?.text);
  if (!text.length) {
    const empty = element("p", "", "empty");
    empty.append(isOttoman ? "Bu sayfa için seçilebilir Osmanlıca metin yok. " : "Bu sayfanın transkripsiyonu henüz eklenmedi. ");
    if (page.scan) empty.append(readerLink("Matbu nüshayı aç", page.id, "nusha"));
    return empty;
  }
  const block = element("div", "", "reading-text" + (isOttoman ? " ottoman" : ""));
  if (isOttoman) {
    block.lang = "ota-Arab";
    block.dir = "rtl";
  }
  const folio = /^Matbu s\. (\d+)$/.exec(page.label)?.[1];
  const hasFolioBreak = text.some((line) => line.kind === "break" && line.text === page.label);
  if (folio && current.hit === "matbu-" + folio && !hasFolioBreak && current.mode !== "karsilastir") {
    block.id = current.hit;
    block.tabIndex = -1;
  }
  const anchorMode = current.mode === "karsilastir" ? comparisonAnchorMode() : current.mode;
  const section = mode === anchorMode ? current.section : undefined;
  const verseLines = readingAnnotations.quran[page.id]?.[mode];
  const revisionLines = readingAnnotations.errata?.[page.id]?.[mode];
  const hadithLines = readingAnnotations.hadith?.[page.id]?.[mode];
  const quotations = readingAnnotations.quotations?.[page.id];
  const poemLines = !isOttoman && readingAnnotations.poems[page.id];
  const inlineNote = page.inlineNote;
  const placement = inlineNote?.placements[mode];
  const asides = new Map((page.readingAsides || []).map(note => [note.after[mode], note]));
  const hit = new RegExp("^(?:metin|paragraf)-" + mode + "-([0-9]+)(?:-([0-9]+))?$").exec(current.hit || "");
  const cutsByLine = new Map();
  for (const [line, offset] of comparisonCuts || []) {
    if (!cutsByLine.has(line)) cutsByLine.set(line, []);
    cutsByLine.get(line).push(offset);
  }
  let passage = block;
  let lastProse;
  let inlineParagraph;

  function startPassage() {
    passage = element("div", "", "comparison-passage");
    block.append(passage);
    lastProse = undefined;
    inlineParagraph = undefined;
  }

  function markHit(node) {
    node.id = current.hit;
    node.tabIndex = -1;
    node.classList.add("text-hit");
  }

  if (comparisonCuts) startPassage();
  for (const [index, line] of text.entries()) {
    const cuts = cutsByLine.get(index) || [];
    if (cuts[0] === 0) startPassage();
    const notes = wordNotes.notesFor(page.id, mode, index);
    const sourceText = typeof line === "string" ? line : line.text;
    const translations = [...(hadithLines?.[index] || []), ...quotationReferences(sourceText, quotations, mode)];
    const references = combineReferences(verseLines?.[index] || [], revisionLines?.[index], translations);
    const noteAnchor = placement ? sourceText.indexOf(placement.after) : -1;
    const insertion = noteAnchor < 0 ? undefined : {
      offset: noteAnchor + placement.after.length, text: placement.text, note: inlineNote
    };
    const poem = poemLines && poemLines[index];
    const translation = poem?.[0] === sourceText ? poem[1] : "";
    const thisLine = hit && Number(hit[1]) === index;
    if (!isOttoman && !translation && inlineQuotation(line, text[index + 1])) {
      inlineParagraph = lastProse || element("p");
      if (!lastProse) passage.append(inlineParagraph);
      const clause = element("bdi");
      clause.dir = "rtl";
      clause.lang = line.lang;
      annotatedText(clause, line.text, notes, references, appendText);
      if (thisLine) markHit(clause);
      inlineParagraph.append(clause);
      continue;
    }
    if (inlineParagraph && typeof line === "string" && !translation) {
      const tail = element("span");
      insertText(tail, line, notes, references, 0);
      if (thisLine) markHit(tail);
      inlineParagraph.append(tail);
      lastProse = /\s$/u.test(line) ? inlineParagraph : undefined;
      inlineParagraph = undefined;
      continue;
    }
    inlineParagraph = undefined;
    const chunks = isOttoman ? ottomanParagraphs(line, references, cuts.filter(offset => offset > 0)) : [{ line, offset: 0 }];
    for (const chunk of chunks) {
      if (chunk.offset > 0 && cuts.includes(chunk.offset)) startPassage();
      const paragraph = formatParagraph(chunk.line, isOttoman, notes, references, chunk.offset, Boolean(translation), insertion);
      const matchOffset = Number(hit?.[2] || 0);
      if ((thisLine && chunk.offset <= matchOffset && matchOffset < chunk.offset + (chunk.line.text || chunk.line).length) ||
          (line.kind === "break" && current.hit === "matbu-" + line.text.split(" ").at(-1))) {
        markHit(paragraph);
      } else if (section && chunk.offset === 0 && index === (isOttoman ? section.ottomanParagraph : section.paragraph)) {
        setSectionTarget(paragraph, section);
      }
      passage.append(paragraph);
      if (translation) {
        paragraph.classList.add("poem-original");
        const rendering = element("p", "(" + translation + ")", "poem-translation");
        rendering.lang = "tr";
        rendering.dir = "ltr";
        passage.append(rendering);
      }
      lastProse = !isOttoman && typeof line === "string" && /\s$/u.test(line) ? paragraph : undefined;
    }
    const aside = asides.get(index);
    if (aside) passage.append(readingAside(aside, mode));
  }
  if (section && !block.querySelector(".section-target")) setSectionTarget(block, section);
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

function scanPage(leaf) {
  return { ...leaf, label: pageLabel(leaf.label) };
}

function navigateScan(leaf) {
  activeScanLeaf = leaf.id;
  setLocation(leaf.ownerId, current.mode === "karsilastir" ? "karsilastir" : "nusha");
  const leafOnPage = $("reading").querySelector(`[data-facsimile-page="${CSS.escape(leaf.id)}"]`);
  leafOnPage?.scrollIntoView({ block: "start", behavior: "instant" });
}

function scanView() {
  const page = current.page;
  const leaves = leavesFor(page);
  const container = element("div", "", leaves.length > 1 ? "scan-pages is-spread" : "scan-pages");
  const sectionTarget = current.mode !== "karsilastir" || comparisonAnchorMode() === "nusha" ? current.section : undefined;
  for (const leaf of leaves) {
    const section = element("section");
    section.dataset.facsimilePage = leaf.id;
    const folio = /^Matbu s\. (\d+)$/.exec(leaf.label)?.[1];
    if (sectionTarget && (folio === String(sectionTarget.folio) || (!folio && leaves.length === 1))) {
      setSectionTarget(section, sectionTarget);
    }
    else if (folio && current.hit === "matbu-" + folio) {
      section.id = current.hit;
      section.tabIndex = -1;
    }
    section.append(scanViewer.createPreview(scanPage(leaf), () => {
      activeScanLeaf = leaf.id;
      scanViewer.open(workScans[current.work], leaf.id, navigateScan);
    }));
    container.append(section);
  }
  if (page.spread && !page.spreadLabel) {
    const spread = element("button", "Karşılıklı iki sayfa", "text-button scan-spread-link");
    spread.type = "button";
    spread.addEventListener("click", () => {
      scanViewer.open([{ id: page.id, label: "s. 10–11", scan: page.spread, size: [2420, 1695] }], page.id);
    });
    container.append(spread);
  }
  return container;
}

function comparisonView() {
  const pair = element("div", "", "comparison");
  const includesScan = comparisonPair.includes("nusha");
  const alignment = includesScan ? [] : window.ARVASI_COMPARE_CUTS?.[current.page.id] || [];
  pair.style.setProperty("--comparison-rows", alignment.length + 1);
  const controls = element("div", "", "comparison-controls");
  const picker = element("div", "", "comparison-picker");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Gösterilen taraf");
  const options = [];
  pair.append(controls);
  for (const [side, mode] of comparisonPair.entries()) {
    const sideLabel = side === 0 ? "Sol" : "Sağ";
    const section = element("section");
    section.id = "comparison-pane-" + side;
    section.setAttribute("aria-label", `${sideLabel} · ${modes[mode]}`);
    section.classList.toggle("comparison-scan", mode === "nusha");
    const label = element("label", "", "comparison-control");
    const select = element("select");
    select.id = "comparison-select-" + side;
    select.setAttribute("aria-controls", section.id);
    for (const optionMode of comparisonOptions) {
      const option = element("option", modes[optionMode]);
      option.value = optionMode;
      select.append(option);
    }
    select.value = mode;
    label.append(element("span", sideLabel), select);
    controls.append(label);
    select.addEventListener("change", () => {
      const next = [...comparisonPair];
      const other = 1 - side;
      if (select.value === next[other]) next[other] = next[side];
      next[side] = select.value;
      const line = controls.getBoundingClientRect().bottom + 6;
      const origin = narrowComparison.matches ? pair.querySelector(".is-visible") : section;
      const reading = origin.getBoundingClientRect();
      const progress = reading.height && reading.top < line
        ? Math.min(1, (line - reading.top) / reading.height) : 0;
      comparisonSide = side;
      history.replaceState(history.state, "", address(current.page.id, current.mode, current.section, current.hit, current.work, next));
      render();
      $(select.id).focus({ preventScroll: true });
      if (progress) {
        const pane = $(section.id).getBoundingClientRect();
        window.scrollTo({ top: window.scrollY + pane.top + progress * pane.height - line, behavior: "instant" });
      }
    });
    const button = element("button", modes[mode]);
    button.type = "button";
    button.setAttribute("aria-controls", section.id);
    picker.append(button);
    const cuts = alignment.map(([latin, ottoman, offset]) => mode === "latince" ? [latin, 0] : [ottoman, offset]);
    if (mode === "nusha") {
      const passage = element("div", "", "comparison-passage");
      passage.append(scanView());
      section.append(passage);
    } else {
      section.append(textView(mode, cuts));
    }
    pair.append(section);
    options.push({ button, section });
    button.addEventListener("click", () => {
      if (side === comparisonSide) return;
      wordNotes.dismiss();
      const at = controls.getBoundingClientRect().bottom + 6;
      const previous = [...pair.querySelectorAll(".is-visible .comparison-passage")];
      const index = previous.findIndex(passage => passage.getBoundingClientRect().bottom > at);
      const box = previous[index]?.getBoundingClientRect();
      comparisonSide = side;
      selectComparison();
      const destination = section.querySelectorAll(".comparison-passage")[index];
      if (destination && box?.height && (index || box.top < at)) {
        const next = destination.getBoundingClientRect();
        const progress = Math.max(0, (at - box.top) / box.height);
        window.scrollTo({ top: window.scrollY + next.top + progress * next.height - at, behavior: "instant" });
      }
    });
  }
  controls.append(picker);
  function selectComparison() {
    for (const [side, { button, section }] of options.entries()) {
      const selected = side === comparisonSide;
      button.setAttribute("aria-pressed", String(selected));
      section.classList.toggle("is-visible", selected);
    }
  }
  selectComparison();
  return pair;
}

function renderPagination() {
  const { page, mode } = current;
  const pages = workPages[current.work];
  if ($("page-select").dataset.work !== current.work) initPageSelect(pages);
  $("page-select").value = page.id;
  const index = pages.indexOf(page);
  for (const [buttonId, offset] of [["previous", -1], ["next", 1]]) {
    const adjacent = pages[index + offset];
    for (const id of [buttonId, buttonId + "-quick"]) {
      const link = $(id);
      if (adjacent) {
        link.href = address(adjacent.id, adjacent.scanOnly ? "nusha" : mode);
        link.dataset.reader = "";
        link.removeAttribute("aria-disabled");
      } else {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
      }
    }
    $(buttonId).querySelector("strong").textContent = pageLabel(adjacent?.label);
  }
}

function initPageSelect(pages) {
  $("page-select").dataset.work = current.work;
  $("page-select").replaceChildren(...pages.map((entry) => {
    const option = element("option", pageLabel(entry.label));
    option.value = entry.id;
    return option;
  }));
}

function render() {
  wordNotes.dismiss();
  const libraryDialog = $("library-contents-dialog");
  if (libraryDialog.open) libraryDialog.close();
  current = stateFromUrl();
  if (current.pair) comparisonPair = current.pair;
  const { page, mode, work } = current;
  document.documentElement.dataset.view = page ? mode : work ? "overview" : "library";
  $("library").hidden = Boolean(work);
  $("overview").hidden = Boolean(page) || work !== "rabita";
  $("riyaz-overview").hidden = Boolean(page) || work !== "riyaz";
  $("reader-body").hidden = !page;
  renderContents();
  syncContents();
  if (!page) {
    const bookTitle = work === "riyaz" ? riyazTitle : work === "rabita" ? rabitaTitle : null;
    document.title = bookTitle ? bookTitle + " · " + authorName : overviewTitle;
    if (work === "rabita") {
      $("overview-subtitle").textContent = chapterById.get("rabita").openingSubtitle;
      $("rabita-overview-sections").replaceChildren(rabitaContents("latince"));
    } else if (work === "riyaz" && !$("riyaz-overview-sections").children.length) {
      $("riyaz-overview-sections").append(...riyazContents());
    }
    renderReadLinks();
    return;
  }
  const chapter = chapterById.get(page.chapter);
  $("author").textContent = chapter.author || "";
  $("author").hidden = !chapter.author;
  $("title").textContent = chapter.title;
  const opening = page.id === chapter.start || page.id === chapter.titleLeaf;
  $("subtitle").textContent = (opening && chapter.openingSubtitle) || chapter.subtitle;
  $("reply-byline").textContent = chapter.byline || "";
  $("reply-byline").hidden = !chapter.byline;
  $("page-label").textContent = pageLabel(page.label);
  document.title = chapter.title + " · " + authorName;
  renderToolbar();
  const content = mode === "karsilastir" ? comparisonView()
    : mode === "nusha" ? scanView() : textView(mode);
  $("reading").replaceChildren(content);
  renderPagination();
  rememberReading();
}

function renderNotes(page) {
  const detail = element("section", "", "notes-section");
  detail.append(element("h3", chapterById.get(page.chapter).label + " · " + pageLabel(page.label)));
  detail.append(element("p", page.source || data.imprint));
  if (page.scan) detail.append(readerLink("Bu sayfanın matbu nüshası", page.id, "nusha"));
  if (page.latince?.credit) detail.append(element("p", page.latince.credit, "citation"));
  if (page.osmanlica?.credit && page.osmanlica.credit !== page.latince?.credit) {
    detail.append(element("p", page.osmanlica.credit, "citation"));
  }
  const readings = new Set([page.latince?.note, page.osmanlica?.status === "ocr" ? "Osmanlıca dizgi · OCR" : page.osmanlica?.note]);
  for (const note of readings) {
    if (note) detail.append(element("p", note, "citation"));
  }
  $("sources-content").replaceChildren(detail);
  const dialog = $("sources-dialog");
  wordNotes.dismiss();
  dialog.showModal();
  dialog.scrollTop = 0;
}

function searchKey(value) {
  return value.normalize("NFC").toLocaleLowerCase("tr").normalize("NFKD")
    .replace(/[\p{M}\u0640\u200c-\u200f\u202a-\u202e’‘ʼ'ʻ]/gu, "")
    .replace(/[ىی]/g, "ي").replace(/ک/g, "ك").replace(/ı/g, "i")
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.codePointAt(0) & 15));
}

function normalized(value) {
  return searchKey(value).replace(/\s+/g, " ").trim();
}

let searchIndex;
function searchableText() {
  return searchIndex ||= data.pages.flatMap((page) => ["latince", "osmanlica"].map((mode) => ({
    page,
    mode,
    chapter: chapterById.get(page.chapter),
    lines: paragraphs(page[mode]?.text).flatMap((line, index) => {
      if (line.kind === "break") return [];
      const text = typeof line === "string" ? line : line.text;
      return [{ index, text, key: normalized(text) }];
    })
  })));
}

function searchExcerpt(text, term) {
  const preview = element("span");
  let folded = "";
  const offsets = [];
  for (const part of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    for (let character of searchKey(part[0])) {
      if (/\s/u.test(character)) {
        if (!folded || folded.endsWith(" ")) continue;
        character = " ";
      }
      folded += character;
      for (let slot = 0; slot < character.length; slot++) offsets.push(part);
    }
  }
  const match = folded.indexOf(term);
  if (match < 0) {
    preview.textContent = text.slice(0, 140);
    return { preview, start: 0 };
  }
  const start = offsets[match].index;
  const last = offsets[match + term.length - 1];
  const stop = last.index + last[0].length;
  const left = Math.max(0, start - 37);
  const right = Math.min(text.length, stop + 90);
  preview.append(
    (left ? "…" : "") + text.slice(left, start).trimStart(),
    element("mark", text.slice(start, stop)),
    text.slice(stop, right).trimEnd() + (right < text.length ? "…" : "")
  );
  return { preview, start };
}

function resultLink(page, mode, anchor, details, preview) {
  const li = element("li");
  const link = readerLink("", page.id, mode);
  if (anchor) link.href = address(page.id, mode, undefined, anchor);
  link.append(element("strong", chapterById.get(page.chapter).title), element("small", details));
  if (preview) link.append(preview);
  li.append(link);
  return li;
}

function searchForPage(term) {
  const match = /^(?:(?:s\.?|sayfa|sahife|س\.?)\s*)?(\d{1,3})$/.exec(term);
  if (!match) return null;
  const folio = Number(match[1]);
  const label = "Matbu s. " + folio;
  const choices = searchMode === "all" ? ["latince", "osmanlica", "nusha"] : [searchMode];
  const pages = current.work ? workPages[current.work] : data.pages;
  return pages.filter((entry) => leavesFor(entry).some((leaf) => leaf.label === label))
    .flatMap((page) => choices.filter((mode) => !page.scanOnly || mode === "nusha")
      .map((mode) => resultLink(page, mode, "matbu-" + folio, pageLabel(label) + " · " + modes[mode])));
}

function runSearch() {
  const term = normalized($("query").value);
  const results = $("results");
  const summary = $("search-summary");
  const pages = searchForPage(term);
  if (pages !== null) {
    results.replaceChildren(...pages);
    summary.textContent = pages.length ? "Sayfaya git" : "Bu numarada bir sayfa yok.";
    return;
  }
  if (term.length < 2) {
    results.replaceChildren();
    summary.textContent = term ? "En az iki harf girin." : "";
    return;
  }
  const found = [];
  let count = 0;
  const entries = searchableText();
  const ordered = current.work === "riyaz"
    ? [...entries.filter((entry) => workOf(entry.page) === "riyaz"), ...entries.filter((entry) => workOf(entry.page) !== "riyaz")]
    : entries;
  for (const entry of ordered) {
    if (searchMode !== "all" && entry.mode !== searchMode) continue;
    const line = entry.lines.find((item) => item.key.includes(term));
    const matchesTitle = entry.mode === "latince" && entry.chapter.start === entry.page.id
      && normalized(entry.chapter.title).includes(term);
    if (!line && !matchesTitle) continue;
    count++;
    if (found.length >= 40) continue;
    const { preview, start } = line ? searchExcerpt(line.text, term) : {};
    if (preview && (entry.mode === "osmanlica" || languageFor(line.text))) {
      preview.dir = "rtl";
      preview.lang = "ota-Arab";
    }
    const anchor = line && "paragraf-" + entry.mode + "-" + line.index + (start ? "-" + start : "");
    found.push(resultLink(entry.page, entry.mode, anchor, pageLabel(entry.page.label) + " · " + modes[entry.mode], preview));
  }
  results.replaceChildren(...found);
  summary.textContent = count === 0 ? "Eşleşme bulunamadı."
    : count > 40 ? count + " eşleşmeden ilk 40’ı gösteriliyor." : count + " eşleşme";
}

function readLocal(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function saveLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Okuma depolama olmadan da çalışır. */ }
}

function positionKey(work) {
  return work === "riyaz" ? "arvasi.son-sayfa.riyaz" : "arvasi.son-sayfa";
}

function renderReadLinks() {
  for (const work of Object.keys(workPages)) {
    const saved = readLocal(positionKey(work));
    const section = sectionByHash.get(saved?.hash);
    const page = pageById.get(sectionPage(section, saved?.mode) || saved?.id);
    const canResume = page && workOf(page) === work && Object.hasOwn(modes, saved?.mode);
    const pair = Array.isArray(saved?.pair) ? validComparisonPair(saved.pair[0], saved.pair[1]) : validComparisonPair();
    for (const link of document.querySelectorAll(`[data-read-work="${work}"]`)) {
      if (canResume) {
        link.href = address(page.id, saved.mode, section, undefined, null, pair);
        link.title = pageLabel(page.label) + " · " + modes[saved.mode];
      } else {
        link.href = address(chapterById.get(work).start, "latince");
        link.removeAttribute("title");
      }
    }
  }
}

function rememberReading() {
  saveLocal(positionKey(current.work), {
    id: current.page.id,
    mode: current.mode,
    hash: current.section ? "#" + current.section.id : "",
    pair: current.pair
  });
}

function getPreferences() {
  const saved = readLocal("arvasi.okuma-ayarlari");
  return {
    size: Number.isInteger(saved?.size) && saved.size >= 16 && saved.size <= 32 ? saved.size : 21,
    theme: ["night", "system"].includes(saved?.theme) ? saved.theme : "paper",
    leading: saved?.leading === "wide" ? "wide" : "normal",
    marks: saved?.marks !== false,
    focus: saved?.focus === true
  };
}

function applyPreferences(next, save) {
  preferences = next;
  const root = document.documentElement;
  root.style.setProperty("--reading-size", next.size / 16 + "rem");
  root.dataset.theme = next.theme;
  root.dataset.leading = next.leading;
  root.dataset.marks = String(next.marks);
  root.dataset.focus = String(next.focus);
  root.classList.toggle("is-dark", systemTheme.matches);
  document.querySelector('meta[name="theme-color"]').content =
    next.theme === "night" || (next.theme === "system" && systemTheme.matches) ? "#1e211e" : "#f9f8f4";
  $("font-size").value = next.size;
  $("font-size-value").textContent = next.size + " px";
  $("theme-choice").value = next.theme;
  $("leading-choice").value = next.leading;
  $("word-marks").checked = next.marks;
  $("focus-choice").checked = next.focus;
  if (current) syncContents();
  if (save) saveLocal("arvasi.okuma-ayarlari", next);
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
  const hit = knownAnchor(next.hash);
  const isMode = !!link.dataset.mode;
  document.querySelector("dialog[open]")?.close();
  const sameTextView = isMode && current.page?.id === id && current.mode !== "nusha" && mode !== "nusha";
  const pair = mode === "karsilastir" ? validComparisonPair(next.searchParams.get("sol"), next.searchParams.get("sag")) : undefined;
  if (pair && current.mode !== "karsilastir") {
    comparisonSide = Math.max(0, pair.indexOf(current.mode));
  }
  setLocation(id, mode, sameTextView ? "preserve" : "page", section, hit, next.searchParams.get("eser"), pair);
});

$("contents-toggle").addEventListener("click", () => {
  wordNotes.dismiss();
  $("contents-dialog").showModal();
  const nav = $("contents");
  const selected = nav.querySelector('[aria-current="location"]') || nav.querySelector('[aria-current="page"]');
  selected?.scrollIntoView({ block: "nearest" });
});
for (const button of $("library").querySelectorAll("[data-library-contents]")) {
  button.addEventListener("click", () => {
    button.focus({ preventScroll: true });
    openLibraryContents(button.dataset.libraryContents);
  });
}
$("page-select").addEventListener("change", (event) => setLocation(event.target.value, current.mode, "page"));
document.querySelector(".arvasi-scan-dialog").addEventListener("close", () => {
  if (!activeScanLeaf) return;
  const preview = $("reading").querySelector(
    `[data-facsimile-page="${CSS.escape(activeScanLeaf)}"] .arvasi-scan-preview-image`
  );
  preview?.focus({ preventScroll: true });
  activeScanLeaf = undefined;
});
$("page-source").addEventListener("click", () => renderNotes(current.page));

function openSearch() {
  const dialog = $("search-dialog");
  if (!dialog.open) {
    wordNotes.dismiss();
    dialog.showModal();
  }
  $("query").focus();
  $("query").select();
  runSearch();
}
$("search-open").addEventListener("click", openSearch);
$("query").addEventListener("input", runSearch);
$("query").addEventListener("keydown", (event) => {
  if (event.isComposing || !["Enter", "ArrowDown"].includes(event.key)) return;
  const first = $("results").querySelector("a");
  if (!first) return;
  event.preventDefault();
  if (event.key === "Enter") first.click();
  else first.focus();
});
$("search-dialog").querySelectorAll("[data-search-mode]").forEach((button, _, buttons) => {
  button.addEventListener("click", () => {
    searchMode = button.dataset.searchMode;
    for (const option of buttons) option.setAttribute("aria-pressed", String(option === button));
    runSearch();
  });
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing) return;
  const dialog = document.querySelector("dialog[open]");
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.altKey
      && (!dialog || dialog.id === "search-dialog")) {
    event.preventDefault();
    openSearch();
    return;
  }
  if (dialog || !current.page || event.metaKey || event.ctrlKey || event.altKey
      || event.target.closest?.("input, textarea, select, [contenteditable], .word-mark")) return;
  if (event.key === "[" || event.key === "]") {
    const adjacent = $(event.key === "[" ? "previous-quick" : "next-quick");
    if (adjacent.hasAttribute("href")) {
      event.preventDefault();
      adjacent.click();
    }
  }
});
$("settings-open").addEventListener("click", () => {
  wordNotes.dismiss();
  $("settings-dialog").showModal();
});
$("settings-dialog").addEventListener("input", () => {
  applyPreferences({
    size: Number($("font-size").value),
    theme: $("theme-choice").value,
    leading: $("leading-choice").value,
    marks: $("word-marks").checked,
    focus: $("focus-choice").checked
  }, true);
});
$("copy-link").addEventListener("click", async () => {
  try {
    const link = new URL(address(current.page?.id, current.mode, current.section, current.hit), location.href);
    await navigator.clipboard.writeText(link.href);
    announce("Sayfa bağlantısı kopyalandı.");
  } catch {
    announce("Bağlantıyı adres çubuğundan kopyalayabilirsiniz.");
  }
});
function restoreLocation(event) {
  render();
  const catalog = !current.work && /^library-(rabita|riyaz)-contents$/.exec(current.hit || "");
  if (catalog) openLibraryContents(catalog[1]);
  else if (!event && (current.section || current.hit)) requestAnimationFrame(() => scrollToTarget());
}

for (const note of $("library").querySelectorAll("[data-about-source]")) {
  const source = $(note.dataset.aboutSource);
  for (const content of source.querySelectorAll(":scope > p, :scope > .overview-references")) {
    note.append(content.cloneNode(true));
  }
}
window.addEventListener("popstate", restoreLocation);
narrowContents.addEventListener("change", syncContents);
systemTheme.addEventListener("change", () => applyPreferences(preferences, false));
applyPreferences(getPreferences(), false);
restoreLocation();
new ResizeObserver(([{ target }]) => {
  if (target.offsetHeight) document.documentElement.style.setProperty("--toolbar-height", target.offsetHeight + "px");
}).observe($("reader-toolbar"));
