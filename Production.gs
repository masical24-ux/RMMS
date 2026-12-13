/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Production.gs — Proses Penggilingan Padi, Rendemen, & Integrasi HPP
 * ============================================================================
 */

/**
 * Mengambil daftar riwayat batch produksi penggilingan.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getProductionsList(userContext) {
  try {
    requirePermission(userContext, 'PRODUCTION_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION);
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const outputs = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION_OUTPUTS);

    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const outByProdId = {};
    outputs.forEach(function (o) {
      if (!outByProdId[o.production_id]) outByProdId[o.production_id] = [];
      const prd = prdMap[o.product_id] || {};
      o.product_name = prd.product_name || o.product_id;
      o.product_type = prd.product_type || '';
      outByProdId[o.production_id].push(o);
    });

    const enriched = records.map(function (rec) {
      const rawPrd = prdMap[rec.raw_product_id] || {};
      rec.raw_product_name = rawPrd.product_name || rec.raw_product_id;
      rec.outputs = outByProdId[rec.production_id] || [];
      return rec;
    });

    enriched.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    return apiSuccess('Data produksi penggilingan berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil detail lengkap satu batch produksi beserta rincian biaya & output HPP.
 *
 * @param {string} productionId
 * @param {Object} userContext
 * @return {Object}
 */
