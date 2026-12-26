// انسخ هذا الكود إلى ملف WebApp.gs (أو Code.gs) في مشروع Apps Script الخاص بالشيت
// لتفعيل رمز وصول (Token) لحماية البيانات، أضف السطر التالي أو اتركه فارغاً '' للإلغاء:
const API_TOKEN = ''; // مثال: 'KHAIR_2026_SECRET'

// معرّف جدول البيانات (Spreadsheet ID) — اختياري ولكنه أنسب وأكثر أماناً.
// إذا تركته فارغاً '' سيُستخدم الجدول المرتبط بالسكربت تلقائياً (getActiveSpreadsheet).
// لنسخه: افتح الجدول ثم انسخ النص الموجود بين /d/ و /edit في الرابط:
//   https://docs.google.com/spreadsheets/d/هذا_النص_هو_المعرّف/edit
// الصقه هنا لتعمل القراءة حتى لو لم يكن السكربت مرتبطاً بالجدول بشكل مباشر.
const SPREADSHEET_ID = '';

function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};

  if (params.format === 'json') {
    // التحقق من رمز الوصول
    if (typeof API_TOKEN !== 'undefined' && API_TOKEN && params.token !== API_TOKEN) {
      return jsonpError_(params.callback, 'رمز الوصول غير صحيح أو مفقود');
    }

    let payload;
    try {
      payload = JSON.stringify(getWebAppData());
    } catch (err) {
      // أي خطأ برمجي (ورقة غير موجودة، سكربت غير مرتبط بالجدول، ...) يُعاد كـ JSONP صالح
      // بدلاً من صفحة خطأ HTML التي تتسبب في فشل تحميل JSONP بلا سبب واضح.
      const msg = (err && err.message) ? err.message : String(err);
      return jsonpError_(params.callback, 'خطأ أثناء قراءة البيانات: ' + msg);
    }

    // دعم JSONP لتجاوز مشاكل CORS على GitHub Pages
    if (params.callback) {
      return ContentService.createTextOutput(params.callback + '(' + payload + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }

    return ContentService.createTextOutput(payload)
      .setMimeType(ContentService.MimeType.JSON);
  }

  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('توزيعات الخير - استخراج الكشوف والتوقيعات')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// يبني استجابة خطأ صالحة لـ JSON أو JSONP حسب وجود callback
function jsonpError_(callback, message) {
  const errObj = JSON.stringify({ error: message });
  if (callback) {
    return ContentService.createTextOutput(callback + '(' + errObj + ')')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(errObj)
    .setMimeType(ContentService.MimeType.JSON);
}

// يحصل على الجدول بطريقة آمنة: إما بالمعرّف المحدد أو بالجدول المرتبط بالسكربت
function getSpreadsheet_() {
  if (typeof SPREADSHEET_ID !== 'undefined' && SPREADSHEET_ID) {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error(
      'لم يتم تحديد معرّف الجدول (SPREADSHEET_ID) والسكربت غير مرتبط بجدول. ' +
      'أضف SPREADSHEET_ID في أعلى الملف، أو اربط السكربت بالجدول.'
    );
  }
  return ss;
}

function normalizeHelpType_(val) {
  return String(val || '')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getWebAppData() {
  const ss = getSpreadsheet_();

  const dataSheet = ss.getSheetByName('البيانات');
  if (!dataSheet) {
    throw new Error('لم يتم العثور على ورقة باسم "البيانات". تأكد من اسم الورقة مطابق تماماً.');
  }

  const values = dataSheet.getDataRange().getDisplayValues();
  if (!values || values.length === 0) {
    throw new Error('ورقة "البيانات" فارغة.');
  }

  const headerRowIndex = 1; // الصف رقم 2 في الشيت
  const headers = values[headerRowIndex] || [];
  const rows = [];

  const areasSet = new Set();
  const donorsSet = new Set();
  const helpTypesSet = new Set();

  const COL_AMOUNT = 0; // الكفالة
  const COL_AREA = 3;   // المنطقة
  const COL_HELP = 6;   // نوع المساعدة
  const COL_DONOR = 14; // المتبرع

  for (let i = headerRowIndex + 1; i < values.length; i++) {
    const row = values[i];
    if (!row[2] && !row[1]) continue;

    const helpType = normalizeHelpType_(row[COL_HELP]);
    const area = String(row[COL_AREA] || '').trim();
    const donor = String(row[COL_DONOR] || '').trim();

    if (area) areasSet.add(area);
    if (donor) donorsSet.add(donor);
    if (helpType) helpTypesSet.add(helpType);

    rows.push({
      cells: row,
      amount: parseFloat(String(row[COL_AMOUNT] || '0').replace(/,/g, '')) || 0,
      area: area,
      donor: donor,
      helpType: helpType
    });
  }

  let monthsHeaders = [
    'شهر 7', 'شهر 8', 'شهر 9', 'شهر 10', 'شهر 11', 'شهر 12',
    'شهر 1', 'شهر 2', 'شهر 3', 'شهر 4', 'شهر 5', 'شهر 6'
  ];
  const sigSheet = ss.getSheetByName('توقيعات');
  if (sigSheet) {
    const lastCol = sigSheet.getLastColumn();
    // نحتاج على الأقل عمودين بعد العمود الثالث (الاسم/المنطقة) لتفادي خطأ النطاق
    if (lastCol >= 4) {
      const monthCols = Math.max(1, lastCol - 3);
      const sigHeaders = sigSheet.getRange(2, 4, 1, monthCols).getDisplayValues()[0];
      const filteredMonths = sigHeaders.filter(m => m && String(m).trim() !== '');
      if (filteredMonths.length > 0) monthsHeaders = filteredMonths;
    }
  }

  return {
    headers: headers,
    rows: rows,
    areas: Array.from(areasSet).sort((a, b) => a.localeCompare(b, 'ar')),
    donors: Array.from(donorsSet).sort((a, b) => a.localeCompare(b, 'ar')),
    helpTypes: Array.from(helpTypesSet).sort((a, b) => a.localeCompare(b, 'ar')),
    months: monthsHeaders
  };
}
