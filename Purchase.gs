/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Purchase.gs — Transaksi Pembelian Gabah & Alokasi Biaya Perolehan
 * ============================================================================
 */

/**
 * Mengambil seluruh daftar pembelian gabah beserta nama supplier & gudang.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getPurchasesList(userContext) {
  try {
    requirePermission(userContext, 'PURCHASE_VIEW');
    const purchases = getAllRecords(RMMS_CONFIG.SHEETS.PURCHASES);
    const suppliers = getAllRecords(RMMS_CONFIG.SHEETS.SUPPLIERS);
    const warehouses = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);

    const supMap = {};
    suppliers.forEach(function (s) { supMap[s.supplier_id] = s.supplier_name; });
    const whMap = {};
    warehouses.forEach(function (w) { whMap[w.warehouse_id] = w.warehouse_name; });

    const enriched = purchases.map(function (p) {
      p.supplier_name = supMap[p.supplier_id] || p.supplier_id;
      p.warehouse_name = whMap[p.warehouse_id] || p.warehouse_id;
      return p;
    });

    enriched.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    return apiSuccess('Data pembelian gabah berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil detail lengkap satu transaksi pembelian gabah beserta itemnya.
 *
 * @param {string} purchaseId
 * @param {Object} userContext
 * @return {Object}
 */
