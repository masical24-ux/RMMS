/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: MasterData.gs — CRUD Pelanggan, Supplier, Produk, Gudang, & Pengaturan
 * ============================================================================
 */

/**
 * Mengambil seluruh data master dalam satu batch call untuk efisiensi loading UI.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getAllMasterBundle(userContext) {
  try {
    if (!userContext || !userContext.username) {
      throw new Error('Konteks pengguna tidak valid. Silakan login kembali.');
    }
    requirePermission(userContext, 'MASTER_VIEW');
    return apiSuccess('Data master berhasil dimuat.', {
      customers: getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS),
      suppliers: getAllRecords(RMMS_CONFIG.SHEETS.SUPPLIERS),
      products: getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS),
      warehouses: getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES),
      accounts: getAllRecords(RMMS_CONFIG.SHEETS.CASH_BANK),
      settings: getAllRecords(RMMS_CONFIG.SHEETS.SETTINGS)
    });
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Menambah atau memperbarui data Pelanggan (CUSTOMERS).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function saveCustomer(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'MASTER_EDIT');
    if (!payload.customer_name) {
      throw new Error('Nama pelanggan wajib diisi.');
    }
    const nowStr = nowDateTimeISO();

    if (payload.customer_id) {
      const existing = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, payload.customer_id);
      if (!existing) throw new Error('Pelanggan tidak ditemukan.');

      const updated = updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, payload.customer_id, {
        customer_name: sanitizeText(payload.customer_name),
        customer_type: String(payload.customer_type || existing.customer_type).toUpperCase(),
        phone: sanitizeText(payload.phone || ''),
        address: sanitizeText(payload.address || ''),
        credit_limit: roundCurrency(toNumber(payload.credit_limit, existing.credit_limit)),
        status: String(payload.status || existing.status).toUpperCase(),
        notes: sanitizeText(payload.notes || ''),
        updated_at: nowStr
      });
      writeAuditLog(userContext, 'CUSTOMERS', 'UPDATE', payload.customer_id, 'Memperbarui pelanggan ' + updated.customer_name);
      return apiSuccess('Data pelanggan berhasil diperbarui.', updated);
    } else {
      const all = getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS);
      const newId = 'CST-' + ('0000' + (all.length + 1)).slice(-4);
      const newRec = {
        customer_id: newId,
        customer_name: sanitizeText(payload.customer_name),
        customer_type: String(payload.customer_type || 'UMUM').toUpperCase(),
        phone: sanitizeText(payload.phone || ''),
        address: sanitizeText(payload.address || ''),
        credit_limit: roundCurrency(toNumber(payload.credit_limit, 0)),
        receivable_balance: 0,
        status: 'ACTIVE',
        notes: sanitizeText(payload.notes || ''),
        created_at: nowStr,
        updated_at: nowStr
      };
      insertRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, newRec);
      writeAuditLog(userContext, 'CUSTOMERS', 'CREATE', newId, 'Menambahkan pelanggan baru ' + newRec.customer_name);
      return apiSuccess('Pelanggan baru berhasil ditambahkan.', newRec);
    }
  });
}

/**
 * Menambah atau memperbarui data Supplier / Petani / Pengepul (SUPPLIERS).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function saveSupplier(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'MASTER_EDIT');
    if (!payload.supplier_name) {
      throw new Error('Nama supplier wajib diisi.');
    }
    const nowStr = nowDateTimeISO();

    if (payload.supplier_id) {
      const existing = getRecordById(RMMS_CONFIG.SHEETS.SUPPLIERS, payload.supplier_id);
      if (!existing) throw new Error('Supplier tidak ditemukan.');

      const updated = updateRecord(RMMS_CONFIG.SHEETS.SUPPLIERS, payload.supplier_id, {
        supplier_name: sanitizeText(payload.supplier_name),
        phone: sanitizeText(payload.phone || ''),
        address: sanitizeText(payload.address || ''),
        bank_account: sanitizeText(payload.bank_account || ''),
        status: String(payload.status || existing.status).toUpperCase(),
        notes: sanitizeText(payload.notes || ''),
        updated_at: nowStr
      });
      writeAuditLog(userContext, 'SUPPLIERS', 'UPDATE', payload.supplier_id, 'Memperbarui supplier ' + updated.supplier_name);
      return apiSuccess('Data supplier berhasil diperbarui.', updated);
    } else {
      const all = getAllRecords(RMMS_CONFIG.SHEETS.SUPPLIERS);
      const newId = 'SUP-' + ('0000' + (all.length + 1)).slice(-4);
      const newRec = {
        supplier_id: newId,
        supplier_name: sanitizeText(payload.supplier_name),
        phone: sanitizeText(payload.phone || ''),
        address: sanitizeText(payload.address || ''),
        bank_account: sanitizeText(payload.bank_account || ''),
        payable_balance: 0,
        status: 'ACTIVE',
        notes: sanitizeText(payload.notes || ''),
        created_at: nowStr,
        updated_at: nowStr
      };
      insertRecord(RMMS_CONFIG.SHEETS.SUPPLIERS, newRec);
      writeAuditLog(userContext, 'SUPPLIERS', 'CREATE', newId, 'Menambahkan supplier baru ' + newRec.supplier_name);
      return apiSuccess('Supplier baru berhasil ditambahkan.', newRec);
    }
  });
}

/**
 * Menambah atau memperbarui data Produk (harga jual, konversi karung, stok minimum).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function saveProduct(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'MASTER_EDIT');
    if (!payload.product_name) {
      throw new Error('Nama produk wajib diisi.');
    }
    const nowStr = nowDateTimeISO();

    if (payload.product_id) {
      const existing = getRecordById(RMMS_CONFIG.SHEETS.PRODUCTS, payload.product_id);
      if (!existing) throw new Error('Produk tidak ditemukan.');

      const newMinStock = roundWeight(toNumber(payload.min_stock, existing.min_stock));
      const updated = updateRecord(RMMS_CONFIG.SHEETS.PRODUCTS, payload.product_id, {
        product_name: sanitizeText(payload.product_name),
        conversion_factor: toNumber(payload.conversion_factor, existing.conversion_factor),
        selling_price: roundCurrency(toNumber(payload.selling_price, existing.selling_price)),
        min_stock: newMinStock,
        status: String(payload.status || existing.status).toUpperCase(),
        updated_at: nowStr
      });

      // Sinkronkan batas stok minimum pada seluruh baris INVENTORY produk tersebut
      const invRecords = getAllRecords(RMMS_CONFIG.SHEETS.INVENTORY).filter(function (i) {
        return String(i.product_id) === String(payload.product_id);
      });
      invRecords.forEach(function (inv) {
        const qty = roundWeight(inv.qty_on_hand_kg);
        const st = qty <= 0 ? 'HABIS' : (qty <= newMinStock ? 'MENIPIS' : 'AMAN');
        updateRecord(RMMS_CONFIG.SHEETS.INVENTORY, inv.inventory_id, {
          min_stock_kg: newMinStock,
          stock_status: st,
          updated_at: nowStr
        });
      });

      writeAuditLog(userContext, 'PRODUCTS', 'UPDATE', payload.product_id, 'Memperbarui produk ' + updated.product_name);
      return apiSuccess('Data produk berhasil diperbarui.', updated);
    } else {
      const all = getAllRecords(RMMS_CONFIG.SHEETS.PRODUCTS);
      const pType = String(payload.product_type || 'BERAS').toUpperCase();
      const cat = pType === 'GABAH' ? 'BAHAN_BAKU' : (pType === 'BERAS' ? 'PRODUK_UTAMA' : 'PRODUK_SAMPINGAN');
      const newId = 'PRD-' + pType + '-' + ('000' + (all.length + 1)).slice(-3);

      const newRec = {
        product_id: newId,
        product_code: sanitizeText(payload.product_code || newId),
        product_name: sanitizeText(payload.product_name),
        category: cat,
        product_type: pType,
        base_unit: 'kg',
        alt_unit: 'karung',
        conversion_factor: toNumber(payload.conversion_factor, 50),
        current_hpp: 0,
        selling_price: roundCurrency(toNumber(payload.selling_price, 0)),
        min_stock: roundWeight(toNumber(payload.min_stock, 500)),
        is_sellable: pType === 'GABAH' ? 'FALSE' : 'TRUE',
        status: 'ACTIVE',
        created_at: nowStr,
        updated_at: nowStr
      };
      insertRecord(RMMS_CONFIG.SHEETS.PRODUCTS, newRec);
      writeAuditLog(userContext, 'PRODUCTS', 'CREATE', newId, 'Menambahkan produk baru ' + newRec.product_name);
      return apiSuccess('Produk baru berhasil ditambahkan.', newRec);
    }
  });
}

/**
 * Menambah atau memperbarui Gudang (WAREHOUSES).
 *
 * @param {Object} payload
 * @param {Object} userContext
 * @return {Object}
 */
