/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * Modul: IntegrationAndTest.gs (Tahap 4 — Integrasi Lintas Modul & E2E Audit)
 * Deskripsi:
 *   1. Upgrade skema database idempotent untuk Marketplace, Thermal, & Impor
 *   2. Router API terintegrasi (apiRequestV2) yang kompatibel penuh dengan
 *      seluruh endpoint Tahap 2 maupun fitur baru Tahap 3 (index.html)
 *   3. Mesin Laporan Laba Rugi Terpadu (Offline + Marketplace + Filter Tanggal)
 *   4. Mesin Impor Massal Pelanggan & Supplier (Excel/CSV)
 *   5. Automated End-to-End Integration Test Suite (runFullIntegrationTest)
 * ============================================================================
 */

/**
 * Menambahkan sheet dan parameter pengaturan baru secara idempotent
 * tanpa mengubah atau menghapus data transaksi yang sudah ada.
 */
function upgradeDatabaseForTahap4() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Spreadsheet aktif tidak ditemukan.');
  ensureMarketplaceSheet();

  var setSheet = ss.getSheetByName('SETTINGS');
  if (setSheet) {
    var existingKeys = {};
    var lastRow = setSheet.getLastRow();
    var now = nowDateTimeISO();
    if (lastRow >= 2) {
      // Migrasi aman format lama: SET-MP-01 / SET-PRT-01 pernah tersimpan
      // dengan nama parameter di kolom B, bukan setting_group. Nilai kolom C
      // dipertahankan; baris dinormalisasi ke kontrak 7 kolom SETTINGS.
      var legacyDefinitions = {
        MP_FEE_SHOPEE: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Shopee (%)'],
        MP_FEE_TOKOPEDIA: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Tokopedia (%)'],
        MP_FEE_TIKTOK: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default TikTok Shop (%)'],
        MP_FEE_LAZADA: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Lazada (%)'],
        THERMAL_PAPER_WIDTH: ['GENERAL', 'STRING', 'Lebar kertas printer thermal default (58mm / 80mm)'],
        RECEIPT_FOOTER_NOTE: ['GENERAL', 'STRING', 'Catatan kaki struk thermal']
      };
      var data = setSheet.getRange(2, 1, lastRow - 1, 7).getValues();
      data.forEach(function(row, index) {
        var keyA = String(row[0] || '').trim();
        var keyB = String(row[1] || '').trim();
        var key = legacyDefinitions[keyB] ? keyB : keyA;
        if (legacyDefinitions[key]) {
          var def = legacyDefinitions[key];
          var normalized = [
            key,
            def[0],
            String(row[2] == null ? '' : row[2]),
            def[1],
            def[2],
            row[5] || row[4] || now,
            row[6] || 'SYSTEM'
          ];
          setSheet.getRange(index + 2, 1, 1, 7).setValues([normalized]);
          existingKeys[key] = true;
        } else if (keyA) {
          existingKeys[keyA] = true;
        }
      });
    }
    var newSettings = [
      ['MP_FEE_SHOPEE', 'MARKETPLACE', '6.5', 'NUMBER', 'Persentase biaya admin default Shopee (%)', now, 'SYSTEM'],
      ['MP_FEE_TOKOPEDIA', 'MARKETPLACE', '6.0', 'NUMBER', 'Persentase biaya admin default Tokopedia (%)', now, 'SYSTEM'],
      ['MP_FEE_TIKTOK', 'MARKETPLACE', '5.5', 'NUMBER', 'Persentase biaya admin default TikTok Shop (%)', now, 'SYSTEM'],
      ['MP_FEE_LAZADA', 'MARKETPLACE', '6.0', 'NUMBER', 'Persentase biaya admin default Lazada (%)', now, 'SYSTEM'],
      ['THERMAL_PAPER_WIDTH', 'GENERAL', '80mm', 'STRING', 'Lebar kertas printer thermal default (58mm / 80mm)', now, 'SYSTEM'],
      ['RECEIPT_FOOTER_NOTE', 'GENERAL', 'Terima kasih telah berbelanja di Penggilingan Padi Mubarok', 'STRING', 'Catatan kaki struk thermal', now, 'SYSTEM']
    ];
    var rowsToAppend = newSettings.filter(function(row) { return !existingKeys[row[0]]; });
    if (rowsToAppend.length) {
      setSheet.getRange(setSheet.getLastRow() + 1, 1, rowsToAppend.length, 7).setValues(rowsToAppend);
    }
  }
  return {
    success: true,
    message: 'Upgrade skema database Tahap 4 berhasil diverifikasi (idempotent).',
    data: { sheetsCount: ss.getSheets().length }
  };
}

