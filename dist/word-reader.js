"use strict";

window.createReaderWordNotes = function createReaderWordNotes(reading) {
  const data = window.ARVASI_WORD_NOTES || { entries: [], pages: {} };
  const tooltip = document.getElementById("word-note");
  const label = tooltip.querySelector("strong");
  const explanation = tooltip.querySelector(".word-note-meaning");
  const revision = tooltip.querySelector(".word-note-errata");
  const citation = tooltip.querySelector(".word-note-citation");
  const toolbar = document.querySelector(".reader-toolbar");
  const viewport = window.visualViewport;
  const wordSelector = ".word-mark";
  const glossarySelector = ".word-mark:not(.verse-reference, .inline-reference)";
  const inlineNotes = new WeakMap();
  let active = null;
  let pinned = false;
  let hideTimer;
  let pointerY;

  function dismiss() {
    clearTimeout(hideTimer);
    active?.removeAttribute("aria-describedby");
    active?.classList.remove("word-mark-active");
    tooltip.hidden = true;
    active = null;
    pinned = false;
    pointerY = undefined;
  }

  function place() {
    if (!active) return;
    const width = viewport?.width || document.documentElement.clientWidth;
    const height = viewport?.height || document.documentElement.clientHeight;
    const originX = viewport?.offsetLeft || 0;
    const originY = viewport?.offsetTop || 0;
    const margin = 10;
    const gap = 6;
    const toolbarBottom = toolbar?.getBoundingClientRect().bottom || 0;
    const controlsBottom = reading.querySelector(".comparison-controls")?.getBoundingClientRect().bottom || 0;
    const topLimit = Math.max(originY, Math.min(Math.max(toolbarBottom, controlsBottom), originY + height / 3));
    const visible = [...active.getClientRects()].filter((box) => box.bottom > topLimit && box.top < originY + height);
    const word = visible.find((box) => pointerY >= box.top && pointerY <= box.bottom) || visible[0];
    if (!word) {
      dismiss();
      return;
    }
    const box = tooltip.getBoundingClientRect();
    const center = (word.left + word.right - box.width) / 2;
    const left = Math.max(originX + margin, Math.min(originX + width - box.width - margin, center));
    const above = word.top - box.height - gap;
    const below = word.bottom + gap;
    const top = above >= topLimit + margin ? above
      : Math.max(topLimit + margin, Math.min(below, originY + height - box.height - margin));
    tooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  function show(word, pin = false, y) {
    clearTimeout(hideTimer);
    if (active !== word) {
      dismiss();
      const reference = word.dataset.verseReference;
      const inline = inlineNotes.get(word);
      const entry = inline ? [inline.title, inline.description] : reference ? [reference]
        : data.entries[Number(word.dataset.wordNote)] || [word.dataset.revisionReading];
      if (!entry[0]) return;
      active = word;
      label.textContent = entry[0];
      explanation.textContent = entry[1] || "";
      explanation.hidden = !entry[1];
      revision.textContent = word.dataset.revision || "";
      revision.hidden = !word.dataset.revision;
      citation.textContent = inline?.citation || "";
      citation.hidden = !inline?.citation;
      active.setAttribute("aria-describedby", tooltip.id);
      active.classList.add("word-mark-active");
      tooltip.hidden = false;
    }
    pointerY = y;
    pinned = pin;
    place();
  }

  function later() {
    clearTimeout(hideTimer);
    if (!pinned) hideTimer = setTimeout(dismiss, 150);
  }

  function wordAt(target) {
    return target instanceof Element ? target.closest(wordSelector) : null;
  }

  function toggle(word) {
    if (word === active && pinned) dismiss();
    else show(word, true);
  }

  function focusWord(word) {
    if (word.matches(glossarySelector)) {
      const pane = word.closest(".reading-text");
      const previous = pane.querySelector(`${glossarySelector}[tabindex="0"]`);
      if (previous) previous.tabIndex = -1;
      word.tabIndex = 0;
    }
    word.focus({ preventScroll: true });
  }

  reading.addEventListener("pointerover", (event) => {
    const word = wordAt(event.target);
    if (word && event.pointerType === "mouse" && (!pinned || word === active || word.dataset.verseReference || inlineNotes.has(word))) {
      show(word, pinned && word === active, event.clientY);
    }
  });
  reading.addEventListener("pointerout", (event) => {
    if (wordAt(event.target) === active && wordAt(event.relatedTarget) !== active) later();
  });
  tooltip.addEventListener("pointerover", () => clearTimeout(hideTimer));
  tooltip.addEventListener("pointerout", (event) => {
    if (!tooltip.contains(event.relatedTarget)) later();
  });
  reading.addEventListener("focusin", (event) => {
    const word = wordAt(event.target);
    if (word && word !== active) show(word);
  });
  reading.addEventListener("focusout", (event) => {
    if (wordAt(event.target) === active) dismiss();
  });
  reading.addEventListener("click", (event) => {
    const word = wordAt(event.target);
    if (word && (window.getSelection()?.isCollapsed ?? true)) {
      const wasPinned = word === active && pinned;
      focusWord(word);
      if (wasPinned) dismiss();
      else show(word, true, event.detail ? event.clientY : undefined);
    }
  });
  reading.addEventListener("keydown", (event) => {
    const word = wordAt(event.target);
    if (!word) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle(word);
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const pane = word.closest(".reading-text");
      const words = [...pane.querySelectorAll(wordSelector)];
      const forward = event.key === (pane.dir === "rtl" ? "ArrowLeft" : "ArrowRight");
      const next = words[words.indexOf(word) + (forward ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.scrollIntoView({ block: "nearest" });
        focusWord(next);
        show(next);
      }
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!wordAt(event.target) && !tooltip.contains(event.target)) dismiss();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && active) dismiss();
  });
  window.addEventListener("resize", place);
  viewport?.addEventListener("resize", place);
  viewport?.addEventListener("scroll", place);
  document.addEventListener("scroll", place, { passive: true, capture: true });

  function makeMarker(text) {
    const marker = document.createElement("span");
    marker.className = "word-mark";
    marker.setAttribute("role", "button");
    marker.tabIndex = -1;
    marker.textContent = text;
    return marker;
  }

  function appendReference(node, text, reference, note, reading, gloss) {
    const marker = makeMarker(text);
    if (reference) {
      marker.classList.add("verse-reference");
      marker.dataset.verseReference = reference;
      marker.tabIndex = 0;
    }
    if (note) {
      marker.classList.add("errata-reference");
      marker.dataset.revision = note;
      if (reading) marker.dataset.revisionReading = reading;
      if (gloss !== undefined) marker.dataset.wordNote = gloss;
    }
    if (reference && /\p{Script=Arabic}/u.test(text)) marker.lang = "ar";
    node.append(marker);
  }

  function appendInlineNote(node, text, note) {
    const marker = makeMarker(text);
    marker.classList.add("inline-reference");
    marker.tabIndex = 0;
    if (note.revision) marker.dataset.revision = note.revision;
    inlineNotes.set(marker, note);
    node.append(marker);
  }

  function append(node, text, notes, offset = 0) {
    let used = 0;
    for (const [start, surface, entry] of notes) {
      const local = start - offset;
      if (local < used || !text.startsWith(surface, local)) continue;
      node.append(text.slice(used, local));
      const marker = makeMarker(surface);
      marker.dataset.wordNote = entry;
      node.append(marker);
      used = local + surface.length;
    }
    node.append(text.slice(used));
  }

  return {
    append,
    appendInlineNote,
    appendReference,
    dismiss,
    notesFor(page, mode, line) {
      return data.pages[page]?.[mode]?.[line] || [];
    },
    enable(pane) {
      const initialWord = pane.querySelector(glossarySelector);
      if (initialWord) initialWord.tabIndex = 0;
    }
  };
};
