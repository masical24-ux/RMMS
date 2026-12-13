/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Sales.gs — Penjualan Multi-Produk, Snapshot HPP, & Laba Kotor
 * ============================================================================
 */

/**
 * Mengambil daftar transaksi penjualan beserta nama pelanggan & gudang.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getSalesList(userContext) {
  try {
    requirePermission(userContext, 'SALES_VIEW');
    const sales = getAllRecords(RMMS_CONFIG.SHEETS.SALES);
    const customers = getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS);
    const warehouses = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);

    const cstMap = {};
    customers.forEach(function (c) { cstMap[c.customer_id] = c.customer_name; });/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Sales.gs — Penjualan Multi-Produk, Snapshot HPP, & Laba Kotor
 * ============================================================================
 */

/**
 * Mengambil daftar transaksi penjualan beserta nama pelanggan & gudang.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getSalesList(userContext) {
  try {
    requirePermission(userContext, 'SALES_VIEW');
    const sales = getAllRecords(RMMS_CONFIG.SHEETS.SALES);
    const customers = getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS);
    const warehouses = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);

    const cstMap = {};
    customers.forEach(function (c) { cstMap[c.customer_id] = c.customer_name; });
    const whMap = {};
    warehouses.forEach(function (w) { whMap[w.warehouse_id] = w.warehouse_name; });

    const enriched = sales.map(function (s) {
      s.customer_name = cstMap[s.customer_id] || s.customer_id;
      s.warehouse_name = whMap[s.warehouse_id] || s.warehouse_id;
      return s;
    });

    enriched.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    return apiSuccess('Data penjualan berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil detail lengkap satu invoice penjualan beserta item produknya (untuk cetak nota/invoice).
 *
 * @param {string} salesId
 * @param {Object} userContext
 * @return {Object}
 */
