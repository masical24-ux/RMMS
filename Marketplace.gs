/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * Modul: Marketplace.gs (Omnichannel Marketplace Integration & Settlement)
 * Deskripsi: Mengelola pesanan Shopee, Tokopedia, TikTok Shop, dan Lazada,
 *            perhitungan komisi admin, pemotongan stok, snapshot HPP,
 *            pencairan dana (settlement), impor massal CSV/Excel, dan void.
 * ============================================================================
 */

var MP_SHEET_NAME = 'MARKETPLACE_ORDERS';

var MP_HEADERS = [
  'ORDER_ID',
  'TIMESTAMP',
  'ORDER_DATE',
  'CHANNEL',
  'MP_ORDER_NO',
  'CUSTOMER_NAME',
  'PRODUCT_ID',
  'PRODUCT_NAME',
  'WAREHOUSE_ID',
  'QTY_KG',
  'UNIT_PRICE',
  'GROSS_AMOUNT',
  'ADMIN_FEE_PCT',
  'ADMIN_FEE_AMOUNT',
  'NET_PAYOUT',
  'HPP_UNIT',
  'HPP_TOTAL',
  'GROSS_PROFIT',
  'ORDER_STATUS',
  'SETTLEMENT_STATUS',
  'CASH_ACCOUNT_ID',
  'NOTES',
  'CREATED_BY'
];

/**
 * Memastikan sheet MARKETPLACE_ORDERS tersedia dengan format standar RMMS (idempotent).
 */
function ensureMarketplaceSheet() {
  var ss = _mpGetSpreadsheetContext();
  var sheet = ss.getSheetByName(MP_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(MP_SHEET_NAME);
    sheet.getRange(1, 1, 1, MP_HEADERS.length).setValues([MP_HEADERS]);
    var headerRange = sheet.getRange(1, 1, 1, MP_HEADERS.length);
    headerRange
      .setBackground('#065F46')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, MP_HEADERS.length).createFilter();

    // Format kolom standar
    sheet.getRange('B2:B1000').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    sheet.getRange('C2:C1000').setNumberFormat('yyyy-mm-dd');
    sheet.getRange('J2:J1000').setNumberFormat('#,##0.00');
    sheet.getRange('K2:L1000').setNumberFormat('"Rp"#,##0');
    sheet.getRange('M2:M1000').setNumberFormat('0.00"%"');
    sheet.getRange('N2:R1000').setNumberFormat('"Rp"#,##0');
  }
  return sheet;
}

/**
 * Mengambil daftar pesanan marketplace beserta ringkasan KPI.
 */
