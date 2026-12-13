/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Inventory.gs — Sistem Persediaan & Immutable Stock Ledger
 * ============================================================================
 */

/**
 * Mengambil seluruh daftar stok persediaan saat ini beserta informasi produk & gudang.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getInventoryList(userContext) {
  try {
    requirePermission(userContext, 'INVENTORY_VIEW');
    const invRecords = getAllRecords(RMMS_CONFIG.SHEETS.INVENTORY);
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const warehouses = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);
    const settings = getAllSettingsMap();

    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p; });
    const whMap = {};
    warehouses.forEach(function (w) { whMap[w.warehouse_id] = w; });

    const enriched = invRecords.map(function (inv) {
      const prd = prdMap[inv.product_id] || {};
      const wh = whMap[inv.warehouse_id] || {};
      const qtyKg = roundWeight(inv.qty_on_hand_kg);
      const sackFactor = toNumber(prd.conversion_factor, toNumber(settings.UNIT_CONV_KARUNG_KG, 50));

      return {
        inventory_id: inv.inventory_id,
        warehouse_id: inv.warehouse_id,
        warehouse_name: wh.warehouse_name || inv.warehouse_id,
        product_id: inv.product_id,
        product_code: prd.product_code || '-',
        product_name: prd.product_name || inv.product_id,
        product_type: prd.product_type || '-',
        qty_on_hand_kg: qtyKg,
        qty_kuintal: roundWeight(qtyKg / 100),
        qty_ton: roundWeight(qtyKg / 1000),
        qty_karung: sackFactor > 0 ? roundWeight(qtyKg / sackFactor) : 0,
        avg_cost_per_kg: roundCurrency(inv.avg_cost_per_kg),
        total_inventory_value: roundCurrency(inv.total_inventory_value),
        min_stock_kg: roundWeight(inv.min_stock_kg),
        stock_status: inv.stock_status,
        last_movement_at: inv.last_movement_at
      };
    });

    return apiSuccess('Data persediaan berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil riwayat pergerakan barang (Stock Ledger / Kartu Stok).
 *
 * @param {Object} filters { warehouse_id, product_id, limit }
 * @param {Object} userContext
 * @return {Object}
 */