function getSaleById(salesId, userContext) {
  try {
    requirePermission(userContext, 'SALES_VIEW');
    const header = getRecordById(RMMS_CONFIG.SHEETS.SALES, salesId);
    if (!header) {
      return apiError('Transaksi penjualan "' + salesId + '" tidak ditemukan.');
    }

    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const details = getAllRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS).filter(function (d) {
      return String(d.sales_id) === String(salesId);
    }).map(function (d) {
      const p = prdMap[d.product_id] || {};
      d.product_name = p.product_name || d.product_id;
      d.product_code = p.product_code || '';
      return d;
    });

    const customer = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, header.customer_id);
    header.customer_name = customer ? customer.customer_name : header.customer_id;
    header.customer_phone = customer ? customer.phone : '-';
    header.customer_address = customer ? customer.address : '-';
    header.items = details;

    return apiSuccess('Detail invoice penjualan berhasil dimuat.', header);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menyimpan transaksi penjualan multi-produk secara atomik:
 * 1. Mengonversi satuan input (kg, karung, kuintal, ton) ke kg.
 * 2. Mengurangi stok dari INVENTORY & STOCK_LEDGER dan mengunci snapshot HPP saat transaksi.
 * 3. Menghitung Total Penjualan, Snapshot HPP Penjualan, dan Laba Kotor.
 * 4. Mencatat kas masuk di JOURNAL (jika tunai/transfer) dan/atau piutang di RECEIVABLES (jika kredit/sebagian).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function createSale(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'SALES_CREATE');
    validateSalesInput(payload);

    const customer = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, payload.customer_id);
    if (!customer) {
      throw new Error('Pelanggan "' + payload.customer_id + '" tidak ditemukan.');
    }

    const settings = getAllSettingsMap();
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const salesId = generateTransactionId('SL', RMMS_CONFIG.SHEETS.SALES);
    const invoiceNumber = 'INV-MBR-' + salesId.replace('SL-', '');
    const salesDate = normalizeDateISO(payload.sales_date || todayDateISO());
    const nowStr = nowDateTimeISO();

    let subtotalAmount = 0;
    let totalItemDiscount = 0;
    let totalHppSnapshot = 0;
    const detailRows = [];

    payload.items.forEach(function (item, idx) {
      const prd = prdMap[item.product_id];
      if (!prd) {
        throw new Error('Produk "' + item.product_id + '" tidak ditemukan.');
      }

      const inputQty = roundWeight(toNumber(item.input_qty, 0));
      const inputUnit = String(item.input_unit || 'kg').toLowerCase();
      const qtyKg = convertUnitToKg(inputQty, inputUnit, prd, settings);
      const pricePerUnit = roundCurrency(toNumber(item.selling_price_per_unit, 0));
      const grossLine = roundCurrency(inputQty * pricePerUnit);
      const lineDiscount = roundCurrency(toNumber(item.discount_amount, 0));
      const lineTotal = roundCurrency(grossLine - lineDiscount);
      const pricePerKg = qtyKg > 0 ? roundCurrency(lineTotal / qtyKg) : pricePerUnit;

      // Keluarkan stok dari gudang & ambil snapshot HPP aktual saat transaksi
      const stockRes = recordStockMovement({
        transaction_date: salesDate,
        warehouse_id: payload.warehouse_id,
        product_id: item.product_id,
        movement_type: 'OUT_SALES',
        reference_type: 'SALES',
        reference_id: salesId,
        qty_in_kg: 0,
        qty_out_kg: qtyKg,
        notes: 'Penjualan ' + invoiceNumber + ' ke ' + customer.customer_name,
        user_id: userContext.user_id
      });

      const hppPerKgSnapshot = stockRes.used_unit_cost;
      const lineHppTotal = roundCurrency(qtyKg * hppPerKgSnapshot);
      const lineGrossProfit = roundCurrency(lineTotal - lineHppTotal);

      subtotalAmount = roundCurrency(subtotalAmount + grossLine);
      totalItemDiscount = roundCurrency(totalItemDiscount + lineDiscount);
      totalHppSnapshot = roundCurrency(totalHppSnapshot + lineHppTotal);

      detailRows.push({
        sales_detail_id: salesId + '-D' + (idx + 1),
        sales_id: salesId,
        product_id: item.product_id,
        input_qty: inputQty,
        input_unit: inputUnit,
        qty_kg: qtyKg,
        selling_price_per_unit: pricePerUnit,
        selling_price_per_kg: pricePerKg,
        discount_amount: lineDiscount,
        line_total: lineTotal,
        hpp_per_kg_snapshot: hppPerKgSnapshot,
        line_hpp_total: lineHppTotal,
        line_gross_profit: lineGrossProfit,
        created_at: nowStr
      });
    });

    const headerDiscount = roundCurrency(toNumber(payload.discount_amount, 0));
    const totalDiscount = roundCurrency(totalItemDiscount + headerDiscount);
    const grandTotal = roundCurrency(subtotalAmount - totalDiscount);

    if (grandTotal <= 0) {
      throw new Error('Total penjualan bersih harus lebih besar dari Rp 0.');
    }

    const grossProfit = roundCurrency(grandTotal - totalHppSnapshot);
    const paymentMethod = String(payload.payment_method || 'TUNAI').toUpperCase();
    let paidAmount = 0;

    if (paymentMethod === 'TUNAI' || paymentMethod === 'TRANSFER') {
      paidAmount = grandTotal;
    } else if (paymentMethod === 'KREDIT') {
      paidAmount = 0;
    } else if (paymentMethod === 'CAMPURAN') {
      paidAmount = roundCurrency(toNumber(payload.paid_amount, 0));
      if (paidAmount < 0 || paidAmount > grandTotal) {
        throw new Error('Jumlah dibayar pada metode CAMPURAN tidak valid.');
      }
    }

    const remainingReceivable = roundCurrency(grandTotal - paidAmount);
    const paymentStatus = remainingReceivable <= 0 ? 'LUNAS' : (paidAmount > 0 ? 'SEBAGIAN' : 'BELUM_LUNAS');
    const creditDays = toNumber(settings.DEFAULT_CREDIT_DAYS, 14);
    const dueDate = remainingReceivable > 0
      ? normalizeDateISO(payload.due_date || addDaysISO(salesDate, creditDays))
      : salesDate;

    // Validasi limit kredit pelanggan jika ada penjualan kredit
    if (remainingReceivable > 0 && toNumber(customer.credit_limit, 0) > 0) {
      const projectedReceivable = roundCurrency(toNumber(customer.receivable_balance, 0) + remainingReceivable);
      if (projectedReceivable > toNumber(customer.credit_limit, 0)) {
        throw new Error(
          'Limit kredit pelanggan "' + customer.customer_name + '" terlampaui. Limit: Rp ' +
          toNumber(customer.credit_limit, 0).toLocaleString('id-ID') +
          ', total piutang akan menjadi: Rp ' + projectedReceivable.toLocaleString('id-ID')
        );
      }
    }

    const salesHeader = {
      sales_id: salesId,
      invoice_number: invoiceNumber,
      sales_date: salesDate,
      customer_id: payload.customer_id,
      warehouse_id: payload.warehouse_id,
      subtotal_amount: subtotalAmount,
      discount_amount: totalDiscount,
      grand_total: grandTotal,
      total_hpp_snapshot: totalHppSnapshot,
      gross_profit: grossProfit,
      payment_method: paymentMethod,
      account_id: paidAmount > 0 ? payload.account_id : '',
      paid_amount: paidAmount,
      remaining_receivable: remainingReceivable,
      payment_status: paymentStatus,
      due_date: dueDate,
      status: 'POSTED',
      notes: sanitizeText(payload.notes || ''),
      created_by: userContext.user_id,
      created_at: nowStr,
      updated_at: nowStr
    };

    insertRecord(RMMS_CONFIG.SHEETS.SALES, salesHeader);
    batchInsertRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS, detailRows);

    // Jika ada pembayaran langsung, catat kas masuk di JOURNAL & CASH_BANK
    if (paidAmount > 0) {
      postJournalEntry({
        transaction_date: salesDate,
        reference_type: 'SALES',
        reference_id: salesId,
        account_id: payload.account_id,
        category: 'PENJUALAN_PRODUK',
        cash_in: paidAmount,
        cash_out: 0,
        description: 'Penerimaan penjualan ' + invoiceNumber + ' dari ' + customer.customer_name,
        user_id: userContext.user_id
      });
    }

    // Jika terdapat sisa piutang, buat catatan di RECEIVABLES & tambah saldo piutang pelanggan
    if (remainingReceivable > 0) {
      const receivableId = generateTransactionId('PIU', RMMS_CONFIG.SHEETS.RECEIVABLES);
      insertRecord(RMMS_CONFIG.SHEETS.RECEIVABLES, {
        receivable_id: receivableId,
        sales_id: salesId,
        customer_id: payload.customer_id,
        invoice_date: salesDate,
        due_date: dueDate,
        original_amount: remainingReceivable,
        paid_amount: 0,
        remaining_amount: remainingReceivable,
        status: 'OPEN',
        last_payment_date: '',
        updated_at: nowStr
      });

      const updatedCstBal = roundCurrency(toNumber(customer.receivable_balance, 0) + remainingReceivable);
      updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, customer.customer_id, {
        receivable_balance: updatedCstBal,
        updated_at: nowStr
      });
    }

    writeAuditLog(
      userContext,
      'SALES',
      'CREATE',
      salesId,
      'Penjualan ' + invoiceNumber + ' ke ' + customer.customer_name + ' senilai Rp ' + grandTotal + ' (Laba Kotor: Rp ' + grossProfit + ')',
      null,
      salesHeader
    );

    return apiSuccess('Transaksi penjualan berhasil disimpan (' + invoiceNumber + ').', {
      header: salesHeader,
      items: detailRows
    });
  });
}