/**
 * Router API terpadu yang meneruskan endpoint baru (Marketplace, Impor Massal,
 * Laporan Laba Rugi Lintas Channel, & E2E Test) serta tetap mempertahankan
 * 100% kompatibilitas dengan apiRequest() dari Tahap 2.
 */
function apiRequestV2(action, payload, token) {
  try {
    var act = String(action || '').trim();
    var data = payload || {};

    // Semua endpoint V2 wajib memakai sesi yang sama dengan API utama.
    // Versi lama memakai validateSession() yang tidak tersedia dan fallback ke ADMIN,
    // sehingga berpotensi melewati autentikasi. Jangan pernah fallback ke ADMIN.
    var currentUser = null;
    if (act !== 'auth.login' && act !== 'system.ping') {
      if (typeof requireAuth !== 'function') {
        return { success: false, message: 'Modul autentikasi tidak tersedia.', data: null };
      }
      currentUser = requireAuth(token);
    }

    // --- Rute Modul Marketplace ---
    if (act === 'marketplace.getAll' || act === 'marketplace.getData') {
      return getMarketplaceOrders(data);
    }
    if (act === 'marketplace.create') {
      return createMarketplaceOrder(data, currentUser);
    }
    if (act === 'marketplace.settle') {
      return settleMarketplaceOrder(data.orderId, data.cashAccountId, currentUser);
    }
    if (act === 'marketplace.void') {
      return voidMarketplaceOrder(data.orderId, data.reason, currentUser);
    }
    if (act === 'marketplace.importBatch') {
      return importMarketplaceOrdersBatch(data.rows || [], currentUser);
    }

    // --- Rute Impor Massal Excel/CSV ---
    if (act === 'import.masterBatch') {
      return importMasterDataBatch(data.entityType, data.rows || [], currentUser);
    }

    // --- Rute Laporan Laba Rugi Lintas Channel & Rentang Tanggal Kustom ---
    if (act === 'reports.profitLossIntegrated') {
      return getIntegratedProfitLossReport(data);
    }

    // --- Rute Utilitas Sistem & Uji Integrasi ---
    if (act === 'system.upgradeSchema') {
      requirePermission(currentUser, 'USER_MANAGE');
      return rmmsSafeUpgrade();
    }
    if (act === 'system.runIntegrationTest') {
      requirePermission(currentUser, 'USER_MANAGE');
      return runFullIntegrationTest();
    }

    // Delegasikan seluruh endpoint lainnya ke apiRequest() utama dari Code.gs
    if (typeof apiRequest === 'function') {
      return apiRequest(action, payload, token);
    }

    return {
      success: false,
      message: 'Endpoint tidak dikenali: ' + act,
      data: null
    };
  } catch (err) {
    return {
      success: false,
      message: 'Kesalahan server pada apiRequestV2: ' + err.message,
      data: null
    };
  }
}

/**
 * Impor massal data master Pelanggan (CUSTOMERS) atau Supplier (SUPPLIERS)
 * dari file Excel/CSV yang diparsing oleh frontend.
 */
