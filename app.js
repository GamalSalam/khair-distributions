// يمكنك وضع رابط نشر Google Apps Script هنا بشكل ثابت أو إدخاله من الواجهة
const DEFAULT_API_URL = '';

let appData = null;
let currentMode = 'cases';
let currentRenderedRows = [];

// فهارس الأعمدة في ورقة "البيانات" (0-based)
const COL_ADDRESS = 4;
const COL_STATUS  = 9;
const COL_NOTES   = 13;
const COMPACT_HIDDEN_COLS = new Set([10, 11, 12]); // الدخل الشهرى، حالة جديدة\قديمة، عدد افراد الأسرة

const COMPLETED_TOKENS = ['رحمها الله', 'رحمه الله', 'تم', 'تمت', 'منتهية', 'منتهي', 'ملغاة', 'ملغي'];

// تسجيل Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  });
}

// تحميل الإعدادات المحفوظة وبدء جلب البيانات
window.addEventListener('DOMContentLoaded', () => {
  const savedUrl = localStorage.getItem('khair_api_url') || DEFAULT_API_URL;
  const savedToken = localStorage.getItem('khair_api_token') || '';

  const urlInput = document.getElementById('apiUrlInput');
  const tokenInput = document.getElementById('apiTokenInput');
  if (urlInput) urlInput.value = savedUrl;
  if (tokenInput) tokenInput.value = savedToken;

  if (savedUrl) {
    loadData();
  } else {
    document.getElementById('summaryBar').innerText = 'يرجى إدخال رابط Apps Script Web App بالأعلى ثم الضغط على "تحميل البيانات".';
  }
});

function saveAndLoad() {
  const url = document.getElementById('apiUrlInput').value.trim();
  const token = document.getElementById('apiTokenInput').value.trim();
  if (!url) {
    document.getElementById('summaryBar').innerText = 'يرجى إدخال رابط Apps Script أولاً.';
    return;
  }
  localStorage.setItem('khair_api_url', url);
  localStorage.setItem('khair_api_token', token);
  loadData();
}

async function loadData() {
  const summaryBar = document.getElementById('summaryBar');
  const baseUrl = (localStorage.getItem('khair_api_url') || DEFAULT_API_URL).trim();
  const token = (localStorage.getItem('khair_api_token') || '').trim();

  if (!baseUrl) {
    summaryBar.innerText = 'رابط الـ API غير محدد.';
    return;
  }

  summaryBar.innerText = 'جاري تحميل البيانات من الشيت...';

  try {
    const reqUrl = new URL(baseUrl);
    reqUrl.searchParams.set('format', 'json');
    if (token) reqUrl.searchParams.set('token', token);

    const res = await fetch(reqUrl.toString(), { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);

    const data = await res.json();
    if (data && data.error) {
      throw new Error(data.error);
    }

    appData = data;
    renderHelpCheckboxes(data.helpTypes || []);
    syncDependentDropdowns();
    applyPreset('sponsorship');
  } catch (err) {
    summaryBar.innerText = 'حدث خطأ أثناء التحميل: ' + err.message;
  }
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
  syncDependentDropdowns();
  applyPreset('sponsorship');
}

function renderHelpCheckboxes(types) {
  const box = document.getElementById('helpCheckboxes');
  box.innerHTML = '';
  types.forEach((t, idx) => {
    const id = 'help_' + idx;
    const lbl = document.createElement('label');
    lbl.className = 'check-item';
    lbl.htmlFor = id;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = id;
    cb.value = t;
    cb.addEventListener('change', () => renderMode(currentMode));

    const span = document.createElement('span');
    span.textContent = t;

    lbl.appendChild(cb);
    lbl.appendChild(span);
    box.appendChild(lbl);
  });
}

function getSelectedHelpTypes() {
  return Array.from(document.querySelectorAll('#helpCheckboxes input[type="checkbox"]:checked'))
    .map(cb => cb.value);
}

function applyPreset(preset) {
  const boxes = Array.from(document.querySelectorAll('#helpCheckboxes input[type="checkbox"]'));
  boxes.forEach(cb => {
    const v = cb.value;
    if (preset === 'all') cb.checked = true;
    else if (preset === 'none') cb.checked = false;
    else if (preset === 'sponsorship') cb.checked = v.includes('كفالة شهرية') || v.includes('مساعدة زواج');
    else if (preset === 'marriage') cb.checked = v.includes('مساعدة زواج');
  });
  renderMode(currentMode);
}

function isCompletedRow(row) {
  const help = String(row.helpType || '').toLowerCase();
  const notes = String(row.cells[COL_NOTES] || '').toLowerCase();
  const status = String(row.cells[5] || '').toLowerCase();
  const combined = help + ' ' + notes + ' ' + status;
  return COMPLETED_TOKENS.some(tok => combined.includes(tok.toLowerCase()));
}

document.addEventListener('DOMContentLoaded', () => {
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
});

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

function renderMode(mode) {
  currentMode = mode;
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
  document.getElementById('printTitle').innerText = 'توزيعات الخير - ' + titleText;
  document.getElementById('printMeta').innerText =
    'النوع: ' + helpSummary +
    ' | المنطقة: ' + (areaVal === 'ALL' ? 'الكل' : areaVal) +
    ' | المتبرع: ' + (donorVal === 'ALL' ? 'الكل' : donorVal) +
    ' | العدد: ' + rows.length +
    ' | الإجمالي: ' + totalAmount.toLocaleString() + ' ج';

  document.getElementById('summaryBar').innerHTML =
    '<span class="badge">' + titleText + '</span>' +
    '<span class="badge">الأنواع المختارة: ' + (selectedTypes.length || 'الكل') + '</span>' +
    '<span class="badge">عدد الحالات: ' + rows.length + '</span>' +
    '<span class="badge">الإجمالي: ' + totalAmount.toLocaleString() + ' ج</span>';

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
      html += '<td>' + (idx + 1) + '</td>';
      html += '<td>' + (r.amount ? r.amount.toLocaleString() : '') + '</td>';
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