function getMarketplaceOrders(filters) {
  try {
    var sheet = ensureMarketplaceSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return {
        success: true,
        message: 'Belum ada transaksi marketplace',
        data: {
          orders: [],
          summary: {
            orderCount: 0,
            totalGross: 0,
            totalAdminFee: 0,
            totalNetPayout: 0,
            totalGrossProfit: 0,
            pendingCount: 0,
            pendingAmount: 0
          }
        }
      };
    }

    var values = sheet.getRange(2, 1, lastRow - 1, MP_HEADERS.length).getValues();
    var f = filters || {};
    var startDate = f.startDate ? String(f.startDate).slice(0, 10) : '';
    var endDate = f.endDate ? String(f.endDate).slice(0, 10) : '';
    var channel = f.channel ? String(f.channel).toUpperCase() : 'ALL';
    var status = f.status ? String(f.status).toUpperCase() : 'ALL';
    var q = f.q ? String(f.q).toLowerCase().trim() : '';

    var orders = [];
    var summary = {
      orderCount: 0,
      totalGross: 0,
      totalAdminFee: 0,
      totalNetPayout: 0,
      totalGrossProfit: 0,
      pendingCount: 0,
      pendingAmount: 0
    };

    for (var i = 0; i < values.length; i++) {
      var r = values[i];
      if (!r[0]) continue;

      var orderDateStr = _mpFormatDateYMD(r[2]);
      var rowChannel = String(r[3] || '').toUpperCase();
      var rowOrderStatus = String(r[18] || 'COMPLETED').toUpperCase();
      var rowSettlement = String(r[19] || 'PENDING').toUpperCase();

      if (startDate && orderDateStr < startDate) continue;
      if (endDate && orderDateStr > endDate) continue;
      if (channel !== 'ALL' && rowChannel !== channel) continue;
      if (status !== 'ALL' && rowOrderStatus !== status && rowSettlement !== status) continue;

      if (q) {
        var hay = [r[0], r[3], r[4], r[5], r[7], r[21]].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }

      var item = {
        orderId: String(r[0]),
        timestamp: r[1] instanceof Date ? r[1].toISOString() : String(r[1]),
        orderDate: orderDateStr,
        channel: rowChannel,
        mpOrderNo: String(r[4] || ''),
        customerName: String(r[5] || ''),
        productId: String(r[6] || ''),
        productName: String(r[7] || ''),
        warehouseId: String(r[8] || 'WH-01'),
        qtyKg: Number(r[9]) || 0,
        unitPrice: Number(r[10]) || 0,
        grossAmount: Number(r[11]) || 0,
        adminFeePct: Number(r[12]) || 0,
        adminFeeAmount: Number(r[13]) || 0,
        netPayout: Number(r[14]) || 0,
        hppUnit: Number(r[15]) || 0,
        hppTotal: Number(r[16]) || 0,
        grossProfit: Number(r[17]) || 0,
        orderStatus: rowOrderStatus,
        settlementStatus: rowSettlement,
        cashAccountId: String(r[20] || 'CASH-02'),
        notes: String(r[21] || ''),
        createdBy: String(r[22] || 'system')
      };

      orders.push(item);

      if (rowOrderStatus !== 'VOID') {
        summary.orderCount++;
        summary.totalGross += item.grossAmount;
        summary.totalAdminFee += item.adminFeeAmount;
        summary.totalNetPayout += item.netPayout;
        summary.totalGrossProfit += item.grossProfit;
        if (rowSettlement === 'PENDING') {
          summary.pendingCount++;
          summary.pendingAmount += item.netPayout;
        }
      }
    }

    orders.sort(function (a, b) {
      return a.orderDate < b.orderDate ? 1 : a.orderDate > b.orderDate ? -1 : 0;
    });

    return {
      success: true,
      message: 'Data pesanan marketplace berhasil dimuat',
      data: {
        orders: orders,
        summary: summary
      }
    };
  } catch (err) {
    return {
      success: false,
      message: 'Gagal memuat data marketplace: ' + err.message,
      data: null
    };
  }
}

/**
 * Menyimpan transaksi pesanan marketplace baru secara atomik:
 * 1. Validasi stok gudang agar tidak minus
 * 2. Kunci snapshot HPP per kg saat transaksi
 * 3. Kurangi stok produk & catat di STOCK_LEDGER
 * 4. Catat komisi admin marketplace di EXPENSES
 * 5. Catat mutasi ke CASH_BANK (jika SETTLED) atau RECEIVABLES (jika PENDING)
 * 6. Catat jejak audit ke AUDIT_LOG
 */