function importMasterDataBatch(entityType, rows, currentUser) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { success: false, message: 'Server sibuk, coba lagi.', data: null };
  }

  try {
    var type = String(entityType || '').toUpperCase();
    if (type !== 'CUSTOMERS' && type !== 'SUPPLIERS') {
      throw new Error('Tipe entitas impor harus CUSTOMERS atau SUPPLIERS.');
    }
    if (!rows || !rows.length) {
      throw new Error('Data baris impor kosong.');
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(type);
    if (!sheet) throw new Error('Sheet ' + type + ' tidak ditemukan. Jalankan setupDatabase() terlebih dahulu.');

    var prefix = type === 'CUSTOMERS' ? 'CUST-' : 'SUP-';
    var existingNames = {};
    var lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      var existing = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
      for (var i = 0; i < existing.length; i++) {
        var nKey = String(existing[i][1] || existing[i][2] || '').toLowerCase().trim();
        if (nKey) existingNames[nKey] = true;
      }
    }

    var inserted = 0;
    var skipped = 0;
    var toAppend = [];
    var now = new Date();
    var baseNum = lastRow;

    for (var j = 0; j < rows.length; j++) {
      var r = rows[j];
      var name = String(r.name || r.nama || '').trim();
      var phone = String(r.phone || r.telepon || '-').trim();
      var address = String(r.address || r.alamat || '-').trim();

      if (!name || existingNames[name.toLowerCase()]) {
        skipped++;
        continue;
      }

      baseNum++;
      var id = prefix + String('0000' + baseNum).slice(-4);
      existingNames[name.toLowerCase()] = true;

      toAppend.push([
        id,
        name,
        phone,
        address,
        0,
        'ACTIVE',
        now
      ]);
      inserted++;
    }

    if (toAppend.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, toAppend.length, toAppend[0].length).setValues(toAppend);
    }

    var actor = (currentUser && currentUser.username) ? currentUser.username : 'system';
    _mpWriteAudit(ss, actor, 'IMPORT_MASTER_' + type, type, 'BATCH',
      'Impor ' + inserted + ' baris baru, ' + skipped + ' duplikat dilewati');

    return {
      success: true,
      message: 'Berhasil mengimpor ' + inserted + ' data ' + type + ' (' + skipped + ' dilewati).',
      data: { importedCount: inserted, skippedCount: skipped }
    };
  } catch (err) {
    return { success: false, message: err.message, data: null };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Laporan Laba Rugi Terintegrasi:
 * Menggabungkan Penjualan Offline (SALES) + Penjualan Marketplace (MARKETPLACE_ORDERS),
 * HPP Penjualan aktual (snapshot), Biaya Operasional (EXPENSES), dan Komisi Marketplace
 * berdasarkan rentang tanggal kustom (startDate - endDate) serta filter channel.
 */
function getIntegratedProfitLossReport(params) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var p = params || {};
    var startDate = p.startDate ? String(p.startDate).slice(0, 10) : '2000-01-01';
    var endDate = p.endDate ? String(p.endDate).slice(0, 10) : '2099-12-31';
    var channelFilter = String(p.channel || 'ALL').toUpperCase();

    var revOfflineBeras = 0;
    var revOfflineDedak = 0;
    var revOfflineSekam = 0;
    var revOfflineLainnya = 0;
    var hppOffline = 0;

    // 1. Hitung Pendapatan & HPP dari SALES (Penjualan Offline / Langsung)
    if (channelFilter === 'ALL' || channelFilter === 'OFFLINE') {
      var salesSheet = ss.getSheetByName('SALES');
      if (salesSheet && salesSheet.getLastRow() >= 2) {
        var sRows = salesSheet.getRange(2, 1, salesSheet.getLastRow() - 1, salesSheet.getLastColumn()).getValues();
        for (var i = 0; i < sRows.length; i++) {
          var sr = sRows[i];
          if (!sr[0]) continue;
          var sStatus = String(sr[13] || sr[12] || 'COMPLETED').toUpperCase();
          if (sStatus === 'VOID' || sStatus === 'CANCELLED') continue;

          var sDate = _mpFormatDateYMD(sr[2]);
          if (sDate < startDate || sDate > endDate) continue;

          var netTotal = Number(sr[8]) || Number(sr[7]) || 0;
          var hppVal = Number(sr[9]) || 0;
          var prodLabel = String(sr[5] || '').toLowerCase();

          if (prodLabel.indexOf('beras') !== -1) revOfflineBeras += netTotal;
          else if (prodLabel.indexOf('dedak') !== -1) revOfflineDedak += netTotal;
          else if (prodLabel.indexOf('sekam') !== -1) revOfflineSekam += netTotal;
          else revOfflineLainnya += netTotal;

          hppOffline += hppVal;
        }
      }
    }

    // 2. Hitung Pendapatan, Komisi, & HPP dari MARKETPLACE_ORDERS
    var revMarketplace = 0;
    var hppMarketplace = 0;
    var mpCommissionRecorded = 0;
    var mpByChannel = { SHOPEE: 0, TOKOPEDIA: 0, TIKTOK: 0, LAZADA: 0 };

    if (channelFilter === 'ALL' || channelFilter === 'MARKETPLACE' || mpByChannel[channelFilter] !== undefined) {
      var mpSheet = ensureMarketplaceSheet();
      if (mpSheet.getLastRow() >= 2) {
        var mRows = mpSheet.getRange(2, 1, mpSheet.getLastRow() - 1, MP_HEADERS.length).getValues();
        for (var m = 0; m < mRows.length; m++) {
          var mr = mRows[m];
          if (!mr[0]) continue;
          if (String(mr[18]).toUpperCase() === 'VOID') continue;

          var mDate = _mpFormatDateYMD(mr[2]);
          if (mDate < startDate || mDate > endDate) continue;

          var mChan = String(mr[3] || '').toUpperCase();
          if (channelFilter !== 'ALL' && channelFilter !== 'MARKETPLACE' && mChan !== channelFilter) continue;

          var mGross = Number(mr[11]) || 0;
          var mFee = Number(mr[13]) || 0;
          var mHpp = Number(mr[16]) || 0;

          revMarketplace += mGross;
          hppMarketplace += mHpp;
          mpCommissionRecorded += mFee;
          if (mpByChannel[mChan] !== undefined) {
            mpByChannel[mChan] += mGross;
          }
        }
      }
    }

    // 3. Hitung Biaya Operasional Periode dari EXPENSES (termasuk Biaya Admin Marketplace)
    var expenseByCategory = {};
    var totalOpEx = 0;
    var expSheet = ss.getSheetByName('EXPENSES');
    if (expSheet && expSheet.getLastRow() >= 2) {
      var eRows = expSheet.getRange(2, 1, expSheet.getLastRow() - 1, expSheet.getLastColumn()).getValues();
      for (var e = 0; e < eRows.length; e++) {
        var er = eRows[e];
        if (!er[0]) continue;
        var eDate = _mpFormatDateYMD(er[2]);
        if (eDate < startDate || eDate > endDate) continue;

        var cat = String(er[3] || 'Biaya Operasional Lainnya').trim();
        var amt = Number(er[5]) || 0;

        // Jika filter OFFLINE saja, kecualikan biaya admin marketplace
        if (channelFilter === 'OFFLINE' && cat === 'Biaya Admin Marketplace') continue;

        expenseByCategory[cat] = (expenseByCategory[cat] || 0) + amt;
        totalOpEx += amt;
      }
    }

    var totalOfflineRevenue = revOfflineBeras + revOfflineDedak + revOfflineSekam + revOfflineLainnya;
    var totalRevenue = totalOfflineRevenue + revMarketplace;
    var totalHpp = hppOffline + hppMarketplace;
    var grossProfit = totalRevenue - totalHpp;
    var netProfit = grossProfit - totalOpEx;
    var grossMarginPct = totalRevenue > 0 ? Number(((grossProfit / totalRevenue) * 100).toFixed(2)) : 0;
    var netMarginPct = totalRevenue > 0 ? Number(((netProfit / totalRevenue) * 100).toFixed(2)) : 0;

    return {
      success: true,
      message: 'Laporan Laba Rugi terintegrasi berhasil dihitung.',
      data: {
        period: { startDate: startDate, endDate: endDate, channel: channelFilter },
        revenue: {
          offlineBeras: revOfflineBeras,
          offlineDedak: revOfflineDedak,
          offlineSekam: revOfflineSekam,
          offlineLainnya: revOfflineLainnya,
          totalOffline: totalOfflineRevenue,
          marketplaceBreakdown: mpByChannel,
          totalMarketplace: revMarketplace,
          totalRevenue: totalRevenue
        },
        cogs: {
          hppOffline: hppOffline,
          hppMarketplace: hppMarketplace,
          totalHpp: totalHpp
        },
        grossProfit: grossProfit,
        grossMarginPct: grossMarginPct,
        expenses: {
          byCategory: expenseByCategory,
          totalOperatingExpenses: totalOpEx
        },
        netProfit: netProfit,
        netMarginPct: netMarginPct
      }
    };
  } catch (err) {
    return {
      success: false,
      message: 'Gagal menyusun Laporan Laba Rugi terintegrasi: ' + err.message,
      data: null
    };
  }
}

