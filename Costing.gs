/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Costing.gs — Mesin Perhitungan HPP Produk Gabungan (Joint Costing)
 * ============================================================================
 */

/**
 * Menghitung alokasi biaya produksi gabungan dan biaya khusus ke masing-masing
 * produk hasil penggilingan (Beras, Dedak, Sekam), serta menyimpan riwayat alokasi.
 *
 * Metode yang didukung:
 * 1. RELATIVE_SALES_VALUE (Default): Alokasi berdasarkan nilai jual relatif estimasi.
 * 2. PHYSICAL_UNIT: Alokasi proporsional berdasarkan berat output (kg).
 * 3. BYPRODUCT_DEDUCTION: Nilai jual estimasi produk sampingan (dedak & sekam)
 *    mengurangi total biaya produksi, sisanya dibebankan ke produk utama (beras).
 *
 * @param {Object} params
 *   - production_id: string
 *   - production_date: string
 *   - total_joint_cost: number (Nilai gabah + seluruh biaya proses gabungan)
 *   - specific_costs_by_product: Object { [product_id]: number }
 *   - outputs: Array<{ product_id, output_kg, est_selling_price_per_kg }>
 *   - costing_method: string
 *   - user_id: string
 * @return {Array<Object>} Hasil perhitungan HPP per produk output
 */
