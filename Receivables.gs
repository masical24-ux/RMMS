/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Receivables.gs — Manajemen Piutang Pelanggan & Pelunasan
 * ============================================================================
 */

/**
 * Mengambil seluruh daftar piutang pelanggan beserta status jatuh tempo.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getReceivablesList(userContext) {
  try {
    requirePermission(userContext, 'RECEIVABLE_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.RECEIVABLES);
    const customers = getAllRecords(RMMS_CONFIG.SHEETS.CUSTOMERS);
    const sales = getAllRecords(RMMS_CONFIG.SHEETS.SALES);

    const cstMap = {};
    customers.forEach(function (c) { cstMap[c.customer_id] = c.customer_name; });
    const invMap = {};
    sales.forEach(function (s) { invMap[s.sales_id] = s.invoice_number; });

    const today = todayDateISO();
    const enriched = records.map(function (r) {
      let computedStatus = r.status;
      if ((computedStatus === 'OPEN' || computedStatus === 'PARTIAL') && r.due_date && String(r.due_date) < today) {
        computedStatus = 'OVERDUE';
      }
      r.customer_name = cstMap[r.customer_id] || r.customer_id;
      r.invoice_number = invMap[r.sales_id] || r.sales_id;
      r.display_status = computedStatus;
      return r;
    });

    enriched.sort(function (a, b) {
      return String(b.invoice_date).localeCompare(String(a.invoice_date));
    });

    return apiSuccess('Data piutang pelanggan berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mencatat penerimaan pembayaran piutang dari pelanggan (sebagian maupun lunas).
 *
 * @param {Object} payload { receivable_id, payment_date, account_id, payment_method, amount, notes }
 * @param {Object} userContext
 * @return {Object}
 */
function receiveCustomerPayment(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'RECEIVABLE_PAY');

    if (!payload.receivable_id) {
      throw new Error('ID Piutang wajib dipilih.');
    }
    if (!payload.account_id) {
      throw new Error('Akun Kas/Bank penerimaan dana wajib dipilih.');
    }

    const amount = roundCurrency(toNumber(payload.amount, 0));
    if (amount <= 0) {
      throw new Error('Nominal pembayaran piutang harus lebih besar dari Rp 0.');
    }

    const rec = getRecordById(RMMS_CONFIG.SHEETS.RECEIVABLES, payload.receivable_id);
    if (!rec) {
      throw new Error('Data piutang "' + payload.receivable_id + '" tidak ditemukan.');
    }
    if (rec.status === 'PAID' || rec.status === 'VOID') {
      throw new Error('Piutang ini sudah berstatus ' + rec.status + ' dan tidak dapat dibayar lagi.');
    }

    const currentRemaining = roundCurrency(rec.remaining_amount);
    if (amount > currentRemaining) {
      throw new Error(
        'Nominal pembayaran (Rp ' + amount.toLocaleString('id-ID') +
        ') melebihi sisa piutang (Rp ' + currentRemaining.toLocaleString('id-ID') + ').'
      );
    }

    const payDate = normalizeDateISO(payload.payment_date || todayDateISO());
    const nowStr = nowDateTimeISO();
    const newPaid = roundCurrency(toNumber(rec.paid_amount, 0) + amount);
    const newRemaining = roundCurrency(currentRemaining - amount);
    const newStatus = newRemaining <= 0 ? 'PAID' : 'PARTIAL';

    updateRecord(RMMS_CONFIG.SHEETS.RECEIVABLES, rec.receivable_id, {
      paid_amount: newPaid,
      remaining_amount: newRemaining,
      status: newStatus,
      last_payment_date: payDate,
      updated_at: nowStr
    });

    // Sinkronisasi status pembayaran pada tabel SALES terkait
    const sale = getRecordById(RMMS_CONFIG.SHEETS.SALES, rec.sales_id);
    if (sale) {
      const saleNewPaid = roundCurrency(toNumber(sale.paid_amount, 0) + amount);
      const saleNewRem = roundCurrency(Math.max(0, toNumber(sale.grand_total, 0) - saleNewPaid));
      updateRecord(RMMS_CONFIG.SHEETS.SALES, sale.sales_id, {
        paid_amount: saleNewPaid,
        remaining_receivable: saleNewRem,
        payment_status: saleNewRem <= 0 ? 'LUNAS' : 'SEBAGIAN',
        updated_at: nowStr
      });
    }

    // Kurangi saldo piutang pada master CUSTOMERS
    const customer = getRecordById(RMMS_CONFIG.SHEETS.CUSTOMERS, rec.customer_id);
    if (customer) {
      const cstNewBal = roundCurrency(Math.max(0, toNumber(customer.receivable_balance, 0) - amount));
      updateRecord(RMMS_CONFIG.SHEETS.CUSTOMERS, customer.customer_id, {
        receivable_balance: cstNewBal,
        updated_at: nowStr
      });
    }

    // Catat pada PAYMENTS
    const paymentId = generateTransactionId('PAY-IN', RMMS_CONFIG.SHEETS.PAYMENTS);
    insertRecord(RMMS_CONFIG.SHEETS.PAYMENTS, {
      payment_id: paymentId,
      payment_date: payDate,
      payment_direction: 'IN_RECEIVABLE',
      reference_type: 'RECEIVABLE',
      reference_id: rec.receivable_id,
      party_id: rec.customer_id,
      account_id: payload.account_id,
      payment_method: String(payload.payment_method || 'TUNAI').toUpperCase(),
      amount: amount,
      notes: sanitizeText(payload.notes || 'Pelunasan piutang ' + (sale ? sale.invoice_number : rec.sales_id)),
      status: 'POSTED',
      created_by: userContext.user_id,
      created_at: nowStr
    });

    // Catat kas masuk di JOURNAL & CASH_BANK
    postJournalEntry({
      transaction_date: payDate,
      reference_type: 'PAYMENT',
      reference_id: paymentId,
      account_id: payload.account_id,
      category: 'PENERIMAAN_PIUTANG',
      cash_in: amount,
      cash_out: 0,
      description: 'Penerimaan piutang dari ' + (customer ? customer.customer_name : rec.customer_id) + ' (' + rec.receivable_id + ')',
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'RECEIVABLES',
      'PAYMENT',
      paymentId,
      'Penerimaan piutang Rp ' + amount + ' untuk ' + rec.receivable_id + ' (Sisa: Rp ' + newRemaining + ')'
    );

    return apiSuccess('Pembayaran piutang berhasil dicatat.', {
      payment_id: paymentId,
      receivable_id: rec.receivable_id,
      paid_amount: newPaid,
      remaining_amount: newRemaining,
      status: newStatus
    });
  });
}
