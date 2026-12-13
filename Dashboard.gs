/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Dashboard.gs — Agregasi KPI Real-Time, Grafik Chart.js, & Alerts
 * ============================================================================
 */

/**
 * Mengambil seluruh data aktual untuk Dashboard Utama dalam satu pemanggilan API:
 * - 10 Kartu KPI Utama
 * - 5 Dataset Grafik (Penjualan Harian, Pembelian Gabah, Produksi, Laba Rugi Bulanan, Komposisi Stok)
 * - 5 Tabel Ringkasan (Transaksi Terbaru, Pembelian Terbaru, Penjualan Terbaru, Stok Menipis, Piutang Belum Lunas)
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getDashboardSummary(userContext) {
  try {
    requirePermission(userContext, 'DASHBOARD_VIEW');

    const today = todayDateISO();
    const currentMonthPrefix = today.substring(0, 7); // yyyy-MM
    const currentYearPrefix = today.substring(0, 4);  // yyyy

    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const customers = getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS);
    const cstMap = {};
    customers.forEach(function (c) { cstMap[c.customer_id] = c.customer_name; });

    const suppliers = getAllRecords(RMMS_CONFIG.SHEETS.SUPPLIERS);
    const supMap = {};
    suppliers.forEach(function (s) { supMap[s.supplier_id] = s.supplier_name; });

    const inventory = getAllRecords(RMMS_CONFIG.SHEETS.INVENTORY);
    const sales = getAllRecords(RMMS_CONFIG.SHEETS.SALES).filter(function (s) { return s.status === 'POSTED'; });
    const purchases = getAllRecords(RMMS_CONFIG.SHEETS.PURCHASES).filter(function (p) { return p.status === 'POSTED'; });
    const productions = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION).filter(function (pr) { return pr.status === 'POSTED'; });
    const prodOutputs = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION_OUTPUTS);
    const expenses = getAllRecords(RMMS_CONFIG.SHEETS.EXPENSES).filter(function (e) {
      return e.status === 'POSTED' && parseBoolean(e.is_hpp_excluded);
    });
    const receivables = getAllRecords(RMMS_CONFIG.SHEETS.RECEIVABLES).filter(function (r) {
      return r.status === 'OPEN' || r.status === 'PARTIAL' || r.status === 'OVERDUE';
    });
    const payables = getAllRecords(RMMS_CONFIG.SHEETS.PAYABLES).filter(function (p) {
      return p.status === 'OPEN' || p.status === 'PARTIAL' || p.status === 'OVERDUE';
    });
    const journal = getAllRecords(RMMS_CONFIG.SHEETS.JOURNAL);

    // 1. Hitung Stok Produk per Kategori
    let stockGabahKg = 0;
    let stockBerasKg = 0;
    let stockDedakKg = 0;
    let stockSekamKg = 0;
    const lowStockAlerts = [];

    inventory.forEach(function (inv) {
      const prd = prdMap[inv.product_id] || {};
      const pType = String(prd.product_type || '').toUpperCase();
      const qty = roundWeight(inv.qty_on_hand_kg);

      if (pType === 'GABAH') stockGabahKg = roundWeight(stockGabahKg + qty);
      else if (pType === 'BERAS') stockBerasKg = roundWeight(stockBerasKg + qty);
      else if (pType === 'DEDAK') stockDedakKg = roundWeight(stockDedakKg + qty);
      else if (pType === 'SEKAM') stockSekamKg = roundWeight(stockSekamKg + qty);

      if (inv.stock_status === 'MENIPIS' || inv.stock_status === 'HABIS') {
        lowStockAlerts.push({
          inventory_id: inv.inventory_id,
          warehouse_id: inv.warehouse_id,
          product_id: inv.product_id,
          product_name: prd.product_name || inv.product_id,
          qty_on_hand_kg: qty,
          min_stock_kg: roundWeight(inv.min_stock_kg),
          stock_status: inv.stock_status
        });
      }
    });

    // 2. Hitung Omzet Hari Ini, Laba Kotor Bulan Ini, Laba Bersih Bulan Ini
    let revenueToday = 0;
    let revenueThisMonth = 0;
    let grossProfitThisMonth = 0;

    sales.forEach(function (s) {
      if (String(s.sales_date) === today) {
        revenueToday = roundCurrency(revenueToday + toNumber(s.grand_total, 0));
      }
      if (String(s.sales_date).indexOf(currentMonthPrefix) === 0) {
        revenueThisMonth = roundCurrency(revenueThisMonth + toNumber(s.grand_total, 0));
        grossProfitThisMonth = roundCurrency(grossProfitThisMonth + toNumber(s.gross_profit, 0));
      }
    });

    let expenseThisMonth = 0;
    expenses.forEach(function (e) {
      if (String(e.expense_date).indexOf(currentMonthPrefix) === 0) {
        expenseThisMonth = roundCurrency(expenseThisMonth + toNumber(e.amount, 0));
      }
    });
    const netProfitThisMonth = roundCurrency(grossProfitThisMonth - expenseThisMonth);

    // 3. Pembelian Gabah Bulan Ini
    let purchaseThisMonthRp = 0;
    let purchaseThisMonthKg = 0;
    purchases.forEach(function (p) {
      if (String(p.purchase_date).indexOf(currentMonthPrefix) === 0) {
        purchaseThisMonthRp = roundCurrency(purchaseThisMonthRp + toNumber(p.grand_total, 0));
        purchaseThisMonthKg = roundWeight(purchaseThisMonthKg + toNumber(p.total_netto_kg, 0));
      }
    });

    // 4. Produksi Beras Bulan Ini
    const validProdMonthIds = {};
    productions.forEach(function (pr) {
      if (String(pr.production_date).indexOf(currentMonthPrefix) === 0) {
        validProdMonthIds[pr.production_id] = true;
      }
    });
    let riceProducedThisMonthKg = 0;
    prodOutputs.forEach(function (o) {
      if (validProdMonthIds[o.production_id]) {
        const prd = prdMap[o.product_id] || {};
        if (String(prd.product_type).toUpperCase() === 'BERAS') {
          riceProducedThisMonthKg = roundWeight(riceProducedThisMonthKg + toNumber(o.output_kg, 0));
        }
      }
    });

    // 5. Total Piutang & Utang Aktif
    let totalReceivables = 0;
    const unpaidReceivables = receivables.map(function (r) {
      totalReceivables = roundCurrency(totalReceivables + toNumber(r.remaining_amount, 0));
      return {
        receivable_id: r.receivable_id,
        sales_id: r.sales_id,
        customer_name: cstMap[r.customer_id] || r.customer_id,
        due_date: r.due_date,
        remaining_amount: roundCurrency(r.remaining_amount),
        status: r.due_date < today ? 'OVERDUE' : r.status
      };
    });

    let totalPayables = 0;
    payables.forEach(function (p) {
      totalPayables = roundCurrency(totalPayables + toNumber(p.remaining_amount, 0));
    });

    // 6. Dataset Grafik 14 Hari Terakhir (Penjualan, Pembelian, Produksi)
    const last14Labels = [];
    const dailySalesSeries = [];
    const dailyPurchaseSeries = [];
    const dailyProductionSeries = [];

    for (let i = 13; i >= 0; i--) {
      const dStr = addDaysISO(today, -i);
      last14Labels.push(dStr);

      let sSum = 0;
      sales.forEach(function (s) { if (s.sales_date === dStr) sSum += toNumber(s.grand_total, 0); });
      dailySalesSeries.push(roundCurrency(sSum));

      let pSum = 0;
      purchases.forEach(function (p) { if (p.purchase_date === dStr) pSum += toNumber(p.grand_total, 0); });
      dailyPurchaseSeries.push(roundCurrency(pSum));

      let prSum = 0;
      productions.forEach(function (pr) { if (pr.production_date === dStr) prSum += toNumber(pr.input_grain_kg, 0); });
      dailyProductionSeries.push(roundWeight(prSum));
    }

    // 7. Dataset Grafik Laba Rugi Bulanan (12 Bulan Tahun Berjalan)
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const monthlyGrossSeries = new Array(12).fill(0);
    const monthlyNetSeries = new Array(12).fill(0);

    for (let m = 0; m < 12; m++) {
      const ym = currentYearPrefix + '-' + ('0' + (m + 1)).slice(-2);
      let mGross = 0;
      let mExp = 0;
      sales.forEach(function (s) {
        if (String(s.sales_date).indexOf(ym) === 0) mGross += toNumber(s.gross_profit, 0);
      });
      expenses.forEach(function (e) {
        if (String(e.expense_date).indexOf(ym) === 0) mExp += toNumber(e.amount, 0);
      });
      monthlyGrossSeries[m] = roundCurrency(mGross);
      monthlyNetSeries[m] = roundCurrency(mGross - mExp);
    }

    // 8. Tabel Terbaru
    const recentPurchases = purchases.slice().sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    }).slice(0, 5).map(function (p) {
      p.supplier_name = supMap[p.supplier_id] || p.supplier_id;
      return p;
    });

    const recentSales = sales.slice().sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    }).slice(0, 5).map(function (s) {
      s.customer_name = cstMap[s.customer_id] || s.customer_id;
      return s;
    });

    const recentTransactions = journal.slice().sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    }).slice(0, 8);

    return apiSuccess('Data dashboard berhasil dimuat.', {
      kpis: {
        revenue_today: revenueToday,
        purchase_month_rp: purchaseThisMonthRp,
        purchase_month_kg: purchaseThisMonthKg,
        rice_produced_month_kg: riceProducedThisMonthKg,
        stock_gabah_kg: stockGabahKg,
        stock_beras_kg: stockBerasKg,
        stock_dedak_kg: stockDedakKg,
        stock_sekam_kg: stockSekamKg,
        gross_profit_month: grossProfitThisMonth,
        net_profit_month: netProfitThisMonth,
        total_receivables: totalReceivables,
        total_payables: totalPayables
      },
      charts: {
        daily_labels: last14Labels,
        daily_sales: dailySalesSeries,
        daily_purchases: dailyPurchaseSeries,
        daily_production_kg: dailyProductionSeries,
        monthly_labels: monthNames,
        monthly_gross_profit: monthlyGrossSeries,
        monthly_net_profit: monthlyNetSeries,
        stock_composition: {
          labels: ['Gabah', 'Beras', 'Dedak', 'Sekam'],
          values: [stockGabahKg, stockBerasKg, stockDedakKg, stockSekamKg]
        }
      },
      tables: {
        recent_transactions: recentTransactions,
        recent_purchases: recentPurchases,
        recent_sales: recentSales,
        low_stock_alerts: lowStockAlerts,
        unpaid_receivables: unpaidReceivables.slice(0, 10)
      }
    });
  } catch (err) {
    return apiError(err.message);
  }
}