function createMarketplaceOrder(payload, currentUser) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return {
      success: false,
      message: 'Sistem sedang memproses transaksi lain. Silakan coba beberapa saat lagi.',
      data: null
    };
  }

  try {
    var ss = _mpGetSpreadsheetContext();
    var mpSheet = ensureMarketplaceSheet();

    var channel = String(payload.channel || '').toUpperCase().trim();
    var validChannels = ['SHOPEE', 'TOKOPEDIA', 'TIKTOK', 'LAZADA'];
    if (validChannels.indexOf(channel) === -1) {
      throw new Error('Channel marketplace tidak valid. Pilih: SHOPEE, TOKOPEDIA, TIKTOK, atau LAZADA.');
    }

    var productId = String(payload.productId || '').trim();
    var warehouseId = String(payload.warehouseId || 'WH-01').trim();
    var qtyKg = Number(payload.qtyKg) || 0;
    var unitPrice = Number(payload.unitPrice) || 0;
    var adminFeePct = payload.adminFeePct !== undefined ? Number(payload.adminFeePct) : _mpGetDefaultFee(ss, channel);
    var orderDate = payload.orderDate ? String(payload.orderDate).slice(0, 10) : _mpFormatDateYMD(new Date());
    var mpOrderNo = String(payload.mpOrderNo || '').trim();
    var customerName = String(payload.customerName || ('Pembeli ' + channel)).trim();
    var settlementStatus = String(payload.settlementStatus || 'PENDING').toUpperCase();
    var cashAccountId = String(payload.cashAccountId || 'CASH-02').trim();
    var notes = String(payload.notes || '').trim();
    var actor = (currentUser && currentUser.username) ? currentUser.username : 'system';

    if (!productId) throw new Error('Produk wajib dipilih.');
    if (qtyKg <= 0) throw new Error('Jumlah penjualan (kg) harus lebih dari 0.');
    if (unitPrice <= 0) throw new Error('Harga jual per kg harus lebih dari 0.');
    if (adminFeePct < 0 || adminFeePct > 100) throw new Error('Persentase biaya admin harus antara 0% - 100%.');

    // Cek duplikasi nomor pesanan marketplace jika diisi
    if (mpOrderNo) {
      var existingLast = mpSheet.getLastRow();
      if (existingLast >= 2) {
        var existingRows = mpSheet.getRange(2, 4, existingLast - 1, 16).getValues();
        for (var e = 0; e < existingRows.length; e++) {
          if (
            String(existingRows[e][0]).toUpperCase() === channel &&
            String(existingRows[e][1]).trim() === mpOrderNo &&
            String(existingRows[e][15]).toUpperCase() !== 'VOID'
          ) {
            throw new Error('Nomor pesanan ' + mpOrderNo + ' pada ' + channel + ' sudah tercatat sebelumnya.');
          }
        }
      }
    }

    // Ambil info produk & HPP terkini dari INVENTORY / PRODUCTS
    var prodInfo = _mpResolveProductAndStock(ss, productId, warehouseId);
    if (prodInfo.availableQty < qtyKg) {
      throw new Error(
        'Stok tidak mencukupi di gudang ' + warehouseId +
        '. Tersedia: ' + prodInfo.availableQty.toFixed(2) + ' kg, Diminta: ' + qtyKg.toFixed(2) + ' kg.'
      );
    }

    var grossAmount = Math.round(qtyKg * unitPrice);
    var adminFeeAmount = Math.round(grossAmount * (adminFeePct / 100));
    var netPayout = grossAmount - adminFeeAmount;
    var hppUnit = prodInfo.avgHpp;
    var hppTotal = Math.round(qtyKg * hppUnit);
    var grossProfit = netPayout - hppTotal;

    var now = new Date();
    var orderId = 'MP-' + Utilities.formatDate(now, 'Asia/Jakarta', 'yyyyMMdd') + '-' +
      String(Math.floor(1000 + Math.random() * 9000));
    if (!mpOrderNo) {
      mpOrderNo = channel.slice(0, 3) + '-' + Utilities.formatDate(now, 'Asia/Jakarta', 'yyMMddHHmmss');
    }

    // 1. Simpan baris pesanan marketplace
    var newRow = [
      orderId,
      now,
      orderDate,
      channel,
      mpOrderNo,
      customerName,
      productId,
      prodInfo.productName,
      warehouseId,
      qtyKg,
      unitPrice,
      grossAmount,
      adminFeePct,
      adminFeeAmount,
      netPayout,
      hppUnit,
      hppTotal,
      grossProfit,
      'COMPLETED',
      settlementStatus,
      cashAccountId,
      notes,
      actor
    ];
    mpSheet.appendRow(newRow);

    // 2. Kurangi stok pada INVENTORY dan catat di STOCK_LEDGER
    _mpDeductInventoryAndLedger(ss, {
      refId: orderId,
      date: orderDate,
      timestamp: now,
      productId: productId,
      productName: prodInfo.productName,
      warehouseId: warehouseId,
      qtyOut: qtyKg,
      hppUnit: hppUnit,
      notes: 'Penjualan Marketplace ' + channel + ' (' + mpOrderNo + ')',
      actor: actor
    });

    // 3. Catat Biaya Admin Marketplace di EXPENSES agar terhitung otomatis di Laporan Laba Rugi
    if (adminFeeAmount > 0) {
      _mpRecordExpense(ss, {
        refId: orderId,
        date: orderDate,
        timestamp: now,
        category: 'Biaya Admin Marketplace',
        description: 'Komisi ' + channel + ' (' + adminFeePct + '%) - ' + mpOrderNo,
        amount: adminFeeAmount,
        paymentMethod: 'POTONG_DANA_MP',
        cashAccountId: cashAccountId,
        actor: actor
      });
    }

    // 4. Update Kas/Bank jika SETTLED, atau Piutang Marketplace jika PENDING
    if (settlementStatus === 'SETTLED') {
      _mpCreditCashBank(ss, {
        refId: orderId,
        date: orderDate,
        timestamp: now,
        cashAccountId: cashAccountId,
        amount: netPayout,
        description: 'Pencairan Penjualan ' + channel + ' (' + mpOrderNo + ')',
        actor: actor
      });
    } else {
      _mpUpsertMarketplaceReceivable(ss, {
        refId: orderId,
        date: orderDate,
        timestamp: now,
        channel: channel,
        mpOrderNo: mpOrderNo,
        amount: netPayout,
        actor: actor
      });
    }

    // 5. Audit Log
    _mpWriteAudit(ss, actor, 'CREATE_MARKETPLACE_ORDER', 'MARKETPLACE_ORDERS', orderId,
      'Order ' + channel + ' ' + mpOrderNo + ' | Qty: ' + qtyKg + ' kg | Net: Rp ' + netPayout);

    return {
      success: true,
      message: 'Pesanan marketplace ' + channel + ' (' + orderId + ') berhasil disimpan.',
      data: {
        orderId: orderId,
        mpOrderNo: mpOrderNo,
        grossAmount: grossAmount,
        adminFeeAmount: adminFeeAmount,
        netPayout: netPayout,
        hppTotal: hppTotal,
        grossProfit: grossProfit
      }
    };
  } catch (err) {
    return {
      success: false,
      message: err.message,
      data: null
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Mencairkan dana pesanan marketplace (PENDING -> SETTLED) ke akun Kas/Bank.
 */
function settleMarketplaceOrder(orderId, cashAccountId, currentUser) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { success: false, message: 'Server sibuk, silakan coba lagi.', data: null };
  }

  try {
    var ss = _mpGetSpreadsheetContext();
    var sheet = ensureMarketplaceSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) throw new Error('Data pesanan marketplace kosong.');

    var data = sheet.getRange(2, 1, lastRow - 1, MP_HEADERS.length).getValues();
    var targetRowIdx = -1;
    var row = null;

    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]) === String(orderId)) {
        targetRowIdx = i + 2;
        row = data[i];
        break;
      }
    }

    if (targetRowIdx === -1) throw new Error('Order ID ' + orderId + ' tidak ditemukan.');
    if (String(row[18]).toUpperCase() === 'VOID') throw new Error('Order yang sudah dibatalkan tidak dapat dicairkan.');
    if (String(row[19]).toUpperCase() === 'SETTLED') throw new Error('Dana pesanan ini sudah berstatus SETTLED.');

    var targetAccount = cashAccountId || String(row[20]) || 'CASH-02';
    var netPayout = Number(row[14]) || 0;
    var now = new Date();
    var todayStr = _mpFormatDateYMD(now);
    var actor = (currentUser && currentUser.username) ? currentUser.username : 'system';

    sheet.getRange(targetRowIdx, 20).setValue('SETTLED');
    sheet.getRange(targetRowIdx, 21).setValue(targetAccount);

    // Tambah saldo ke Kas/Bank
    _mpCreditCashBank(ss, {
      refId: orderId,
      date: todayStr,
      timestamp: now,
      cashAccountId: targetAccount,
      amount: netPayout,
      description: 'Settlement Marketplace ' + row[3] + ' (' + row[4] + ')',
      actor: actor
    });

    // Tandai piutang marketplace terkait menjadi PAID
    _mpMarkReceivablePaid(ss, orderId, netPayout);

    _mpWriteAudit(ss, actor, 'SETTLE_MARKETPLACE_ORDER', 'MARKETPLACE_ORDERS', orderId,
      'Pencairan Rp ' + netPayout + ' ke ' + targetAccount);

    return {
      success: true,
      message: 'Dana pesanan ' + orderId + ' berhasil dicairkan ke ' + targetAccount + '.',
      data: { orderId: orderId, netPayout: netPayout, cashAccountId: targetAccount }
    };
  } catch (err) {
    return { success: false, message: err.message, data: null };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Membatalkan pesanan marketplace (Void/Reversal) dengan pembalikan stok & keuangan.
 */
function voidMarketplaceOrder(orderId, reason, currentUser) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { success: false, message: 'Server sibuk, silakan coba lagi.', data: null };
  }

  try {
    var ss = _mpGetSpreadsheetContext();
    var sheet = ensureMarketplaceSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) throw new Error('Data pesanan marketplace kosong.');

    var data = sheet.getRange(2, 1, lastRow - 1, MP_HEADERS.length).getValues();
    var targetRowIdx = -1;
    var row = null;

    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]) === String(orderId)) {
        targetRowIdx = i + 2;
        row = data[i];
        break;
      }
    }

    if (targetRowIdx === -1) throw new Error('Order ID ' + orderId + ' tidak ditemukan.');
    if (String(row[18]).toUpperCase() === 'VOID') throw new Error('Order ini sudah berstatus VOID.');

    var now = new Date();
    var todayStr = _mpFormatDateYMD(now);
    var actor = (currentUser && currentUser.username) ? currentUser.username : 'system';
    var qtyKg = Number(row[9]) || 0;
    var hppUnit = Number(row[15]) || 0;
    var adminFeeAmount = Number(row[13]) || 0;
    var netPayout = Number(row[14]) || 0;
    var settlementStatus = String(row[19]).toUpperCase();
    var cashAccountId = String(row[20]) || 'CASH-02';

    // Update status menjadi VOID
    sheet.getRange(targetRowIdx, 19).setValue('VOID');
    sheet.getRange(targetRowIdx, 22).setValue(String(row[21] || '') + ' [VOID: ' + (reason || 'Dibatalkan') + ']');

    // Kembalikan stok ke INVENTORY & STOCK_LEDGER
    _mpReturnInventoryAndLedger(ss, {
      refId: orderId + '-VOID',
      date: todayStr,
      timestamp: now,
      productId: String(row[6]),
      productName: String(row[7]),
      warehouseId: String(row[8]),
      qtyIn: qtyKg,
      hppUnit: hppUnit,
      notes: 'Reversal Void Marketplace ' + row[3] + ' (' + row[4] + ')',
      actor: actor
    });

    // Pembalikan biaya admin jika ada
    if (adminFeeAmount > 0) {
      _mpRecordExpense(ss, {
        refId: orderId + '-VOID',
        date: todayStr,
        timestamp: now,
        category: 'Biaya Admin Marketplace',
        description: 'Reversal Komisi ' + row[3] + ' (' + row[4] + ')',
        amount: -adminFeeAmount,
        paymentMethod: 'REVERSAL',
        cashAccountId: cashAccountId,
        actor: actor
      });
    }

    // Pembalikan kas/bank atau piutang
    if (settlementStatus === 'SETTLED') {
      _mpCreditCashBank(ss, {
        refId: orderId + '-VOID',
        date: todayStr,
        timestamp: now,
        cashAccountId: cashAccountId,
        amount: -netPayout,
        description: 'Reversal Pencairan ' + row[3] + ' (' + row[4] + ')',
        actor: actor
      });
    } else {
      _mpMarkReceivablePaid(ss, orderId, 0, true);
    }

    _mpWriteAudit(ss, actor, 'VOID_MARKETPLACE_ORDER', 'MARKETPLACE_ORDERS', orderId,
      'Void order ' + row[4] + ' | Alasan: ' + (reason || '-'));

    return {
      success: true,
      message: 'Pesanan marketplace ' + orderId + ' berhasil dibatalkan (VOID) dan stok telah dikembalikan.',
      data: { orderId: orderId }
    };
  } catch (err) {
    return { success: false, message: err.message, data: null };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Impor massal pesanan marketplace dari file Excel/CSV yang diparsing frontend.
 */
function importMarketplaceOrdersBatch(rows, currentUser) {
  if (!rows || !rows.length) {
    return { success: false, message: 'Tidak ada baris data yang dikirim untuk diimpor.', data: null };
  }

  var importedCount = 0;
  var skippedCount = 0;
  var errors = [];

  for (var i = 0; i < rows.length; i++) {
    var item = rows[i];
    var res = createMarketplaceOrder({
      channel: item.channel || 'SHOPEE',
      mpOrderNo: item.mpOrderNo || '',
      orderDate: item.orderDate || _mpFormatDateYMD(new Date()),
      customerName: item.customerName || ('Pembeli ' + (item.channel || 'Marketplace')),
      productId: item.productId || 'PRD-002',
      warehouseId: item.warehouseId || 'WH-01',
      qtyKg: Number(item.qtyKg) || 0,
      unitPrice: Number(item.unitPrice) || 0,
      adminFeePct: item.adminFeePct !== undefined ? Number(item.adminFeePct) : undefined,
      settlementStatus: item.settlementStatus || 'PENDING',
      cashAccountId: item.cashAccountId || 'CASH-02',
      notes: item.notes || 'Impor Massal Excel/CSV'
    }, currentUser);

    if (res.success) {
      importedCount++;
    } else {
      skippedCount++;
      errors.push('Baris ' + (i + 1) + ': ' + res.message);
    }
  }

  return {
    success: importedCount > 0,
    message: 'Impor selesai: ' + importedCount + ' pesanan berhasil masuk, ' + skippedCount + ' dilewati.',
    data: {
      importedCount: importedCount,
      skippedCount: skippedCount,
      errors: errors.slice(0, 15)
    }
  };
}

/* ==================== HELPER INTERNAL MARKETPLACE ==================== */

function _mpFormatDateYMD(val) {
  if (!val) return Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  if (val instanceof Date) {
    return Utilities.formatDate(val, 'Asia/Jakarta', 'yyyy-MM-dd');
  }
  return String(val).slice(0, 10);
}

function _mpGetSpreadsheetContext() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;

  var spreadsheetId = PropertiesService.getScriptProperties().getProperty('RMMS_SPREADSHEET_ID');
  if (spreadsheetId) return SpreadsheetApp.openById(spreadsheetId);

  throw new Error('Database RMMS tidak ditemukan. Jalankan rmmsSafeUpgrade() sekali dari editor Apps Script yang terikat ke spreadsheet RMMS untuk menyimpan ID database.');
}

