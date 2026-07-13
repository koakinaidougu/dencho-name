/*
 * 電帳ネーム - app.js
 *
 * ■ Proアンロックコード(固定・要約)
 *   全購入者共通の固定コードを使用する(検証式なし、保守作業ゼロを優先した意図的な設計)。
 *   コード: "DN-DENCH-OPRO1" (UNLOCK_PAYLOAD定数を変更すれば製品コードも変わる)
 *   入力側は大文字小文字・空白・"DN-"接頭辞・ハイフンの有無を吸収して比較する。
 *
 * ■ localStorageスキーマ(要約)
 *   dn_settings_v1 : { pro, unlockCode, pattern, dateFormat, separator, defaultExt }
 *   dn_ledger_v1   : [{ id, seq, date, amount, vendor, docType, fileName, note, createdAt }, ...] (新しい順)
 *   dn_vendors_v1  : [{ name, count, lastUsed }, ...] (Pro専用、取引先マスタ)
 *   すべて JSON.parse に失敗した場合は初期値で再生成する。
 */
(function () {
  'use strict';

  var UNLOCK_PAYLOAD = 'DENCHOPRO1'; // 固定Proアンロックコードのペイロード(コード全体: DN-DENCH-OPRO1)
  var FREE_LEDGER_LIMIT = 30;
  var STORAGE_KEYS = {
    settings: 'dn_settings_v1',
    ledger: 'dn_ledger_v1',
    vendors: 'dn_vendors_v1'
  };
  var TOKEN_LABELS = { date: '日付', vendor: '取引先', amount: '金額', type: '書類種別' };
  var DEFAULT_SETTINGS = {
    pro: false,
    unlockCode: '',
    pattern: '{date}_{vendor}_{amount}',
    dateFormat: 'YYYYMMDD',
    separator: '_',
    defaultExt: 'pdf'
  };

  // ---------------------------------------------------------------
  // ストレージ層
  // ---------------------------------------------------------------
  var storageAvailable = (function () {
    try {
      var k = '__dn_test__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return true;
    } catch (e) {
      return false;
    }
  })();

  function safeGetJson(key, fallback) {
    if (!storageAvailable) return fallback;
    try {
      var raw = window.localStorage.getItem(key);
      if (raw === null) return fallback;
      var parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
      return fallback;
    }
  }

  function safeSetJson(key, value) {
    if (!storageAvailable) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  var settings = DEFAULT_SETTINGS;
  var ledger = [];
  var vendors = [];

  function loadSettings() {
    var loaded = safeGetJson(STORAGE_KEYS.settings, null);
    settings = Object.assign({}, DEFAULT_SETTINGS, loaded || {});
    if (settings.pro && !isValidCode(settings.unlockCode)) {
      settings.pro = false;
      saveSettings();
    }
    return settings;
  }
  function saveSettings() { safeSetJson(STORAGE_KEYS.settings, settings); }

  function loadLedger() {
    var loaded = safeGetJson(STORAGE_KEYS.ledger, []);
    ledger = Array.isArray(loaded) ? loaded : [];
    return ledger;
  }
  function saveLedger() { safeSetJson(STORAGE_KEYS.ledger, ledger); }

  function loadVendors() {
    var loaded = safeGetJson(STORAGE_KEYS.vendors, []);
    vendors = Array.isArray(loaded) ? loaded : [];
    return vendors;
  }
  function saveVendors() { safeSetJson(STORAGE_KEYS.vendors, vendors); }

  // ---------------------------------------------------------------
  // Proコード検証
  // ---------------------------------------------------------------
  function extractPayload(raw) {
    var s = String(raw || '').toUpperCase().replace(/\s+/g, '');
    s = s.replace(/^DN-?/, '');
    s = s.replace(/-/g, '');
    return s;
  }

  function isValidCode(raw) {
    return extractPayload(raw) === UNLOCK_PAYLOAD;
  }

  function formatCode(payload) {
    return 'DN-' + payload.slice(0, 5) + '-' + payload.slice(5, 10);
  }

  // ---------------------------------------------------------------
  // 入力サニタイズ・整形
  // ---------------------------------------------------------------
  function sanitizeVendor(name) {
    return String(name || '').replace(/[\\/:*?"<>|]/g, '').trim();
  }

  function normalizeAmount(raw) {
    var s = String(raw || '').trim();
    s = s.replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
    s = s.replace(/[,，]/g, '');
    if (!/^[0-9]+$/.test(s)) return null;
    var n = parseInt(s, 10);
    return isNaN(n) ? null : n;
  }

  function sanitizeExt(raw) {
    return String(raw || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  }

  function formatDate(isoDate, dateFormat) {
    var parts = String(isoDate || '').split('-');
    if (parts.length !== 3) return '';
    var y = parts[0], m = parts[1], d = parts[2];
    return dateFormat === 'YYYY-MM-DD' ? (y + '-' + m + '-' + d) : (y + m + d);
  }

  function buildFileName(data, st) {
    var dateStr = formatDate(data.date, st.dateFormat);
    var map = { date: dateStr, vendor: data.vendor, amount: String(data.amount), type: data.docType };
    var base = st.pattern.replace(/\{(date|vendor|amount|type)\}/g, function (m, key) {
      return map[key] !== undefined ? map[key] : '';
    });
    return base + '.' + data.ext;
  }

  function validateEntry(raw) {
    var errors = {};
    var date = raw.date || '';
    if (!date) errors.date = '取引年月日を入力してください';

    var vendor = sanitizeVendor(raw.vendor);
    if (!vendor) errors.vendor = '取引先名を入力してください';

    var amount = normalizeAmount(raw.amount);
    if (amount === null || amount <= 0) errors.amount = '正しい金額(1以上の整数)を入力してください';

    var ext = sanitizeExt(raw.ext);
    if (!ext) errors.ext = '拡張子を入力してください';

    return {
      valid: Object.keys(errors).length === 0,
      errors: errors,
      data: { date: date, vendor: vendor, amount: amount, docType: raw.docType, ext: ext }
    };
  }

  // ---------------------------------------------------------------
  // DOM要素
  // ---------------------------------------------------------------
  var $ = function (id) { return document.getElementById(id); };

  var el = {
    storageWarningBanner: $('storageWarningBanner'),
    openUnlockModalBtn: $('openUnlockModalBtn'),
    openSettingsBtn: $('openSettingsBtn'),
    singleModeTab: $('singleModeTab'),
    bulkModeTab: $('bulkModeTab'),
    singleModePanel: $('singleModePanel'),
    bulkModePanel: $('bulkModePanel'),
    bulkModeInner: $('bulkModeInner'),
    dateInput: $('dateInput'),
    amountInput: $('amountInput'),
    vendorInput: $('vendorInput'),
    vendorList: $('vendorList'),
    docTypeSelect: $('docTypeSelect'),
    extInput: $('extInput'),
    dateError: $('dateError'),
    amountError: $('amountError'),
    vendorError: $('vendorError'),
    extError: $('extError'),
    resultOutput: $('resultOutput'),
    copyBtn: $('copyBtn'),
    // copyToast: 廃止(floatingToastに統合。#copyToast要素自体もindex.htmlから削除済み)
    addToLedgerBtn: $('addToLedgerBtn'),
    clearFormBtn: $('clearFormBtn'),
    bulkFileInput: $('bulkFileInput'),
    bulkTableBody: $('bulkTableBody'),
    bulkAddAllBtn: $('bulkAddAllBtn'),
    ledgerCount: $('ledgerCount'),
    exportCsvBtn: $('exportCsvBtn'),
    ledgerFilters: $('ledgerFilters'),
    ledgerFilterYm: $('ledgerFilterYm'),
    ledgerFilterVendor: $('ledgerFilterVendor'),
    freeLimitBanner: $('freeLimitBanner'),
    ledgerTableBody: $('ledgerTableBody'),
    unlockModal: $('unlockModal'),
    closeUnlockModalBtn: $('closeUnlockModalBtn'),
    unlockCodeInput: $('unlockCodeInput'),
    unlockSubmitBtn: $('unlockSubmitBtn'),
    unlockError: $('unlockError'),
    settingsModal: $('settingsModal'),
    closeSettingsModalBtn: $('closeSettingsModalBtn'),
    tabPatternBtn: $('tabPatternBtn'),
    tabVendorsBtn: $('tabVendorsBtn'),
    tabBackupBtn: $('tabBackupBtn'),
    patternPanel: $('patternPanel'),
    vendorsPanel: $('vendorsPanel'),
    backupPanel: $('backupPanel'),
    orderSelects: [$('orderSelect1'), $('orderSelect2'), $('orderSelect3'), $('orderSelect4')],
    separatorSelect: $('separatorSelect'),
    dateFormatSelect: $('dateFormatSelect'),
    patternPreview: $('patternPreview'),
    patternError: $('patternError'),
    savePatternBtn: $('savePatternBtn'),
    vendorTableBody: $('vendorTableBody'),
    exportBackupBtn: $('exportBackupBtn'),
    importBackupInput: $('importBackupInput'),
    backupMessage: $('backupMessage'),
    revertProBtn: $('revertProBtn')
  };

  var touched = { date: false, amount: false, vendor: false, ext: false };

  // ---------------------------------------------------------------
  // 単発生成フォーム
  // ---------------------------------------------------------------
  function readFormRaw() {
    return {
      date: el.dateInput.value,
      amount: el.amountInput.value,
      vendor: el.vendorInput.value,
      docType: el.docTypeSelect.value,
      ext: el.extInput.value
    };
  }

  function setFieldError(inputEl, errorEl, message) {
    if (message) {
      inputEl.classList.add('input-error');
      errorEl.textContent = message;
    } else {
      inputEl.classList.remove('input-error');
      errorEl.textContent = '';
    }
  }

  function runValidation(forceShowAll) {
    var raw = readFormRaw();
    var result = validateEntry(raw);
    setFieldError(el.dateInput, el.dateError, (touched.date || forceShowAll) ? result.errors.date : '');
    setFieldError(el.amountInput, el.amountError, (touched.amount || forceShowAll) ? result.errors.amount : '');
    setFieldError(el.vendorInput, el.vendorError, (touched.vendor || forceShowAll) ? result.errors.vendor : '');
    setFieldError(el.extInput, el.extError, (touched.ext || forceShowAll) ? result.errors.ext : '');

    if (result.valid) {
      el.resultOutput.textContent = buildFileName(result.data, settings);
      el.resultOutput.classList.remove('is-placeholder');
    } else {
      el.resultOutput.textContent = '入力するとここにファイル名が表示されます';
      el.resultOutput.classList.add('is-placeholder');
    }
    return result;
  }

  ['date', 'amount', 'vendor', 'ext'].forEach(function (field) {
    var inputEl = { date: el.dateInput, amount: el.amountInput, vendor: el.vendorInput, ext: el.extInput }[field];
    inputEl.addEventListener('input', function () {
      touched[field] = true;
      runValidation(false);
    });
  });
  el.docTypeSelect.addEventListener('change', function () { runValidation(false); });

  var flashTimer = null;

  function flashToast(message) {
    var toastEl = document.getElementById('floatingToast');
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'floatingToast';
      toastEl.className = 'floating-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 2000);
  }

  function showCopyToast() {
    flashToast('コピーしました');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(showCopyToast).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); showCopyToast(); } catch (e) { /* コピー不可環境は無視 */ }
    document.body.removeChild(ta);
  }

  el.copyBtn.addEventListener('click', function () {
    var result = runValidation(true);
    if (!result.valid) return;
    copyText(buildFileName(result.data, settings));
  });

  el.addToLedgerBtn.addEventListener('click', function () {
    var result = runValidation(true);
    if (!result.valid) return;
    var fileName = buildFileName(result.data, settings);
    var added = addLedgerEntry(result.data, fileName);
    if (added) {
      recordVendorUsage(result.data.vendor);
      renderLedgerTable();
      renderVendorDatalist();
    } else {
      flashToast('無料版の保存上限30件に達しました。生成・コピー・CSV出力は引き続き無料でご利用いただけます');
      renderLedgerTable();
    }
  });

  el.clearFormBtn.addEventListener('click', function () {
    el.dateInput.value = '';
    el.amountInput.value = '';
    el.vendorInput.value = '';
    el.docTypeSelect.value = '請求書';
    el.extInput.value = settings.defaultExt || 'pdf';
    touched = { date: false, amount: false, vendor: false, ext: false };
    runValidation(false);
  });

  // ---------------------------------------------------------------
  // 索引簿
  // ---------------------------------------------------------------
  function nextSeq() {
    var max = 0;
    ledger.forEach(function (e) { if (e.seq > max) max = e.seq; });
    return max + 1;
  }

  function addLedgerEntry(data, fileName) {
    if (!settings.pro && ledger.length >= FREE_LEDGER_LIMIT) return false;
    var entry = {
      id: 'l_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      seq: nextSeq(),
      date: data.date,
      amount: data.amount,
      vendor: data.vendor,
      docType: data.docType,
      fileName: fileName,
      note: '',
      createdAt: new Date().toISOString()
    };
    ledger.unshift(entry);
    saveLedger();
    return true;
  }

  function deleteLedgerEntry(id) {
    ledger = ledger.filter(function (e) { return e.id !== id; });
    saveLedger();
    renderLedgerTable();
  }

  function filteredLedger() {
    var rows = ledger.slice();
    if (settings.pro) {
      var ym = el.ledgerFilterYm.value;
      var vendorQuery = el.ledgerFilterVendor.value.trim();
      if (ym) rows = rows.filter(function (r) { return r.date.indexOf(ym) === 0; });
      if (vendorQuery) rows = rows.filter(function (r) { return r.vendor.indexOf(vendorQuery) !== -1; });
    }
    return rows;
  }

  function renderYmOptions() {
    var current = el.ledgerFilterYm.value;
    var yms = {};
    ledger.forEach(function (e) { if (e.date) yms[e.date.slice(0, 7)] = true; });
    var list = Object.keys(yms).sort().reverse();
    el.ledgerFilterYm.innerHTML = '';
    var optAll = document.createElement('option');
    optAll.value = '';
    optAll.textContent = 'すべての年月';
    el.ledgerFilterYm.appendChild(optAll);
    list.forEach(function (ym) {
      var opt = document.createElement('option');
      opt.value = ym;
      opt.textContent = ym;
      el.ledgerFilterYm.appendChild(opt);
    });
    if (list.indexOf(current) !== -1) el.ledgerFilterYm.value = current;
  }

  function renderLedgerTable() {
    if (!storageAvailable) return;
    renderYmOptions();
    var rows = filteredLedger();

    el.ledgerCount.textContent = settings.pro
      ? (ledger.length + '件')
      : (ledger.length + ' / ' + FREE_LEDGER_LIMIT + '件(無料版)');

    el.freeLimitBanner.hidden = settings.pro || ledger.length < FREE_LEDGER_LIMIT;

    el.ledgerTableBody.innerHTML = '';
    rows.forEach(function (entry) {
      var tr = document.createElement('tr');
      [entry.seq, entry.date, entry.amount, entry.vendor, entry.docType, entry.fileName].forEach(function (val) {
        var td = document.createElement('td');
        td.textContent = String(val);
        tr.appendChild(td);
      });
      var tdOps = document.createElement('td');
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-outline btn-small';
      copyBtn.textContent = 'コピー';
      copyBtn.addEventListener('click', function () { copyText(entry.fileName); });
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-text btn-small';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', function () {
        if (window.confirm('この行を削除しますか?')) deleteLedgerEntry(entry.id);
      });
      tdOps.appendChild(copyBtn);
      tdOps.appendChild(delBtn);
      tr.appendChild(tdOps);
      el.ledgerTableBody.appendChild(tr);
    });
  }

  function csvEscape(val) {
    var s = String(val === undefined || val === null ? '' : val);
    // Excel等での数式インジェクション対策: 先頭が = + - @ の場合は先頭に ' を付けテキスト扱いにする
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  el.exportCsvBtn.addEventListener('click', function () {
    var rows = filteredLedger();
    var header = ['連番', '取引年月日', '取引金額', '取引先', '書類種別', 'ファイル名', '備考'];
    var lines = [header.map(csvEscape).join(',')];
    rows.forEach(function (e) {
      lines.push([e.seq, e.date, e.amount, e.vendor, e.docType, e.fileName, e.note || ''].map(csvEscape).join(','));
    });
    var csv = '﻿' + lines.join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var today = new Date();
    var ymd = today.getFullYear() + pad2(today.getMonth() + 1) + pad2(today.getDate());
    a.href = url;
    a.download = 'sakuinbo_' + ymd + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  el.ledgerFilterYm.addEventListener('change', renderLedgerTable);
  el.ledgerFilterVendor.addEventListener('input', renderLedgerTable);

  // ---------------------------------------------------------------
  // 取引先マスタ(Pro)
  // ---------------------------------------------------------------
  function recordVendorUsage(name) {
    if (!settings.pro) return;
    var found = null;
    for (var i = 0; i < vendors.length; i++) {
      if (vendors[i].name === name) { found = vendors[i]; break; }
    }
    if (found) {
      found.count += 1;
      found.lastUsed = new Date().toISOString();
    } else {
      vendors.push({ name: name, count: 1, lastUsed: new Date().toISOString() });
    }
    saveVendors();
  }

  function renderVendorDatalist() {
    el.vendorList.innerHTML = '';
    if (!settings.pro) return;
    var sorted = vendors.slice().sort(function (a, b) { return b.count - a.count; });
    sorted.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = v.name;
      el.vendorList.appendChild(opt);
    });
  }

  function renderVendorTable() {
    el.vendorTableBody.innerHTML = '';
    var sorted = vendors.slice().sort(function (a, b) { return b.count - a.count; });
    sorted.forEach(function (v) {
      var tr = document.createElement('tr');
      var tdName = document.createElement('td'); tdName.textContent = v.name;
      var tdCount = document.createElement('td'); tdCount.textContent = String(v.count);
      var tdOps = document.createElement('td');
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-text btn-small';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', function () {
        vendors = vendors.filter(function (x) { return x.name !== v.name; });
        saveVendors();
        renderVendorTable();
        renderVendorDatalist();
      });
      tdOps.appendChild(delBtn);
      tr.appendChild(tdName); tr.appendChild(tdCount); tr.appendChild(tdOps);
      el.vendorTableBody.appendChild(tr);
    });
  }

  // ---------------------------------------------------------------
  // 一括モード(Pro)
  // ---------------------------------------------------------------
  var bulkRows = [];

  function isoDateFromTimestamp(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function renderBulkTable() {
    el.bulkTableBody.innerHTML = '';
    bulkRows.forEach(function (row) {
      var tr = document.createElement('tr');

      var tdName = document.createElement('td');
      tdName.textContent = row.file.name;
      tr.appendChild(tdName);

      var tdDate = document.createElement('td');
      var dateInput = document.createElement('input');
      dateInput.type = 'date';
      dateInput.value = row.date;
      dateInput.addEventListener('input', function () { row.date = dateInput.value; updateBulkRow(row); });
      tdDate.appendChild(dateInput);
      tr.appendChild(tdDate);

      var tdAmount = document.createElement('td');
      var amountInput = document.createElement('input');
      amountInput.type = 'text';
      amountInput.style.width = '8em';
      amountInput.value = row.amount;
      amountInput.addEventListener('input', function () { row.amount = amountInput.value; updateBulkRow(row); });
      tdAmount.appendChild(amountInput);
      tr.appendChild(tdAmount);

      var tdVendor = document.createElement('td');
      var vendorInput = document.createElement('input');
      vendorInput.type = 'text';
      vendorInput.setAttribute('list', 'vendorList');
      vendorInput.value = row.vendor;
      vendorInput.addEventListener('input', function () { row.vendor = vendorInput.value; updateBulkRow(row); });
      tdVendor.appendChild(vendorInput);
      tr.appendChild(tdVendor);

      var tdType = document.createElement('td');
      var typeSelect = document.createElement('select');
      ['請求書', '領収書', '見積書', '納品書', '契約書', 'その他'].forEach(function (t) {
        var opt = document.createElement('option');
        opt.value = t; opt.textContent = t;
        if (t === row.docType) opt.selected = true;
        typeSelect.appendChild(opt);
      });
      typeSelect.addEventListener('change', function () { row.docType = typeSelect.value; updateBulkRow(row); });
      tdType.appendChild(typeSelect);
      tr.appendChild(tdType);

      var tdResult = document.createElement('td');
      tdResult.className = 'bulk-result';
      tdResult.textContent = row.resultText || '';
      tr.appendChild(tdResult);
      row._resultCell = tdResult;

      var tdOps = document.createElement('td');
      var saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-outline btn-small';
      saveBtn.textContent = 'この名前で保存';
      saveBtn.addEventListener('click', function () { saveBulkRow(row); });
      tdOps.appendChild(saveBtn);
      tr.appendChild(tdOps);

      el.bulkTableBody.appendChild(tr);
      updateBulkRow(row);
    });
  }

  function updateBulkRow(row) {
    var result = validateEntry({ date: row.date, amount: row.amount, vendor: row.vendor, docType: row.docType, ext: extOf(row.file.name) });
    if (result.valid) {
      row.resultText = buildFileName(result.data, settings);
      row.validData = result.data;
    } else {
      row.resultText = '(入力不足)';
      row.validData = null;
    }
    if (row._resultCell) row._resultCell.textContent = row.resultText;
  }

  function extOf(fileName) {
    var idx = fileName.lastIndexOf('.');
    return idx === -1 ? (settings.defaultExt || 'pdf') : fileName.slice(idx + 1);
  }

  function saveBulkRow(row) {
    if (!row.validData) { window.alert('取引年月日・取引金額・取引先を入力してください'); return; }
    var url = URL.createObjectURL(row.file);
    var a = document.createElement('a');
    a.href = url;
    a.download = row.resultText;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  el.bulkFileInput.addEventListener('change', function () {
    var files = Array.prototype.slice.call(el.bulkFileInput.files || []);
    bulkRows = files.map(function (file) {
      return {
        file: file,
        date: isoDateFromTimestamp(file.lastModified),
        amount: '',
        vendor: '',
        docType: '請求書',
        resultText: '',
        validData: null
      };
    });
    renderBulkTable();
  });

  el.bulkAddAllBtn.addEventListener('click', function () {
    var addedCount = 0;
    bulkRows.forEach(function (row) {
      if (row.validData) {
        if (addLedgerEntry(row.validData, row.resultText)) {
          recordVendorUsage(row.validData.vendor);
          addedCount++;
        }
      }
    });
    if (addedCount > 0) {
      renderLedgerTable();
      renderVendorDatalist();
      window.alert(addedCount + '件を索引簿に追加しました');
    } else {
      window.alert('追加できる行がありません。入力内容を確認してください');
    }
  });

  // ---------------------------------------------------------------
  // モードタブ切替
  // ---------------------------------------------------------------
  el.singleModeTab.addEventListener('click', function () {
    el.singleModeTab.classList.add('is-active');
    el.bulkModeTab.classList.remove('is-active');
    el.singleModePanel.hidden = false;
    el.bulkModePanel.hidden = true;
  });
  el.bulkModeTab.addEventListener('click', function () {
    el.bulkModeTab.classList.add('is-active');
    el.singleModeTab.classList.remove('is-active');
    el.singleModePanel.hidden = true;
    el.bulkModePanel.hidden = false;
  });

  // ---------------------------------------------------------------
  // Proアンロックモーダル
  // ---------------------------------------------------------------
  function openModal(modalEl) { modalEl.hidden = false; }
  function closeModal(modalEl) { modalEl.hidden = true; }

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!el.unlockModal.hidden) closeModal(el.unlockModal);
    if (!el.settingsModal.hidden) closeModal(el.settingsModal);
  });

  el.openUnlockModalBtn.addEventListener('click', function () {
    el.unlockCodeInput.value = '';
    el.unlockError.textContent = '';
    openModal(el.unlockModal);
  });
  el.closeUnlockModalBtn.addEventListener('click', function () { closeModal(el.unlockModal); });
  el.unlockModal.addEventListener('click', function (ev) { if (ev.target === el.unlockModal) closeModal(el.unlockModal); });

  function submitUnlock() {
    var raw = el.unlockCodeInput.value;
    if (!isValidCode(raw)) {
      el.unlockError.textContent = 'コードが正しくありません。入力内容をご確認ください';
      return;
    }
    settings.pro = true;
    settings.unlockCode = formatCode(extractPayload(raw));
    saveSettings();
    closeModal(el.unlockModal);
    applyProUI();
    renderLedgerTable();
  }
  el.unlockSubmitBtn.addEventListener('click', submitUnlock);
  el.unlockCodeInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); submitUnlock(); }
  });

  // ---------------------------------------------------------------
  // 設定モーダル(Pro)
  // ---------------------------------------------------------------
  el.openSettingsBtn.addEventListener('click', function () {
    populatePatternEditor();
    renderVendorTable();
    switchSettingsTab('pattern');
    openModal(el.settingsModal);
  });
  el.closeSettingsModalBtn.addEventListener('click', function () { closeModal(el.settingsModal); });
  el.settingsModal.addEventListener('click', function (ev) { if (ev.target === el.settingsModal) closeModal(el.settingsModal); });

  function switchSettingsTab(name) {
    var tabs = { pattern: el.tabPatternBtn, vendors: el.tabVendorsBtn, backup: el.tabBackupBtn };
    var panels = { pattern: el.patternPanel, vendors: el.vendorsPanel, backup: el.backupPanel };
    Object.keys(tabs).forEach(function (key) {
      tabs[key].classList.toggle('is-active', key === name);
      panels[key].hidden = key !== name;
    });
  }
  el.tabPatternBtn.addEventListener('click', function () { switchSettingsTab('pattern'); });
  el.tabVendorsBtn.addEventListener('click', function () { switchSettingsTab('vendors'); renderVendorTable(); });
  el.tabBackupBtn.addEventListener('click', function () { switchSettingsTab('backup'); });

  function parsePatternOrder(pattern) {
    var re = /\{(date|vendor|amount|type)\}/g;
    var tokens = [];
    var m;
    while ((m = re.exec(pattern))) tokens.push(m[1]);
    return tokens;
  }

  function populatePatternEditor() {
    var order = parsePatternOrder(settings.pattern);
    while (order.length < 4) order.push('');
    el.orderSelects.forEach(function (sel, i) {
      sel.innerHTML = '';
      var optNone = document.createElement('option');
      optNone.value = '';
      optNone.textContent = '(使わない)';
      sel.appendChild(optNone);
      Object.keys(TOKEN_LABELS).forEach(function (key) {
        var opt = document.createElement('option');
        opt.value = key;
        opt.textContent = TOKEN_LABELS[key];
        sel.appendChild(opt);
      });
      sel.value = order[i] || '';
      sel.onchange = updatePatternPreview;
    });
    el.separatorSelect.value = settings.separator;
    el.dateFormatSelect.value = settings.dateFormat;
    el.separatorSelect.onchange = updatePatternPreview;
    el.dateFormatSelect.onchange = updatePatternPreview;
    updatePatternPreview();
  }

  function currentOrderSelection() {
    return el.orderSelects.map(function (sel) { return sel.value; }).filter(function (v) { return v; });
  }

  function buildPatternFromEditor() {
    var order = currentOrderSelection();
    var sep = el.separatorSelect.value;
    return order.map(function (t) { return '{' + t + '}'; }).join(sep);
  }

  function updatePatternPreview() {
    var order = currentOrderSelection();
    el.patternError.textContent = '';
    if (order.length === 0) {
      el.patternPreview.textContent = '(トークンを1つ以上選択してください)';
      el.savePatternBtn.disabled = true;
      return;
    }
    var uniq = {};
    var dup = order.some(function (t) { if (uniq[t]) return true; uniq[t] = true; return false; });
    if (dup) {
      el.patternPreview.textContent = '(同じ項目が重複しています)';
      el.savePatternBtn.disabled = true;
      return;
    }
    el.savePatternBtn.disabled = false;
    var pattern = buildPatternFromEditor();
    var sample = {
      date: '2026-07-06', vendor: '株式会社サンプル', amount: 110000, docType: '請求書', ext: settings.defaultExt || 'pdf'
    };
    var tempSettings = { pattern: pattern, dateFormat: el.dateFormatSelect.value };
    el.patternPreview.textContent = buildFileName(sample, tempSettings);
  }

  el.savePatternBtn.addEventListener('click', function () {
    var order = currentOrderSelection();
    if (order.length === 0) {
      el.patternError.textContent = 'トークンを1つ以上選択してください';
      return;
    }
    var uniq = {};
    var dup = order.some(function (t) { if (uniq[t]) return true; uniq[t] = true; return false; });
    if (dup) {
      el.patternError.textContent = '同じ項目を複数選択することはできません';
      return;
    }
    settings.pattern = buildPatternFromEditor();
    settings.separator = el.separatorSelect.value;
    settings.dateFormat = el.dateFormatSelect.value;
    saveSettings();
    el.patternError.textContent = '';
    el.patternError.style.color = '#1a7a3a';
    el.patternError.textContent = '保存しました';
    setTimeout(function () { el.patternError.textContent = ''; el.patternError.style.color = ''; }, 2000);
    runValidation(false);
  });

  // ---------------------------------------------------------------
  // バックアップ(Pro)
  // ---------------------------------------------------------------
  el.exportBackupBtn.addEventListener('click', function () {
    var obj = { schema: 'dn_backup_v1', settings: settings, ledger: ledger, vendors: vendors };
    var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var today = new Date();
    a.href = url;
    a.download = 'dn_backup_' + today.getFullYear() + pad2(today.getMonth() + 1) + pad2(today.getDate()) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  el.importBackupInput.addEventListener('change', function () {
    var file = el.importBackupInput.files && el.importBackupInput.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(String(reader.result));
        if (obj.schema !== 'dn_backup_v1' || typeof obj.settings !== 'object' || !Array.isArray(obj.ledger) || !Array.isArray(obj.vendors)) {
          throw new Error('invalid schema');
        }
        settings = Object.assign({}, DEFAULT_SETTINGS, obj.settings);
        ledger = obj.ledger;
        vendors = obj.vendors;
        saveSettings(); saveLedger(); saveVendors();
        renderLedgerTable(); renderVendorTable(); renderVendorDatalist(); applyProUI();
        el.backupMessage.textContent = '復元しました';
      } catch (e) {
        el.backupMessage.textContent = 'ファイルの読み込みに失敗しました。バックアップJSONの形式をご確認ください';
      } finally {
        el.importBackupInput.value = '';
      }
    };
    reader.readAsText(file);
  });

  el.revertProBtn.addEventListener('click', function () {
    if (!window.confirm('Pro機能を解除して無料版に戻しますか?(索引簿・取引先マスタなどのデータは削除されません)')) return;
    settings.pro = false;
    settings.unlockCode = '';
    saveSettings();
    closeModal(el.settingsModal);
    applyProUI();
    renderLedgerTable();
  });

  // ---------------------------------------------------------------
  // Pro状態のUI反映
  // ---------------------------------------------------------------
  function applyProUI() {
    el.openUnlockModalBtn.hidden = settings.pro;
    el.openSettingsBtn.hidden = !settings.pro;
    el.ledgerFilters.hidden = !settings.pro;

    var bulkNote = document.querySelector('.pro-locked-note');
    if (bulkNote) bulkNote.hidden = settings.pro;
    el.bulkModeInner.hidden = !settings.pro;

    renderVendorDatalist();
  }

  // ---------------------------------------------------------------
  // 初期化
  // ---------------------------------------------------------------
  function init() {
    if (!storageAvailable) {
      el.storageWarningBanner.hidden = false;
      settings = DEFAULT_SETTINGS;
      el.extInput.value = settings.defaultExt;
      applyProUI();
      populatePatternEditor();
      runValidation(false);
      return;
    }

    loadSettings();
    loadLedger();
    loadVendors();

    el.extInput.value = settings.defaultExt || 'pdf';
    applyProUI();
    renderLedgerTable();
    renderVendorDatalist();
    populatePatternEditor();
    runValidation(false);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
