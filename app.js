// رابط نشر Google Apps Script المثبت
const API_URL = 'https://script.google.com/macros/s/AKfycbyKonmhBfaqyvKopH1834veOA-A1KMbi79VoqTaen5k4-ipMAf0JrrGu1tdK2sYdC9ERA/exec';
// يجب أن يطابق API_TOKEN في WebApp.gs
const API_TOKEN = '';

let appData = null;
let currentMode = 'cases';
let currentRenderedRows = [];
let deferredInstallPrompt = null;

// فهارس الأعمدة في ورقة "البيانات" (0-based)
const COL_ADDRESS = 4;
const COL_STATUS  = 9;
const COL_NOTES   = 13;
const COMPACT_HIDDEN_COLS = new Set([10, 11, 12]); // الدخل الشهرى، حالة جديدة\قديمة، عدد افراد الأسرة

const COMPLETED_TOKENS = ['رحمها الله', 'رحمه الله', 'تم', 'تمت', 'منتهية', 'منتهي', 'ملغاة', 'ملغي'];
const RARE_HELP_TYPE_TOKENS = ['اجهزه منزليه', 'رحمها الله', 'مساعده زواج تمت'];
const DEFAULT_PAGE_TITLE = 'توزيعات الخير - تقارير PDF';
let rareTypesExpanded = false;

// تسجيل Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch((err) => {
        console.warn('SW registration failed:', err);
      });
  });
}

// إعداد زر التثبيت (PWA Install Prompt)
function isRunningStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}

function isIOSDevice() {
  return /iphone|ipad|ipod/.test(window.navigator.userAgent.toLowerCase());
}

function updateInstallButtonVisibility() {
  const btn = document.getElementById('installBtn');
  if (!btn) return;
  if (isRunningStandalone()) {
    btn.classList.add('hidden');
    return;
  }
  if (deferredInstallPrompt || isIOSDevice()) {
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  updateInstallButtonVisibility();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  updateInstallButtonVisibility();
});

async function triggerInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      deferredInstallPrompt = null;
      updateInstallButtonVisibility();
    }
    return;
  }
  if (isIOSDevice()) {
    const modal = document.getElementById('iosInstallModal');
    if (modal) modal.classList.add('open');
  }
}

function closeIosModal() {
  const modal = document.getElementById('iosInstallModal');
  if (modal) modal.classList.remove('open');
}

function closeIosModalOnBackdrop(e) {
  if (e.target.id === 'iosInstallModal') closeIosModal();
}

// متابعة حالة الاتصال بالإنترنت
function updateOnlineBanner() {
  const banner = document.getElementById('offlineBanner');
  if (!banner) return;
  banner.classList.toggle('hidden', navigator.onLine);
}

window.addEventListener('online', updateOnlineBanner);
window.addEventListener('offline', updateOnlineBanner);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    closeIosModal();
  }
});

window.addEventListener('beforeprint', () => {
  document.title = buildExportFilename();
});

window.addEventListener('afterprint', () => {
  document.title = DEFAULT_PAGE_TITLE;
});

window.addEventListener('DOMContentLoaded', () => {
  updateInstallButtonVisibility();
  updateOnlineBanner();

  document.getElementById('areaFilter').addEventListener('change', () => {
    syncDependentDropdowns();
    renderMode(currentMode);
  });
  document.getElementById('donorFilter').addEventListener('change', () => {
    syncDependentDropdowns();
    renderMode(currentMode);
  });
  document.getElementById('hideCompleted').addEventListener('change', () => {
    syncDependentDropdowns();
    renderMode(currentMode);
  });
  document.getElementById('showExtraCols').addEventListener('change', () => renderMode(currentMode));
  document.getElementById('searchInput').addEventListener('input', () => renderMode(currentMode));

  loadData();
});

function renderLoadingSkeleton() {
  const outputArea = document.getElementById('outputArea');
  if (!outputArea) return;
  let rowsHtml = '<div class="skeleton-wrap" aria-label="جاري التحميل">';
  for (let i = 0; i < 6; i++) {
    rowsHtml +=
      '<div class="skeleton-row">' +
        '<div class="skeleton-bar"></div>' +
        '<div class="skeleton-bar"></div>' +
        '<div class="skeleton-bar"></div>' +
        '<div class="skeleton-bar"></div>' +
        '<div class="skeleton-bar"></div>' +
        '<div class="skeleton-bar"></div>' +
      '</div>';
  }
  rowsHtml += '</div>';
  outputArea.innerHTML = rowsHtml;
}