function saveWarehouse(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'MASTER_EDIT');
    if (!payload.warehouse_name) {
      throw new Error('Nama gudang wajib diisi.');
    }
    const nowStr = nowDateTimeISO();

    if (payload.warehouse_id) {
      const existing = getRecordById(RMMS_CONFIG.SHEETS.WAREHOUSES, payload.warehouse_id);
      if (!existing) throw new Error('Gudang tidak ditemukan.');

      const updated = updateRecord(RMMS_CONFIG.SHEETS.WAREHOUSES, payload.warehouse_id, {
        warehouse_name: sanitizeText(payload.warehouse_name),
        warehouse_type: String(payload.warehouse_type || existing.warehouse_type).toUpperCase(),
        location: sanitizeText(payload.location || ''),
        capacity_kg: roundWeight(toNumber(payload.capacity_kg, existing.capacity_kg)),
        pic_name: sanitizeText(payload.pic_name || ''),
        status: String(payload.status || existing.status).toUpperCase(),
        updated_at: nowStr
      });
      writeAuditLog(userContext, 'WAREHOUSES', 'UPDATE', payload.warehouse_id, 'Memperbarui gudang ' + updated.warehouse_name);
      return apiSuccess('Data gudang berhasil diperbarui.', updated);
    } else {
      const all = getAllRecords(RMMS_CONFIG.SHEETS.WAREHOUSES);
      const newId = 'WH-' + ('00' + (all.length + 1)).slice(-2);
      const newRec = {
        warehouse_id: newId,
        warehouse_code: sanitizeText(payload.warehouse_code || 'GDG-' + (all.length + 1)),
        warehouse_name: sanitizeText(payload.warehouse_name),
        warehouse_type: String(payload.warehouse_type || 'UMUM').toUpperCase(),
        location: sanitizeText(payload.location || ''),
        capacity_kg: roundWeight(toNumber(payload.capacity_kg, 50000)),
        pic_name: sanitizeText(payload.pic_name || ''),
        status: 'ACTIVE',
        created_at: nowStr,
        updated_at: nowStr
      };
      insertRecord(RMMS_CONFIG.SHEETS.WAREHOUSES, newRec);
      writeAuditLog(userContext, 'WAREHOUSES', 'CREATE', newId, 'Menambahkan gudang baru ' + newRec.warehouse_name);
      return apiSuccess('Gudang baru berhasil ditambahkan.', newRec);
    }
  });
}