function getProductionById(productionId, userContext) {
  try {
    requirePermission(userContext, 'PRODUCTION_VIEW');
    const prod = getRecordById(RMMS_CONFIG.SHEETS.PRODUCTION, productionId);
    if (!prod) {
      return apiError('Batch produksi "' + productionId + '" tidak ditemukan.');
    }

    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    const costs = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION_COSTS).filter(function (c) {
      return String(c.production_id) === String(productionId);
    });
    const outputs = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION_OUTPUTS).filter(function (o) {
      return String(o.production_id) === String(productionId);
    }).map(function (o) {
      const p = prdMap[o.product_id] || {};
      o.product_name = p.product_name || o.product_id;
      o.product_type = p.product_type || '';
      return o;
    });

    prod.raw_product_name = prdMap[prod.raw_product_id] ? prdMap[prod.raw_product_id].product_name : prod.raw_product_id;
    prod.costs = costs;
    prod.outputs = outputs;

    return apiSuccess('Detail batch produksi berhasil dimuat.', prod);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menyimpan proses produksi penggilingan padi secara atomik:
 * 1. Memvalidasi ketersediaan stok gabah di gudang asal.
 * 2. Mengurangi stok gabah di INVENTORY & STOCK_LEDGER dan mengunci harga pokok gabah aktual.
 * 3. Memisahkan biaya produksi gabungan (JOINT_COST) dan biaya khusus (SPECIFIC_PRODUCT).
 * 4. Menghitung rendemen Beras, Dedak, Sekam, serta Susut (kg & %).
 * 5. Menghitung alokasi HPP via Costing.gs.
 * 6. Menambahkan stok Beras, Dedak, dan Sekam ke gudang tujuan + mengupdate HPP rata-rata persediaan.
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function createProduction(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'PRODUCTION_CREATE');
    validateProductionInput(payload);

    const settings = getAllSettingsMap();
    const productionId = generateTransactionId('PRD', RMMS_CONFIG.SHEETS.PRODUCTION);
    const batchNumber = payload.batch_number
      ? sanitizeText(payload.batch_number)
      : 'BATCH-' + Utilities.formatDate(new Date(), RMMS_CONFIG.TIMEZONE, 'yyyyMMdd-HHmm');
    const prodDate = normalizeDateISO(payload.production_date || todayDateISO());
    const nowStr = nowDateTimeISO();

    const inputGrainKg = roundWeight(toNumber(payload.input_grain_kg, 0));

    // 1. Keluarkan bahan baku gabah dari stok gudang asal
    const grainOutRes = recordStockMovement({
      transaction_date: prodDate,
      warehouse_id: payload.source_warehouse_id,
      product_id: payload.raw_product_id,
      movement_type: 'OUT_PRODUCTION',
      reference_type: 'PRODUCTION',
      reference_id: productionId,
      qty_in_kg: 0,
      qty_out_kg: inputGrainKg,
      notes: 'Bahan baku penggilingan batch ' + batchNumber,
      user_id: userContext.user_id
    });

    const grainUnitCost = grainOutRes.used_unit_cost;
    const totalGrainCost = roundCurrency(inputGrainKg * grainUnitCost);

    // 2. Kumpulkan & pisahkan biaya proses produksi (JOINT_COST vs SPECIFIC_PRODUCT)
    const costItems = Array.isArray(payload.costs) ? payload.costs : [];
    let totalJointProcessingCost = 0;
    let totalSpecificProcessingCost = 0;
    const specificCostByProduct = {};
    const costRowsToInsert = [];

    costItems.forEach(function (c, idx) {
      const amt = roundCurrency(toNumber(c.amount, 0));
      if (amt <= 0) return;

      const scope = String(c.cost_scope || 'JOINT_COST').toUpperCase();
      const targetPrd = scope === 'SPECIFIC_PRODUCT' ? String(c.target_product_id || '') : '';

      if (scope === 'SPECIFIC_PRODUCT' && targetPrd) {
        totalSpecificProcessingCost = roundCurrency(totalSpecificProcessingCost + amt);
        specificCostByProduct[targetPrd] = roundCurrency((specificCostByProduct[targetPrd] || 0) + amt);
      } else {
        totalJointProcessingCost = roundCurrency(totalJointProcessingCost + amt);
      }

      costRowsToInsert.push({
        prod_cost_id: productionId + '-C' + (idx + 1),
        production_id: productionId,
        cost_category: String(c.cost_category || 'LAINNYA').toUpperCase(),
        cost_scope: scope,
        target_product_id: targetPrd,
        description: sanitizeText(c.description || c.cost_category),
        amount: amt,
        created_at: nowStr
      });
    });

    const totalProcessingCost = roundCurrency(totalJointProcessingCost + totalSpecificProcessingCost);
    const totalProductionCost = roundCurrency(totalGrainCost + totalProcessingCost);
    const totalJointCostToAllocate = roundCurrency(totalGrainCost + totalJointProcessingCost);

    // 3. Hitung total output & rendemen berdasarkan kategori produk (BERAS, DEDAK, SEKAM)
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });

    let totalOutputKg = 0;
    let riceKg = 0;
    let branKg = 0;
    let huskKg = 0;

    payload.outputs.forEach(function (o) {
      const outKg = roundWeight(toNumber(o.output_kg, 0));
      if (outKg <= 0) return;
      totalOutputKg = roundWeight(totalOutputKg + outKg);
      const prd = prdMap[o.product_id] || {};
      const pType = String(prd.product_type || '').toUpperCase();
      if (pType === 'BERAS') riceKg = roundWeight(riceKg + outKg);
      else if (pType === 'DEDAK') branKg = roundWeight(branKg + outKg);
      else if (pType === 'SEKAM') huskKg = roundWeight(huskKg + outKg);
    });

    const shrinkageKg = roundWeight(Math.max(0, inputGrainKg - totalOutputKg));
    const shrinkagePct = inputGrainKg > 0 ? roundCurrency((shrinkageKg / inputGrainKg) * 100) : 0;
    const riceYieldPct = inputGrainKg > 0 ? roundCurrency((riceKg / inputGrainKg) * 100) : 0;
    const branYieldPct = inputGrainKg > 0 ? roundCurrency((branKg / inputGrainKg) * 100) : 0;
    const huskYieldPct = inputGrainKg > 0 ? roundCurrency((huskKg / inputGrainKg) * 100) : 0;

    // 4. Jalankan perhitungan HPP alokasi gabungan via Costing.gs
    const costingMethod = String(payload.costing_method || settings.DEFAULT_COSTING_METHOD || 'RELATIVE_SALES_VALUE').toUpperCase();
    const allocatedOutputs = calculateAndAllocateBatchCost({
      production_id: productionId,
      production_date: prodDate,
      total_joint_cost: totalJointCostToAllocate,
      specific_costs_by_product: specificCostByProduct,
      outputs: payload.outputs,
      costing_method: costingMethod,
      user_id: userContext.user_id
    });

    // 5. Tambahkan hasil produksi ke INVENTORY & STOCK_LEDGER dan perbarui riwayat HPP
    const outputRowsToInsert = [];
    allocatedOutputs.forEach(function (allocOut, idx) {
      const yieldPct = inputGrainKg > 0 ? roundCurrency((allocOut.output_kg / inputGrainKg) * 100) : 0;

      outputRowsToInsert.push({
        prod_output_id: productionId + '-O' + (idx + 1),
        production_id: productionId,
        product_id: allocOut.product_id,
        warehouse_id: payload.target_warehouse_id,
        output_kg: allocOut.output_kg,
        yield_percent: yieldPct,
        est_selling_price_per_kg: allocOut.est_selling_price_per_kg,
        est_total_sales_value: allocOut.est_total_sales_value,
        allocated_joint_cost: allocOut.allocated_joint_cost,
        specific_cost: allocOut.specific_cost,
        total_allocated_cost: allocOut.total_allocated_cost,
        hpp_per_kg: allocOut.hpp_per_kg,
        hpp_per_sack: allocOut.hpp_per_sack,
        created_at: nowStr
      });

      const inStockRes = recordStockMovement({
        transaction_date: prodDate,
        warehouse_id: payload.target_warehouse_id,
        product_id: allocOut.product_id,
        movement_type: 'IN_PRODUCTION',
        reference_type: 'PRODUCTION',
        reference_id: productionId,
        qty_in_kg: allocOut.output_kg,
        qty_out_kg: 0,
        unit_cost_idr: allocOut.hpp_per_kg,
        notes: 'Hasil produksi batch ' + batchNumber,
        user_id: userContext.user_id
      });

      recordCostHistoryEntry({
        effective_date: prodDate,
        product_id: allocOut.product_id,
        warehouse_id: payload.target_warehouse_id,
        reference_type: 'PRODUCTION',
        reference_id: productionId,
        prev_qty_kg: inStockRes.prev_qty_kg,
        prev_avg_hpp: inStockRes.prev_avg_cost,
        incoming_qty_kg: allocOut.output_kg,
        incoming_unit_cost: allocOut.hpp_per_kg,
        new_qty_kg: inStockRes.new_qty_kg,
        new_avg_hpp: inStockRes.new_avg_cost,
        user_id: userContext.user_id
      });
    });

    const prodHeader = {
      production_id: productionId,
      batch_number: batchNumber,
      production_date: prodDate,
      source_warehouse_id: payload.source_warehouse_id,
      target_warehouse_id: payload.target_warehouse_id,
      raw_product_id: payload.raw_product_id,
      input_grain_kg: inputGrainKg,
      grain_unit_cost: grainUnitCost,
      total_grain_cost: totalGrainCost,
      total_processing_cost: totalProcessingCost,
      total_production_cost: totalProductionCost,
      total_output_kg: totalOutputKg,
      shrinkage_kg: shrinkageKg,
      shrinkage_percent: shrinkagePct,
      rice_yield_percent: riceYieldPct,
      bran_yield_percent: branYieldPct,
      husk_yield_percent: huskYieldPct,
      costing_method: costingMethod,
      status: 'POSTED',
      operator_name: sanitizeText(payload.operator_name || userContext.full_name),
      notes: sanitizeText(payload.notes || ''),
      created_by: userContext.user_id,
      created_at: nowStr,
      updated_at: nowStr
    };

    insertRecord(RMMS_CONFIG.SHEETS.PRODUCTION, prodHeader);
    if (costRowsToInsert.length > 0) {
      batchInsertRecords(RMMS_CONFIG.SHEETS.PRODUCTION_COSTS, costRowsToInsert);
    }
    if (outputRowsToInsert.length > 0) {
      batchInsertRecords(RMMS_CONFIG.SHEETS.PRODUCTION_OUTPUTS, outputRowsToInsert);
    }

    writeAuditLog(
      userContext,
      'PRODUCTION',
      'CREATE',
      productionId,
      'Produksi batch ' + batchNumber + ': Input ' + inputGrainKg + ' kg gabah -> Beras ' + riceKg + ' kg (Rendemen ' + riceYieldPct + '%)',
      null,
      prodHeader
    );

    return apiSuccess('Batch produksi penggilingan berhasil disimpan (' + batchNumber + ').', {
      header: prodHeader,
      outputs: outputRowsToInsert
    });
  });
}