function handleLoadedData(data) {
  if (!data || data.error) {
    document.getElementById('summaryBar').innerHTML =
      '<div class="summary-error">حدث خطأ أثناء التحميل: ' +
      escapeHtml((data && data.error) || 'استجابة غير صالحة') +
      '</div>';
    document.getElementById('outputArea').innerHTML = '';
    return;
  }

  appData = data;
  renderHelpCheckboxes(data.helpTypes || []);
  syncDependentDropdowns();
  applyPreset('sponsorship');
}

function loadData() {
  const summaryBar = document.getElementById('summaryBar');
  if (!API_URL) {
    summaryBar.innerHTML = '<div class="summary-error">رابط الـ API غير محدد.</div>';
    return;
  }

  summaryBar.innerHTML = '<span class="summary-loading">جاري تحميل البيانات من الشيت...</span>';
  renderLoadingSkeleton();

  const cbName = 'khairJsonpCb_' + Date.now() + '_' + Math.floor(Math.random() * 1000);

  // رابط للتجربة اليدوية في المتصفح (callback ثابت قابل للنسخ)
  const debugUrl = new URL(API_URL);
  debugUrl.searchParams.set('format', 'json');
  debugUrl.searchParams.set('callback', 'testCb');
  if (API_TOKEN) debugUrl.searchParams.set('token', API_TOKEN);

  const reqUrl = new URL(API_URL);
  reqUrl.searchParams.set('format', 'json');
  reqUrl.searchParams.set('callback', cbName);
  reqUrl.searchParams.set('_ts', Date.now());
  if (API_TOKEN) reqUrl.searchParams.set('token', API_TOKEN);

  const script = document.createElement('script');
  let finished = false;

  const cleanup = () => {
    finished = true;
    delete window[cbName];
    if (script.parentNode) script.parentNode.removeChild(script);
  };

  const timer = setTimeout(() => {
    if (finished) return;
    cleanup();
    summaryBar.innerHTML =
      '<div class="summary-error">' +
      'انتهت مهلة الاتصال بـ Apps Script (أكثر من 25 ثانية).<br>' +
      'تأكد من نشر نسخة جديدة وبصلاحية <b>Anyone</b>، وأن الجدول ليس ثقيلاً جداً.' +
      '</div>';
    document.getElementById('outputArea').innerHTML = '';
  }, 25000);

  window[cbName] = (data) => {
    clearTimeout(timer);
    cleanup();
    handleLoadedData(data);
  };

  script.onerror = () => {
    clearTimeout(timer);
    cleanup();
    console.error('JSONP failed for:', reqUrl.toString());
    summaryBar.innerHTML =
      '<div class="summary-error">' +
      'تعذر تحميل البيانات من Apps Script.<br>' +
      'افتح الرابط التالي في المتصفح للتحقق من الاستجابة:<br>' +
      '<span dir="ltr" style="display:inline-block;max-width:100%;word-break:break-all;margin:6px 0;color:#123B96;font-size:12.5px;">' +
      escapeHtml(debugUrl.toString()) + '</span><br>' +
      'الأسباب الشائعة:<br>' +
      '• لم يتم نشر النسخة بصلاحية <b>Anyone</b> (في منصة Apps Script: Who has access = Anyone).<br>' +
      '• الرابط يتطلب تسجيل الدخول، أو أنت فتحت نسخة قديمة من النشر.<br>' +
      '• السكربت غير مرتبط بالجدول الصحيح أو اسم الورقة "البيانات" غير مطابق.<br>' +
      'ملاحظة: بعد تعديل WebApp.gs يجب إنشاء <b>نشر جديد</b> (New deployment) واستخدام رابطه.' +
      '</div>';
    document.getElementById('outputArea').innerHTML = '';
  };

  script.src = reqUrl.toString();
  document.body.appendChild(script);
}

function getActiveRowsForDropdowns() {
  if (!appData) return [];
  const hideCompleted = document.getElementById('hideCompleted').checked;
  return appData.rows.filter(r => !(hideCompleted && isCompletedRow(r)));
}

function syncDependentDropdowns() {
  if (!appData) return;
  const areaSel = document.getElementById('areaFilter');
  const donorSel = document.getElementById('donorFilter');
  const prevArea = areaSel.value || 'ALL';
  const prevDonor = donorSel.value || 'ALL';

  const pool = getActiveRowsForDropdowns();

  const validDonors = Array.from(new Set(
    pool
      .filter(r => prevArea === 'ALL' || r.area === prevArea)
      .map(r => r.donor)
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'ar'));

  const nextDonor = (prevDonor !== 'ALL' && validDonors.includes(prevDonor)) ? prevDonor : 'ALL';

  const validAreas = Array.from(new Set(
    pool
      .filter(r => nextDonor === 'ALL' || r.donor === nextDonor)
      .map(r => r.area)
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b, 'ar'));

  const nextArea = (prevArea !== 'ALL' && validAreas.includes(prevArea)) ? prevArea : 'ALL';

  rebuildSelect(areaSel, 'الكل (جميع المناطق)', validAreas, nextArea);
  rebuildSelect(donorSel, 'الكل (جميع المتبرعين)', validDonors, nextDonor);
}

