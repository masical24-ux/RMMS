/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Finance.gs — Manajemen Kas & Bank, Jurnal Keuangan, & Biaya Operasional
 * ============================================================================
 */

/**
 * Mengambil seluruh akun Kas & Bank.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getCashBankAccounts(userContext) {
  try {
    requirePermission(userContext, 'FINANCE_VIEW');
    const accounts = getAllRecords(RMMS_CONFIG.SHEETS.CASH_BANK);
    return apiSuccess('Daftar akun Kas & Bank berhasil dimuat.', accounts);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Mengambil riwayat jurnal keuangan (Kas Masuk / Kas Keluar).
 *
 * @param {Object} filters { account_id, reference_type, start_date, end_date, limit }
 * @param {Object} userContext
 * @return {Object}
 */
function getJournalEntries(filters, userContext) {
  try {
    requirePermission(userContext, 'FINANCE_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.JOURNAL);
    const accounts = getAllRecords(RMMS_CONFIG.SHEETS.CASH_BANK);
    const f = filters || {};

    const accMap = {};
    accounts.forEach(function (a) { accMap[a.account_id] = a.account_name; });

    let filtered = records.filter(function (row) {
      if (f.account_id && String(row.account_id) !== String(f.account_id)) return false;
      if (f.reference_type && String(row.reference_type) !== String(f.reference_type)) return false;
      if (f.start_date && String(row.transaction_date) < normalizeDateISO(f.start_date)) return false;
      if (f.end_date && String(row.transaction_date) > normalizeDateISO(f.end_date)) return false;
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
      row.account_name = accMap[row.account_id] || row.account_id;
      return row;
    });

    return apiSuccess('Riwayat transaksi kas & bank berhasil dimuat.', enriched);
  } catch (err) {
    return apiError(err.message);
  }
}

/**
 * Fungsi internal posting mutasi Kas/Bank ke CASH_BANK & JOURNAL.
 * Mencegah saldo kas menjadi negatif dan menjamin audit trail keuangan.
 *
 * @param {Object} params
 *   - transaction_date: string
 *   - reference_type: string ('SALES', 'PURCHASE', 'PAYMENT', 'EXPENSE', 'TRANSFER', 'OPENING', 'VOID')
 *   - reference_id: string
 *   - account_id: string
 *   - category: string
 *   - cash_in: number
 *   - cash_out: number
 *   - description: string
 *   - user_id: string
 * @return {Object} Journal record yang dibuat
 */
function postJournalEntry(params) {
  // Validasi awal: fungsi ini hanya menerima object transaksi, bukan dipanggil langsung tanpa argumen.
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error(
      'Parameter postJournalEntry tidak valid. Pemanggil wajib mengirim object transaksi yang berisi account_id. Periksa fungsi pemanggil (Sales/Purchasing/Production/Inventory) dan jangan jalankan fungsi internal ini secara langsung.'
    );
  }

  const accountId = String(params.account_id || '').trim();
  if (!accountId) {
    throw new Error('ID akun Kas/Bank wajib diisi.');
  }

  const account = getRecordById(RMMS_CONFIG.SHEETS.CASH_BANK, accountId);
  if (!account) {
    throw new Error('Akun Kas/Bank "' + accountId + '" tidak ditemukan.');
  }

  const cashIn = roundCurrency(toNumber(params.cash_in, 0));
  const cashOut = roundCurrency(toNumber(params.cash_out, 0));

  if (cashIn === 0 && cashOut === 0) {
    throw new Error('Nominal kas masuk dan kas keluar tidak boleh keduanya Rp 0.');
  }

  const currentBal = roundCurrency(account.current_balance);
  if (cashOut > 0 && currentBal < cashOut && params.reference_type !== 'VOID') {
    throw new Error(
      'Saldo akun "' + account.account_name + '" tidak mencukupi. Saldo tersedia: Rp ' +
      currentBal.toLocaleString('id-ID') + ', dibutuhkan: Rp ' + cashOut.toLocaleString('id-ID')
    );
  }

  const newBalance = roundCurrency(currentBal + cashIn - cashOut);
  const nowStr = nowDateTimeISO();

  updateRecord(RMMS_CONFIG.SHEETS.CASH_BANK, accountId, {
    current_balance: newBalance,
    updated_at: nowStr
  });

  const journalId = generateTransactionId('JRN', RMMS_CONFIG.SHEETS.JOURNAL) + '-' + Math.floor(10 + Math.random() * 89);
  const jrnRecord = {
    journal_id: journalId,
    transaction_date: normalizeDateISO(params.transaction_date),
    reference_type: params.reference_type,
    reference_id: params.reference_id,
    account_id: accountId,
    category: sanitizeText(params.category),
    cash_in: cashIn,
    cash_out: cashOut,
    running_balance: newBalance,
    description: sanitizeText(params.description),
    created_by: params.user_id || 'SYSTEM',
    created_at: nowStr
  };

  insertRecord(RMMS_CONFIG.SHEETS.JOURNAL, jrnRecord);
  return jrnRecord;
}