/**
 * Pembatalan (Void / Reversal) transaksi penjualan dengan pembalikan stok & piutang/kas.
 *
 * @param {string} salesId
 * @param {string} reason
 * @param {Object} userContext
 * @return {Object}
 */
function voidSale(salesId, reason, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'SALES_VOID');

    const sale = getRecordById(RMMS_CONFIG.SHEETS.SALES, salesId);
    if (!sale) {
      throw new Error('Transaksi penjualan "' + salesId + '" tidak ditemukan.');
    }
    if (sale.status === 'VOID') {
      throw new Error('Transaksi penjualan ini sudah berstatus VOID.');
    }

    const details = getAllRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS).filter(function (d) {
      return String(d.sales_id) === String(salesId);
    });

    const todayStr = todayDateISO();
    const nowStr = nowDateTimeISO();

    // Kembalikan stok produk ke gudang
    details.forEach(function (d) {
      recordStockMovement({
        transaction_date: todayStr,
        warehouse_id: sale.warehouse_id,
        product_id: d.product_id,
        movement_type: 'VOID_REVERSAL',
        reference_type: 'VOID',
        reference_id: salesId,
        qty_in_kg: d.qty_kg,
        qty_out_kg: 0,
        unit_cost_idr: d.hpp_per_kg_snapshot,
        notes: 'Void penjualan ' + sale.invoice_number,
        user_id: userContext.user_id
      });
    });

    // Balikkan kas masuk jika ada
    if (toNumber(sale.paid_amount, 0) > 0 && sale.account_id) {
      postJournalEntry({
        transaction_date: todayStr,
        reference_type: 'VOID',
        reference_id: salesId,
        account_id: sale.account_id,
        category: 'VOID_PENJUALAN',
        cash_in: 0,
        cash_out: roundCurrency(sale.paid_amount),
        description: 'Pengembalian dana void penjualan ' + sale.invoice_number,
        user_id: userContext.user_id
      });
    }

    // Batalkan piutang terkait
    const recs = getAllRecords(RMMS_CONFIG.SHEETS.RECEIVABLES).filter(function (r) {
      return String(r.sales_id) === String(salesId) && r.status !== 'VOID';
    });
    recs.forEach(function (r) {
      const rem = roundCurrency(r.remaining_amount);
      updateRecord(RMMS_CONFIG.SHEETS.RECEIVABLES, r.receivable_id, {
        remaining_amount: 0,
        status: 'VOID',
        updated_at: nowStr
      });
      if (rem > 0) {
        const cst = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, r.customer_id);
        if (cst) {
          updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, cst.customer_id, {
            receivable_balance: roundCurrency(Math.max(0, toNumber(cst.receivable_balance, 0) - rem)),
            updated_at: nowStr
          });
        }
      }
    });

    const updated = updateRecord(RMMS_CONFIG.SHEETS.SALES, salesId, {
      status: 'VOID',
      notes: (sale.notes ? sale.notes + ' | ' : '') + 'VOID: ' + (reason || 'Dibatalkan'),
      updated_at: nowStr
    });

    writeAuditLog(
      userContext,
      'SALES',
      'VOID',
      salesId,
      'Membatalkan (VOID) penjualan ' + sale.invoice_number + '. Alasan: ' + (reason || '-')
    );

    return apiSuccess('Transaksi penjualan ' + sale.invoice_number + ' berhasil dibatalkan (VOID).', updated);
  });
}

    const whMap = {};
    warehouses.forEach(function (w) { whMap[w.warehouse_id] = w.warehouse_name; });

    const enriched = sales.map(function (s) {
      s.customer_name = cstMap[s.customer_id] || s.customer_id;
      s.warehouse_name = whMap[s.warehouse_id] || s.warehouse_id;
      return s;
    });

    enriched.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    return apiSuccess('Data penjualan berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil detail lengkap satu invoice penjualan beserta item produknya (untuk cetak nota/invoice).
 *
 * @param {string} salesId
 * @param {Object} userContext
 * @return {Object}
 */
function getSaleById(salesId, userContext) {
  try {
    requirePermission(userContext, 'SALES_VIEW');
    const header = getRecordById(RMMS_CONFIG.SHEETS.SALES, salesId);
    if (!header) {
      return apiError('Transaksi penjualan "' + salesId + '" tidak ditemukan.');
    }

    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const details = getAllRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS).filter(function (d) {
      return String(d.sales_id) === String(salesId);
    }).map(function (d) {
      const p = prdMap[d.product_id] || {};
      d.product_name = p.product_name || d.product_id;
      d.product_code = p.product_code || '';
      return d;
    });

    const customer = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, header.customer_id);
    header.customer_name = customer ? customer.customer_name : header.customer_id;
    header.customer_phone = customer ? customer.phone : '-';
    header.customer_address = customer ? customer.address : '-';
    header.items = details;

    return apiSuccess('Detail invoice penjualan berhasil dimuat.', header);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menyimpan transaksi penjualan multi-produk secara atomik:
 * 1. Mengonversi satuan input (kg, karung, kuintal, ton) ke kg.
 * 2. Mengurangi stok dari INVENTORY & STOCK_LEDGER dan mengunci snapshot HPP saat transaksi.
 * 3. Menghitung Total Penjualan, Snapshot HPP Penjualan, dan Laba Kotor.
 * 4. Mencatat kas masuk di JOURNAL (jika tunai/transfer) dan/atau piutang di RECEIVABLES (jika kredit/sebagian).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function createSale(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'SALES_CREATE');
    validateSalesInput(payload);

    const customer = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, payload.customer_id);
    if (!customer) {
      throw new Error('Pelanggan "' + payload.customer_id + '" tidak ditemukan.');
    }

    const settings = getAllSettingsMap();
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const salesId = generateTransactionId('SL', RMMS_CONFIG.SHEETS.SALES);
    const invoiceNumber = 'INV-MBR-' + salesId.replace('SL-', '');
    const salesDate = normalizeDateISO(payload.sales_date || todayDateISO());
    const nowStr = nowDateTimeISO();

    let subtotalAmount = 0;
    let totalItemDiscount = 0;
    let totalHppSnapshot = 0;
    const detailRows = [];

    payload.items.forEach(function (item, idx) {
      const prd = prdMap[item.product_id];
      if (!prd) {
        throw new Error('Produk "' + item.product_id + '" tidak ditemukan.');
      }

      const inputQty = roundWeight(toNumber(item.input_qty, 0));
      const inputUnit = String(item.input_unit || 'kg').toLowerCase();
      const qtyKg = convertUnitToKg(inputQty, inputUnit, prd, settings);
      const pricePerUnit = roundCurrency(toNumber(item.selling_price_per_unit, 0));
      const grossLine = roundCurrency(inputQty * pricePerUnit);
      const lineDiscount = roundCurrency(toNumber(item.discount_amount, 0));
      const lineTotal = roundCurrency(grossLine - lineDiscount);
      const pricePerKg = qtyKg > 0 ? roundCurrency(lineTotal / qtyKg) : pricePerUnit;

      // Keluarkan stok dari gudang & ambil snapshot HPP aktual saat transaksi
      const stockRes = recordStockMovement({
        transaction_date: salesDate,
        warehouse_id: payload.warehouse_id,
        product_id: item.product_id,
        movement_type: 'OUT_SALES',
        reference_type: 'SALES',
        reference_id: salesId,
        qty_in_kg: 0,
        qty_out_kg: qtyKg,
        notes: 'Penjualan ' + invoiceNumber + ' ke ' + customer.customer_name,
        user_id: userContext.user_id
      });

      const hppPerKgSnapshot = stockRes.used_unit_cost;
      const lineHppTotal = roundCurrency(qtyKg * hppPerKgSnapshot);
      const lineGrossProfit = roundCurrency(lineTotal - lineHppTotal);

      subtotalAmount = roundCurrency(subtotalAmount + grossLine);
      totalItemDiscount = roundCurrency(totalItemDiscount + lineDiscount);
      totalHppSnapshot = roundCurrency(totalHppSnapshot + lineHppTotal);

      detailRows.push({
        sales_detail_id: salesId + '-D' + (idx + 1),
        sales_id: salesId,
        product_id: item.product_id,
        input_qty: inputQty,
        input_unit: inputUnit,
        qty_kg: qtyKg,
        selling_price_per_unit: pricePerUnit,
        selling_price_per_kg: pricePerKg,
        discount_amount: lineDiscount,
        line_total: lineTotal,
        hpp_per_kg_snapshot: hppPerKgSnapshot,
        line_hpp_total: lineHppTotal,
        line_gross_profit: lineGrossProfit,
        created_at: nowStr
      });
    });

    const headerDiscount = roundCurrency(toNumber(payload.discount_amount, 0));
    const totalDiscount = roundCurrency(totalItemDiscount + headerDiscount);
    const grandTotal = roundCurrency(subtotalAmount - totalDiscount);

    if (grandTotal <= 0) {
      throw new Error('Total penjualan bersih harus lebih besar dari Rp 0.');
    }

    const grossProfit = roundCurrency(grandTotal - totalHppSnapshot);
    const paymentMethod = String(payload.payment_method || 'TUNAI').toUpperCase();
    let paidAmount = 0;

    if (paymentMethod === 'TUNAI' || paymentMethod === 'TRANSFER') {
      paidAmount = grandTotal;
    } else if (paymentMethod === 'KREDIT') {
      paidAmount = 0;
    } else if (paymentMethod === 'CAMPURAN') {
      paidAmount = roundCurrency(toNumber(payload.paid_amount, 0));
      if (paidAmount < 0 || paidAmount > grandTotal) {
        throw new Error('Jumlah dibayar pada metode CAMPURAN tidak valid.');
      }
    }

    const remainingReceivable = roundCurrency(grandTotal - paidAmount);
    const paymentStatus = remainingReceivable <= 0 ? 'LUNAS' : (paidAmount > 0 ? 'SEBAGIAN' : 'BELUM_LUNAS');
    const creditDays = toNumber(settings.DEFAULT_CREDIT_DAYS, 14);
    const dueDate = remainingReceivable > 0
      ? normalizeDateISO(payload.due_date || addDaysISO(salesDate, creditDays))
      : salesDate;

    // Validasi limit kredit pelanggan jika ada penjualan kredit
    if (remainingReceivable > 0 && toNumber(customer.credit_limit, 0) > 0) {
      const projectedReceivable = roundCurrency(toNumber(customer.receivable_balance, 0) + remainingReceivable);
      if (projectedReceivable > toNumber(customer.credit_limit, 0)) {
        throw new Error(
          'Limit kredit pelanggan "' + customer.customer_name + '" terlampaui. Limit: Rp ' +
          toNumber(customer.credit_limit, 0).toLocaleString('id-ID') +
          ', total piutang akan menjadi: Rp ' + projectedReceivable.toLocaleString('id-ID')
        );
      }
    }

    const salesHeader = {
      sales_id: salesId,
      invoice_number: invoiceNumber,
      sales_date: salesDate,
      customer_id: payload.customer_id,
      warehouse_id: payload.warehouse_id,
      subtotal_amount: subtotalAmount,
      discount_amount: totalDiscount,
      grand_total: grandTotal,
      total_hpp_snapshot: totalHppSnapshot,
      gross_profit: grossProfit,
      payment_method: paymentMethod,
      account_id: paidAmount > 0 ? payload.account_id : '',
      paid_amount: paidAmount,
      remaining_receivable: remainingReceivable,
      payment_status: paymentStatus,
      due_date: dueDate,
      status: 'POSTED',
      notes: sanitizeText(payload.notes || ''),
      created_by: userContext.user_id,
      created_at: nowStr,
      updated_at: nowStr
    };

    insertRecord(RMMS_CONFIG.SHEETS.SALES, salesHeader);
    batchInsertRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS, detailRows);

    // Jika ada pembayaran langsung, catat kas masuk di JOURNAL & CASH_BANK
    if (paidAmount > 0) {
      postJournalEntry({
        transaction_date: salesDate,
        reference_type: 'SALES',
        reference_id: salesId,
        account_id: payload.account_id,
        category: 'PENJUALAN_PRODUK',
        cash_in: paidAmount,
        cash_out: 0,
        description: 'Penerimaan penjualan ' + invoiceNumber + ' dari ' + customer.customer_name,
        user_id: userContext.user_id
      });
    }

    // Jika terdapat sisa piutang, buat catatan di RECEIVABLES & tambah saldo piutang pelanggan
    if (remainingReceivable > 0) {
      const receivableId = generateTransactionId('PIU', RMMS_CONFIG.SHEETS.RECEIVABLES);
      insertRecord(RMMS_CONFIG.SHEETS.RECEIVABLES, {
        receivable_id: receivableId,
        sales_id: salesId,
        customer_id: payload.customer_id,
        invoice_date: salesDate,
        due_date: dueDate,
        original_amount: remainingReceivable,
        paid_amount: 0,
        remaining_amount: remainingReceivable,
        status: 'OPEN',
        last_payment_date: '',
        updated_at: nowStr
      });

      const updatedCstBal = roundCurrency(toNumber(customer.receivable_balance, 0) + remainingReceivable);
      updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, customer.customer_id, {
        receivable_balance: updatedCstBal,
        updated_at: nowStr
      });
    }

    writeAuditLog(
      userContext,
      'SALES',
      'CREATE',
      salesId,
      'Penjualan ' + invoiceNumber + ' ke ' + customer.customer_name + ' senilai Rp ' + grandTotal + ' (Laba Kotor: Rp ' + grossProfit + ')',
      null,
      salesHeader
    );

    return apiSuccess('Transaksi penjualan berhasil disimpan (' + invoiceNumber + ').', {
      header: salesHeader,
      items: detailRows
    });
  });
}