function calculateAndAllocateBatchCost(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error(
      'Parameter calculateAndAllocateBatchCost tidak valid. Fungsi harus dipanggil dengan object berisi production_id, total_joint_cost, dan outputs.'
    );
  }
  if (!Array.isArray(params.outputs)) {
    throw new Error(
      'Parameter outputs wajib berupa array pada calculateAndAllocateBatchCost. Periksa fungsi pemanggil dan pastikan payload outputs dikirim.'
    );
  }
  if (!params.production_id) {
    throw new Error('production_id wajib diisi untuk menyimpan alokasi biaya produksi.');
  }
  params.outputs.forEach(function (o, index) {
    if (!o || typeof o !== 'object' || !o.product_id) {
      throw new Error('Data outputs ke-' + (index + 1) + ' tidak valid: product_id wajib diisi.');
    }
  });

  const settings = getAllSettingsMap();
  const method = String(params.costing_method || settings.DEFAULT_COSTING_METHOD || 'RELATIVE_SALES_VALUE').toUpperCase();
  const totalJointCost = roundCurrency(params.total_joint_cost);
  const specificMap = params.specific_costs_by_product || {};
  const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
  const prdMap = {};
  products.forEach(function (p) { prdMap[p.product_id] = p; });

  const nowStr = nowDateTimeISO();
  const activeOutputs = params.outputs.filter(function (o) {
    return roundWeight(o.output_kg) > 0;
  });

  if (activeOutputs.length === 0) {
    throw new Error('Tidak ada produk output dengan berat > 0 kg untuk perhitungan HPP.');
  }

  // Hitung nilai jual estimasi masing-masing output
  let totalEstSalesValue = 0;
  let totalOutputKg = 0;

  const enrichedOutputs = activeOutputs.map(function (o) {
    const prd = prdMap[o.product_id] || {};
    const outKg = roundWeight(o.output_kg);
    const estPrice = roundCurrency(
      toNumber(o.est_selling_price_per_kg, 0) > 0
        ? toNumber(o.est_selling_price_per_kg, 0)
        : toNumber(prd.selling_price, 0)
    );
    const estSalesVal = roundCurrency(outKg * estPrice);
    totalEstSalesValue = roundCurrency(totalEstSalesValue + estSalesVal);
    totalOutputKg = roundWeight(totalOutputKg + outKg);

    return {
      product_id: o.product_id,
      product_type: prd.product_type || 'BERAS',
      category: prd.category || 'PRODUK_UTAMA',
      conversion_factor: toNumber(prd.conversion_factor, toNumber(settings.UNIT_CONV_KARUNG_KG, 50)),
      output_kg: outKg,
      est_selling_price_per_kg: estPrice,
      est_total_sales_value: estSalesVal
    };
  });

  // Fallback otomatis ke PHYSICAL_UNIT jika harga jual estimasi seluruh produk masih Rp 0
  const effectiveMethod = (method === 'RELATIVE_SALES_VALUE' && totalEstSalesValue <= 0)
    ? 'PHYSICAL_UNIT'
    : method;

  let byproductCreditTotal = 0;
  let mainProductTotalKg = 0;
  if (effectiveMethod === 'BYPRODUCT_DEDUCTION') {
    enrichedOutputs.forEach(function (item) {
      if (item.category === 'PRODUK_SAMPINGAN') {
        byproductCreditTotal = roundCurrency(byproductCreditTotal + item.est_total_sales_value);
      } else {
        mainProductTotalKg = roundWeight(mainProductTotalKg + item.output_kg);
      }
    });
  }

  const allocationRowsToInsert = [];
  let allocatedRunningSum = 0;

  const computedResults = enrichedOutputs.map(function (item, idx) {
    let weightRatio = 0;
    let allocatedJoint = 0;

    if (effectiveMethod === 'PHYSICAL_UNIT') {
      weightRatio = totalOutputKg > 0 ? item.output_kg / totalOutputKg : 0;
      allocatedJoint = idx === enrichedOutputs.length - 1
        ? roundCurrency(totalJointCost - allocatedRunningSum)
        : roundCurrency(totalJointCost * weightRatio);
    } else if (effectiveMethod === 'BYPRODUCT_DEDUCTION') {
      if (item.category === 'PRODUK_SAMPINGAN') {
        allocatedJoint = item.est_total_sales_value;
        weightRatio = totalJointCost > 0 ? allocatedJoint / totalJointCost : 0;
      } else {
        const netMainCost = Math.max(0, roundCurrency(totalJointCost - byproductCreditTotal));
        const mainShare = mainProductTotalKg > 0 ? item.output_kg / mainProductTotalKg : 1;
        allocatedJoint = roundCurrency(netMainCost * mainShare);
        weightRatio = totalJointCost > 0 ? allocatedJoint / totalJointCost : 0;
      }
    } else {
      // RELATIVE_SALES_VALUE
      weightRatio = totalEstSalesValue > 0 ? item.est_total_sales_value / totalEstSalesValue : 0;
      allocatedJoint = idx === enrichedOutputs.length - 1
        ? roundCurrency(totalJointCost - allocatedRunningSum)
        : roundCurrency(totalJointCost * weightRatio);
    }

    allocatedRunningSum = roundCurrency(allocatedRunningSum + allocatedJoint);

    const specificCost = roundCurrency(toNumber(specificMap[item.product_id], 0));
    const totalAllocatedCost = roundCurrency(allocatedJoint + specificCost);
    const hppPerKg = item.output_kg > 0 ? roundCurrency(totalAllocatedCost / item.output_kg) : 0;
    const hppPerSack = roundCurrency(hppPerKg * item.conversion_factor);

    const allocId = generateTransactionId('ALC', RMMS_CONFIG.SHEETS.COST_ALLOCATION) + '-' + (idx + 1);
    allocationRowsToInsert.push({
      allocation_id: allocId,
      production_id: params.production_id,
      product_id: item.product_id,
      method_used: effectiveMethod,
      total_joint_cost: totalJointCost,
      product_est_sales_value: item.est_total_sales_value,
      total_batch_est_sales_value: totalEstSalesValue,
      allocation_weight_percent: roundCurrency(weightRatio * 100),
      allocated_amount: allocatedJoint,
      output_qty_kg: item.output_kg,
      calculated_hpp_per_kg: hppPerKg,
      created_at: nowStr
    });

    return {
      product_id: item.product_id,
      output_kg: item.output_kg,
      est_selling_price_per_kg: item.est_selling_price_per_kg,
      est_total_sales_value: item.est_total_sales_value,
      allocated_joint_cost: allocatedJoint,
      specific_cost: specificCost,
      total_allocated_cost: totalAllocatedCost,
      hpp_per_kg: hppPerKg,
      hpp_per_sack: hppPerSack,
      costing_method: effectiveMethod
    };
  });

  if (allocationRowsToInsert.length > 0) {
    batchInsertRecords(RMMS_CONFIG.SHEETS.COST_ALLOCATION, allocationRowsToInsert);
  }

  return computedResults;
}

/**
 * Mencatat riwayat perubahan HPP rata-rata persediaan ke tabel COST_HISTORY.
 *
 * @param {Object} entry
 */
function recordCostHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(
      'Parameter recordCostHistoryEntry tidak valid. Fungsi harus dipanggil dengan object berisi product_id dan data perubahan HPP.'
    );
  }
  if (!entry.product_id) {
    throw new Error(
      'product_id wajib diisi pada recordCostHistoryEntry. Periksa fungsi pemanggil agar mengirim object entry, bukan undefined.'
    );
  }
  if (entry.new_avg_hpp === undefined || entry.new_avg_hpp === null || entry.new_avg_hpp === '') {
    throw new Error('new_avg_hpp wajib diisi untuk mencatat riwayat HPP produk ' + entry.product_id + '.');
  }

  const settings = getAllSettingsMap();
  const prd = getRecordById(RMMS_CONFIG.SHEETS.PRODUCTS, entry.product_id) || {};
  const sackFactor = toNumber(prd.conversion_factor, toNumber(settings.UNIT_CONV_KARUNG_KG, 50));
  const sellingPrice = roundCurrency(toNumber(prd.selling_price, 0));
  const newAvgHpp = roundCurrency(entry.new_avg_hpp);
  const marginPct = sellingPrice > 0
    ? roundCurrency(((sellingPrice - newAvgHpp) / sellingPrice) * 100)
    : 0;

  const historyId = generateTransactionId('HST', RMMS_CONFIG.SHEETS.COST_HISTORY) + '-' + Math.floor(10 + Math.random() * 89);

  insertRecord(RMMS_CONFIG.SHEETS.COST_HISTORY, {
    cost_history_id: historyId,
    effective_date: normalizeDateISO(entry.effective_date),
    product_id: entry.product_id,
    warehouse_id: entry.warehouse_id,
    reference_type: entry.reference_type,
    reference_id: entry.reference_id,
    prev_qty_kg: roundWeight(entry.prev_qty_kg),
    prev_avg_hpp: roundCurrency(entry.prev_avg_hpp),
    incoming_qty_kg: roundWeight(entry.incoming_qty_kg),
    incoming_unit_cost: roundCurrency(entry.incoming_unit_cost),
    new_qty_kg: roundWeight(entry.new_qty_kg),
    new_avg_hpp: newAvgHpp,
    new_hpp_per_sack: roundCurrency(newAvgHpp * sackFactor),
    selling_price_snapshot: sellingPrice,
    gross_margin_percent: marginPct,
    created_by: entry.user_id || 'SYSTEM',
    created_at: nowDateTimeISO()
  });
}

/**
 * Mengambil ringkasan HPP aktif seluruh produk serta riwayat perubahan HPP & alokasi batch.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getCostingSummary(userContext) {
  try {
    requirePermission(userContext, 'COSTING_VIEW');
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const history = getAllRecords(RMMS_CONFIG.SHEETS.COST_HISTORY);
    const allocations = getAllRecords(RMMS_CONFIG.SHEETS.COST_ALLOCATION);
    const settings = getAllSettingsMap();

    const prdMap = {};
    const productCosts = products.map(function (p) {
      prdMap[p.product_id] = p.product_name;
      const factor = toNumber(p.conversion_factor, toNumber(settings.UNIT_CONV_KARUNG_KG, 50));
      const hppKg = roundCurrency(p.current_hpp);
      const sellKg = roundCurrency(p.selling_price);
      const marginRp = roundCurrency(sellKg - hppKg);
      const marginPct = sellKg > 0 ? roundCurrency((marginRp / sellKg) * 100) : 0;

      return {
        product_id: p.product_id,
        product_code: p.product_code,
        product_name: p.product_name,
        product_type: p.product_type,
        conversion_factor: factor,
        hpp_per_kg: hppKg,
        hpp_per_sack: roundCurrency(hppKg * factor),
        selling_price_per_kg: sellKg,
        selling_price_per_sack: roundCurrency(sellKg * factor),
        margin_per_kg: marginRp,
        margin_percent: marginPct
      };
    });

    history.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });
    allocations.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    const enrichedHistory = history.slice(0, 150).map(function (h) {
      h.product_name = prdMap[h.product_id] || h.product_id;
      return h;
    });

    const enrichedAllocations = allocations.slice(0, 150).map(function (a) {
      a.product_name = prdMap[a.product_id] || a.product_id;
      return a;
    });

    return apiSuccess('Data HPP & riwayat costing berhasil dimuat.', {
      costing_method: settings.DEFAULT_COSTING_METHOD || 'RELATIVE_SALES_VALUE',
      products: productCosts,
      history: enrichedHistory,
      allocations: enrichedAllocations
    });
  } catch (err) {
    return apiError(err.message);
  }
}