function getStockLedger(filters, userContext) {
  try {
    requirePermission(userContext, 'INVENTORY_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.STOCK_LEDGER);
    const products = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
    const warehouses = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);
    const f = filters || {};

    const prdMap = {};
    products.forEach(function (p) { prdMap[p.product_id] = p.product_name; });
    const whMap = {};
    warehouses.forEach(function (w) { whMap[w.warehouse_id] = w.warehouse_name; });

    let filtered = records.filter(function (row) {
      if (f.warehouse_id && String(row.warehouse_id) !== String(f.warehouse_id)) return false;
      if (f.product_id && String(row.product_id) !== String(f.product_id)) return false;
      return true;
    });

    filtered.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });

    const limit = toNumber(f.limit, 250);
    if (limit > 0 && filtered.length > limit) {
      filtered = filtered.slice(0, limit);
    }

    const enriched = filtered.map(function (row) {
      row.product_name = prdMap[row.product_id] || row.product_id;
      row.warehouse_name = whMap[row.warehouse_id] || row.warehouse_id;
      return row;
    });

    return apiSuccess('Riwayat kartu stok berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Fungsi inti pencatatan pergerakan stok (Stock Ledger Engine).
 * Mengubah saldo INVENTORY secara terkontrol dan mencatat mutasi di STOCK_LEDGER.
 *
 * @param {Object} params
 *   - transaction_date: string (yyyy-MM-dd)
 *   - warehouse_id: string
 *   - product_id: string
 *   - movement_type: string ('IN_PURCHASE', 'OUT_PRODUCTION', 'IN_PRODUCTION', 'OUT_SALES', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'VOID_REVERSAL')
 *   - reference_type: string ('PURCHASE', 'PRODUCTION', 'SALES', 'TRANSFER', 'ADJUSTMENT', 'VOID')
 *   - reference_id: string
 *   - qty_in_kg: number
 *   - qty_out_kg: number
 *   - unit_cost_idr: number (wajib diisi saat stok masuk untuk menghitung moving average HPP)
 *   - notes: string
 *   - user_id: string
 * @return {Object} Snapshot saldo baru & biaya satuan yang dipakai
 */
function recordStockMovement(params) {
  // Lindungi engine dari pemanggilan tanpa argumen / payload null.
  // Error sebelumnya terjadi karena params undefined saat membaca warehouse_id.
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error(
      'Parameter recordStockMovement tidak valid. Fungsi harus dipanggil dengan object berisi warehouse_id dan product_id.'
    );
  }

  const whId = String(params.warehouse_id || '').trim();
  const prdId = String(params.product_id || '').trim();

  if (!whId || !prdId) {
    throw new Error(
      'warehouse_id dan product_id wajib diisi saat mencatat pergerakan stok.'
    );
  }
  const invId = 'INV-' + whId + '-' + prdId;
  const nowStr = nowDateTimeISO();
  const trxDate = normalizeDateISO(params.transaction_date);

  const qtyIn = roundWeight(toNumber(params.qty_in_kg, 0));
  const qtyOut = roundWeight(toNumber(params.qty_out_kg, 0));

  if (qtyIn === 0 && qtyOut === 0) {
    throw new Error('Kuantitas mutasi stok masuk dan keluar tidak boleh keduanya 0.');
  }

  const product = getRecordById(RMMS_CONFIG.SHEETS.PRODUCTS, prdId);
  if (!product) {
    throw new Error('Produk "' + prdId + '" tidak ditemukan di master PRODUCTS.');
  }

  let invRecord = getRecordById(RMMS_CONFIG.SHEETS.INVENTORY, invId);
  if (!invRecord) {
    invRecord = insertRecord(RMMS_CONFIG.SHEETS.INVENTORY, {
      inventory_id: invId,
      warehouse_id: whId,
      product_id: prdId,
      qty_on_hand_kg: 0,
      reserved_qty_kg: 0,
      available_qty_kg: 0,
      avg_cost_per_kg: toNumber(product.current_hpp, 0),
      total_inventory_value: 0,
      min_stock_kg: toNumber(product.min_stock, 0),
      stock_status: 'HABIS',
      last_movement_at: nowStr,
      updated_at: nowStr
    });
  }

  const prevQty = roundWeight(invRecord.qty_on_hand_kg);
  const prevAvgCost = roundCurrency(invRecord.avg_cost_per_kg);
  const prevTotalValue = roundCurrency(invRecord.total_inventory_value);

  // Validasi larangan stok negatif
  if (qtyOut > 0 && prevQty < qtyOut) {
    throw new Error(
      'Stok tidak mencukupi untuk ' + product.product_name + ' di gudang ' + whId +
      '. Tersedia: ' + prevQty + ' kg, dibutuhkan: ' + qtyOut + ' kg.'
    );
  }

  let newQty = roundWeight(prevQty + qtyIn - qtyOut);
  let effectiveUnitCost = prevAvgCost;
  let movementTotalValue = 0;
  let newTotalValue = prevTotalValue;
  let newAvgCost = prevAvgCost;

  if (qtyIn > 0) {
    effectiveUnitCost = roundCurrency(toNumber(params.unit_cost_idr, prevAvgCost));
    movementTotalValue = roundCurrency(qtyIn * effectiveUnitCost);
    newTotalValue = roundCurrency(prevTotalValue + movementTotalValue);
    newAvgCost = newQty > 0 ? roundCurrency(newTotalValue / newQty) : effectiveUnitCost;
  } else if (qtyOut > 0) {
    effectiveUnitCost = prevAvgCost;
    movementTotalValue = roundCurrency(qtyOut * effectiveUnitCost);
    newTotalValue = newQty > 0 ? roundCurrency(Math.max(0, prevTotalValue - movementTotalValue)) : 0;
    newAvgCost = newQty > 0 ? roundCurrency(newTotalValue / newQty) : prevAvgCost;
  }

  const minStock = roundWeight(invRecord.min_stock_kg);
  let stockStatus = 'AMAN';
  if (newQty <= 0) {
    stockStatus = 'HABIS';
  } else if (newQty <= minStock) {
    stockStatus = 'MENIPIS';
  }

  updateRecord(RMMS_CONFIG.SHEETS.INVENTORY, invId, {
    qty_on_hand_kg: newQty,
    available_qty_kg: roundWeight(newQty - toNumber(invRecord.reserved_qty_kg, 0)),
    avg_cost_per_kg: newAvgCost,
    total_inventory_value: newTotalValue,
    stock_status: stockStatus,
    last_movement_at: nowStr,
    updated_at: nowStr
  });

  // Sinkronisasi HPP rata-rata ke tabel master PRODUCTS jika terjadi perubahan HPP dari barang masuk
  if (qtyIn > 0 && newAvgCost > 0) {
    updateRecord(RMMS_CONFIG.SHEETS.PRODUCTS, prdId, {
      current_hpp: newAvgCost,
      updated_at: nowStr
    });
  }

  const ledgerId = generateTransactionId('LDG', RMMS_CONFIG.SHEETS.STOCK_LEDGER) + '-' + Math.floor(10 + Math.random() * 89);
  const ledgerEntry = {
    ledger_id: ledgerId,
    transaction_date: trxDate,
    warehouse_id: whId,
    product_id: prdId,
    movement_type: params.movement_type,
    reference_type: params.reference_type,
    reference_id: params.reference_id,
    qty_in_kg: qtyIn,
    qty_out_kg: qtyOut,
    balance_qty_kg: newQty,
    unit_cost_idr: effectiveUnitCost,
    total_value_idr: movementTotalValue,
    balance_value_idr: newTotalValue,
    notes: sanitizeText(params.notes),
    created_by: params.user_id || 'SYSTEM',
    created_at: nowStr
  };

  insertRecord(RMMS_CONFIG.SHEETS.STOCK_LEDGER, ledgerEntry);

  return {
    inventory_id: invId,
    prev_qty_kg: prevQty,
    prev_avg_cost: prevAvgCost,
    new_qty_kg: newQty,
    new_avg_cost: newAvgCost,
    used_unit_cost: effectiveUnitCost,
    movement_total_value: movementTotalValue,
    stock_status: stockStatus
  };
}