/**
 * Mencatat mutasi kas masuk/keluar manual (misal setoran modal awal atau penarikan pemilik).
 *
 * @param {Object} payload { transaction_date, account_id, direction ('IN'|'OUT'), category, amount, description }
 * @param {Object} userContext
 * @return {Object}
 */
function recordManualCashTransaction(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'FINANCE_CREATE');
    const amount = roundCurrency(toNumber(payload.amount, 0));
    if (amount <= 0) {
      throw new Error('Nominal transaksi kas harus lebih besar dari Rp 0.');
    }
    if (!payload.account_id) {
      throw new Error('Akun Kas/Bank wajib dipilih.');
    }
    const dir = String(payload.direction || 'IN').toUpperCase();
    const refId = generateTransactionId('CSH', RMMS_CONFIG.SHEETS.JOURNAL);

    const jrn = postJournalEntry({
      transaction_date: payload.transaction_date || todayDateISO(),
      reference_type: 'OPENING',
      reference_id: refId,
      account_id: payload.account_id,
      category: payload.category || (dir === 'IN' ? 'SETORAN_KAS' : 'PENARIKAN_KAS'),
      cash_in: dir === 'IN' ? amount : 0,
      cash_out: dir === 'OUT' ? amount : 0,
      description: payload.description || 'Mutasi kas manual',
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'FINANCE',
      'CREATE',
      refId,
      'Mutasi kas manual (' + dir + ') sebesar Rp ' + amount + ' pada akun ' + payload.account_id
    );

    return apiSuccess('Transaksi kas/bank berhasil dicatat.', jrn);
  });
}

/**
 * Transfer dana antar akun Kas dan Bank.
 *
 * @param {Object} payload { transaction_date, from_account_id, to_account_id, amount, notes }
 * @param {Object} userContext
 * @return {Object}
 */
function transferBetweenAccounts(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'FINANCE_CREATE');

    if (!payload.from_account_id || !payload.to_account_id) {
      throw new Error('Akun asal dan akun tujuan wajib dipilih.');
    }
    if (payload.from_account_id === payload.to_account_id) {
      throw new Error('Akun asal dan akun tujuan transfer tidak boleh sama.');
    }
    const amount = roundCurrency(toNumber(payload.amount, 0));
    if (amount <= 0) {
      throw new Error('Nominal transfer antar akun harus lebih besar dari Rp 0.');
    }

    const trfId = generateTransactionId('TRF-FIN', RMMS_CONFIG.SHEETS.JOURNAL);
    const trxDate = payload.transaction_date || todayDateISO();

    const outJrn = postJournalEntry({
      transaction_date: trxDate,
      reference_type: 'TRANSFER',
      reference_id: trfId,
      account_id: payload.from_account_id,
      category: 'TRANSFER_KELUAR',
      cash_in: 0,
      cash_out: amount,
      description: 'Transfer ke ' + payload.to_account_id + (payload.notes ? ' - ' + payload.notes : ''),
      user_id: userContext.user_id
    });

    const inJrn = postJournalEntry({
      transaction_date: trxDate,
      reference_type: 'TRANSFER',
      reference_id: trfId,
      account_id: payload.to_account_id,
      category: 'TRANSFER_MASUK',
      cash_in: amount,
      cash_out: 0,
      description: 'Transfer dari ' + payload.from_account_id + (payload.notes ? ' - ' + payload.notes : ''),
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'FINANCE',
      'TRANSFER',
      trfId,
      'Transfer dana Rp ' + amount + ' dari ' + payload.from_account_id + ' ke ' + payload.to_account_id
    );

    return apiSuccess('Transfer antar akun berhasil dilakukan.', {
      transfer_id: trfId,
      from: outJrn,
      to: inJrn
    });
  });
}

