/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Reports.gs — Laporan Laba Rugi (P&L) & Laporan Produksi
 * ============================================================================
 */

/**
 * Menghasilkan Laporan Laba Rugi berdasarkan rentang periode (harian, mingguan, bulanan, tahunan, custom).
 * Memisahkan secara tegas:
 * - Pendapatan Penjualan (Beras, Dedak, Sekam)
 * - HPP Penjualan (menggunakan snapshot HPP saat transaksi penjualan)
 * - Laba Kotor = Pendapatan Bersih - HPP Penjualan
 * - Biaya Operasional Periode (hanya EXPENSES dengan is_hpp_excluded = TRUE agar tidak terjadi double counting!)
 * - Laba Bersih = Laba Kotor - Total Biaya Operasional Periode
 *
 * @param {Object} params { start_date, end_date }
 * @param {Object} userContext
 * @return {Object}
 */
function getProfitAndLossReport(params, userContext) {
  try {
    requirePermission(userContext, 'REPORT_VIEW');

    const p = params || {};
    const endDate = normalizeDateISO(p.end_date || todayDateISO());
    const startDate = normalizeDateISO(p.start_date || (endDate.substring(0, 7) + '-01'));

    const allSales = getAllRecords(RMMS_CONFIG.SHEETS.SALES).filter(function (s) {
      return s.status === 'POSTED' && s.sales_date >= startDate && s.sales_date <= endDate;
    });

    const validSalesIds = {};
    allSales.forEach(function (s) { validSalesIds[s.sales_id] = true; });

    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdTypeMap = {};
    products.forEach(function (prd) { prdTypeMap[prd.product_id] = prd.product_type; });

    const allSalesDetails = getAllRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS).filter(function (d) {
      return validSalesIds[d.sales_id];
    });

    let revBeras = 0;
    let revDedak = 0;
    let revSekam = 0;
    let revLainnya = 0;

    let hppBeras = 0;
    let hppDedak = 0;
    let hppSekam = 0;
    let hppLainnya = 0;

    allSalesDetails.forEach(function (d) {
      const pType = String(prdTypeMap[d.product_id] || '').toUpperCase();
      const lineRev = roundCurrency(d.line_total);
      const lineHpp = roundCurrency(d.line_hpp_total);

      if (pType === 'BERAS') {
        revBeras = roundCurrency(revBeras + lineRev);
        hppBeras = roundCurrency(hppBeras + lineHpp);
      } else if (pType === 'DEDAK') {
        revDedak = roundCurrency(revDedak + lineRev);
        hppDedak = roundCurrency(hppDedak + lineHpp);
      } else if (pType === 'SEKAM') {
        revSekam = roundCurrency(revSekam + lineRev);
        hppSekam = roundCurrency(hppSekam + lineHpp);
      } else {
        revLainnya = roundCurrency(revLainnya + lineRev);
        hppLainnya = roundCurrency(hppLainnya + lineHpp);
      }
    });

    const totalRevenue = roundCurrency(revBeras + revDedak + revSekam + revLainnya);
    const totalHpp = roundCurrency(hppBeras + hppDedak + hppSekam + hppLainnya);
    const grossProfit = roundCurrency(totalRevenue - totalHpp);
    const grossMarginPct = totalRevenue > 0 ? roundCurrency((grossProfit / totalRevenue) * 100) : 0;

    // Ambil biaya operasional non-HPP pada periode yang sama
    const expenses = getAllRecords(RMMS_CONFIG.SHEETS.EXPENSES).filter(function (e) {
      return e.status === 'POSTED' &&
        parseBoolean(e.is_hpp_excluded) &&
        e.expense_date >= startDate &&
        e.expense_date <= endDate;
    });

    const expenseByCategory = {
      GAJI_KANTOR: 0,
      LISTRIK_KANTOR: 0,
      SEWA: 0,
      TRANSPORTASI_UMUM: 0,
      ADMINISTRASI: 0,
      PAJAK_PERIZINAN: 0,
      OPERASIONAL_LAINNYA: 0
    };

    let totalOperatingExpense = 0;
    expenses.forEach(function (e) {
      const cat = String(e.expense_category || 'OPERASIONAL_LAINNYA').toUpperCase();
      const amt = roundCurrency(e.amount);
      expenseByCategory[cat] = roundCurrency((expenseByCategory[cat] || 0) + amt);
      totalOperatingExpense = roundCurrency(totalOperatingExpense + amt);
    });

    const netProfit = roundCurrency(grossProfit - totalOperatingExpense);
    const netMarginPct = totalRevenue > 0 ? roundCurrency((netProfit / totalRevenue) * 100) : 0;

    return apiSuccess('Laporan Laba Rugi berhasil dibuat.', {
      period: { start_date: startDate, end_date: endDate },
      revenue: {
        beras: revBeras,
        dedak: revDedak,
        sekam: revSekam,
        lainnya: revLainnya,
        total: totalRevenue
      },
      cogs: {
        beras: hppBeras,
        dedak: hppDedak,
        sekam: hppSekam,
        lainnya: hppLainnya,
        total: totalHpp
      },
      gross_profit: grossProfit,
      gross_margin_percent: grossMarginPct,
      operating_expenses: {
        breakdown: expenseByCategory,
        total: totalOperatingExpense
      },
      net_profit: netProfit,
      net_margin_percent: netMarginPct,
      transaction_count: allSales.length
    });
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menghasilkan Laporan Produksi & Rendemen Penggilingan pada periode tertentu.
 *
 * @param {Object} params { start_date, end_date }
 * @param {Object} userContext
 * @return {Object}
 */
function getProductionReport(params, userContext) {
  try {
    requirePermission(userContext, 'REPORT_VIEW');

    const p = params || {};
    const endDate = normalizeDateISO(p.end_date || todayDateISO());
    const startDate = normalizeDateISO(p.start_date || (endDate.substring(0, 7) + '-01'));

    const batches = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION).filter(function (b) {
      return b.status === 'POSTED' && b.production_date >= startDate && b.production_date <= endDate;
    });

    let totalInputKg = 0;
    let totalOutputKg = 0;
    let totalShrinkageKg = 0;
    let totalGrainCost = 0;
    let totalProcessCost = 0;
    let totalProductionCost = 0;
    let sumRiceYield = 0;
    let sumBranYield = 0;
    let sumHuskYield = 0;

    batches.forEach(function (b) {
      totalInputKg = roundWeight(totalInputKg + toNumber(b.input_grain_kg, 0));
      totalOutputKg = roundWeight(totalOutputKg + toNumber(b.total_output_kg, 0));
      totalShrinkageKg = roundWeight(totalShrinkageKg + toNumber(b.shrinkage_kg, 0));
      totalGrainCost = roundCurrency(totalGrainCost + toNumber(b.total_grain_cost, 0));
      totalProcessCost = roundCurrency(totalProcessCost + toNumber(b.total_processing_cost, 0));
      totalProductionCost = roundCurrency(totalProductionCost + toNumber(b.total_production_cost, 0));
      sumRiceYield += toNumber(b.rice_yield_percent, 0);
      sumBranYield += toNumber(b.bran_yield_percent, 0);
      sumHuskYield += toNumber(b.husk_yield_percent, 0);
    });

    const count = batches.length;

    return apiSuccess('Laporan produksi berhasil dibuat.', {
      period: { start_date: startDate, end_date: endDate },
      summary: {
        batch_count: count,
        total_input_grain_kg: totalInputKg,
        total_output_kg: totalOutputKg,
        total_shrinkage_kg: totalShrinkageKg,
        avg_rice_yield_percent: count > 0 ? roundCurrency(sumRiceYield / count) : 0,
        avg_bran_yield_percent: count > 0 ? roundCurrency(sumBranYield / count) : 0,
        avg_husk_yield_percent: count > 0 ? roundCurrency(sumHuskYield / count) : 0,
        total_grain_cost: totalGrainCost,
        total_processing_cost: totalProcessCost,
        total_production_cost: totalProductionCost
      },
      batches: batches
    });
  } catch (err) {
    return apiError(err.message);
  }
}
