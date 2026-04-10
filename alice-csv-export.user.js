// ==UserScript==
// @name         Яндекс Вебмастер — Алиса AI → CSV
// @namespace    http://tampermonkey.net/
// @version      1.4
// @description  Разворачивает все блоки «Показать ещё» и скачивает данные в CSV
// @author       perplexity
// @match        https://webmaster.yandex.ru/site/*/efficiency/alice/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ── Ждём появления блоков (React SPA) ─────── */
  function waitForContent(selector, timeout = 20000) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(selector)) return resolve();
      const obs = new MutationObserver(() => {
        if (document.querySelector(selector)) { obs.disconnect(); resolve(); }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); reject(new Error('Timeout')); }, timeout);
    });
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ── Надёжный клик для React ────────────────
     Пробуем несколько стратегий подряд:
     1. scrollIntoView + focus
     2. native .click()
     3. dispatchEvent MouseEvent (bubbles)
     4. dispatchEvent PointerEvent (bubbles) — Yandex использует pointer-events
  ─────────────────────────────────────────── */
  async function reliableClick(el) {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(80);
    el.focus();
    el.click();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, view: window, pointerId: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup',   { bubbles: true, cancelable: true, view: window, pointerId: 1 }));
    el.dispatchEvent(new PointerEvent('click',       { bubbles: true, cancelable: true, view: window, pointerId: 1 }));
  }

  /* ── Раскрыть все блоки ─────────────────────
     Ищем кнопки по классу AliceExamplesTable-ShowMoreButton
     и фильтруем только те, у которых текст «Показать ещё»
     (т.е. ещё не нажатые)
  ─────────────────────────────────────────── */
  async function expandAllBlocks(onProgress) {
    // Получаем все кнопки «Показать ещё» на странице
    function getCollapsedBtns() {
      return Array.from(document.querySelectorAll('.AliceExamplesTable-ShowMoreButton'))
        .filter(btn => btn.textContent.includes('ещё'));
    }

    let btns = getCollapsedBtns();
    onProgress(`Кнопок «Показать ещё»: ${btns.length}`);
    if (btns.length === 0) return 0;

    // Кликаем все с интервалом
    for (let i = 0; i < btns.length; i++) {
      onProgress(`Раскрываю блок ${i + 1} / ${btns.length}…`);
      await reliableClick(btns[i]);
      await sleep(600); // ждём CSS-анимацию (200 мс) + запас
    }

    // Ждём финальный ре-рендер и проверяем остаток
    await sleep(800);
    const remaining = getCollapsedBtns().length;
    if (remaining > 0) {
      // Второй проход — на случай если первый не сработал
      onProgress(`Второй проход: осталось ${remaining} кнопок…`);
      const btns2 = getCollapsedBtns();
      for (let i = 0; i < btns2.length; i++) {
        await reliableClick(btns2[i]);
        await sleep(700);
      }
      await sleep(500);
    }

    return btns.length;
  }

  /* ── Режим переключателя ─────────────────── */
  function isMySiteMode() {
    const label = document.querySelector('.AliceExamplesTable-Switch');
    return label ? label.classList.contains('g-switch_checked') : false;
  }

  /* ── CSV helpers ─────────────────────────── */
  function csvEscape(val) {
    const s = String(val ?? '');
    return (s.includes(',') || s.includes('"') || s.includes('\n'))
      ? '"' + s.replace(/"/g, '""') + '"'
      : s;
  }
  const csvLine = arr => arr.map(csvEscape).join(',');

  function getHost(url) {
    try { return new URL(url).hostname; } catch { return url; }
  }

  /* ── Парсинг данных ──────────────────────── */
  function parseData() {
    const mySite = isMySiteMode();
    const rows   = [];

    rows.push(csvLine(
      mySite
        ? ['Фраза', 'URL сайта', 'Домены конкурентов', 'Полные URL конкурентов']
        : ['Фраза', 'Домены', 'Полные URL']
    ));

    document.querySelectorAll('.AliceExamplesTable-Grid').forEach(grid => {
      const qSpan  = grid.querySelector('.AliceExamplesTable-Query span:not(.g-icon)');
      const phrase = qSpan ? qSpan.textContent.trim() : '';

      const allUrls = Array.from(grid.querySelectorAll('.AliceExamplesTable-GridCell a[href]'))
        .map(a => a.href).filter(Boolean);

      if (!allUrls.length) return;

      if (mySite) {
        const siteUrl     = allUrls[0];
        const competitors = allUrls.slice(1);
        const seen = new Set();
        const compHosts = competitors.reduce((acc, u) => {
          const h = getHost(u);
          if (!seen.has(h)) { seen.add(h); acc.push(h); }
          return acc;
        }, []);
        rows.push(csvLine([phrase, siteUrl, compHosts.join(' | '), competitors.join(' | ')]));
      } else {
        const seen = new Set();
        const hosts = allUrls.reduce((acc, u) => {
          const h = getHost(u);
          if (!seen.has(h)) { seen.add(h); acc.push(h); }
          return acc;
        }, []);
        rows.push(csvLine([phrase, hosts.join(' | '), allUrls.join(' | ')]));
      }
    });

    return rows.join('\n');
  }

  /* ── Скачать CSV ─────────────────────────── */
  function downloadCSV(csv) {
    const BOM  = '\uFEFF';
    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = Object.assign(document.createElement('a'), { href: url, download: 'alice_examples.csv' });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ── Главная функция ─────────────────────── */
  async function startExport() {
    const uiBtn = document.getElementById('__alice-csv-btn');
    uiBtn.disabled = true;
    const setLabel = txt => { uiBtn.textContent = txt; };

    try {
      setLabel('⏳ Ищу кнопки…');
      const expanded = await expandAllBlocks(setLabel);

      setLabel('⏳ Собираю данные…');
      await sleep(300);

      const csv   = parseData();
      const lines = csv.split('\n').length - 1;
      if (lines === 0) throw new Error('Данные не найдены. Убедитесь, что страница загружена.');

      downloadCSV(csv);
      setLabel(`✅ Готово — ${lines} строк (раскрыто: ${expanded})`);
    } catch (err) {
      setLabel('❌ Ошибка');
      alert('Ошибка:\n' + err.message);
      console.error('[Alice CSV]', err);
    }

    setTimeout(() => { uiBtn.textContent = '⬇ Скачать CSV'; uiBtn.disabled = false; }, 5000);
  }

  /* ── Кнопка на странице ──────────────────── */
  function injectButton() {
    if (document.getElementById('__alice-csv-btn')) return;

    const btn = document.createElement('button');
    btn.id          = '__alice-csv-btn';
    btn.textContent = '⬇ Скачать CSV';

    Object.assign(btn.style, {
      position:     'fixed',
      top:          '76px',
      right:        '18px',
      zIndex:       '999999',
      padding:      '9px 20px',
      background:   '#f5a623',
      color:        '#fff',
      border:       'none',
      borderRadius: '8px',
      fontFamily:   'sans-serif',
      fontSize:     '13px',
      fontWeight:   '700',
      cursor:       'pointer',
      boxShadow:    '0 2px 10px rgba(0,0,0,0.3)',
      lineHeight:   '1.4',
      minWidth:     '170px',
      textAlign:    'center',
      transition:   'background 0.15s',
    });

    btn.addEventListener('mouseenter', () => { if (!btn.disabled) btn.style.background = '#e0911a'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = '#f5a623'; });
    btn.addEventListener('click', startExport);
    document.body.appendChild(btn);
  }

  /* ── Старт ───────────────────────────────── */
  waitForContent('.AliceExamplesTable-Grid')
    .then(injectButton)
    .catch(err => console.warn('[Alice CSV] Контент не загружен:', err.message));

})();