/**
 * Pembatalan (Void / Reversal) batch produksi penggilingan.
 *
 * @param {string} productionId
 * @param {string} reason
 * @param {Object} userContext
 * @return {Object}
 */
function voidProduction(productionId, reason, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'PRODUCTION_VOID');

    const prod = getRecordById(RMMS_CONFIG.SHEETS.PRODUCTION, productionId);
    if (!prod) {
      throw new Error('Batch produksi "' + productionId + '" tidak ditemukan.');
    }
    if (prod.status === 'VOID') {
      throw new Error('Batch produksi ini sudah berstatus VOID.');
    }

    const outputs = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTION_OUTPUTS).filter(function (o) {
      return String(o.production_id) === String(productionId);
    });

    const todayStr = todayDateISO();
    const nowStr = nowDateTimeISO();

    // Kurangi kembali hasil produksi dari gudang tujuan
    outputs.forEach(function (o) {
      recordStockMovement({
        transaction_date: todayStr,
        warehouse_id: o.warehouse_id,
        product_id: o.product_id,
        movement_type: 'VOID_REVERSAL',
        reference_type: 'VOID',
        reference_id: productionId,
        qty_in_kg: 0,
        qty_out_kg: o.output_kg,
        notes: 'Void output produksi ' + prod.batch_number,
        user_id: userContext.user_id
      });
    });

    // Kembalikan stok gabah ke gudang asal
    recordStockMovement({
      transaction_date: todayStr,
      warehouse_id: prod.source_warehouse_id,
      product_id: prod.raw_product_id,
      movement_type: 'VOID_REVERSAL',
      reference_type: 'VOID',
      reference_id: productionId,
      qty_in_kg: prod.input_grain_kg,
      qty_out_kg: 0,
      unit_cost_idr: prod.grain_unit_cost,
      notes: 'Pengembalian gabah void produksi ' + prod.batch_number,
      user_id: userContext.user_id
    });

    const updated = updateRecord(RMMS_CONFIG.SHEETS.PRODUCTION, productionId, {
      status: 'VOID',
      notes: (prod.notes ? prod.notes + ' | ' : '') + 'VOID: ' + (reason || 'Dibatalkan'),
      updated_at: nowStr
    });

    writeAuditLog(
      userContext,
      'PRODUCTION',
      'VOID',
      productionId,
      'Membatalkan batch produksi ' + prod.batch_number + '. Alasan: ' + (reason || '-')
    );

    return apiSuccess('Batch produksi ' + prod.batch_number + ' berhasil dibatalkan (VOID).', updated);
  });
}
