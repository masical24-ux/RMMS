/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Database.gs — Reusable Batch Database Engine & Transaction Lock
 * ============================================================================
 */

/**
 * Mengambil koneksi spreadsheet RMMS.
 * Web App kadang tidak memiliki active spreadsheet, sehingga gunakan ID
 * yang disimpan pada Script Properties sebagai fallback.
 */
function _dbGetSpreadsheet_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
  if (ss) return ss;

  var id = '';
  try {
    id = PropertiesService.getScriptProperties().getProperty('RMMS_SPREADSHEET_ID') || '';
  } catch (e) {}
  if (!id) {
    try {
      id = PropertiesService.getDocumentProperties().getProperty('RMMS_SPREADSHEET_ID') || '';
    } catch (e) {}
  }
  if (id) {
    try { return SpreadsheetApp.openById(id); }
    catch (e) {
      throw new Error('Database RMMS: Spreadsheet dengan RMMS_SPREADSHEET_ID tidak dapat dibuka. Periksa ID dan izin akses. Detail: ' + e.message);
    }
  }
  throw new Error('Database RMMS: Spreadsheet tidak ditemukan. Jalankan setupDatabase() dari editor Apps Script yang terikat ke Spreadsheet RMMS agar RMMS_SPREADSHEET_ID tersimpan.');
}

/**
 * Menormalisasi nama sheet. Menerima nama fisik ("PRODUCTS") atau key
 * konfigurasi ("PRODUCTS"). Sengaja tidak menebak tabel bila nilainya kosong.
 */
function _dbResolveSheetName_(sheetName, caller) {
  if (sheetName && typeof sheetName === 'object') {
    sheetName = sheetName.name || sheetName.sheetName || sheetName.sheet || '';
  }

  var raw = String(sheetName == null ? '' : sheetName).trim();
  if (!raw || raw.toLowerCase() === 'undefined' || raw.toLowerCase() === 'null') {
    var stack = '';
    try {
      stack = String(new Error().stack || '').split('\n').slice(2, 6).join(' <- ');
    } catch (e) {}

    throw new Error(
      'Database RMMS: nama sheet kosong/undefined. ' +
      'Pemanggil: ' + (caller || 'tidak diketahui') + '. ' +
      'Kirim RMMS_CONFIG.SHEETS.<NAMA_TABEL> atau nama sheet literal yang valid. ' +
      'Jejak: ' + stack
    );
  }

  var cfg = (typeof RMMS_CONFIG !== 'undefined' && RMMS_CONFIG && RMMS_CONFIG.SHEETS)
    ? RMMS_CONFIG.SHEETS : {};
  var upper = raw.toUpperCase();

  // Key konfigurasi, misalnya AUDIT_LOG, dipetakan ke nama fisik sheet.
  if (Object.prototype.hasOwnProperty.call(cfg, upper) && cfg[upper]) {
    return String(cfg[upper]).trim();
  }

  var aliases = {
    SETTING: 'SETTINGS', USER: 'USERS', SUPPLIER: 'SUPPLIERS',
    CUSTOMER: 'CUSTOMERS', PRODUCT: 'PRODUCTS', WAREHOUSE: 'WAREHOUSES',
    PURCHASE: 'PURCHASES', PURCHASE_DETAIL: 'PURCHASE_DETAILS',
    PRODUCTION_COST: 'PRODUCTION_COSTS', PRODUCTION_OUTPUT: 'PRODUCTION_OUTPUTS',
    STOCK: 'INVENTORY', LEDGER: 'STOCK_LEDGER', SALE: 'SALES',
    SALE_DETAIL: 'SALES_DETAILS', PAYMENT: 'PAYMENTS', ACCOUNT: 'CASH_BANK',
    EXPENSE: 'EXPENSES', RECEIVABLE: 'RECEIVABLES', PAYABLE: 'PAYABLES',
    AUDIT: 'AUDIT_LOG'
  };

  var key = aliases[upper] || upper;
  if (Object.prototype.hasOwnProperty.call(cfg, key) && cfg[key]) {
    return String(cfg[key]).trim();
  }

  // Nama fisik literal tetap diizinkan untuk tabel tambahan.
  return raw;
}

/** Mengambil objek Google Sheet berdasarkan nama sheet. */
function getSheet(sheetName) {
  var resolvedName = _dbResolveSheetName_(sheetName, 'getSheet');
  var ss = _dbGetSpreadsheet_();
  var sheet = ss.getSheetByName(resolvedName);
  if (!sheet) {
    throw new Error('Tabel database (sheet) "' + resolvedName + '" tidak ditemukan pada Spreadsheet RMMS. Jalankan setupDatabase() untuk membuat struktur tabel; data sheet lain tidak dihapus.');
  }
  return sheet;
}