function rebuildSelect(sel, allLabel, items, selectedValue) {
  sel.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'ALL';
  allOpt.textContent = allLabel;
  sel.appendChild(allOpt);

  items.forEach(item => {
    const opt = document.createElement('option');
    opt.value = item;
    opt.textContent = item;
    sel.appendChild(opt);
  });
  sel.value = selectedValue;
}

function resetFilters() {
  document.getElementById('areaFilter').value = 'ALL';
  document.getElementById('donorFilter').value = 'ALL';
  document.getElementById('searchInput').value = '';
  document.getElementById('hideCompleted').checked = true;
  rareTypesExpanded = false;
  syncDependentDropdowns();
  applyPreset('sponsorship');
}

function normalizeArabicText(str) {
  return String(str || '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isRareHelpType(typeLabel) {
  const norm = normalizeArabicText(typeLabel)
    .replace(/[()[\]{}\-–—،,.:;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return RARE_HELP_TYPE_TOKENS.some(tok => norm.includes(tok));
}

function getAllHelpCheckboxes() {
  return Array.from(document.querySelectorAll('#helpCheckboxes input[type="checkbox"], #secondaryHelpCheckboxes input[type="checkbox"]'));
}

function updateRareToggleLabel() {
  const btn = document.getElementById('rareToggleBtn');
  const label = document.getElementById('rareToggleLabel');
  const secBox = document.getElementById('secondaryHelpCheckboxes');
  if (!btn || !label || !secBox) return;

  const rareInputs = Array.from(secBox.querySelectorAll('input[type="checkbox"]'));
  const checkedCount = rareInputs.filter(cb => cb.checked).length;
  const baseText = rareTypesExpanded
    ? 'إخفاء الأنواع الأقل استخداماً'
    : 'عرض الأنواع الأقل استخداماً';

  const meta = checkedCount > 0
    ? ' (' + rareInputs.length + ' · محدد ' + checkedCount + ')'
    : ' (' + rareInputs.length + ')';

  label.textContent = baseText + meta;
  btn.setAttribute('aria-expanded', rareTypesExpanded ? 'true' : 'false');
  secBox.classList.toggle('hidden', !rareTypesExpanded);
}

function toggleRareHelpTypes() {
  rareTypesExpanded = !rareTypesExpanded;
  updateRareToggleLabel();
}

function createHelpCheckboxItem(t, id) {
  const lbl = document.createElement('label');
  lbl.className = 'check-item';
  lbl.htmlFor = id;

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.id = id;
  cb.value = t;
  cb.addEventListener('change', () => {
    updateRareToggleLabel();
    renderMode(currentMode);
  });

  const span = document.createElement('span');
  span.textContent = t;

  lbl.appendChild(cb);
  lbl.appendChild(span);
  return lbl;
}

function renderHelpCheckboxes(types) {
  const primaryBox = document.getElementById('helpCheckboxes');
  const secondaryBox = document.getElementById('secondaryHelpCheckboxes');
  const rareWrap = document.getElementById('rareTypesWrap');
  primaryBox.innerHTML = '';
  secondaryBox.innerHTML = '';

  let rareCount = 0;
  types.forEach((t, idx) => {
    const item = createHelpCheckboxItem(t, 'help_' + idx);
    if (isRareHelpType(t)) {
      secondaryBox.appendChild(item);
      rareCount++;
    } else {
      primaryBox.appendChild(item);
    }
  });

  rareTypesExpanded = false;
  if (rareWrap) {
    rareWrap.classList.toggle('hidden', rareCount === 0);
  }
  updateRareToggleLabel();
}

function getSelectedHelpTypes() {
  return getAllHelpCheckboxes()
    .filter(cb => cb.checked)
    .map(cb => cb.value);
}

function applyPreset(preset) {
  const boxes = getAllHelpCheckboxes();
  boxes.forEach(cb => {
    const v = cb.value;
    if (preset === 'all') cb.checked = true;
    else if (preset === 'none') cb.checked = false;
    else if (preset === 'sponsorship') {
      cb.checked = !isRareHelpType(v) && (v.includes('كفالة شهرية') || v.includes('مساعدة زواج'));
    } else if (preset === 'marriage') {
      cb.checked = !isRareHelpType(v) && v.includes('مساعدة زواج');
    }
  });
  updateRareToggleLabel();
  renderMode(currentMode);
}

function sanitizeFilenamePart(str) {
  return String(str || '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildExportFilename() {
  const areaSel = document.getElementById('areaFilter');
  const donorSel = document.getElementById('donorFilter');
  const areaVal = areaSel ? areaSel.value : 'ALL';
  const donorVal = donorSel ? donorSel.value : 'ALL';
  const modeLabel = currentMode === 'cases' ? 'كشف الحالات' : 'كشف التوقيعات';

  const parts = [];
  if (areaVal && areaVal !== 'ALL') parts.push(sanitizeFilenamePart(areaVal));
  if (donorVal && donorVal !== 'ALL') parts.push(sanitizeFilenamePart(donorVal));

  if (parts.length > 0) {
    return parts.join(' - ') + ' - ' + modeLabel;
  }
  return 'توزيعات الخير - ' + modeLabel;
}

function printReport() {
  document.title = buildExportFilename();
  window.print();
}

function isCompletedRow(row) {
  const help = String(row.helpType || '').toLowerCase();
  const notes = String(row.cells[COL_NOTES] || '').toLowerCase();
  const status = String(row.cells[5] || '').toLowerCase();
  const combined = help + ' ' + notes + ' ' + status;
  return COMPLETED_TOKENS.some(tok => combined.includes(tok.toLowerCase()));
}

function getFilteredRows() {
  if (!appData) return [];
  const areaVal = document.getElementById('areaFilter').value;
  const donorVal = document.getElementById('donorFilter').value;
  const selectedTypes = getSelectedHelpTypes();
  const hideCompleted = document.getElementById('hideCompleted').checked;
  const searchVal = document.getElementById('searchInput').value.trim().toLowerCase();

  return appData.rows.filter(r => {
    if (hideCompleted && isCompletedRow(r)) return false;

    if (selectedTypes.length > 0) {
      if (!selectedTypes.includes(r.helpType)) return false;
    } else if (currentMode === 'signatures') {
      return false;
    }

    if (currentMode === 'signatures' && !r.helpType.includes('كفالة شهرية')) {
      return false;
    }

    if (areaVal !== 'ALL' && r.area !== areaVal) return false;
    if (donorVal !== 'ALL' && r.donor !== donorVal) return false;
    if (searchVal && !r.cells.join(' ').toLowerCase().includes(searchVal)) return false;
    return true;
  });
}

function getColClass(colIdx) {
  if (colIdx === COL_ADDRESS) return 'col-address';
  if (colIdx === COL_STATUS)  return 'col-status';
  if (colIdx === COL_NOTES)   return 'col-notes';
  return '';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function syncModeButtons(mode) {
  const casesBtn = document.getElementById('btnModeCases');
  const sigBtn = document.getElementById('btnModeSig');
  if (casesBtn) {
    casesBtn.classList.toggle('is-active', mode === 'cases');
    casesBtn.setAttribute('aria-selected', mode === 'cases' ? 'true' : 'false');
  }
  if (sigBtn) {
    sigBtn.classList.toggle('is-active', mode === 'signatures');
    sigBtn.setAttribute('aria-selected', mode === 'signatures' ? 'true' : 'false');
  }
}

function renderMode(mode) {
  currentMode = mode;
  syncModeButtons(mode);
  if (!appData) return;

  const rows = getFilteredRows();
  currentRenderedRows = rows;

  const totalAmount = rows.reduce((sum, r) => sum + r.amount, 0);
  const areaVal = document.getElementById('areaFilter').value;
  const donorVal = document.getElementById('donorFilter').value;
  const selectedTypes = getSelectedHelpTypes();
  const showExtra = document.getElementById('showExtraCols').checked;
  const helpSummary = selectedTypes.length ? selectedTypes.join(' ، ') : (mode === 'cases' ? 'الكل' : 'لا يوجد');

  const titleText = mode === 'cases' ? 'كشف بيانات الحالات' : 'كشف التوقيعات الشهري';
  document.getElementById('printTitle').innerText = 'توزيعات الخير — ' + titleText;
  document.getElementById('printMeta').innerText =
    'النوع: ' + helpSummary +
    ' | المنطقة: ' + (areaVal === 'ALL' ? 'الكل' : areaVal) +
    ' | المتبرع: ' + (donorVal === 'ALL' ? 'الكل' : donorVal) +
    ' | العدد: ' + rows.length +
    ' | الإجمالي: ' + totalAmount.toLocaleString() + ' ج';

  document.getElementById('summaryBar').innerHTML =
    '<div class="summary-item"><span class="summary-label">الكشف</span><span class="summary-val is-accent">' + titleText + '</span></div>' +
    '<span class="summary-divider" aria-hidden="true"></span>' +
    '<div class="summary-item"><span class="summary-label">الأنواع المختارة</span><span class="summary-val">' + (selectedTypes.length || 'الكل') + '</span></div>' +
    '<span class="summary-divider" aria-hidden="true"></span>' +
    '<div class="summary-item"><span class="summary-label">عدد الحالات</span><span class="summary-val">' + rows.length.toLocaleString() + '</span></div>' +
    '<span class="summary-divider" aria-hidden="true"></span>' +
    '<div class="summary-item"><span class="summary-label">الإجمالي</span><span class="summary-val is-accent">' + totalAmount.toLocaleString() + ' ج</span></div>';

  if (rows.length === 0) {
    document.getElementById('outputArea').innerHTML =
      '<div class="empty-state">' +
        '<h3>لا توجد حالات مطابقة للفلاتر الحالية</h3>' +
        '<p>جرّب تعديل البحث أو اختيار أنواع مساعدة أخرى لعرض البيانات.</p>' +
        '<button type="button" class="btn-subtle" onclick="resetFilters()">إعادة ضبط الفلاتر</button>' +
      '</div>';
    return;
  }

  let html = '<table><thead><tr>';

  if (mode === 'cases') {
    const visibleColIndices = [];
    appData.headers.forEach((h, idx) => {
      if (!showExtra && COMPACT_HIDDEN_COLS.has(idx)) return;
      visibleColIndices.push(idx);
      html += '<th class="' + getColClass(idx) + '">' + escapeHtml(h) + '</th>';
    });
    html += '<th class="col-action">تفاصيل</th></tr></thead><tbody>';

    rows.forEach((r, rowIdx) => {
      html += '<tr>';
      visibleColIndices.forEach(colIdx => {
        const val = r.cells[colIdx] || '';
        const cls = getColClass(colIdx);
        const needsClamp = (colIdx === COL_ADDRESS || colIdx === COL_STATUS || colIdx === COL_NOTES);
        const content = needsClamp
          ? '<div class="clamp-2">' + escapeHtml(val) + '</div>'
          : escapeHtml(val);
        html += '<td class="' + cls + '">' + content + '</td>';
      });
      html += '<td class="col-action"><button type="button" class="more-btn" onclick="openDetail(' + rowIdx + ')">مزيد</button></td>';
      html += '</tr>';
    });
  } else {
    html += '<th>م</th><th>المبلغ</th><th>الاسم</th><th>المنطقة</th>';
    appData.months.forEach(m => { html += '<th>' + escapeHtml(m) + '</th>'; });
    html += '</tr></thead><tbody>';
    rows.forEach((r, idx) => {
      html += '<tr>';
      html += '<td class="num-cell">' + (idx + 1) + '</td>';
      html += '<td class="num-cell">' + (r.amount ? r.amount.toLocaleString() : '') + '</td>';
      html += '<td style="white-space:nowrap;">' + escapeHtml(r.cells[2] || '') + '</td>';
      html += '<td>' + escapeHtml(r.area || '') + '</td>';
      appData.months.forEach(() => { html += '<td class="sig-cell"></td>'; });
      html += '</tr>';
    });
  }

  html += '</tbody></table>';
  document.getElementById('outputArea').innerHTML = html;
}

function openDetail(rowIdx) {
  const row = currentRenderedRows[rowIdx];
  if (!row || !appData) return;

  document.getElementById('modalTitle').innerText = 'تفاصيل الحالة: ' + (row.cells[2] || '');
  const body = document.getElementById('modalBody');
  body.innerHTML = '';

  appData.headers.forEach((h, idx) => {
    const val = row.cells[idx] || '—';
    const div = document.createElement('div');
    const isLong = (idx === COL_ADDRESS || idx === COL_STATUS || idx === COL_NOTES);
    div.className = 'detail-item' + (isLong ? ' full' : '');
    div.innerHTML =
      '<div class="detail-key">' + escapeHtml(h || ('عمود ' + (idx + 1))) + '</div>' +
      '<div class="detail-val">' + escapeHtml(val) + '</div>';
    body.appendChild(div);
  });

  document.getElementById('detailModal').classList.add('open');
}

function closeModal() {
  document.getElementById('detailModal').classList.remove('open');
}
function closeModalOnBackdrop(e) {
  if (e.target.id === 'detailModal') closeModal();
}
