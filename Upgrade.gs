/**
 * RMMS SAFE UPGRADE LAYER
 * Kompatibilitas API, pemeriksaan kesehatan database, dan normalisasi payload lama.
 * Tidak menghapus sheet, baris, atau kolom yang sudah ada.
 */
/**
 * Ambil spreadsheet RMMS untuk konteks Web App. getActiveSpreadsheet()
 * tidak selalu tersedia saat Web App berjalan; gunakan ID yang disimpan
 * ketika setupDatabase() dijalankan dari spreadsheet terikat.
 */
function _rmmsGetSpreadsheet_() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  var id = PropertiesService.getScriptProperties().getProperty('RMMS_SPREADSHEET_ID');
  if (!id) {
    throw new Error('ID database RMMS belum tersimpan. Buka Apps Script dari Spreadsheet RMMS, lalu jalankan setupDatabase() satu kali.');
  }
  return SpreadsheetApp.openById(id);
}

function _rmmsNormalizeLegacyPurchase_(p) {
  p = p || {};
  var method = String(p.paymentMethod || p.payment_method || 'TUNAI').toUpperCase();
  var accountId = p.accountId || p.account_id || (method === 'TRANSFER' ? 'ACC-BANK-BRI' : 'ACC-KAS-TUNAI');
  var item = {
    product_id: p.productId || p.product_id,
    bruto_kg: toNumber(p.bruto, p.bruto_kg || 0),
    tara_kg: toNumber(p.tara, p.tara_kg || 0),
    moisture_percent: toNumber(p.moisture, p.moisture_percent || 0),
    price_per_kg: toNumber(p.pricePerKg, p.price_per_kg || 0),
    deduction_amount: toNumber(p.qualityDeduction, p.deduction_amount || 0),
    grain_variety: p.grainVariety || p.grain_variety || ''
  };
  var out = {
    purchase_date: p.date || p.purchase_date || todayDateISO(),
    supplier_id: p.supplierId || p.supplier_id,
    warehouse_id: p.warehouseId || p.warehouse_id,
    transport_cost: toNumber(p.transportCost, p.transport_cost || 0),
    unloading_cost: toNumber(p.unloadingCost, p.unloading_cost || 0),
    payment_method: method,
    account_id: method === 'KREDIT' ? '' : accountId,
    paid_amount: toNumber(p.paidAmount, p.paid_amount || 0),
    notes: p.note || p.notes || '',
    items: [item]
  };
  if (method === 'KREDIT') out.account_id = '';
  return out;
}

function rmmsHealthCheck() {
  try {
    var ss = _rmmsGetSpreadsheet_();
    var schema = _getDatabaseSchema_();
    var report = [];
    var missing = [];
    schema.forEach(function(def) {
      var sh = ss.getSheetByName(def.name);
      if (!sh) {
        missing.push(def.name);
        report.push({sheet:def.name, exists:false, rows:0, columns:0, missingHeaders:def.columns.map(function(c){return c.name;})});
        return;
      }
      var actual = sh.getLastColumn() ? sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0].map(String) : [];
      var expected = def.columns.map(function(c){return c.name;});
      var missingHeaders = expected.filter(function(h){return actual.indexOf(h) < 0;});
      report.push({sheet:def.name, exists:true, rows:Math.max(0,sh.getLastRow()-1), columns:sh.getLastColumn(), missingHeaders:missingHeaders});
      if (missingHeaders.length) missing.push(def.name + ' [kolom: ' + missingHeaders.join(', ') + ']');
    });
    return apiSuccess('Pemeriksaan kesehatan database selesai.', {
      spreadsheetId:ss.getId(), spreadsheetName:ss.getName(), timezone:ss.getSpreadsheetTimeZone(),
      expectedSheets:schema.length, existingSheets:report.filter(function(x){return x.exists;}).length,
      healthy:missing.length===0, issues:missing, tables:report
    });
  } catch (e) { return apiError('Health check gagal: ' + e.message); }
}

/**
 * Upgrade skema aman: membuat tabel/kolom yang belum ada dengan mekanisme
 * idempotent bawaan, lalu memverifikasi hasil. Tidak menjalankan resetDemoData.
 */
function rmmsSafeUpgrade() {
  var result = setupDatabase();
  if (!result || !result.success) return result || apiError('Setup database tidak mengembalikan hasil.');
  if (typeof upgradeDatabaseForTahap4 === 'function') {
    var v2 = upgradeDatabaseForTahap4();
    if (!v2 || !v2.success) return v2 || apiError('Upgrade modul tambahan gagal.');
  }
  return rmmsHealthCheck();
}

/**
 * Catatan arsitektur: implementasi tunggal rmmsGetUiState() dan
 * rmmsSaveUiState() berada di code.gs dan menggunakan sheet RMMS_UI_STATE.
 * Jangan mendefinisikan ulang kedua nama fungsi tersebut pada file lain.
 */