/**
 * Membaca seluruh baris data dari sheet dalam satu operasi batch (getValues)
 * dan mengembalikannya sebagai array of objects sesuai header baris 1.
 *
 * @param {string} sheetName
 * @return {Array<Object>}
 */
function getAllRecords(sheetName) {
  sheetName = _dbResolveSheetName_(sheetName, 'getAllRecords');
  const sheet = getSheet(sheetName);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  if (lastRow <= 1 || lastCol === 0) {
    return [];
  }

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(function (h) {
    return String(h).trim();
  });

  const records = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    // Lewati baris yang benar-benar kosong
    const hasContent = row.some(function (cell) {
      return cell !== '' && cell !== null && cell !== undefined;
    });
    if (!hasContent) continue;

    const obj = { _rowIndex: r + 1 };
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      let val = row[c];
      if (val instanceof Date) {
        // Konversi objek Date ke format string konsisten
        if (key.indexOf('_at') !== -1 || key === 'timestamp' || key === 'last_login') {
          val = Utilities.formatDate(val, RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATETIME_FORMAT);
        } else {
          val = Utilities.formatDate(val, RMMS_CONFIG.TIMEZONE, RMMS_CONFIG.DATE_FORMAT);
        }
      }
      obj[key] = val;
    }
    records.push(obj);
  }

  return records;
}

/**
 * Mengambil satu record berdasarkan Primary ID unik.
 *
 * @param {string} sheetName
 * @param {string} id
 * @return {Object|null}
 */
function getRecordById(sheetName, id) {
  sheetName = _dbResolveSheetName_(sheetName, 'getRecordById');
  if (!id) return null;
  const pkField = RMMS_CONFIG.PRIMARY_KEYS[sheetName];
  if (!pkField) {
    throw new Error('Primary key belum didefinisikan untuk sheet: ' + sheetName);
  }
  const targetId = String(id).trim();
  const records = getAllRecords(sheetName);
  for (let i = 0; i < records.length; i++) {
    if (String(records[i][pkField]).trim() === targetId) {
      return records[i];
    }
  }
  return null;
}

/**
 * Menyisipkan satu record baru ke akhir sheet berdasarkan urutan header.
 *
 * @param {string} sheetName
 * @param {Object} recordObj
 * @return {Object} Record yang telah disimpan
 */
function insertRecord(sheetName, recordObj) {
  // Jangan pernah meneruskan undefined ke batchInsertRecords.
  // Untuk audit, fallback literal aman karena nama sheet fisiknya sudah baku.
  if ((sheetName === undefined || sheetName === null || String(sheetName).trim() === '') &&
      recordObj && Object.prototype.hasOwnProperty.call(recordObj, 'log_id')) {
    sheetName = 'AUDIT_LOG';
  }

  var resolvedName = _dbResolveSheetName_(sheetName, 'insertRecord');
  if (!recordObj || typeof recordObj !== 'object' || Array.isArray(recordObj)) {
    throw new Error('insertRecord: recordObj harus berupa object.');
  }
  return batchInsertRecords(resolvedName, [recordObj])[0];
}

/**
 * Menyisipkan banyak record sekaligus dalam satu operasi batch write (setValues).
 *
 * @param {string} sheetName
 * @param {Array<Object>} recordsArray
 * @return {Array<Object>}
 */
function batchInsertRecords(sheetName, recordsArray) {
  sheetName = _dbResolveSheetName_(sheetName, 'batchInsertRecords');
  if (!recordsArray || recordsArray.length === 0) return [];
  if (!Array.isArray(recordsArray)) {
    throw new Error('batchInsertRecords: recordsArray harus berupa array.');
  }

  const sheet = getSheet(sheetName);
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    throw new Error('Header belum tersedia pada sheet: ' + sheetName);
  }

  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h).trim();
  });
  if (!headers.some(function (h) { return !!h; })) {
    throw new Error('Header kosong pada sheet: ' + sheetName);
  }

  const rowsMatrix = recordsArray.map(function (obj) {
    return headers.map(function (header) {
      const val = obj[header];
      return val !== undefined && val !== null ? val : '';
    });
  });

  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, rowsMatrix.length, headers.length).setValues(rowsMatrix);
  return recordsArray;
}

/**
 * Memperbarui satu record berdasarkan Primary ID unik menggunakan batch row update.
 *
 * @param {string} sheetName
 * @param {string} id
 * @param {Object} updatesObj Properti yang akan diperbarui
 * @return {Object} Record setelah pembaruan
 */