/**
 * Pembatalan (Void / Reversal) transaksi penjualan dengan pembalikan stok & piutang/kas.
 *
 * @param {string} salesId
 * @param {string} reason
 * @param {Object} userContext
 * @return {Object}
 */
function voidSale(salesId, reason, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'SALES_VOID');

    const sale = getRecordById(RMMS_CONFIG.SHEETS.SALES, salesId);
    if (!sale) {
      throw new Error('Transaksi penjualan "' + salesId + '" tidak ditemukan.');
    }
    if (sale.status === 'VOID') {
      throw new Error('Transaksi penjualan ini sudah berstatus VOID.');
    }

    const details = getAllRecords(RMMS_CONFIG.SHEETS.SALES_DETAILS).filter(function (d) {
      return String(d.sales_id) === String(salesId);
    });

    const todayStr = todayDateISO();
    const nowStr = nowDateTimeISO();

    // Kembalikan stok produk ke gudang
    details.forEach(function (d) {
      recordStockMovement({
        transaction_date: todayStr,
        warehouse_id: sale.warehouse_id,
        product_id: d.product_id,
        movement_type: 'VOID_REVERSAL',
        reference_type: 'VOID',
        reference_id: salesId,
        qty_in_kg: d.qty_kg,
        qty_out_kg: 0,
        unit_cost_idr: d.hpp_per_kg_snapshot,
        notes: 'Void penjualan ' + sale.invoice_number,
        user_id: userContext.user_id
      });
    });

    // Balikkan kas masuk jika ada
    if (toNumber(sale.paid_amount, 0) > 0 && sale.account_id) {
      postJournalEntry({
        transaction_date: todayStr,
        reference_type: 'VOID',
        reference_id: salesId,
        account_id: sale.account_id,
        category: 'VOID_PENJUALAN',
        cash_in: 0,
        cash_out: roundCurrency(sale.paid_amount),
        description: 'Pengembalian dana void penjualan ' + sale.invoice_number,
        user_id: userContext.user_id
      });
    }

    // Batalkan piutang terkait
    const recs = getAllRecords(RMMS_CONFIG.SHEETS.RECEIVABLES).filter(function (r) {
      return String(r.sales_id) === String(salesId) && r.status !== 'VOID';
    });
    recs.forEach(function (r) {
      const rem = roundCurrency(r.remaining_amount);
      updateRecord(RMMS_CONFIG.SHEETS.RECEIVABLES, r.receivable_id, {
        remaining_amount: 0,
        status: 'VOID',
        updated_at: nowStr
      });
      if (rem > 0) {
        const cst = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, r.customer_id);
        if (cst) {
          updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, cst.customer_id, {
            receivable_balance: roundCurrency(Math.max(0, toNumber(cst.receivable_balance, 0) - rem)),
            updated_at: nowStr
          });
        }
      }
    });

    const updated = updateRecord(RMMS_CONFIG.SHEETS.SALES, salesId, {
      status: 'VOID',
      notes: (sale.notes ? sale.notes + ' | ' : '') + 'VOID: ' + (reason || 'Dibatalkan'),
      updated_at: nowStr
    });

    writeAuditLog(
      userContext,
      'SALES',
      'VOID',
      salesId,
      'Membatalkan (VOID) penjualan ' + sale.invoice_number + '. Alasan: ' + (reason || '-')
    );

    return apiSuccess('Transaksi penjualan ' + sale.invoice_number + ' berhasil dibatalkan (VOID).', updated);
  });
}
