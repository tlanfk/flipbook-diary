// 일기장: 처음부터 펼친 책. 편집모드에서는 보이는 그 자리에서 바로 글을 고치고, 저장하면 글자만 바뀐다.
// 일기 하나의 글은 쪽을 빈칸 없이 이어서 채운다. 새 일기는 맨 앞 쪽에서 시작하고 기존 일기는 다음 쪽으로 밀린다.
(() => {
  /** 폭이 좁거나(세로 폰) 높이가 낮으면(가로 폰) 폰 화면 */
  const PHONE_QUERY = '(max-width: 719px), (max-height: 500px)';
  const PORTRAIT_QUERY = '(orientation: portrait)';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const FONT = '16px "Noto Serif KR"';

  const $ = (id) => document.getElementById(id);
  const reader = $('reader');
  const bookEl = $('book');
  const modeBtn = $('mode');
  const newBtn = $('new');
  const msg = $('msg');

  /** 일기 글들 (맨 앞이 가장 최근) */
  let entries = [];
  // 간격을 표시하는 span에도 원래 공백·줄바꿈을 그대로 둔다.
  function paragraphParts(text) {
    const parts = [];
    let start = 0;
    for (const match of text.matchAll(/\s+/g)) {
      if (!match[0].includes('\n')) continue;
      // 간격은 줄바꿈만. 줄바꿈 앞뒤 빈칸은 글로 남겨 커서가 그 뒤에 설 수 있게 한다
      const s = match.index + match[0].indexOf('\n');
      const e = match.index + match[0].lastIndexOf('\n') + 1;
      parts.push([text.slice(start, s), text.slice(s, e)]);
      start = e;
    }
    parts.push([text.slice(start), '']);
    return parts;
  }
  /** slices[e] = e번째 일기를 쪽 크기로 나눈 글. 이어 붙이면 원래 글과 똑같다 */
  let slices = [];
  /** 쪽마다 { entry: 일기 번호(-1 = 짝 맞춤 빈 쪽), start: 일기 글에서 이 쪽이 시작하는 자리, text } */
  let layout = [];
  let editing = false;
  let dirty = false;
  let composing = false; // 한글 조합 중에는 글을 옮기지 않는다 (조합이 깨진다)
  let flip = null;
  let areas = [];
  /** 쪽마다 노란 표시 층 */
  let hls = [];
  /** 노란색으로 칠할 검색어 (소문자, 없으면 null) */
  let word = null;
  /** 지금 칠해 둔 쪽 번호들 (보이는 쪽과 그 옆 쪽만 칠한다) */
  let painted = new Set();
  /** 화면 모양: { kind: 'pc' | 'up'(세로 폰) | 'side'(가로 폰), spread: 양쪽 펼침인지, w·h: 쪽 크기(px) } */
  let view = null;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  /**
   * PC: 늘 같은 비율(530x600)의 펼침면.
   * 폰: 화면을 꽉 채우는 쪽 — 세로는 한 쪽, 가로는 양쪽 펼침. 글자는 폰에서 읽기 좋은 크기(px)가 되게 쪽 너비 비율로 정한다.
   * 글자·여백이 모두 쪽 너비 비율(cqw)이라, 쪽 크기를 정하면 그 화면에 맞게 쪽을 다시 나눈다.
   */
  function computeView() {
    const box = bookEl.getBoundingClientRect();
    if (!window.matchMedia(PHONE_QUERY).matches) return { kind: 'pc', spread: true, w: 530, h: 600, fs: 2.85 };
    if (box.height > box.width) {
      const ratio = clamp(box.width / box.height, 0.5, 0.8);
      const w = Math.min(box.width, box.height * ratio);
      return { kind: 'up', spread: false, w: Math.round(w), h: Math.round(w / ratio), fs: (15 / w) * 100 };
    }
    const ratio = clamp(box.width / 2 / box.height, 0.6, 1.3);
    const w = Math.min(box.width / 2, box.height * ratio);
    return { kind: 'side', spread: true, w: Math.round(w), h: Math.round(w / ratio), fs: (13.5 / w) * 100 };
  }

  function applyView() {
    view = computeView();
    const root = document.documentElement;
    root.dataset.view = view.kind;
    root.style.setProperty('--fs', `${view.fs.toFixed(3)}cqw`);
    measure.style.width = `${view.w}px`;
    measure.style.height = `${view.h}px`;
  }

  // ---------- 쪽에 글이 다 들어가는지 재기 ----------
  const measure = el('div', 'page measure');
  const measureInner = el('div', 'inner');
  // 문단 하나 = 블록 칸 하나. 문단 뒤의 줄바꿈·빈칸은 화면 글자로 두지 않고 칸의 data-sep 에 적어 두며, 엔터를 두 번 친 빈 줄은 좁은 간격으로 그린다(style.css .blank).
  // (간격을 글자로 두면 한글 조합 중에 브라우저가 글자를 엉뚱한 칸에 넣는다)
  // tail: 글 끝 줄바꿈을 빈 줄로 그린다(일기의 마지막 쪽, 엔터 뒤 커서가 들어갈 줄).
  // 아니면(다음 쪽으로 이어지는 쪽) 쪽 끝 줄바꿈 하나는 빈 줄로 그리지 않고 마지막 칸에 적어만 둔다
  function paragraphs(container, text, hits = [], tail = true) {
    let trailing = '';
    if (!tail && text.endsWith('\n')) {
      trailing = '\n';
      text = text.slice(0, -1);
    }
    let offset = 0;
    const nodes = paragraphParts(text).flatMap(([body, gap]) => {
      // 줄바꿈이 여러 개면(엔터 두 번 이상) 줄바꿈마다 빈 줄 칸을 하나씩 둔다
      const seps = gap.split(/(?<=\n)/);
      if (seps.length > 1 && !seps[seps.length - 1].includes('\n')) seps[seps.length - 2] += seps.pop();
      const blanks = seps.slice(1).map((sep) => {
        const blank = el('div', 'words blank');
        blank.dataset.sep = sep;
        blank.append(el('br'));
        return blank;
      });
      const block = el('div', 'words');
      block.dataset.sep = seps[0];
      let pos = 0;
      for (const [start, end] of hits) {
        const a = Math.max(0, start-offset), b = Math.min(body.length, end-offset);
        if (b > a) {
          block.append(body.slice(pos,a), el('mark','',body.slice(a,b)));
          pos = b;
        }
      }
      if (body.slice(pos)) block.append(body.slice(pos));
      if (!body) block.append(el('br')); // 빈 문단에도 커서가 들어갈 줄이 있게
      offset += body.length + gap.length;
      return [block, ...blanks];
    });
    if (trailing) nodes[nodes.length - 1].dataset.sep += trailing;
    // 같은 모양이면 그대로 둔다 (커서와 한글 조합이 깨지지 않게)
    if (!hits.length && container.childNodes.length === nodes.length &&
        nodes.every((n, k) => container.childNodes[k].outerHTML === n.outerHTML)) return;
    container.replaceChildren(...nodes);
  }
  /** 글 칸의 글 (칸 글자 + 칸마다 적어 둔 줄바꿈·빈칸) */
  function plainText(c) {
    let s = '';
    for (const n of c.childNodes) s += n.textContent + ((n.dataset && n.dataset.sep) || '');
    return s;
  }
  /** 글 칸 c 안의 DOM 자리(node, off)가 글에서 몇 번째 글자인지 */
  function textOffset(c, node, off) {
    let n = 0;
    const kids = [...c.childNodes];
    for (let k = 0; k < kids.length; k += 1) {
      const ch = kids[k];
      if (node === c && k === off) return n;
      if (ch === node || ch.contains(node)) {
        const r = document.createRange();
        r.selectNodeContents(ch);
        r.setEnd(node, off);
        return n + r.toString().length;
      }
      n += ch.textContent.length + ((ch.dataset && ch.dataset.sep) || '').length;
    }
    return n;
  }
  const measureProse = el('div', 'text prose');
  measureInner.append(measureProse, el('div', 'num'));
  measure.append(measureInner);
  document.body.append(measure);

  /**
   * 재는 칸 크기 = 지금 화면에 실제로 그려진 쪽 크기 (넘김 엔진이 창에 맞춰 늘인 크기).
   * 크기가 다르면 글자 크기도 달라 줄이 바뀌는 자리가 어긋나서, 들어갈 낱말이 다음 쪽으로 밀린다.
   */
  function bookPageSize() {
    const r = flip.getBoundsRect();
    return { w: r.pageWidth, h: r.height };
  }
  function measureMatchesBook() {
    const { w, h } = bookPageSize();
    return Math.abs(parseFloat(measure.style.width) - w) < 0.5 && Math.abs(parseFloat(measure.style.height) - h) < 0.5;
  }

  /** 모든 일기를 쪽으로 나눠 그린다. 그려 보니 실제 쪽 크기가 잰 크기와 다르면 그 크기로 다시 재서 한 번 더 그린다 */
  function paginateAndRender(pickPage) {
    slices = entries.map(paginate);
    buildLayout();
    render(pickPage());
    if (measureMatchesBook()) return;
    const { w, h } = bookPageSize();
    measure.style.width = `${w}px`;
    measure.style.height = `${h}px`;
    slices = entries.map(paginate);
    buildLayout();
    render(pickPage());
  }

  // 실제 쪽과 똑같이 그려서 잰다. tail: 일기의 마지막 쪽처럼 끝 줄바꿈을 빈 줄로 그림 (아닌 쪽은 끝 빈칸·줄바꿈이 자리를 차지하지 않는다)
  const fits = (text, tail = false) => {
    paragraphs(measureProse, text, [], tail);
    return measureProse.scrollHeight <= measureProse.clientHeight;
  };

  /** 넘치는 글을 [이 쪽에 들어갈 글, 나머지] 로 나눈다. 줄을 낱말 중간에서도 바꾸므로 쪽도 글자 단위로 끝까지 채운다 */
  function split(text) {
    const maxFit = (units) => {
      let lo = 0;
      let hi = units.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(units.slice(0, mid).join(''))) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const units = Array.from(text);
    let n = Math.max(1, maxFit(units));
    // 쪽 끝 빈칸과 줄바꿈 하나는 이 쪽에 남긴다 (다음 쪽이 빈칸·문단 나눔으로 시작하지 않게). 더 있는 빈 줄은 다음 쪽 위에 보인다
    if (units[n - 1] !== '\n') {
      while (n < units.length && /[^\S\n]/.test(units[n])) n += 1;
      if (units[n] === '\n') n += 1;
    }
    return [units.slice(0, n).join(''), units.slice(n).join('')];
  }

  /** 일기 하나를 앞 쪽부터 꽉 채워 쪽으로 나눈다 */
  function paginate(text) {
    const parts = [];
    let rest = text;
    while (!fits(rest, true)) {
      const [keep, next] = split(rest);
      parts.push(keep);
      rest = next;
    }
    parts.push(rest);
    return parts;
  }

  /** k 쪽이 그 일기의 마지막 쪽인지 */
  const isEntryEnd = (k) => !layout[k + 1] || layout[k + 1].entry !== layout[k].entry;

  function buildLayout() {
    layout = [];
    slices.forEach((parts, entry) => {
      let start = 0;
      for (const text of parts) {
        layout.push({ entry, start, text });
        start += text.length;
      }
    });
    while (layout.length < 2 || layout.length % 2) layout.push({ entry: -1, start: 0, text: '' });
  }

  // ---------- 책 그리기 ----------
  function render(start) {
    if (flip) flip.destroy();
    bookEl.replaceChildren();

    areas = [];
    hls = [];
    const nodes = layout.map((p, i) => {
      const side = !view.spread ? 'shadeSingle' : i % 2 === 0 ? 'shadeLeft' : 'shadeRight';
      const writable = editing && p.entry >= 0;
      const page = el('div', 'page');
      const inner = el('div', 'inner');
      const ta = el('div', 'text prose');
      paragraphs(ta, p.text, [], isEntryEnd(i));
      ta.contentEditable = writable ? 'plaintext-only' : 'false';
      if (writable) {
        ta.setAttribute('role', 'textbox');
        ta.setAttribute('aria-multiline', 'true');
      }
      ta.tabIndex = writable ? 0 : -1;
      ta.spellcheck = false;
      ta.setAttribute('aria-label', `${i + 1}쪽`);
      ta.addEventListener('input', (e) => {
        if (!e.isComposing) onEdit(i);
        else dirty = true;
      });
      // 한글 조합만 브라우저에 맡기고, 나머지 입력(글자·엔터·지우기·붙여넣기)은 글을 직접 고친 뒤 다시 그린다
      function editText(range, data, type = '') {
        const text = plainText(ta);
        let a = textOffset(ta, range.startContainer, range.startOffset);
        let b = textOffset(ta, range.endContainer, range.endOffset);
        // 쪽 맨 앞에서 백스페이스·쪽 맨 끝에서 Delete: 같은 일기의 앞·뒤 쪽 글자를 지운다
        const back = a === 0 && b === 0 && /^delete\w*Backward/.test(type) && layout[i - 1] && layout[i - 1].entry === layout[i].entry;
        const fwd = a === text.length && b === text.length && /^delete\w*Forward/.test(type) && !isEntryEnd(i);
        if (back || fwd) {
          const k = back ? i - 1 : i + 1;
          const chars = Array.from(plainText(areas[k]));
          if (back) chars.pop(); else chars.shift();
          paragraphs(areas[k], chars.join(''), [], isEntryEnd(k));
          focusAt(i, a);
          onEdit(i);
          return;
        }
        // 브라우저가 지울 자리를 안 알려 주면(빈 문단·문단 맨 앞) 한 글자를 지운다
        if (a === b && type.startsWith('deleteContentBackward')) a = Math.max(0, a - 1);
        if (a === b && type.startsWith('deleteContentForward')) b = Math.min(text.length, b + 1);
        paragraphs(ta, text.slice(0, a) + data + text.slice(b));
        focusAt(i, a + data.length);
        onEdit(i);
      }
      ta.addEventListener('beforeinput', (e) => {
        if (e.isComposing || e.inputType === 'insertCompositionText') return;
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        e.preventDefault();
        const t = e.inputType;
        let data;
        if (t === 'insertParagraph' || t === 'insertLineBreak') data = '\n';
        else if (t.startsWith('delete')) data = '';
        else if (t.startsWith('insert')) data = e.data != null ? e.data : (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '');
        else return; // 되돌리기 등은 쓰지 않는다
        editText(e.getTargetRanges()[0] || selection.getRangeAt(0), data.replace(/\r\n?/g, '\n'), t);
      });
      ta.addEventListener('paste', (e) => {
        e.preventDefault();
        const selection = window.getSelection();
        if (selection.rangeCount) editText(selection.getRangeAt(0), e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
      });
      ta.addEventListener('compositionstart', () => {
        composing = true;
        clearHit(); // 글이 바뀌면 표시 자리가 어긋나므로 없앤다
      });
      ta.addEventListener('compositionend', () => {
        composing = false;
        // 띄어쓰기 없이 계속 치면 다음 글자 조합이 곧바로 시작되어 아래 setTimeout 이 건너뛰어진다.
        // 쪽이 넘쳤으면 지금 바로 다시 채워 넘친 글과 커서를 다음 쪽으로 옮긴다
        if (ta.scrollHeight > ta.clientHeight) { onEdit(i); return; }
        setTimeout(() => { if (!composing && document.activeElement === ta) onEdit(i); });
      });
      // 넘친 줄을 보이려고 글 칸이 스스로 위로 밀리지 않게 (넘친 글은 곧 다음 쪽으로 옮긴다)
      ta.addEventListener('scroll', () => { ta.scrollTop = 0; });
      const hl = el('div', 'hl');
      inner.append(hl, ta, el('div', 'num', String(i + 1)));
      page.append(inner, el('div', `shade ${side}`));
      areas.push(ta);
      hls.push(hl);
      return page;
    });
    painted = new Set();

    flip = new St.PageFlip(bookEl, {
      width: view.w,
      height: view.h,
      size: 'stretch',
      minWidth: 150,
      maxWidth: view.kind === 'pc' ? 900 : 2000,
      minHeight: 150,
      maxHeight: 2000,
      startPage: Math.min(Math.max(0, start), nodes.length - 1),
      showCover: false,
      singlePage: !view.spread,
      usePortrait: view.kind === 'pc', // 폰은 위에서 정한 대로(세로 한 쪽, 가로 펼침) 둔다
      drawShadow: true,
      maxShadowOpacity: 1,
      flippingTime: 300,
      showPageCorners: !editing,
      disableFlipByClick: true,
      mobileScrollSupport: false,
      useMouseEvents: !editing, // 편집모드에서는 끌어서 넘기기를 꺼야 글자를 누르고 고를 수 있다
    });
    flip.loadFromHTML(nodes);
    flip.on('flip', paintNear);
    paintNear();
  }

  /** i 쪽에서 검색어가 나온 자리를 모두 노란색으로 칠한다 (쪽 경계에 걸친 낱말도 앞뒤 쪽에 나눠 칠한다) */
  function paintPage(i) {
    const p = layout[i];
    const hl = hls[i];
    hl.replaceChildren();
    if (!word || p.entry < 0) return;
    const L = word.length;
    const from = Math.max(0, p.start - L + 1);
    const to = p.start + p.text.length;
    const lower = entries[p.entry].slice(from, to + L - 1).toLowerCase();
    const hits = [];
    for (let k = lower.indexOf(word); k >= 0 && from+k < to; k = lower.indexOf(word,k+L)) {
      hits.push([Math.max(0,from+k-p.start), Math.min(p.text.length,from+k+L-p.start)]);
    }
    if (hits.length) paragraphs(hl, p.text, hits, isEntryEnd(i));
  }

  /** 보이는 쪽과 바로 앞뒤 쪽(넘기는 동안 보이는 쪽)만 칠하고, 그 밖에 칠해 둔 쪽은 지운다. 쪽을 넘길 때마다 다시 한다 */
  function paintNear() {
    if (!flip) return;
    const cur = flip.getCurrentPageIndex();
    const spread = view.spread && flip.getOrientation() !== 'portrait';
    const base = spread ? Math.floor(cur / 2) * 2 : cur;
    const near = new Set();
    for (let i = base - (spread ? 2 : 1); i <= base + (spread ? 3 : 1); i += 1) {
      if (i >= 0 && i < layout.length && word) near.add(i);
    }
    painted.forEach((i) => { if (!near.has(i)) hls[i].replaceChildren(); });
    near.forEach(paintPage);
    painted = near;
  }

  function clearHit() {
    if (!word) return;
    word = null;
    paintNear();
  }

  /** 지금 화면에 보이는 쪽인지 */
  function isVisible(p) {
    const cur = flip.getCurrentPageIndex();
    if (!view.spread || flip.getOrientation() === 'portrait') return p === cur;
    return Math.floor(p / 2) === Math.floor(cur / 2);
  }

  /** i 쪽을 고쳤을 때: 그 일기 글을 다시 이어 붙여 쪽을 새로 채우고(넘치면 뒤로, 비면 당겨 옴), 글쓰던 자리를 따라간다 */
  function onEdit(i) {
    dirty = true;
    clearHit(); // 글이 바뀌면 표시 자리가 어긋나므로 없앤다
    const entry = layout[i].entry;
    let text = '';
    let caret = 0;
    layout.forEach((p, k) => {
      if (p.entry !== entry) return;
      const pageText = plainText(areas[k]);
      if (k === i) {
        const selection = window.getSelection();
        caret = text.length + (selection.focusNode && areas[k].contains(selection.focusNode)
          ? textOffset(areas[k], selection.focusNode, selection.focusOffset) : pageText.length);
      }
      text += pageText;
    });
    entries[entry] = text;

    const before = slices[entry].length;
    slices[entry] = paginate(text);
    buildLayout();

    // 글쓰던 자리가 든 쪽: 그 일기에서 끝이 caret 이상인 첫 쪽 (쪽 끝의 안 보이는 줄바꿈 뒤라면 다음 쪽 맨 앞)
    const q = layout.findIndex((p, k) => p.entry === entry && caret <= p.start + p.text.length &&
      (isEntryEnd(k) || !p.text.endsWith('\n') || caret < p.start + p.text.length));
    if (slices[entry].length !== before) {
      render(q);
    } else {
      layout.forEach((p, k) => { if (k === i || plainText(areas[k]) !== p.text) paragraphs(areas[k], p.text, [], isEntryEnd(k)); });
      if (!isVisible(q)) flip.turnToPage(q);
    }
    focusAt(q, Math.max(0, caret - layout[q].start));
  }

  /** p 쪽 글 칸의 at 자리에 커서를 둔다. 책을 새로 그린 직후에는 쪽이 아직 안 보여 커서가 안 들어가므로 들어갈 때까지 몇 프레임 다시 한다 */
  function focusAt(p, at, tries = 30) {
    const ta = areas[p];
    ta.focus({ preventScroll: true });
    if (document.activeElement === ta) {
      // 문단 칸을 차례로 지나며 자리를 찾는다. 문단 사이 줄바꿈 자리면 다음 문단 맨 앞에 둔다
      const kids = [...ta.childNodes];
      let rest = at;
      for (let k = 0; k < kids.length; k += 1) {
        const block = kids[k];
        const len = block.textContent.length;
        if (rest <= len || k === kids.length - 1) {
          rest = Math.min(rest, len);
          if (block.nodeType === Node.TEXT_NODE) { window.getSelection().collapse(block, rest); break; }
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && rest > node.length) { rest -= node.length; node = walker.nextNode(); }
          window.getSelection().collapse(node || block, node ? rest : 0);
          break;
        }
        rest = Math.max(0, rest - len - ((block.dataset && block.dataset.sep) || '').length);
      }
      ta.scrollTop = 0;
    } else if (tries > 0) {
      requestAnimationFrame(() => { if (areas[p] === ta) focusAt(p, at, tries - 1); });
    }
  }

  // ---------- 편집모드 · 새 일기 · 저장 ----------
  /** 글 칸에 보이는 글을 일기 글로 옮긴다 (한글 조합이 막 끝나 아직 쪽을 다시 안 채운 글까지) */
  function syncEntries() {
    entries = entries.map((_, e) => layout.reduce((all, p, k) => (p.entry === e ? all + plainText(areas[k]) : all), ''));
  }

  async function save() {
    syncEntries();
    const out = entries.filter((t) => t.trim());
    modeBtn.disabled = true;
    newBtn.disabled = true;
    modeBtn.textContent = '저장 중…';
    try {
      const res = await fetch('/api/pages', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entries: out }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      modeBtn.disabled = false;
      newBtn.disabled = false;
      modeBtn.textContent = '저장';
      alert('저장하지 못했어요. 인터넷 연결을 확인하고 저장을 다시 눌러 주세요.');
      return;
    }
    const page = flip.getCurrentPageIndex();
    editing = false;
    entries = out;
    slices = entries.map(paginate);
    buildLayout();
    dirty = false;
    editing = false;
    reader.classList.remove('editing');
    modeBtn.disabled = false;
    newBtn.disabled = false;
    modeBtn.textContent = '편집모드';
    render(page);
    // 쓰는 동안 창 크기를 바꿨으면 이제 그 크기로 쪽을 다시 나눈다
    if (view.kind === 'pc' && !measureMatchesBook()) relayout();
  }

  modeBtn.addEventListener('click', () => {
    if (editing) {
      save();
      return;
    }
    editing = true;
    if (!entries.length) {
      entries = [''];
      slices = [['']];
      buildLayout();
    }
    reader.classList.add('editing');
    modeBtn.textContent = '저장';
    render(flip.getCurrentPageIndex());
  });

  // 새 일기: 맨 앞 쪽에 빈 일기를 넣고, 기존 일기는 다음 쪽부터 이어진다
  newBtn.addEventListener('click', () => {
    syncEntries();
    if (entries[0] !== '') {
      entries.unshift('');
      slices = [[''], ...entries.slice(1).map(paginate)];
      buildLayout();
      dirty = true;
    }
    render(0);
    focusAt(0, 0);
  });

  // ---------- 검색: 엔터를 누르면 찾은 자리 목록을 팝업으로 띄우고, 누르면 그 쪽을 연다 ----------
  const popup = $('popup');
  const results = $('results');
  const searchInput = $('searchInput');

  /** 일기 e 의 at 번째 글자가 든 쪽 */
  const pageOf = (e, at) => {
    const i = layout.findIndex((p) => p.entry === e && at < p.start + p.text.length);
    return i >= 0 ? i : layout.findIndex((p) => p.entry === e);
  };

  function closePopup() {
    popup.hidden = true;
    searchInput.focus({ preventScroll: true });
  }

  function search(query) {
    if (!flip) return;
    if (editing) syncEntries();
    const q = query.toLowerCase();
    results.replaceChildren();
    let count = 0;
    entries.forEach((text, e) => {
      const lower = text.toLowerCase();
      const date = text.split('\n')[0].trim().slice(0, 20) || '(제목 없음)';
      for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, at + q.length)) {
        const page = pageOf(e, at);
        const from = Math.max(0, at - 15);
        const flat = (s) => s.replace(/\s+/g, ' ');
        const snippet = el('span', 'resultText');
        const mark = el('mark', '', text.slice(at, at + q.length));
        snippet.append((from > 0 ? '…' : '') + flat(text.slice(from, at)), mark, flat(text.slice(at + q.length, at + q.length + 60)));
        const btn = el('button');
        btn.type = 'button';
        btn.append(el('span', 'resultMeta', `${date} · ${page + 1}쪽`), snippet);
        btn.addEventListener('click', () => {
          popup.hidden = true;
          word = q;
          flip.turnToPage(page);
          paintNear();
        });
        const li = el('li');
        li.append(btn);
        results.append(li);
        count += 1;
      }
    });
    $('popupTitle').textContent = `"${query}" 검색 결과 ${count}개`;
    if (!count) results.append(el('li', 'resultEmpty', '찾는 글이 없어요.'));
    popup.hidden = false;
    const first = results.querySelector('button');
    (first || $('popupClose')).focus({ preventScroll: true });
  }

  $('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const query = searchInput.value.trim();
    if (query) search(query);
  });
  // 검색칸을 비우면(지우거나 × 를 누르면) 노란 표시도 없앤다
  searchInput.addEventListener('input', () => { if (!searchInput.value.trim()) clearHit(); });
  $('popupClose').addEventListener('click', closePopup);
  popup.addEventListener('click', (e) => { if (e.target === popup) closePopup(); });
  popup.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePopup(); });

  $('prev').addEventListener('click', () => flip.flipPrev());
  $('next').addEventListener('click', () => flip.flipNext());
  window.addEventListener('keydown', (e) => {
    if (editing || !flip || !popup.hidden || e.target === searchInput) return;
    if (e.key === 'ArrowRight') flip.flipNext();
    if (e.key === 'ArrowLeft') flip.flipPrev();
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  // 폰을 돌리거나(세로↔가로) PC↔폰 크기가 바뀌면: 새 쪽 크기로 쪽을 다시 나누고, 보던 글이 든 쪽을 연다
  function relayout() {
    if (!flip) return;
    if (editing) syncEntries();
    const cur = layout[flip.getCurrentPageIndex()];
    applyView();
    paginateAndRender(() => {
      if (!cur || cur.entry < 0) return 0;
      const found = layout.findIndex((p) => p.entry === cur.entry && cur.start < p.start + Math.max(1, p.text.length));
      return found >= 0 ? found : 0;
    });
  }
  let relayoutTimer = 0;
  const scheduleRelayout = () => {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(relayout, 150); // 돌린 뒤 화면 크기가 자리잡을 때까지 잠깐 기다린다
  };
  window.matchMedia(PHONE_QUERY).addEventListener('change', scheduleRelayout);
  window.matchMedia(PORTRAIT_QUERY).addEventListener('change', scheduleRelayout);
  // PC 창 크기를 바꾸면 쪽이 커지거나 작아지므로 그 크기로 쪽을 다시 나눈다 (글 쓰는 중에는 저장한 뒤에)
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (flip && view.kind === 'pc' && !editing && !measureMatchesBook()) relayout();
    }, 300);
  });

  /** 처음 버전(쪽 글 배열)으로 저장된 것은 이어진 글 하나로 합친다 */
  function readEntries(data) {
    if (data && Array.isArray(data.entries)) return data.entries.map(String);
    if (!Array.isArray(data)) return [];
    const text = data.map(String).reduce((all, p) => (all && p && !/\s$/.test(all) ? `${all}\n${p}` : all + p), '');
    return text.trim() ? [text] : [];
  }

  // ---------- 시작: 가장 최근 일기(첫 쪽)를 펼친다 ----------
  (async () => {
    try {
      const res = await fetch('/api/pages', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      entries = readEntries(await res.json());
      // 글꼴이 오기 전에 재면 쪽 나누기가 틀어진다. 일기에 쓰인 글자의 글꼴을 받아 둔다 (안 오면 3초 뒤 대체 글꼴로)
      await Promise.race([
        document.fonts.load(FONT, entries.join('') || '가').then(() => document.fonts.ready),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      applyView();
      paginateAndRender(() => 0);
      msg.hidden = true;
      modeBtn.disabled = false;
    } catch {
      msg.textContent = '일기장을 불러오지 못했어요. 새로고침해 주세요.';
    }
  })();
})();
