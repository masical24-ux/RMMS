/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Payables.gs — Manajemen Utang Supplier & Pembayaran Utang
 * ============================================================================
 */

/**
 * Mengambil seluruh daftar utang ke supplier beserta status jatuh tempo.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getPayablesList(userContext) {
  try {
    requirePermission(userContext, 'PAYABLE_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.PAYABLES);
    const suppliers = getAllRecords(RMMS_CONFIG.SHEETS.SUPPLIERS);

    const supMap = {};
    suppliers.forEach(function (s) { supMap[s.supplier_id] = s.supplier_name; });

    const today = todayDateISO();
    const enriched = records.map(function (p) {
      let computedStatus = p.status;
      if ((computedStatus === 'OPEN' || computedStatus === 'PARTIAL') && p.due_date && String(p.due_date) < today) {
        computedStatus = 'OVERDUE';
      }
      p.supplier_name = supMap[p.supplier_id] || p.supplier_id;
      p.display_status = computedStatus;
      return p;
    });

    enriched.sort(function (a, b) {
      return String(b.purchase_date).localeCompare(String(a.purchase_date));
    });

    return apiSuccess('Data utang supplier berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mencatat pembayaran utang kepada supplier (sebagian maupun pelunasan penuh).
 *
 * @param {Object} payload { payable_id, payment_date, account_id, payment_method, amount, notes }
 * @param {Object} userContext
 * @return {Object}
 */
function paySupplierDebt(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'PAYABLE_PAY');

    if (!payload.payable_id) {
      throw new Error('ID Utang wajib dipilih.');
    }
    if (!payload.account_id) {
      throw new Error('Akun Kas/Bank pembayaran wajib dipilih.');
    }

    const amount = roundCurrency(toNumber(payload.amount, 0));
    if (amount <= 0) {
      throw new Error('Nominal pembayaran utang harus lebih besar dari Rp 0.');
    }

    const payRec = getRecordById(RMMS_CONFIG.SHEETS.PAYABLES, payload.payable_id);
    if (!payRec) {
      throw new Error('Data utang "' + payload.payable_id + '" tidak ditemukan.');
    }
    if (payRec.status === 'PAID' || payRec.status === 'VOID') {
      throw new Error('Utang ini sudah berstatus ' + payRec.status + ' dan tidak dapat dibayar lagi.');
    }

    const currentRemaining = roundCurrency(payRec.remaining_amount);
    if (amount > currentRemaining) {
      throw new Error(
        'Nominal pembayaran (Rp ' + amount.toLocaleString('id-ID') +
        ') melebihi sisa utang (Rp ' + currentRemaining.toLocaleString('id-ID') + ').'
      );
    }

    const payDate = normalizeDateISO(payload.payment_date || todayDateISO());
    const nowStr = nowDateTimeISO();
    const newPaid = roundCurrency(toNumber(payRec.paid_amount, 0) + amount);
    const newRemaining = roundCurrency(currentRemaining - amount);
    const newStatus = newRemaining <= 0 ? 'PAID' : 'PARTIAL';

    updateRecord(RMMS_CONFIG.SHEETS.PAYABLES, payRec.payable_id, {
      paid_amount: newPaid,
      remaining_amount: newRemaining,
      status: newStatus,
      last_payment_date: payDate,
      updated_at: nowStr
    });

    // Sinkronisasi status pembayaran pada tabel PURCHASES terkait
    const purchase = getRecordById(RMMS_CONFIG.SHEETS.PURCHASES, payRec.purchase_id);
    if (purchase) {
      const purNewPaid = roundCurrency(toNumber(purchase.paid_amount, 0) + amount);
      const purNewRem = roundCurrency(Math.max(0, toNumber(purchase.grand_total, 0) - purNewPaid));
      updateRecord(RMMS_CONFIG.SHEETS.PURCHASES, purchase.purchase_id, {
        paid_amount: purNewPaid,
        remaining_payable: purNewRem,
        payment_status: purNewRem <= 0 ? 'LUNAS' : 'SEBAGIAN',
        updated_at: nowStr
      });
    }

    // Kurangi saldo utang pada master SUPPLIERS
    const supplier = getRecordById(RMMS_CONFIG.SHEETS.SUPPLIERS, payRec.supplier_id);
    if (supplier) {
      const supNewBal = roundCurrency(Math.max(0, toNumber(supplier.payable_balance, 0) - amount));
      updateRecord(RMMS_CONFIG.SHEETS.SUPPLIERS, supplier.supplier_id, {
        payable_balance: supNewBal,
        updated_at: nowStr
      });
    }

    // Catat pada PAYMENTS
    const paymentId = generateTransactionId('PAY-OUT', RMMS_CONFIG.SHEETS.PAYMENTS);
    insertRecord(RMMS_CONFIG.SHEETS.PAYMENTS, {
      payment_id: paymentId,
      payment_date: payDate,
      payment_direction: 'OUT_PAYABLE',
      reference_type: 'PAYABLE',
      reference_id: payRec.payable_id,
      party_id: payRec.supplier_id,
      account_id: payload.account_id,
      payment_method: String(payload.payment_method || 'TUNAI').toUpperCase(),
      amount: amount,
      notes: sanitizeText(payload.notes || 'Pembayaran utang pembelian ' + payRec.purchase_id),
      status: 'POSTED',
      created_by: userContext.user_id,
      created_at: nowStr
    });

    // Catat kas keluar di JOURNAL & CASH_BANK
    postJournalEntry({
      transaction_date: payDate,
      reference_type: 'PAYMENT',
      reference_id: paymentId,
      account_id: payload.account_id,
      category: 'PEMBAYARAN_UTANG',
      cash_in: 0,
      cash_out: amount,
      description: 'Pembayaran utang ke ' + (supplier ? supplier.supplier_name : payRec.supplier_id) + ' (' + payRec.payable_id + ')',
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'PAYABLES',
      'PAYMENT',
      paymentId,
      'Pembayaran utang Rp ' + amount + ' untuk ' + payRec.payable_id + ' (Sisa: Rp ' + newRemaining + ')'
    );

    return apiSuccess('Pembayaran utang supplier berhasil dicatat.', {
      payment_id: paymentId,
      payable_id: payRec.payable_id,
      paid_amount: newPaid,
      remaining_amount: newRemaining,
      status: newStatus
    });
  });
}