/**
 * Mencatat biaya operasional non-produksi (Gaji Kantor, Listrik Kantor, Sewa, Administrasi, dll)
 * sehingga terpisah secara bersih dari HPP produksi.
 *
 * @param {Object} payload { expense_date, expense_category, description, account_id, payment_method, amount }
 * @param {Object} userContext
 * @return {Object}
 */
function recordOperationalExpense(payload, userContext) {
  return executeWithLock(function () {
    requirePermission(userContext, 'FINANCE_CREATE');

    const amount = roundCurrency(toNumber(payload.amount, 0));
    if (amount <= 0) {
      throw new Error('Nominal biaya operasional harus lebih besar dari Rp 0.');
    }
    if (!payload.account_id) {
      throw new Error('Akun Kas/Bank pembayaran biaya wajib dipilih.');
    }
    if (!payload.description) {
      throw new Error('Deskripsi/keterangan biaya wajib diisi.');
    }

    const expId = generateTransactionId('EXP', RMMS_CONFIG.SHEETS.EXPENSES);
    const expDate = normalizeDateISO(payload.expense_date || todayDateISO());
    const category = String(payload.expense_category || 'OPERASIONAL_LAINNYA').toUpperCase();
    const nowStr = nowDateTimeISO();

    const expRecord = {
      expense_id: expId,
      expense_date: expDate,
      expense_category: category,
      description: sanitizeText(payload.description),
      account_id: payload.account_id,
      payment_method: String(payload.payment_method || 'TUNAI').toUpperCase(),
      amount: amount,
      is_hpp_excluded: 'TRUE', // Biaya periode non-HPP agar tidak double-counting di Laba Rugi
      status: 'POSTED',
      created_by: userContext.user_id,
      created_at: nowStr
    };

    insertRecord(RMMS_CONFIG.SHEETS.EXPENSES, expRecord);

    postJournalEntry({
      transaction_date: expDate,
      reference_type: 'EXPENSE',
      reference_id: expId,
      account_id: payload.account_id,
      category: category,
      cash_in: 0,
      cash_out: amount,
      description: 'Biaya Operasional [' + category + ']: ' + payload.description,
      user_id: userContext.user_id
    });

    writeAuditLog(
      userContext,
      'EXPENSES',
      'CREATE',
      expId,
      'Mencatat biaya operasional ' + category + ' sebesar Rp ' + amount
    );

    return apiSuccess('Biaya operasional berhasil dicatat.', expRecord);
  });
}

/**
 * Mengambil daftar biaya operasional.
 *
 * @param {Object} userContext
 * @return {Object}
 */
function getExpensesList(userContext) {
  try {
    requirePermission(userContext, 'FINANCE_VIEW');
    const records = getAllRecords(RMMS_CONFIG.SHEETS.EXPENSES);
    records.sort(function (a, b) {
      return String(b.expense_date).localeCompare(String(a.expense_date));
    });
    return apiSuccess('Daftar biaya operasional berhasil dimuat.', records);
  } catch (err) {
    return apiError(err.message);
  }
}