function _mpGetDefaultFee(ss, channel) {
  var defaults = { SHOPEE: 6.5, TOKOPEDIA: 6.0, TIKTOK: 5.5, LAZADA: 6.0 };
  ss = ss || _mpGetSpreadsheetContext();
  var setSheet = ss.getSheetByName('SETTINGS');
  if (!setSheet || setSheet.getLastRow() < 2) return defaults[channel] || 6.0;

  var keyName = 'MP_FEE_' + channel;
  var rows = setSheet.getRange(2, 1, setSheet.getLastRow() - 1, 3).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === keyName) {
      var parsed = parseFloat(rows[i][2]);
      if (!isNaN(parsed)) return parsed;
    }
  }
  return defaults[channel] || 6.0;
}

function _mpResolveProductAndStock(ss, productId, warehouseId) {
  ss = ss || _mpGetSpreadsheetContext();
  var productName = productId;
  var defaultHpp = 0;

  var prodSheet = ss.getSheetByName('PRODUCTS');
  if (prodSheet && prodSheet.getLastRow() >= 2) {
    var pRows = prodSheet.getRange(2, 1, prodSheet.getLastRow() - 1, prodSheet.getLastColumn()).getValues();
    for (var i = 0; i < pRows.length; i++) {
      if (String(pRows[i][0]).trim() === productId) {
        productName = String(pRows[i][2] || pRows[i][1] || productId);
        defaultHpp = Number(pRows[i][6]) || 0;
        break;
      }
    }
  }

  var invSheet = ss.getSheetByName('INVENTORY');
  var availableQty = 0;
  var avgHpp = defaultHpp;

  if (invSheet && invSheet.getLastRow() >= 2) {
    var iRows = invSheet.getRange(2, 1, invSheet.getLastRow() - 1, invSheet.getLastColumn()).getValues();
    for (var j = 0; j < iRows.length; j++) {
      if (String(iRows[j][1]).trim() === productId && String(iRows[j][2]).trim() === warehouseId) {
        availableQty = Number(iRows[j][3]) || 0;
        avgHpp = Number(iRows[j][5]) || defaultHpp;
        break;
      }
    }
  }

  return {
    productName: productName,
    availableQty: availableQty,
    avgHpp: avgHpp
  };
}

