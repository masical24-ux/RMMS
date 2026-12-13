/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Validation.gs — Validasi Integritas Input Bisnis di Backend
 * ============================================================================
 */

/**
 * Validasi input transaksi pembelian gabah.
 *
 * @param {Object} payload
 */
function validatePurchaseInput(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload pembelian tidak valid.');
  }
  if (!payload.supplier_id) {
    throw new Error('Supplier wajib dipilih.');
  }
  if (!payload.warehouse_id) {
    throw new Error('Gudang tujuan gabah wajib dipilih.');
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('Minimal harus terdapat 1 item gabah yang dibeli.');
  }

  payload.items.forEach(function (item, idx) {
    const lineNum = idx + 1;
    if (!item.product_id) {
      throw new Error('Produk gabah pada baris ke-' + lineNum + ' wajib dipilih.');
    }
    const bruto = toNumber(item.bruto_kg, 0);
    const tara = toNumber(item.tara_kg, 0);
    const price = toNumber(item.price_per_kg, 0);

    if (bruto <= 0) {
      throw new Error('Berat bruto pada baris ke-' + lineNum + ' harus lebih besar dari 0 kg.');
    }
    if (tara < 0 || tara >= bruto) {
      throw new Error('Berat tara pada baris ke-' + lineNum + ' tidak valid (harus >= 0 dan < berat bruto).');
    }
    if (price <= 0) {
      throw new Error('Harga per kg pada baris ke-' + lineNum + ' harus lebih besar dari Rp 0.');
    }
  });

  const method = String(payload.payment_method || 'TUNAI').toUpperCase();
  if (['TUNAI', 'TRANSFER', 'KREDIT', 'CAMPURAN'].indexOf(method) === -1) {
    throw new Error('Metode pembayaran tidak valid.');
  }
  if (method !== 'KREDIT' && !payload.account_id) {
    throw new Error('Akun Kas/Bank wajib dipilih untuk pembayaran tunai/transfer.');
  }
}

/**
 * Validasi input batch produksi penggilingan padi.
 *
 * @param {Object} payload
 */
function validateProductionInput(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload produksi tidak valid.');
  }
  if (!payload.source_warehouse_id || !payload.target_warehouse_id) {
    throw new Error('Gudang asal gabah dan gudang tujuan hasil produksi wajib dipilih.');
  }
  if (!payload.raw_product_id) {
    throw new Error('Jenis bahan baku gabah wajib dipilih.');
  }

  const inputGrainKg = toNumber(payload.input_grain_kg, 0);
  if (inputGrainKg <= 0) {
    throw new Error('Jumlah gabah masuk (kg) harus lebih besar dari 0.');
  }

  if (!Array.isArray(payload.outputs) || payload.outputs.length === 0) {
    throw new Error('Hasil produksi (beras/dedak/sekam) wajib diisi minimal satu produk.');
  }

  let totalOutputKg = 0;
  payload.outputs.forEach(function (out, idx) {
    if (!out.product_id) {
      throw new Error('Produk hasil produksi ke-' + (idx + 1) + ' tidak valid.');
    }
    const outKg = toNumber(out.output_kg, 0);
    if (outKg < 0) {
      throw new Error('Kuantitas hasil produksi tidak boleh negatif.');
    }
    totalOutputKg += outKg;
  });

  if (totalOutputKg <= 0) {
    throw new Error('Total hasil penggilingan harus lebih besar dari 0 kg.');
  }

  if (totalOutputKg > inputGrainKg && !parseBoolean(payload.allow_excess_output)) {
    throw new Error(
      'Total hasil penggilingan (' + roundWeight(totalOutputKg) + ' kg) melampaui gabah masuk (' +
      roundWeight(inputGrainKg) + ' kg). Aktifkan persetujuan khusus jika valid.'
    );
  }

  const shrinkageKg = roundWeight(inputGrainKg - totalOutputKg);
  const shrinkagePct = inputGrainKg > 0 ? (shrinkageKg / inputGrainKg) * 100 : 0;
  const settings = getAllSettingsMap();
  const maxTolerance = toNumber(settings.SHRINKAGE_TOLERANCE_PCT, 5.0);

  if (shrinkagePct > maxTolerance && !parseBoolean(payload.allow_high_shrinkage)) {
    throw new Error(
      'Susut proses sebesar ' + shrinkagePct.toFixed(2) + '% melampaui batas toleransi normal (' +
      maxTolerance + '%). Centang persetujuan khusus susut tinggi untuk melanjutkan.'
    );
  }
}

/**
 * Validasi input transaksi penjualan produk.
 *
 * @param {Object} payload
 */
function validateSalesInput(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload penjualan tidak valid.');
  }
  if (!payload.customer_id) {
    throw new Error('Pelanggan wajib dipilih.');
  }
  if (!payload.warehouse_id) {
    throw new Error('Gudang pengambilan barang wajib dipilih.');
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('Minimal harus terdapat 1 item produk pada transaksi penjualan.');
  }

  payload.items.forEach(function (item, idx) {
    const lineNum = idx + 1;
    if (!item.product_id) {
      throw new Error('Produk pada baris ke-' + lineNum + ' wajib dipilih.');
    }
    const qty = toNumber(item.input_qty, 0);
    const price = toNumber(item.selling_price_per_unit, 0);
    const discount = toNumber(item.discount_amount, 0);

    if (qty <= 0) {
      throw new Error('Jumlah barang pada baris ke-' + lineNum + ' harus lebih besar dari 0.');
    }
    if (price <= 0) {
      throw new Error('Harga jual pada baris ke-' + lineNum + ' harus lebih besar dari Rp 0.');
    }
    if (discount < 0 || discount > qty * price) {
      throw new Error('Diskon pada baris ke-' + lineNum + ' tidak boleh negatif atau melebihi subtotal.');
    }
  });

  const method = String(payload.payment_method || 'TUNAI').toUpperCase();
  if (['TUNAI', 'TRANSFER', 'KREDIT', 'CAMPURAN'].indexOf(method) === -1) {
    throw new Error('Metode pembayaran penjualan tidak valid.');
  }
  if (method !== 'KREDIT' && !payload.account_id) {
    throw new Error('Akun Kas/Bank penerimaan dana wajib dipilih.');
  }
}