function updateRecord(sheetName, id, updatesObj) {
  sheetName = _dbResolveSheetName_(sheetName, 'updateRecord');
  const pkField = RMMS_CONFIG.PRIMARY_KEYS[sheetName];
  if (!pkField) {
    throw new Error('Primary key belum didefinisikan untuk sheet: ' + sheetName);
  }

  const sheet = getSheet(sheetName);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  if (lastRow <= 1) {
    throw new Error('Record dengan ID "' + id + '" tidak ditemukan pada ' + sheetName);
  }

  const allValues = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = allValues[0].map(function (h) {
    return String(h).trim();
  });
  const pkColIdx = headers.indexOf(pkField);
  if (pkColIdx === -1) {
    throw new Error('Kolom primary key "' + pkField + '" tidak ditemukan pada ' + sheetName);
  }

  const targetId = String(id).trim();
  let foundRowIdx = -1;
  for (let r = 1; r < allValues.length; r++) {
    if (String(allValues[r][pkColIdx]).trim() === targetId) {
      foundRowIdx = r;
      break;
    }
  }

  if (foundRowIdx === -1) {
    throw new Error('Record dengan ID "' + id + '" tidak ditemukan pada ' + sheetName);
  }

  const updatedRow = allValues[foundRowIdx].slice();
  const resultObj = {};

  for (let c = 0; c < headers.length; c++) {
    const colName = headers[c];
    if (Object.prototype.hasOwnProperty.call(updatesObj, colName) && updatesObj[colName] !== undefined) {
      updatedRow[c] = updatesObj[colName];
    }
    resultObj[colName] = updatedRow[c];
  }

  sheet.getRange(foundRowIdx + 1, 1, 1, headers.length).setValues([updatedRow]);
  return resultObj;
}

/**
 * Menghasilkan ID transaksi unik berbasis prefix + tanggal + urutan harian + kode acak pendek.
 * Contoh: PB-20261211-0001
 *
 * @param {string} prefix Kode awalan (mis. 'PB', 'PRD', 'INV', 'PAY', 'EXP', 'LDG')
 * @param {string} sheetName Nama sheet untuk pengecekan nomor urut harian
 * @return {string}
 */
function generateTransactionId(prefix, sheetName) {
  const datePart = Utilities.formatDate(new Date(), RMMS_CONFIG.TIMEZONE, 'yyyyMMdd');
  const fullPrefix = prefix + '-' + datePart + '-';
  let nextSeq = 1;

  if (sheetName) {
    try {
      const records = getAllRecords(sheetName);
      const pkField = RMMS_CONFIG.PRIMARY_KEYS[sheetName];
      records.forEach(function (rec) {
        const recId = String(rec[pkField] || '');
        if (recId.indexOf(fullPrefix) === 0) {
          const seqPart = recId.substring(fullPrefix.length).split('-')[0];
          const num = parseInt(seqPart, 10);
          if (!isNaN(num) && num >= nextSeq) {
            nextSeq = num + 1;
          }
        }
      });
    } catch (e) {
      // Fallback jika sheet kosong
    }
  }

  const paddedSeq = ('0000' + nextSeq).slice(-4);
  return fullPrefix + paddedSeq;
}

/**
 * Mengambil seluruh pengaturan pada sheet SETTINGS sebagai key-value map.
 *
 * @return {Object}
 */
function getAllSettingsMap() {
  const records = getAllRecords(RMMS_CONFIG.SHEETS.SETTINGS);
  const map = {};
  records.forEach(function (row) {
    if (row.setting_key) {
      map[String(row.setting_key).trim()] = row.setting_value;
    }
  });
  return map;
}

/**
 * Wrapper transaksi atomik menggunakan LockService dan SpreadsheetApp.flush()
 * untuk menjamin konsistensi data pada lingkungan multi-user bersamaan.
 *
 * @param {Function} callbackFn Fungsi bisnis yang akan dieksekusi dalam kunci
 * @return {Object}
 */
function executeWithLock(callbackFn) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(RMMS_CONFIG.LOCK_TIMEOUT_MS)) {
      return apiError('Server sedang memproses transaksi lain. Silakan coba beberapa detik lagi.');
    }
    const result = callbackFn();
    SpreadsheetApp.flush();
    return result;
  } catch (err) {
    Logger.log('Transaction Error: ' + err.stack);
    return apiError(err.message || 'Gagal memproses transaksi database.');
  } finally {
    lock.releaseLock();
  }
}
