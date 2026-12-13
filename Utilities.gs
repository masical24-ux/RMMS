/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Utilities.gs — Fungsi Pembantu Format, Konversi, & Standar Response
 * ============================================================================
 */

/**
 * Mengembalikan objek respons API sukses yang konsisten.
 *
 * @param {string} message Pesan sukses
 * @param {*} data Payload data hasil operasi
 * @return {Object}
 */
function apiSuccess(message, data) {
  return {
    success: true,
    message: message || 'Operasi berhasil dijalankan.',
    data: data !== undefined ? data : null
  };
}

/**
 * Mengembalikan objek respons API gagal yang konsisten.
 *
 * @param {string} message Pesan kesalahan
 * @param {*} data Detail tambahan (opsional)
 * @return {Object}
 */
function apiError(message, data) {
  return {
    success: false,
    message: message || 'Terjadi kesalahan pada sistem.',
    data: data !== undefined ? data : null
  };
}

/**
 * Mengonversi nilai input menjadi angka desimal aman (default 0).
 *
 * @param {*} val Nilai input
 * @param {number} defaultVal Nilai default jika NaN
 * @return {number}
 */
function toNumber(val, defaultVal) {
  if (val === null || val === undefined || val === '') {
    return defaultVal !== undefined ? defaultVal : 0;
  }
  if (typeof val === 'number') {
    return isNaN(val) || !isFinite(val) ? (defaultVal || 0) : val;
  }
  const cleaned = String(val).replace(/[^\d.-]/g, '');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) || !isFinite(parsed) ? (defaultVal || 0) : parsed;
}

/**
 * Pembulatan nilai uang Rupiah (2 desimal internal, menghindari floating point drift).
 *
 * @param {number} amount
 * @return {number}
 */
function roundCurrency(amount) {
  return Math.round((toNumber(amount, 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Pembulatan nilai berat/kuantitas (2 desimal).
 *
 * @param {number} qty
 * @return {number}
 */
function roundWeight(qty) {
  return Math.round((toNumber(qty, 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Menghasilkan timestamp saat ini dalam format yyyy-MM-dd HH:mm:ss.
 *
 * @return {string}
 */
function nowDateTimeISO() {
  return Utilities.formatDate(new Date(), RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATETIME_FORMAT);
}

/**
 * Menghasilkan tanggal hari ini dalam format yyyy-MM-dd.
 *
 * @return {string}
 */
function todayDateISO() {
  return Utilities.formatDate(new Date(), RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATE_FORMAT);
}

/**
 * Menormalkan berbagai input tanggal (Date object atau string) ke format yyyy-MM-dd.
 *
 * @param {Date|string} inputDate
 * @return {string}
 */
function normalizeDateISO(inputDate) {
  if (!inputDate) return todayDateISO();
  if (inputDate instanceof Date) {
    return Utilities.formatDate(inputDate, RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATE_FORMAT);
  }
  const str = String(inputDate).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.substring(0, 10);
  }
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATE_FORMAT);
  }
  return todayDateISO();
}

/**
 * Menambahkan sejumlah hari ke tanggal ISO yyyy-MM-dd.
 *
 * @param {string} dateISO
 * @param {number} days
 * @return {string}
 */
function addDaysISO(dateISO, days) {
  const baseStr = normalizeDateISO(dateISO);
  const parts = baseStr.split('-');
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  d.setDate(d.getDate() + toNumber(days, 0));
  return Utilities.formatDate(d, RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATE_FORMAT);
}

/**
 * Sanitasi teks agar aman dari formula injection di Google Sheets (=, +, -, @).
 *
 * @param {*} text
 * @return {string}
 */
function sanitizeText(text) {
  if (text === null || text === undefined) return '';
  let str = String(text).trim();
  if (/^[=+\-@]/.test(str)) {
    str = "'" + str;
  }
  return str;
}

/**
 * Mengonversi kuantitas satuan input (kg, kuintal, ton, karung) ke kilogram (kg).
 *
 * @param {number} qty Kuantitas dalam satuan asal
 * @param {string} unit Satuan asal ('kg', 'kuintal', 'ton', 'karung')
 * @param {Object} productObj Objek produk (memiliki conversion_factor untuk karung)
 * @param {Object} settingsMap Map pengaturan sistem
 * @return {number} Kuantitas dalam kg
 */
function convertUnitToKg(qty, unit, productObj, settingsMap) {
  const q = toNumber(qty, 0);
  const u = String(unit || 'kg').toLowerCase().trim();

  if (u === 'kg' || u === 'kilogram') {
    return roundWeight(q);
  }
  if (u === 'kuintal' || u === 'kw') {
    const factor = settingsMap ? toNumber(settingsMap.UNIT_CONV_KUINTAL_KG, 100) : 100;
    return roundWeight(q * factor);
  }
  if (u === 'ton') {
    const factor = settingsMap ? toNumber(settingsMap.UNIT_CONV_TON_KG, 1000) : 1000;
    return roundWeight(q * factor);
  }
  if (u === 'karung' || u === 'sak') {
    const prodFactor = productObj && toNumber(productObj.conversion_factor, 0) > 0
      ? toNumber(productObj.conversion_factor, 50)
      : (settingsMap ? toNumber(settingsMap.UNIT_CONV_KARUNG_KG, 50) : 50);
    return roundWeight(q * prodFactor);
  }
  return roundWeight(q);
}

/**
 * Menghasilkan nilai boolean dari berbagai representasi string/boolean di Spreadsheet.
 *
 * @param {*} val
 * @return {boolean}
 */
function parseBoolean(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'YES' || s === 'YA';
}