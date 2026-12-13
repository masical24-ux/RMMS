/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Audit.gs — Jejak Audit Sistem & Riwayat Aktivitas Pengguna
 * ============================================================================
 * Struktur header aktual AUDIT_LOG:
 * A log_id, B timestamp, C user_id, D username, E role, F module,
 * G action, H record_id, I summary, J before_json, K after_json.
 *
 * Fungsi setup di bawah hanya mengubah aturan validasi E dan I;
 * isi/riwayat audit tidak dihapus atau diubah.
 */

var RMMS_AUDIT_VALID_ROLES_ = [
  'ADMIN', 'OWNER', 'KASIR', 'OPERATOR_PRODUKSI', 'SYSTEM'
];

function normalizeAuditRole_(role) {
  var normalized = String(role || '').trim().toUpperCase();
  return RMMS_AUDIT_VALID_ROLES_.indexOf(normalized) >= 0
    ? normalized
    : 'SYSTEM';
}

/**
 * Jalankan satu kali dari editor Apps Script.
 * Memasang dropdown pada kolom ber-header "role" dan menghapus validasi
 * keliru dari kolom ber-header "summary". Header dicari secara dinamis.
 */
function setupAuditRoleValidation() {
  var sheetName =
    (typeof RMMS_CONFIG !== 'undefined' && RMMS_CONFIG.SHEETS && RMMS_CONFIG.SHEETS.AUDIT_LOG)
      ? RMMS_CONFIG.SHEETS.AUDIT_LOG
      : 'AUDIT_LOG';

  // getSheet() memakai resolver Database.gs dan fallback RMMS_SPREADSHEET_ID.
  var sheet = getSheet(sheetName);
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) throw new Error('Header AUDIT_LOG belum tersedia.');

  var headers = sheet.getRange(1, 1, 1, lastCol)
    .getDisplayValues()[0]
    .map(function (value) { return String(value || '').trim().toLowerCase(); });

  var roleCol = headers.indexOf('role') + 1;
  var summaryCol = headers.indexOf('summary') + 1;
  if (roleCol < 1) throw new Error('Header "role" tidak ditemukan pada AUDIT_LOG.');
  if (summaryCol < 1) throw new Error('Header "summary" tidak ditemukan pada AUDIT_LOG.');

  var rowCount = Math.max(sheet.getMaxRows() - 1, 1);

  // Kolom summary harus berupa teks bebas, bukan dropdown role.
  sheet.getRange(2, summaryCol, rowCount, 1).clearDataValidations();

  // Role berada di E sesuai header aktual, tidak di I.
  var roleRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(RMMS_AUDIT_VALID_ROLES_, true)
    .setAllowInvalid(false)
    .setHelpText('Pilih ADMIN, OWNER, KASIR, OPERATOR_PRODUKSI, atau SYSTEM.')
    .build();
  sheet.getRange(2, roleCol, rowCount, 1).setDataValidation(roleRule);

  SpreadsheetApp.flush();
  var message = 'Validasi AUDIT_LOG diperbaiki: role pada kolom ' + roleCol +
    ', validasi summary pada kolom ' + summaryCol + ' dihapus. Data lama tetap utuh.';
  Logger.log(message);
  return message;
}

/** Mencatat aktivitas ke sheet AUDIT_LOG. */
function writeAuditLog(userContext, module, action, recordId, summary, beforeObj, afterObj) {
  try {
    var actor = userContext || {};
    var sheetName =
      (typeof RMMS_CONFIG !== 'undefined' && RMMS_CONFIG.SHEETS && RMMS_CONFIG.SHEETS.AUDIT_LOG)
        ? RMMS_CONFIG.SHEETS.AUDIT_LOG
        : 'AUDIT_LOG';
    var timezone =
      (typeof RMMS_CONFIG !== 'undefined' && RMMS_CONFIG.TIMEZONE)
        ? RMMS_CONFIG.TIMEZONE
        : Session.getScriptTimeZone();

    var now = new Date();
    var logId = 'LOG-' + Utilities.formatDate(now, timezone, 'yyyyMMddHHmmss') +
      '-' + Math.floor(100 + Math.random() * 900);

    var logRecord = {
      log_id: logId,
      timestamp: nowDateTimeISO(),
      user_id: actor.user_id || 'SYSTEM',
      username: actor.username || 'SYSTEM',
      role: normalizeAuditRole_(actor.role),
      module: sanitizeText(module || 'SYSTEM'),
      action: sanitizeText(action || 'UNKNOWN'),
      record_id: sanitizeText(recordId || ''),
      summary: sanitizeText(summary || ''),
      before_json: beforeObj ? JSON.stringify(beforeObj).substring(0, 45000) : '{}',
      after_json: afterObj ? JSON.stringify(afterObj).substring(0, 45000) : '{}'
    };

    insertRecord(sheetName, logRecord);
  } catch (err) {
    // Kegagalan pencatatan audit tidak membatalkan transaksi utama.
    Logger.log('Gagal menulis AUDIT_LOG: ' +
      (err && err.message ? err.message : String(err)));
  }
}

/** Mengambil daftar riwayat audit log terbaru. */
function getAuditLogs(filters, userContext) {
  try {
    requirePermission(userContext, 'AUDIT_VIEW');
    var sheetName = RMMS_CONFIG.SHEETS.AUDIT_LOG || 'AUDIT_LOG';
    var records = getAllRecords(sheetName);
    var f = filters || {};

    var filtered = records.filter(function (row) {
      if (f.module && String(row.module) !== String(f.module)) return false;
      if (f.action && String(row.action) !== String(f.action)) return false;
      return true;
    });

    filtered.sort(function (a, b) {
      return String(b.timestamp).localeCompare(String(a.timestamp));
    });

    var limit = toNumber(f.limit, 200);
    if (limit > 0 && filtered.length > limit) filtered = filtered.slice(0, limit);
    return apiSuccess('Data audit log berhasil dimuat.', filtered);
  } catch (err) {
    return apiError(err.message);
  }
}