/**
 * Memperbarui parameter konfigurasi aplikasi pada sheet SETTINGS.
 *
 * @param {Object} updatesMap { [setting_key]: newValue }
 * @param {Object} userContext
 * @return {Object}
 */
function updateSystemSettings(updatesMap, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'SETTINGS_EDIT');
    if (!updatesMap || typeof updatesMap !== 'object') {
      throw new Error('Data pengaturan tidak valid.');
    }

    const nowStr = nowDateTimeISO();
    const keys = Object.keys(updatesMap);
    let updatedCount = 0;

    const settingDefinitions = {
      MP_FEE_SHOPEE: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Shopee (%)'],
      MP_FEE_TOKOPEDIA: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Tokopedia (%)'],
      MP_FEE_TIKTOK: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default TikTok Shop (%)'],
      MP_FEE_LAZADA: ['MARKETPLACE', 'NUMBER', 'Persentase biaya admin default Lazada (%)'],
      THERMAL_PAPER_WIDTH: ['GENERAL', 'STRING', 'Lebar kertas printer thermal default (58mm / 80mm)'],
      RECEIPT_FOOTER_NOTE: ['GENERAL', 'STRING', 'Catatan kaki struk thermal']
    };

    keys.forEach(function (key) {
      const value = sanitizeText(updatesMap[key]);
      if (key.indexOf('MP_FEE_') === 0) {
        const fee = Number(value);
        if (!isFinite(fee) || fee < 0 || fee > 100) throw new Error('Persentase biaya marketplace harus 0 sampai 100: ' + key);
      }
      if (key === 'THERMAL_PAPER_WIDTH' && !/^(58|80)(mm)?$/i.test(value)) {
        throw new Error('Ukuran printer thermal harus 58mm atau 80mm.');
      }
      const existing = getRecordById(RMMS_CONFIG.SHEETS.SETTINGS, key);
      if (existing) {
        updateRecord(RMMS_CONFIG.SHEETS.SETTINGS, key, {
          setting_value: value,
          updated_at: nowStr,
          updated_by: userContext.username
        });
      } else if (settingDefinitions[key]) {
        const def = settingDefinitions[key];
        insertRecord(RMMS_CONFIG.SHEETS.SETTINGS, {
          setting_key: key,
          setting_group: def[0],
          setting_value: value,
          data_type: def[1],
          description: def[2],
          updated_at: nowStr,
          updated_by: userContext.username
        });
      } else {
        throw new Error('Kunci pengaturan tidak dikenal: ' + key);
      }
      updatedCount++;
    });

    writeAuditLog(userContext, 'SETTINGS', 'UPDATE', 'SETTINGS', 'Memperbarui ' + updatedCount + ' pengaturan sistem.');
    return apiSuccess('Pengaturan sistem berhasil disimpan (' + updatedCount + ' parameter diperbarui).');
  });
}