function getPurchaseById(purchaseId, userContext) {
  try {
    requirePermission(userContext, 'PURCHASE_VIEW');
    const header = getRecordById(RMMS_CONFIG.SHEETS.PURCHASES, purchaseId);
    if (!header) {
      return apiError('Transaksi pembelian "' + purchaseId + '" tidak ditemukan.');
    }
    const details = getAllRecords(RMMS_CONFIG.SHEETS.PURCHASE_DETAILS).filter(function (d) {
      return String(d.purchase_id) === String(purchaseId);
    });
    const supplier = getRecordById(RMMS_CONFIG.SHEETS.SUPPLIERS, header.supplier_id);
    header.supplier_name = supplier ? supplier.supplier_name : header.supplier_id;
    header.items = details;

    return apiSuccess('Detail pembelian berhasil dimuat.', header);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menyimpan transaksi pembelian gabah baru secara atomik:
 * 1. Menghitung Berat Netto = Berat Bruto - Berat Tara.
 * 2. Menghitung Total Pembelian = (Netto * Harga/kg) - Potongan + Biaya Angkut + Biaya Bongkar.
 * 3. Mengalokasikan biaya tambahan ke effective_unit_cost gabah masuk gudang.
 * 4. Menambah stok gabah di INVENTORY & STOCK_LEDGER + mencatat riwayat HPP.
 * 5. Mencatat kas keluar (jika tunai/transfer) dan/atau utang supplier (jika kredit/sebagian).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function createPurchase(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'PURCHASE_CREATE');
    validatePurchaseInput(payload);

    const supplier = getRecordById(RMMS_CONFIG.SHEETS.SUPPLIERS, payload.supplier_id);
    if (!supplier) {
      throw new Error('Supplier "' + payload.supplier_id + '" tidak ditemukan.');
    }

    const settings = getAllSettingsMap();
    const purchaseId = generateTransactionId('PB', RMMS_CONFIG.SHEETS.PURCHASES);
    const purchaseDate = normalizeDateISO(payload.purchase_date || todayDateISO());
    const nowStr = nowDateTimeISO();

    const transportCost = roundCurrency(toNumber(payload.transport_cost, 0));
    const unloadingCost = roundCurrency(toNumber(payload.unloading_cost, 0));
    const totalExtraCost = roundCurrency(transportCost + unloadingCost);

    let totalBruto = 0;
    let totalTara = 0;
    let totalNetto = 0;
    let subtotalAmount = 0;
    let totalDeduction = 0;

    const preparedItems = payload.items.map(function (item) {
      const bruto = roundWeight(toNumber(item.bruto_kg, 0));
      const tara = roundWeight(toNumber(item.tara_kg, 0));
      const netto = roundWeight(bruto - tara);
      const pricePerKg = roundCurrency(toNumber(item.price_per_kg, 0));
      const deduction = roundCurrency(toNumber(item.deduction_amount, 0));
      const grossLine = roundCurrency(netto * pricePerKg);

      totalBruto = roundWeight(totalBruto + bruto);
      totalTara = roundWeight(totalTara + tara);
      totalNetto = roundWeight(totalNetto + netto);
      subtotalAmount = roundCurrency(subtotalAmount + grossLine);
      totalDeduction = roundCurrency(totalDeduction + deduction);

      return {
        product_id: item.product_id,
        grain_variety: sanitizeText(item.grain_variety || ''),
        bruto_kg: bruto,
        tara_kg: tara,
        netto_kg: netto,
        moisture_percent: roundCurrency(toNumber(item.moisture_percent, 0)),
        empty_grain_percent: roundCurrency(toNumber(item.empty_grain_percent, 0)),
        price_per_kg: pricePerKg,
        deduction_amount: deduction,
        gross_line: grossLine
      };
    });

    const grandTotal = roundCurrency(subtotalAmount - totalDeduction + totalExtraCost);
    if (grandTotal <= 0) {
      throw new Error('Total pembelian bersih harus lebih besar dari Rp 0.');
    }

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

    const remainingPayable = roundCurrency(grandTotal - paidAmount);
    const paymentStatus = remainingPayable <= 0 ? 'LUNAS' : (paidAmount > 0 ? 'SEBAGIAN' : 'BELUM_LUNAS');

    // Alokasikan biaya angkut & bongkar secara proporsional berdasarkan berat netto tiap baris
    const detailRows = [];
    let extraAllocatedSum = 0;

    preparedItems.forEach(function (item, idx) {
      const weightRatio = totalNetto > 0 ? item.netto_kg / totalNetto : 0;
      const allocExtra = idx === preparedItems.length - 1
        ? roundCurrency(totalExtraCost - extraAllocatedSum)
        : roundCurrency(totalExtraCost * weightRatio);
      extraAllocatedSum = roundCurrency(extraAllocatedSum + allocExtra);

      const lineTotal = roundCurrency(item.gross_line - item.deduction_amount + allocExtra);
      const effectiveUnitCost = item.netto_kg > 0 ? roundCurrency(lineTotal / item.netto_kg) : item.price_per_kg;
      const detailId = purchaseId + '-D' + (idx + 1);

      detailRows.push({
        purchase_detail_id: detailId,
        purchase_id: purchaseId,
        product_id: item.product_id,
        grain_variety: item.grain_variety,
        bruto_kg: item.bruto_kg,
        tara_kg: item.tara_kg,
        netto_kg: item.netto_kg,
        moisture_percent: item.moisture_percent,
        empty_grain_percent: item.empty_grain_percent,
        price_per_kg: item.price_per_kg,
        deduction_amount: item.deduction_amount,
        allocated_extra_cost: allocExtra,
        line_total: lineTotal,
        effective_unit_cost: effectiveUnitCost,
        created_at: nowStr
      });

      // Tambah stok gabah ke INVENTORY & STOCK_LEDGER
      const stockRes = recordStockMovement({
        transaction_date: purchaseDate,
        warehouse_id: payload.warehouse_id,
        product_id: item.product_id,
        movement_type: 'IN_PURCHASE',
        reference_type: 'PURCHASE',
        reference_id: purchaseId,
        qty_in_kg: item.netto_kg,
        qty_out_kg: 0,
        unit_cost_idr: effectiveUnitCost,
        notes: 'Pembelian gabah dari ' + supplier.supplier_name,
        user_id: userContext.user_id
      });

      // Catat perubahan HPP rata-rata gabah pada COST_HISTORY
      recordCostHistoryEntry({
        effective_date: purchaseDate,
        product_id: item.product_id,
        warehouse_id: payload.warehouse_id,
        reference_type: 'PURCHASE',
        reference_id: purchaseId,
        prev_qty_kg: stockRes.prev_qty_kg,
        prev_avg_hpp: stockRes.prev_avg_cost,
        incoming_qty_kg: item.netto_kg,
        incoming_unit_cost: effectiveUnitCost,
        new_qty_kg: stockRes.new_qty_kg,
        new_avg_hpp: stockRes.new_avg_cost,
        user_id: userContext.user_id
      });
    });

    const purchaseHeader = {
      purchase_id: purchaseId,
      purchase_date: purchaseDate,
      supplier_id: payload.supplier_id,
      warehouse_id: payload.warehouse_id,
      total_bruto_kg: totalBruto,
      total_tara_kg: totalTara,
      total_netto_kg: totalNetto,
      subtotal_amount: subtotalAmount,
      quality_deduction_amount: totalDeduction,
      transport_cost: transportCost,
      unloading_cost: unloadingCost,
      grand_total: grandTotal,
      payment_method: paymentMethod,
      account_id: paidAmount > 0 ? payload.account_id : '',
      paid_amount: paidAmount,
      remaining_payable: remainingPayable,
      payment_status: paymentStatus,
      status: 'POSTED',
      notes: sanitizeText(payload.notes || ''),
      created_by: userContext.user_id,
      created_at: nowStr,
      updated_at: nowStr
    };

    insertRecord(RMMS_CONFIG.SHEETS.PURCHASES, purchaseHeader);
    batchInsertRecords(RMMS_CONFIG.SHEETS.PURCHASE_DETAILS, detailRows);

    // Jika ada pembayaran langsung, catat kas keluar di JOURNAL & CASH_BANK
    if (paidAmount > 0) {
      postJournalEntry({
        transaction_date: purchaseDate,
        reference_type: 'PURCHASE',
        reference_id: purchaseId,
        account_id: payload.account_id,
        category: 'PEMBELIAN_GABAH',
        cash_in: 0,
        cash_out: paidAmount,
        description: 'Pembayaran pembelian gabah ' + purchaseId + ' ke ' + supplier.supplier_name,
        user_id: userContext.user_id
      });
    }

    // Jika terdapat sisa utang, buat catatan di PAYABLES & tambah saldo utang supplier
    if (remainingPayable > 0) {
      const creditDays = toNumber(settings.DEFAULT_CREDIT_DAYS, 14);
      const dueDate = normalizeDateISO(payload.due_date || addDaysISO(purchaseDate, creditDays));
      const payableId = generateTransactionId('UTG', RMMS_CONFIG.SHEETS.PAYABLES);

      insertRecord(RMMS_CONFIG.SHEETS.PAYABLES, {
        payable_id: payableId,
        purchase_id: purchaseId,
        supplier_id: payload.supplier_id,
        purchase_date: purchaseDate,
        due_date: dueDate,
        original_amount: remainingPayable,
        paid_amount: 0,
        remaining_amount: remainingPayable,
        status: 'OPEN',
        last_payment_date: '',
        updated_at: nowStr
      });

      const updatedSupPayable = roundCurrency(toNumber(supplier.payable_balance, 0) + remainingPayable);
      updateRecord(RMMS_CONFIG.SHEETS.SUPPLIERS, supplier.supplier_id, {
        payable_balance: updatedSupPayable,
        updated_at: nowStr
      });
    }

    writeAuditLog(
      userContext,
      'PURCHASE',
      'CREATE',
      purchaseId,
      'Pembelian gabah ' + totalNetto + ' kg dari ' + supplier.supplier_name + ' senilai Rp ' + grandTotal,
      null,
      purchaseHeader
    );

    return apiSuccess('Transaksi pembelian gabah berhasil disimpan (' + purchaseId + ').', purchaseHeader);
  });
}