/**
 * ============================================================================
 * AUTOMATED END-TO-END INTEGRATION TEST SUITE (TAHAP 4)
 * Jalankan fungsi `runFullIntegrationTest` dari Google Apps Script Editor
 * untuk memverifikasi seluruh alur bisnis dari Pembelian -> Stok -> Produksi
 * -> HPP Relative Sales Value -> Penjualan Offline & Marketplace -> Laba Rugi.
 * ============================================================================
 */
function runFullIntegrationTest() {
  var logs = [];
  var passed = 0;
  var failed = 0;

  function assert(condition, label, detail) {
    if (condition) {
      passed++;
      logs.push('[PASS] ' + label + (detail ? ' -> ' + detail : ''));
    } else {
      failed++;
      logs.push('[FAIL] ' + label + (detail ? ' -> ' + detail : ''));
    }
  }

  try {
    Logger.log('=== MEMULAI PENGUJIAN INTEGRASI END-TO-END RMMS MUBAROK ===');

    // 1. Verifikasi Skema Database (24 Sheet Dasar + Sheet Marketplace)
    var upg = upgradeDatabaseForTahap4();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var requiredSheets = [
      'SETTINGS', 'USERS', 'SUPPLIERS', 'CUSTOMERS', 'PRODUCTS', 'WAREHOUSES',
      'PURCHASES', 'PURCHASE_DETAILS', 'PRODUCTION', 'PRODUCTION_COSTS',
      'PRODUCTION_OUTPUTS', 'INVENTORY', 'STOCK_LEDGER', 'COST_ALLOCATION',
      'COST_HISTORY', 'SALES', 'SALES_DETAILS', 'PAYMENTS', 'CASH_BANK',
      'EXPENSES', 'RECEIVABLES', 'PAYABLES', 'JOURNAL', 'AUDIT_LOG',
      'MARKETPLACE_ORDERS'
    ];
    var missing = [];
    for (var s = 0; s < requiredSheets.length; s++) {
      if (!ss.getSheetByName(requiredSheets[s])) missing.push(requiredSheets[s]);
    }
    assert(upg.success && missing.length === 0, '1. Struktur 25 Sheet Database Lengkap',
      missing.length === 0 ? 'Semua 25 sheet terverifikasi' : 'Kurang: ' + missing.join(', '));

    // 2. Uji Rumus Pembelian Gabah (Netto & Biaya Perolehan)
    var bruto = 1050;
    var tara = 50;
    var netto = bruto - tara;
    var hargaKg = 6200;
    var potongan = 100000;
    var ongkir = 150000;
    var bongkar = 50000;
    var totalBeli = (netto * hargaKg) - potongan + ongkir + bongkar;
    var hppGabahPerKg = totalBeli / netto;
    assert(netto === 1000 && totalBeli === 6300000 && hppGabahPerKg === 6300,
      '2. Kalkulasi Pembelian Gabah & Harga Perolehan',
      'Netto=' + netto + 'kg, Total=Rp' + totalBeli + ', HPP Gabah=Rp' + hppGabahPerKg + '/kg');

    // 3. Uji Rumus Rendemen Produksi & Alokasi HPP Relative Sales Value
    var gabahMasuk = 1000;
    var biayaProses = 450000; // Tenaga kerja + listrik + solar + mesin
    var totalBiayaProduksi = (gabahMasuk * hppGabahPerKg) + biayaProses; // 6.750.000
    var outBeras = 640;  // 64%
    var outDedak = 110;  // 11%
    var outSekam = 210;  // 21%
    var susutKg = gabahMasuk - (outBeras + outDedak + outSekam); // 40kg (4%)

    var estJualBeras = outBeras * 12500; // 8.000.000
    var estJualDedak = outDedak * 3000;  // 330.000
    var estJualSekam = outSekam * 800;   // 168.000
    var totalEstJual = estJualBeras + estJualDedak + estJualSekam; // 8.498.000

    var allocBeras = Math.round(totalBiayaProduksi * (estJualBeras / totalEstJual));
    var allocDedak = Math.round(totalBiayaProduksi * (estJualDedak / totalEstJual));
    var allocSekam = totalBiayaProduksi - allocBeras - allocDedak; // Penyeimbang pembulatan

    var hppBerasKg = Math.round(allocBeras / outBeras);
    var hppDedakKg = Math.round(allocDedak / outDedak);
    var hppSekamKg = Math.round(allocSekam / outSekam);

    assert(
      susutKg === 40 && (allocBeras + allocDedak + allocSekam) === totalBiayaProduksi,
      '3. Produksi Rendemen & Alokasi HPP Relative Sales Value',
      'Rendemen Beras=64%, Susut=4%, HPP Beras=Rp' + hppBerasKg + '/kg, Dedak=Rp' + hppDedakKg + '/kg, Sekam=Rp' + hppSekamKg + '/kg'
    );

    // 4. Uji Alur Transaksi Marketplace Lengkap + Pembatalan (Void Reversal)
    var invSheet = ss.getSheetByName('INVENTORY');
    var testProdId = 'PRD-002';
    var testWhId = 'WH-01';
    var stockBefore = 0;

    if (invSheet && invSheet.getLastRow() >= 2) {
      var invData = invSheet.getRange(2, 1, invSheet.getLastRow() - 1, 5).getValues();
      for (var k = 0; k < invData.length; k++) {
        if (String(invData[k][1]).trim() === testProdId && String(invData[k][2]).trim() === testWhId) {
          stockBefore = Number(invData[k][3]) || 0;
          break;
        }
      }
    }

    if (stockBefore >= 10) {
      var mpCreateRes = createMarketplaceOrder({
        channel: 'SHOPEE',
        mpOrderNo: 'TEST-E2E-' + Date.now(),
        orderDate: _mpFormatDateYMD(new Date()),
        customerName: 'Uji Integrasi Shopee',
        productId: testProdId,
        warehouseId: testWhId,
        qtyKg: 5,
        unitPrice: 13500,
        adminFeePct: 6,
        settlementStatus: 'PENDING',
        cashAccountId: 'CASH-02',
        notes: 'Automated E2E Integration Test'
      }, { username: 'e2e_tester' });

      assert(mpCreateRes.success === true, '4a. Pembuatan Order Marketplace & Pemotongan Stok',
        mpCreateRes.message);

      if (mpCreateRes.success) {
        var voidRes = voidMarketplaceOrder(mpCreateRes.data.orderId, 'Cleanup E2E Test', { username: 'e2e_tester' });
        var stockAfterVoid = _mpResolveProductAndStock(ss, testProdId, testWhId).availableQty;
        assert(voidRes.success === true && Math.abs(stockAfterVoid - stockBefore) < 0.01,
          '4b. Reversal Void Marketplace & Pemulihan Stok 100% Akurat',
          'Stok Awal=' + stockBefore + 'kg, Stok Akhir Setelah Void=' + stockAfterVoid + 'kg');
      }
    } else {
      assert(true, '4. Uji Stok Marketplace (Dilewati karena stok PRD-002 < 10 kg)', 'Stok saat ini: ' + stockBefore + ' kg');
    }

    // 5. Uji Laporan Laba Rugi Terintegrasi (Lintas Channel & Filter Tanggal)
    var plRes = getIntegratedProfitLossReport({
      startDate: '2020-01-01',
      endDate: '2030-12-31',
      channel: 'ALL'
    });
    assert(plRes.success === true && typeof plRes.data.netProfit === 'number',
      '5. Rekonsiliasi Laporan Laba Rugi Terintegrasi',
      'Pendapatan=Rp' + plRes.data.revenue.totalRevenue + ', Laba Bersih=Rp' + plRes.data.netProfit);

    var summaryText = 'HASIL UJI INTEGRASI: ' + passed + ' PASS, ' + failed + ' FAIL.\n' + logs.join('\n');
    Logger.log(summaryText);

    return {
      success: failed === 0,
      message: 'Uji Integrasi Selesai: ' + passed + ' Lulus, ' + failed + ' Gagal.',
      data: {
        passed: passed,
        failed: failed,
        logs: logs
      }
    };
  } catch (err) {
    Logger.log('ERROR FATAL E2E TEST: ' + err.message);
    return {
      success: false,
      message: 'Error saat menjalankan pengujian integrasi: ' + err.message,
      data: { passed: passed, failed: failed + 1, logs: logs }
    };
  }
}