/**
 * Penyesuaian stok fisik (Stock Opname / Adjustment) oleh Admin/Owner.
 *
 * @param {Object} payload { warehouse_id, product_id, adjustment_type ('IN'|'OUT'), qty_kg, unit_cost_idr, notes }
 * @param {Object} userContext
 * @return {Object}
 */
function adjustStock(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'INVENTORY_ADJUST');

    if (!payload.warehouse_id || !payload.product_id) {
      throw new Error('Gudang dan produk wajib dipilih.');
    }
    const qtyKg = roundWeight(toNumber(payload.qty_kg, 0));
    if (qtyKg <= 0) {
      throw new Error('Kuantitas penyesuaian stok harus lebih besar dari 0 kg.');
    }
    if (!payload.notes || String(payload.notes).trim().length < 3) {
      throw new Error('Alasan/keterangan penyesuaian stok wajib diisi.');
    }

    const adjType = String(payload.adjustment_type || 'IN').toUpperCase();
    const adjRefId = generateTransactionId('ADJ', RMMS_CONFIG.SHEETS.STOCK_LEDGER);

    const moveResult = recordStockMovement({
      transaction_date: payload.transaction_date || todayDateISO(),
      warehouse_id: payload.warehouse_id,
      product_id: payload.product_id,
      movement_type: adjType === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
      reference_type: 'ADJUSTMENT',
      reference_id: adjRefId,
      qty_in_kg: adjType === 'IN' ? qtyKg : 0,
      qty_out_kg: adjType === 'OUT' ? qtyKg : 0,
      unit_cost_idr: toNumber(payload.unit_cost_idr, 0),
      notes: payload.notes,
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'INVENTORY',
      'ADJUST',
      adjRefId,
      'Penyesuaian stok (' + adjType + ') sebesar ' + qtyKg + ' kg untuk ' + payload.product_id,
      { prev_qty_kg: moveResult.prev_qty_kg },
      { new_qty_kg: moveResult.new_qty_kg }
    );

    return apiSuccess('Penyesuaian stok berhasil disimpan.', moveResult);
  });
}

/**
 * Transfer stok antar gudang (misal dari Gudang Utama ke Gudang Beras).
 *
 * @param {Object} payload { from_warehouse_id, to_warehouse_id, product_id, qty_kg, notes }
 * @param {Object} userContext
 * @return {Object}
 */
function transferWarehouseStock(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'INVENTORY_TRANSFER');

    if (!payload.from_warehouse_id || !payload.to_warehouse_id || !payload.product_id) {
      throw new Error('Gudang asal, gudang tujuan, dan produk wajib dipilih.');
    }
    if (payload.from_warehouse_id === payload.to_warehouse_id) {
      throw new Error('Gudang asal dan gudang tujuan tidak boleh sama.');
    }
    const qtyKg = roundWeight(toNumber(payload.qty_kg, 0));
    if (qtyKg <= 0) {
      throw new Error('Jumlah transfer stok harus lebih besar dari 0 kg.');
    }

    const trfId = generateTransactionId('TRF', RMMS_CONFIG.SHEETS.STOCK_LEDGER);
    const trxDate = payload.transaction_date || todayDateISO();

    const outRes = recordStockMovement({
      transaction_date: trxDate,
      warehouse_id: payload.from_warehouse_id,
      product_id: payload.product_id,
      movement_type: 'TRANSFER_OUT',
      reference_type: 'TRANSFER',
      reference_id: trfId,
      qty_in_kg: 0,
      qty_out_kg: qtyKg,
      notes: 'Transfer ke ' + payload.to_warehouse_id + (payload.notes ? ' - ' + payload.notes : ''),
      user_id: userContext.user_id
    });

    const inRes = recordStockMovement({
      transaction_date: trxDate,
      warehouse_id: payload.to_warehouse_id,
      product_id: payload.product_id,
      movement_type: 'TRANSFER_IN',
      reference_type: 'TRANSFER',
      reference_id: trfId,
      qty_in_kg: qtyKg,
      qty_out_kg: 0,
      unit_cost_idr: outRes.used_unit_cost,
      notes: 'Transfer dari ' + payload.from_warehouse_id + (payload.notes ? ' - ' + payload.notes : ''),
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'INVENTORY',
      'TRANSFER',
      trfId,
      'Transfer ' + qtyKg + ' kg produk ' + payload.product_id + ' dari ' + payload.from_warehouse_id + ' ke ' + payload.to_warehouse_id
    );

    return apiSuccess('Transfer antar gudang berhasil diproses.', {
      transfer_id: trfId,
      source: outRes,
      destination: inRes
    });
  });
}