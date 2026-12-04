"use strict";

window.createArvasiScanViewer = function createArvasiScanViewer() {
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className, label, text) => {
    const node = make("button", className, text);
    node.type = "button";
    node.setAttribute("aria-label", label);
    if (text !== undefined) {
      const icon = make("span", "arvasi-scan-button-icon", text);
      icon.setAttribute("aria-hidden", "true");
      node.replaceChildren(icon);
    }
    return node;
  };
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  let pages = [];
  let index = 0;
  let onNavigate;
  let opener = null;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let fitWidth = 0;
  let fitHeight = 0;
  let dragging = null;
  let pinch = null;
  let contrast = false;
  const pointers = new Map();
  const pointerGestures = new Map();
  let lastTouchTap = null;

  const dialog = make("dialog", "arvasi-scan-dialog");
  dialog.setAttribute("aria-labelledby", "arvasi-scan-title");

  const header = make("header", "arvasi-scan-header");
  const headingWrap = make("div", "arvasi-scan-heading-wrap");
  const title = make("h2", "arvasi-scan-title");
  title.id = "arvasi-scan-title";
  const counter = make("span", "arvasi-scan-counter");
  headingWrap.append(title, counter);
  const close = button("arvasi-scan-close", "Taramayı kapat", "×");
  close.addEventListener("click", () => dialog.close());
  header.append(headingWrap, close);

  const toolbar = make("div", "arvasi-scan-toolbar");
  toolbar.setAttribute("role", "group");
  toolbar.setAttribute("aria-label", "Tarama araçları");
  const previous = button("arvasi-scan-control arvasi-scan-page-button", "Önceki sayfa", "‹");
  const next = button("arvasi-scan-control arvasi-scan-page-button", "Sonraki sayfa", "›");
  const nav = make("div", "arvasi-scan-nav");
  nav.append(previous, next);
  const zoomControls = make("div", "arvasi-scan-zoom-controls");
  const zoomOut = button("arvasi-scan-control", "Uzaklaştır", "−");
  const zoomReset = button("arvasi-scan-control arvasi-scan-zoom-reset", "Görüntüyü sığdır", "100%");
  const zoomValue = zoomReset.firstElementChild;
  const zoomIn = button("arvasi-scan-control", "Yakınlaştır", "+");
  const zoomRange = make("input", "arvasi-scan-range");
  zoomRange.type = "range";
  zoomRange.min = "100";
  zoomRange.max = "400";
  zoomRange.step = "25";
  zoomRange.value = "100";
  zoomRange.setAttribute("aria-label", "Yakınlaştırma yüzdesi");
  zoomControls.append(zoomOut, zoomReset, zoomIn, zoomRange);
  const contrastButton = button("arvasi-scan-control arvasi-scan-contrast", "Kontrastı artır", "◐");
  contrastButton.setAttribute("aria-pressed", "false");
  toolbar.append(nav, zoomControls, contrastButton);

  const stage = make("div", "arvasi-scan-stage");
  stage.setAttribute("role", "region");
  stage.setAttribute("aria-label", "Tarama görüntüsü");
  const image = make("img", "arvasi-scan-image");
  image.draggable = false;
  const status = make("p", "arvasi-scan-status", "Tarama yükleniyor…");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.hidden = true;
  stage.append(image, status);

  dialog.append(header, toolbar, stage);
  document.body.append(dialog);

  function dimensionsForImage() {
    const page = pages[index];
    return {
      width: image.naturalWidth || page?.size?.[0] || 0,
      height: image.naturalHeight || page?.size?.[1] || 0
    };
  }

  function fitImage() {
    const availableWidth = stage.clientWidth;
    const availableHeight = stage.clientHeight;
    const dimensions = dimensionsForImage();
    if (!availableWidth || !availableHeight || !dimensions.width || !dimensions.height) return;
    const ratio = Math.min(availableWidth / dimensions.width, availableHeight / dimensions.height, 1);
    const nextWidth = Math.max(1, Math.round(dimensions.width * ratio));
    const nextHeight = Math.max(1, Math.round(dimensions.height * ratio));
    const panRatio = fitWidth ? nextWidth / fitWidth : 1;
    fitWidth = nextWidth;
    fitHeight = nextHeight;
    if (zoom === 1) {
      panX = 0;
      panY = 0;
    } else {
      panX *= panRatio;
      panY *= panRatio;
      clampPan();
    }
    image.style.width = fitWidth + "px";
    image.style.height = fitHeight + "px";
    paintTransform();
  }

  function clampPan() {
    if (!fitWidth || !fitHeight) return;
    const maxX = Math.max(0, (fitWidth * zoom - stage.clientWidth) / 2);
    const maxY = Math.max(0, (fitHeight * zoom - stage.clientHeight) / 2);
    panX = clamp(panX, -maxX, maxX);
    panY = clamp(panY, -maxY, maxY);
  }

  function paintTransform() {
    image.style.setProperty("--scan-zoom", String(zoom));
    image.style.setProperty("--scan-pan-x", panX + "px");
    image.style.setProperty("--scan-pan-y", panY + "px");
    stage.classList.toggle("is-zoomed", zoom > 1);
    zoomValue.textContent = Math.round(zoom * 100) + "%";
    zoomRange.value = String(Math.round(zoom * 100));
  }

  function zoomAround(nextZoom, anchorX = 0, anchorY = 0) {
    const boundedZoom = clamp(nextZoom, 1, 4);
    if (boundedZoom === zoom) return;
    if (boundedZoom === 1) {
      zoom = 1;
      panX = 0;
      panY = 0;
    } else {
      const relativeX = (anchorX - panX) / zoom;
      const relativeY = (anchorY - panY) / zoom;
      panX = anchorX - relativeX * boundedZoom;
      panY = anchorY - relativeY * boundedZoom;
      zoom = boundedZoom;
      clampPan();
    }
    paintTransform();
  }

  function centerZoom(nextZoom) {
    zoomAround(nextZoom);
  }

  function pageAt(nextIndex, notify) {
    if (nextIndex < 0 || nextIndex >= pages.length || nextIndex === index) return;
    index = nextIndex;
    zoom = 1;
    panX = 0;
    panY = 0;
    pointers.clear();
    pointerGestures.clear();
    dragging = null;
    pinch = null;
    lastTouchTap = null;
    const page = pages[index];
    title.textContent = page.label;
    image.alt = page.alt || (page.label + " · tarama");
    image.removeAttribute("width");
    image.removeAttribute("height");
    if (Array.isArray(page.size) && page.size[0] > 0 && page.size[1] > 0) {
      image.width = page.size[0];
      image.height = page.size[1];
    }
    status.textContent = "Tarama yükleniyor…";
    status.classList.remove("is-error");
    status.hidden = false;
    image.hidden = true;
    stage.setAttribute("aria-busy", "true");
    image.src = page.scan;
    counter.textContent = (index + 1) + " / " + pages.length;
    previous.disabled = index === 0;
    next.disabled = index === pages.length - 1;
    fitWidth = 0;
    fitHeight = 0;
    paintTransform();
    if (notify && typeof onNavigate === "function") onNavigate(page);
  }

  image.addEventListener("load", () => {
    if (!image.naturalWidth || !image.naturalHeight) return;
    image.hidden = false;
    status.hidden = true;
    stage.setAttribute("aria-busy", "false");
    fitImage();
  });
  image.addEventListener("error", () => {
    image.hidden = true;
    status.textContent = "Tarama yüklenemedi.";
    status.classList.add("is-error");
    status.hidden = false;
    stage.setAttribute("aria-busy", "false");
  });

  previous.addEventListener("click", () => pageAt(index - 1, true));
  next.addEventListener("click", () => pageAt(index + 1, true));
  zoomOut.addEventListener("click", () => centerZoom(zoom - 0.25));
  zoomIn.addEventListener("click", () => centerZoom(zoom + 0.25));
  zoomReset.addEventListener("click", () => centerZoom(1));
  zoomRange.addEventListener("input", () => centerZoom(Number(zoomRange.value) / 100));
  contrastButton.addEventListener("click", () => {
    contrast = !contrast;
    contrastButton.setAttribute("aria-pressed", String(contrast));
    contrastButton.setAttribute("aria-label", contrast ? "Kontrastı azalt" : "Kontrastı artır");
    image.classList.toggle("is-high-contrast", contrast);
  });

  stage.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const anchorX = event.clientX - rect.left - rect.width / 2;
    const anchorY = event.clientY - rect.top - rect.height / 2;
    zoomAround(zoom + (event.deltaY < 0 ? 0.25 : -0.25), anchorX, anchorY);
  }, { passive: false });

  function pointerPosition(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function quickZoomAt(point) {
    const anchor = stageOffset(point);
    zoomAround(zoom > 1 ? 1 : 2, anchor.x, anchor.y);
  }

  stage.addEventListener("dblclick", (event) => {
    event.preventDefault();
    quickZoomAt(pointerPosition(event));
  });

  function stageOffset(point) {
    return { x: point.x - stage.clientWidth / 2, y: point.y - stage.clientHeight / 2 };
  }

  function startDrag(pointerId, point) {
    dragging = { pointerId, x: point.x, y: point.y, panX, panY };
  }

  stage.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const point = pointerPosition(event);
    pointers.set(event.pointerId, point);
    pointerGestures.set(event.pointerId, {
      x: point.x,
      y: point.y,
      moved: false
    });
    if (event.pointerType !== "mouse" || zoom > 1) {
      try { stage.setPointerCapture(event.pointerId); } catch (_) {}
    }

    if (pointers.size >= 2) {
      for (const pointerId of pointers.keys()) {
        const gesture = pointerGestures.get(pointerId);
        if (gesture) gesture.moved = true;
      }
      const pair = [...pointers.entries()].slice(0, 2);
      const first = pair[0][1];
      const second = pair[1][1];
      const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const anchor = stageOffset(midpoint);
      pinch = {
        ids: pair.map(([id]) => id),
        startDistance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        startZoom: zoom,
        relative: { x: (anchor.x - panX) / zoom, y: (anchor.y - panY) / zoom }
      };
      dragging = null;
    } else if (event.pointerType !== "mouse" || zoom > 1) {
      startDrag(event.pointerId, point);
    }
  });

  stage.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    const point = pointerPosition(event);
    pointers.set(event.pointerId, point);
    const gesture = pointerGestures.get(event.pointerId);
    if (gesture && Math.hypot(point.x - gesture.x, point.y - gesture.y) > 10) gesture.moved = true;
    if (pinch && pinch.ids.every((id) => pointers.has(id))) {
      const first = pointers.get(pinch.ids[0]);
      const second = pointers.get(pinch.ids[1]);
      const midpoint = stageOffset({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 });
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      zoom = clamp(pinch.startZoom * distance / pinch.startDistance, 1, 4);
      if (zoom === 1) {
        panX = 0;
        panY = 0;
      } else {
        panX = midpoint.x - pinch.relative.x * zoom;
        panY = midpoint.y - pinch.relative.y * zoom;
        clampPan();
      }
      paintTransform();
    } else if (dragging?.pointerId === event.pointerId) {
      const current = stageOffset(point);
      const start = stageOffset({ x: dragging.x, y: dragging.y });
      panX = dragging.panX + current.x - start.x;
      panY = dragging.panY + current.y - start.y;
      clampPan();
      paintTransform();
    }
  });

  function endPointer(event) {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (pinch && pointers.size < 2) pinch = null;
    if (dragging?.pointerId === event.pointerId) dragging = null;
    if (pointers.size === 1 && zoom > 1) {
      const [pointerId, point] = [...pointers.entries()][0];
      startDrag(pointerId, point);
    }
  }
  stage.addEventListener("pointerup", (event) => {
    const gesture = pointerGestures.get(event.pointerId);
    const point = pointerPosition(event);
    endPointer(event);
    pointerGestures.delete(event.pointerId);
    if (event.pointerType !== "touch" || !gesture || gesture.moved) return;
    const now = event.timeStamp;
    if (lastTouchTap && now - lastTouchTap.time < 340 && Math.hypot(point.x - lastTouchTap.x, point.y - lastTouchTap.y) < 28) {
      lastTouchTap = null;
      quickZoomAt(point);
    } else {
      lastTouchTap = { x: point.x, y: point.y, time: now };
    }
  });
  stage.addEventListener("pointercancel", (event) => {
    pointerGestures.delete(event.pointerId);
    lastTouchTap = null;
    endPointer(event);
  });
  stage.addEventListener("lostpointercapture", (event) => {
    pointerGestures.delete(event.pointerId);
    endPointer(event);
  });

  dialog.addEventListener("keydown", (event) => {
    if (event.target === zoomRange && (event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      pageAt(index - 1, true);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      pageAt(index + 1, true);
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      centerZoom(zoom + 0.25);
    } else if (event.key === "-") {
      event.preventDefault();
      centerZoom(zoom - 0.25);
    } else if (event.key === "0") {
      event.preventDefault();
      centerZoom(1);
    }
  });

  dialog.addEventListener("close", () => {
    pointers.clear();
    pointerGestures.clear();
    dragging = null;
    pinch = null;
    lastTouchTap = null;
    if (opener?.isConnected && typeof opener.focus === "function") {
      try { opener.focus({ preventScroll: true }); } catch (_) { opener.focus(); }
    }
    opener = null;
  });

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(fitImage).observe(stage);
  } else {
    window.addEventListener("resize", fitImage);
  }

  function open(nextPages, selectedId, navigate) {
    if (!Array.isArray(nextPages) || nextPages.length === 0) return;
    const wasOpen = dialog.open;
    pages = nextPages.filter((page) => page && page.id != null && page.scan);
    if (!pages.length) return;
    onNavigate = typeof navigate === "function" ? navigate : undefined;
    const selectedIndex = pages.findIndex((page) => page.id === selectedId);
    if (!wasOpen) opener = document.activeElement;
    contrast = false;
    contrastButton.setAttribute("aria-pressed", "false");
    contrastButton.setAttribute("aria-label", "Kontrastı artır");
    image.classList.remove("is-high-contrast");
    index = -1;
    pageAt(selectedIndex < 0 ? 0 : selectedIndex, false);
    if (!dialog.open) {
      dialog.showModal();
      try { close.focus({ preventScroll: true }); } catch (_) { close.focus(); }
    }
    requestAnimationFrame(fitImage);
  }

  function createPreview(page, onOpen) {
    const figure = make("figure", "arvasi-scan-preview");
    if (!page?.scan) {
      figure.append(make("p", "arvasi-scan-missing", "Bu metnin taraması bu derlemede yer almıyor."));
      return figure;
    }
    const openPreview = () => {
      if (typeof onOpen === "function") onOpen();
      else open([page], page.id);
    };
    const imageButton = button("arvasi-scan-preview-image", page.label + " · taramayı büyüt");
    const previewImage = make("img", "arvasi-scan-preview-img");
    previewImage.src = page.scan;
    previewImage.alt = page.alt || "";
    previewImage.decoding = "async";
    previewImage.loading = "lazy";
    if (Array.isArray(page.size) && page.size[0] > 0 && page.size[1] > 0) {
      previewImage.width = page.size[0];
      previewImage.height = page.size[1];
    }
    const expandIcon = make("span", "arvasi-scan-preview-expand", "⤢");
    expandIcon.setAttribute("aria-hidden", "true");
    imageButton.append(previewImage, expandIcon);
    imageButton.addEventListener("click", openPreview);
    const caption = make("figcaption", "arvasi-scan-preview-caption", page.label);
    figure.append(imageButton, caption);
    return figure;
  }

  return { createPreview, open };
};