function _mpDeductInventoryAndLedger(ss, info) {
  ss = ss || _mpGetSpreadsheetContext();
  var invSheet = ss.getSheetByName('INVENTORY');
  var newBalance = 0;

  if (invSheet && invSheet.getLastRow() >= 2) {
    var iRows = invSheet.getRange(2, 1, invSheet.getLastRow() - 1, invSheet.getLastColumn()).getValues();
    for (var i = 0; i < iRows.length; i++) {
      if (String(iRows[i][1]).trim() === info.productId && String(iRows[i][2]).trim() === info.warehouseId) {
        var curQty = Number(iRows[i][3]) || 0;
        newBalance = Math.max(0, curQty - info.qtyOut);
        var avgCost = Number(iRows[i][5]) || info.hppUnit;
        invSheet.getRange(i + 2, 4).setValue(newBalance);
        if (invSheet.getLastColumn() >= 7) {
          invSheet.getRange(i + 2, 7).setValue(Math.round(newBalance * avgCost));
        }
        if (invSheet.getLastColumn() >= 8) {
          invSheet.getRange(i + 2, 8).setValue(info.timestamp);
        }
        break;
      }
    }
  }

  var ledgerSheet = ss.getSheetByName('STOCK_LEDGER');
  if (ledgerSheet) {
    var ledId = 'LED-' + Utilities.formatDate(info.timestamp, 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
      Math.floor(100 + Math.random() * 900);
    ledgerSheet.appendRow([
      ledId,
      info.timestamp,
      info.date,
      info.productId,
      info.warehouseId,
      'MARKETPLACE_OUT',
      info.refId,
      0,
      info.qtyOut,
      newBalance,
      info.hppUnit,
      Math.round(info.qtyOut * info.hppUnit),
      info.notes,
      info.actor
    ]);
  }
}

function _mpReturnInventoryAndLedger(ss, info) {
  ss = ss || _mpGetSpreadsheetContext();
  var invSheet = ss.getSheetByName('INVENTORY');
  var newBalance = info.qtyIn;

  if (invSheet && invSheet.getLastRow() >= 2) {
    var iRows = invSheet.getRange(2, 1, invSheet.getLastRow() - 1, invSheet.getLastColumn()).getValues();
    for (var i = 0; i < iRows.length; i++) {
      if (String(iRows[i][1]).trim() === info.productId && String(iRows[i][2]).trim() === info.warehouseId) {
        var curQty = Number(iRows[i][3]) || 0;
        newBalance = curQty + info.qtyIn;
        var avgCost = Number(iRows[i][5]) || info.hppUnit;
        invSheet.getRange(i + 2, 4).setValue(newBalance);
        if (invSheet.getLastColumn() >= 7) {
          invSheet.getRange(i + 2, 7).setValue(Math.round(newBalance * avgCost));
        }
        break;
      }
    }
  }

  var ledgerSheet = ss.getSheetByName('STOCK_LEDGER');
  if (ledgerSheet) {
    var ledId = 'LED-' + Utilities.formatDate(info.timestamp, 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
      Math.floor(100 + Math.random() * 900);
    ledgerSheet.appendRow([
      ledId,
      info.timestamp,
      info.date,
      info.productId,
      info.warehouseId,
      'MARKETPLACE_VOID_IN',
      info.refId,
      info.qtyIn,
      0,
      newBalance,
      info.hppUnit,
      Math.round(info.qtyIn * info.hppUnit),
      info.notes,
      info.actor
    ]);
  }
}

function _mpRecordExpense(ss, info) {
  ss = ss || _mpGetSpreadsheetContext();
  var expSheet = ss.getSheetByName('EXPENSES');
  if (!expSheet) return;
  var expId = 'EXP-' + Utilities.formatDate(info.timestamp, 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
    Math.floor(100 + Math.random() * 900);
  expSheet.appendRow([
    expId,
    info.timestamp,
    info.date,
    info.category,
    info.description,
    info.amount,
    info.paymentMethod,
    info.cashAccountId,
    info.refId,
    info.actor
  ]);
}

function _mpCreditCashBank(ss, info) {
  ss = ss || _mpGetSpreadsheetContext();
  var cbSheet = ss.getSheetByName('CASH_BANK');
  if (cbSheet && cbSheet.getLastRow() >= 2) {
    var rows = cbSheet.getRange(2, 1, cbSheet.getLastRow() - 1, cbSheet.getLastColumn()).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === info.cashAccountId) {
        var curBal = Number(rows[i][4]) || 0;
        cbSheet.getRange(i + 2, 5).setValue(curBal + info.amount);
        break;
      }
    }
  }

  var jSheet = ss.getSheetByName('JOURNAL');
  if (jSheet) {
    var jId = 'JRN-' + Utilities.formatDate(info.timestamp, 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
      Math.floor(100 + Math.random() * 900);
    jSheet.appendRow([
      jId,
      info.timestamp,
      info.date,
      info.amount >= 0 ? 'CASH_IN' : 'CASH_OUT',
      'MARKETPLACE_SETTLEMENT',
      info.refId,
      info.cashAccountId,
      Math.abs(info.amount),
      info.description,
      info.actor
    ]);
  }
}

function _mpUpsertMarketplaceReceivable(ss, info) {
  ss = ss || _mpGetSpreadsheetContext();
  var recSheet = ss.getSheetByName('RECEIVABLES');
  if (!recSheet) return;
  var recId = 'RCV-' + Utilities.formatDate(info.timestamp, 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
    Math.floor(100 + Math.random() * 900);
  recSheet.appendRow([
    recId,
    info.timestamp,
    info.date,
    info.refId,
    'MP-' + info.channel,
    'Marketplace ' + info.channel + ' (' + info.mpOrderNo + ')',
    info.amount,
    0,
    info.amount,
    info.date,
    'UNPAID',
    'Menunggu pencairan dana dari ' + info.channel
  ]);
}

function _mpMarkReceivablePaid(ss, orderId, paidAmount, isVoid) {
  ss = ss || _mpGetSpreadsheetContext();
  var recSheet = ss.getSheetByName('RECEIVABLES');
  if (!recSheet || recSheet.getLastRow() < 2) return;
  var rows = recSheet.getRange(2, 1, recSheet.getLastRow() - 1, recSheet.getLastColumn()).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][3]).trim() === String(orderId)) {
      if (isVoid) {
        recSheet.getRange(i + 2, 9).setValue(0);
        recSheet.getRange(i + 2, 11).setValue('VOID');
      } else {
        recSheet.getRange(i + 2, 8).setValue(paidAmount);
        recSheet.getRange(i + 2, 9).setValue(0);
        recSheet.getRange(i + 2, 11).setValue('PAID');
      }
      break;
    }
  }
}

function _mpWriteAudit(ss, actor, action, moduleName, refId, detail) {
  ss = ss || _mpGetSpreadsheetContext();
  var auditSheet = ss.getSheetByName('AUDIT_LOG');
  if (!auditSheet) return;
  var logId = 'AUD-' + Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyyMMddHHmmss') + '-' +
    Math.floor(100 + Math.random() * 900);
  auditSheet.appendRow([
    logId,
    new Date(),
    actor,
    action,
    moduleName,
    refId,
    detail
  ]);
}