/**
 * Pembatalan (Void / Reversal) transaksi pembelian gabah dengan pembalikan stok & keuangan.
 *
 * @param {string} purchaseId
 * @param {string} reason
 * @param {Object} userContext
 * @return {Object}
 */
function voidPurchase(purchaseId, reason, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'PURCHASE_VOID');

    const purchase = getRecordById(RMMS_CONFIG.SHEETS.PURCHASES, purchaseId);
    if (!purchase) {
      throw new Error('Transaksi pembelian "' + purchaseId + '" tidak ditemukan.');
    }
    if (purchase.status === 'VOID') {
      throw new Error('Transaksi pembelian ini sudah berstatus VOID.');
    }

    const details = getAllRecords(RMMS_CONFIG.SHEETS.PURCHASE_DETAILS).filter(function (d) {
      return String(d.purchase_id) === String(purchaseId);
    });

    const nowStr = nowDateTimeISO();
    const todayStr = todayDateISO();

    // Balikkan stok gabah
    details.forEach(function (d) {
      recordStockMovement({
        transaction_date: todayStr,
        warehouse_id: purchase.warehouse_id,
        product_id: d.product_id,
        movement_type: 'VOID_REVERSAL',
        reference_type: 'VOID',
        reference_id: purchaseId,
        qty_in_kg: 0,
        qty_out_kg: d.netto_kg,
        notes: 'Void pembelian ' + purchaseId + ': ' + (reason || 'Pembatalan transaksi'),
        user_id: userContext.user_id
      });
    });

    // Balikkan kas keluar jika ada pembayaran
    if (toNumber(purchase.paid_amount, 0) > 0 && purchase.account_id) {
      postJournalEntry({
        transaction_date: todayStr,
        reference_type: 'VOID',
        reference_id: purchaseId,
        account_id: purchase.account_id,
        category: 'VOID_PEMBELIAN',
        cash_in: roundCurrency(purchase.paid_amount),
        cash_out: 0,
        description: 'Pengembalian dana void pembelian ' + purchaseId,
        user_id: userContext.user_id
      });
    }

    // Balikkan utang jika ada
    const payables = getAllRecords(RMMS_CONFIG.SHEETS.PAYABLES).filter(function (p) {
      return String(p.purchase_id) === String(purchaseId) && p.status !== 'VOID';
    });
    payables.forEach(function (pay) {
      const rem = roundCurrency(pay.remaining_amount);
      updateRecord(RMMS_CONFIG.SHEETS.PAYABLES, pay.payable_id, {
        remaining_amount: 0,
        status: 'VOID',
        updated_at: nowStr
      });
      if (rem > 0) {
        const sup = getRecordById(RMMS_CONFIG.SHEETS.SUPPLIERS, pay.supplier_id);
        if (sup) {
          updateRecord(RMMS_CONFIG.SHEETS.SUPPLIERS, sup.supplier_id, {
            payable_balance: roundCurrency(Math.max(0, toNumber(sup.payable_balance, 0) - rem)),
            updated_at: nowStr
          });
        }
      }
    });

    const updated = updateRecord(RMMS_CONFIG.SHEETS.PURCHASES, purchaseId, {
      status: 'VOID',
      notes: (purchase.notes ? purchase.notes + ' | ' : '') + 'VOID: ' + (reason || 'Dibatalkan'),
      updated_at: nowStr
    });

    writeAuditLog(
      userContext,
      'PURCHASE',
      'VOID',
      purchaseId,
      'Membatalkan (VOID) pembelian ' + purchaseId + '. Alasan: ' + (reason || '-')
    );

    return apiSuccess('Transaksi pembelian ' + purchaseId + ' berhasil dibatalkan (VOID).', updated);
  });
}