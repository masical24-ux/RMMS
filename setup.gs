/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS) - DATABASE SETUP (setup.gs)
 * Menginisialisasi & memverifikasi 27 Sheet Relasional + MARKET_PRICES_DAILY
 * ============================================================================
 */

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('RMMS Mubarok')
      .addItem('1. Setup / Verifikasi Semua Sheet Database', 'setupDatabase')
      .addItem('2. Perbarui Harga Pasar Gabah Hari Ini', 'refreshDailyGabahPricesManual')
      .addItem('3. Bersihkan Tab Lama Tidak Terpakai', 'cleanupLegacyTabs')
      .addToUi();
  } catch (e) {}
}

function setupDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Jalankan setupDatabase() dari dalam Google Spreadsheet yang terikat.');
  }
  PropertiesService.getScriptProperties().setProperty('RMMS_SPREADSHEET_ID', ss.getId());

  var schemaKeys = Object.keys(RMMS_SHEET_SCHEMAS);
  for (var i = 0; i < schemaKeys.length; i++) {
    _rmmsEnsureSheet_(schemaKeys[i]);
  }

  // 1. Seed Users (4 Role: OWNER, ADMIN, OPERATOR_PRODUKSI, KASIR)
  _rmmsEnsureDefaultUsers_();

  // 2. Seed Settings
  if (_rmmsReadAll_('SETTINGS').length === 0) {
    var now = _rmmsNowStr_();
    var defaultSettings = [
      { setting_key: 'COMPANY_NAME', setting_value: 'PENGGILINGAN PADI MUBAROK', description: 'Nama Perusahaan', updated_at: now },
      { setting_key: 'COMPANY_TAGLINE', setting_value: 'Beras Berkualitas Langsung dari Penggilingan', description: 'Tagline Perusahaan', updated_at: now },
      { setting_key: 'COMPANY_ADDRESS', setting_value: 'Jl. Raya Pringsewu - Tambak Rejo, Lampung', description: 'Alamat Penggilingan', updated_at: now },
      { setting_key: 'COMPANY_PHONE', setting_value: '0812-7890-4455', description: 'Nomor Telepon / WhatsApp', updated_at: now },
      { setting_key: 'THERMAL_PAPER_WIDTH', setting_value: '80mm', description: 'Ukuran Default Printer Thermal', updated_at: now },
      { setting_key: 'RECEIPT_FOOTER_NOTE', setting_value: 'Terima kasih telah berbelanja di Penggilingan Padi Mubarok', description: 'Catatan Kaki Struk', updated_at: now },
      { setting_key: 'DEFAULT_COSTING_METHOD', setting_value: 'RELATIVE_SALES_VALUE', description: 'Metode Alokasi HPP', updated_at: now },
      { setting_key: 'MP_FEE_SHOPEE', setting_value: '6.5', description: 'Biaya Admin Shopee (%)', updated_at: now },
      { setting_key: 'MP_FEE_TOKOPEDIA', setting_value: '6.0', description: 'Biaya Admin Tokopedia (%)', updated_at: now },
      { setting_key: 'MP_FEE_TIKTOK', setting_value: '5.5', description: 'Biaya Admin TikTok Shop (%)', updated_at: now },
      { setting_key: 'MP_FEE_LAZADA', setting_value: '6.0', description: 'Biaya Admin Lazada (%)', updated_at: now },
      { setting_key: 'UNIT_CONV_KARUNG_KG', setting_value: '50', description: 'Konversi Karung ke kg', updated_at: now },
      { setting_key: 'UNIT_CONV_KUINTAL_KG', setting_value: '100', description: 'Konversi Kuintal ke kg', updated_at: now },
      { setting_key: 'UNIT_CONV_TON_KG', setting_value: '1000', description: 'Konversi Ton ke kg', updated_at: now }
    ];
    defaultSettings.forEach(function(row) { _rmmsAppendRow_('SETTINGS', row); });
  }

  // 3. Seed Warehouses
  if (_rmmsReadAll_('WAREHOUSES').length === 0) {
    var nowWh = _rmmsNowStr_();
    _rmmsAppendRow_('WAREHOUSES', { warehouse_id: 'WH-0001', warehouse_code: 'GDG-GBH', warehouse_name: 'Gudang Gabah Utama', location: 'Area Timbangan & Pengeringan', is_active: 'TRUE', created_at: nowWh });
    _rmmsAppendRow_('WAREHOUSES', { warehouse_id: 'WH-0002', warehouse_code: 'GDG-BRS', warehouse_name: 'Gudang Beras & Hasil Jadi', location: 'Area Kemasan & Toko', is_active: 'TRUE', created_at: nowWh });
  }

  // 4. Seed Products
  if (_rmmsReadAll_('PRODUCTS').length === 0) {
    var nowPrd = _rmmsNowStr_();
    var defaultProducts = [
      { product_id: 'PRD-0001', sku: 'GBH-GKP', product_name: 'Gabah Kering Panen (GKP)', category: 'GABAH', unit: 'kg', sell_price: 6800, avg_cost: 6500, min_stock: 5000, is_active: 'TRUE', created_at: nowPrd },
      { product_id: 'PRD-0002', sku: 'GBH-GKG', product_name: 'Gabah Kering Giling (GKG)', category: 'GABAH', unit: 'kg', sell_price: 7700, avg_cost: 7400, min_stock: 4000, is_active: 'TRUE', created_at: nowPrd },
      { product_id: 'PRD-0003', sku: 'BRS-PRM', product_name: 'Beras Mubarok Premium', category: 'BERAS', unit: 'kg', sell_price: 13800, avg_cost: 11250, min_stock: 2000, is_active: 'TRUE', created_at: nowPrd },
      { product_id: 'PRD-0004', sku: 'BRS-MED', product_name: 'Beras Mubarok Medium IR64', category: 'BERAS', unit: 'kg', sell_price: 12400, avg_cost: 10300, min_stock: 1500, is_active: 'TRUE', created_at: nowPrd },
      { product_id: 'PRD-0005', sku: 'DDK-HLS', product_name: 'Dedak Halus / Bekatul Pakan', category: 'DEDAK', unit: 'kg', sell_price: 3200, avg_cost: 2450, min_stock: 800, is_active: 'TRUE', created_at: nowPrd },
      { product_id: 'PRD-0006', sku: 'SKM-PD', product_name: 'Sekam Padi Kering', category: 'SEKAM', unit: 'kg', sell_price: 900, avg_cost: 650, min_stock: 1000, is_active: 'TRUE', created_at: nowPrd }
    ];
    defaultProducts.forEach(function(row) { _rmmsAppendRow_('PRODUCTS', row); });
  }

  // 5. Seed Stocks
  if (_rmmsReadAll_('STOCKS').length === 0) {
    var nowStk = _rmmsNowStr_();
    var defaultStocks = [
      { stock_id: 'STK-0001', product_id: 'PRD-0001', warehouse_id: 'WH-0001', qty_on_hand: 8500, avg_cost: 6500, updated_at: nowStk },
      { stock_id: 'STK-0002', product_id: 'PRD-0002', warehouse_id: 'WH-0001', qty_on_hand: 12400, avg_cost: 7400, updated_at: nowStk },
      { stock_id: 'STK-0003', product_id: 'PRD-0003', warehouse_id: 'WH-0002', qty_on_hand: 6850, avg_cost: 11250, updated_at: nowStk },
      { stock_id: 'STK-0004', product_id: 'PRD-0004', warehouse_id: 'WH-0002', qty_on_hand: 4200, avg_cost: 10300, updated_at: nowStk },
      { stock_id: 'STK-0005', product_id: 'PRD-0005', warehouse_id: 'WH-0002', qty_on_hand: 1450, avg_cost: 2450, updated_at: nowStk },
      { stock_id: 'STK-0006', product_id: 'PRD-0006', warehouse_id: 'WH-0002', qty_on_hand: 2100, avg_cost: 650, updated_at: nowStk }
    ];
    defaultStocks.forEach(function(row) { _rmmsAppendRow_('STOCKS', row); });
  }

  // 6. Seed Suppliers
  if (_rmmsReadAll_('SUPPLIERS').length === 0) {
    var nowSup = _rmmsNowStr_();
    _rmmsAppendRow_('SUPPLIERS', { supplier_id: 'SUP-0001', supplier_name: 'Kelompok Tani Sri Rejeki', phone: '0813-6611-2201', address: 'Desa Tambak Rejo, Pringsewu', payable_balance: 0, is_active: 'TRUE', created_at: nowSup });
    _rmmsAppendRow_('SUPPLIERS', { supplier_id: 'SUP-0002', supplier_name: 'H. Sulaiman (Pengepul Gabah)', phone: '0812-7722-9904', address: 'Gading Rejo, Pringsewu', payable_balance: 0, is_active: 'TRUE', created_at: nowSup });
    _rmmsAppendRow_('SUPPLIERS', { supplier_id: 'SUP-0003', supplier_name: 'Gapoktan Tani Maju', phone: '0852-6900-1122', address: 'Pagelaran, Pringsewu', payable_balance: 0, is_active: 'TRUE', created_at: nowSup });
  }

  // 7. Seed Customers
  if (_rmmsReadAll_('CUSTOMERS').length === 0) {
    var nowCst = _rmmsNowStr_();
    _rmmsAppendRow_('CUSTOMERS', { customer_id: 'CST-0001', customer_name: 'Pelanggan Umum / Eceran', category: 'Eceran', phone: '-', address: 'Pembelian Langsung di Tempat', receivable_balance: 0, is_active: 'TRUE', created_at: nowCst });
    _rmmsAppendRow_('CUSTOMERS', { customer_id: 'CST-0002', customer_name: 'Toko Sembako Barokah', category: 'Grosir', phone: '0821-8899-3311', address: 'Pasar Induk Pringsewu', receivable_balance: 0, is_active: 'TRUE', created_at: nowCst });
    _rmmsAppendRow_('CUSTOMERS', { customer_id: 'CST-0003', customer_name: 'RM Padang Sederhana Jaya', category: 'Restoran', phone: '0812-7100-5544', address: 'Jl. Ahmad Yani, Bandar Lampung', receivable_balance: 0, is_active: 'TRUE', created_at: nowCst });
  }

  // 8. Seed Cash & Bank
  if (_rmmsReadAll_('CASH_BANK').length === 0) {
    var nowAcc = _rmmsNowStr_();
    _rmmsAppendRow_('CASH_BANK', { account_id: 'ACC-0001', account_name: 'Kas Tunai Operasional', account_type: 'KAS', bank_name: 'Tunai', account_number: '-', balance: 28450000, is_active: 'TRUE', updated_at: nowAcc });
    _rmmsAppendRow_('CASH_BANK', { account_id: 'ACC-0002', account_name: 'Bank BRI Giro Usaha', account_type: 'BANK', bank_name: 'BRI', account_number: '0123-01-004521-30-8', balance: 145800000, is_active: 'TRUE', updated_at: nowAcc });
    _rmmsAppendRow_('CASH_BANK', { account_id: 'ACC-0003', account_name: 'Bank Mandiri Bisnis', account_type: 'BANK', bank_name: 'Mandiri', account_number: '114-00-0987654-3', balance: 64200000, is_active: 'TRUE', updated_at: nowAcc });
  }

  // 9. Seed Marketplace Settings
  if (_rmmsReadAll_('MARKETPLACE_SETTINGS').length === 0) {
    var nowMp = _rmmsNowStr_();
    _rmmsAppendRow_('MARKETPLACE_SETTINGS', { channel: 'SHOPEE', is_connected: 'TRUE', store_name: 'Beras Mubarok Official', admin_fee_pct: 6.5, target_account_id: 'ACC-0002', updated_at: nowMp });
    _rmmsAppendRow_('MARKETPLACE_SETTINGS', { channel: 'TOKOPEDIA', is_connected: 'TRUE', store_name: 'Mubarok Rice Mill', admin_fee_pct: 6.0, target_account_id: 'ACC-0002', updated_at: nowMp });
    _rmmsAppendRow_('MARKETPLACE_SETTINGS', { channel: 'TIKTOK', is_connected: 'TRUE', store_name: 'Padi Mubarok Lampung', admin_fee_pct: 5.5, target_account_id: 'ACC-0003', updated_at: nowMp });
    _rmmsAppendRow_('MARKETPLACE_SETTINGS', { channel: 'LAZADA', is_connected: 'FALSE', store_name: 'Mubarok Store', admin_fee_pct: 6.0, target_account_id: 'ACC-0003', updated_at: nowMp });
  }

  // 10. Inisialisasi harga pasar gabah harian Nasional & Lampung
  _rmmsGetMarketPrices_({ forceRefresh: false }, { username: 'setup', role: 'SYSTEM' });

  SpreadsheetApp.flush();
  try {
    SpreadsheetApp.getUi().alert('Setup Database RMMS Mubarok selesai! Seluruh sheet relasional siap digunakan.');
  } catch (e) {}
}

function refreshDailyGabahPricesManual() {
  _rmmsGetMarketPrices_({ forceRefresh: true }, { username: 'manual_menu', role: 'ADMIN' });
  try {
    SpreadsheetApp.getUi().alert('Harga pasar gabah Nasional & seluruh wilayah Lampung berhasil diperbarui untuk hari ini.');
  } catch (e) {}
}

function cleanupLegacyTabs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return;
  var legacyNames = [
    'RMMS_UI_STATE', 'RMMS_APP_STATE', 'PURCHASE_DETAILS', 'PRODUCTION',
    'INVENTORY', 'COST_ALLOCATION', 'COST_HISTORY', 'SALES_DETAILS',
    'PAYMENTS', 'JOURNAL', 'AUDIT_LOG'
  ];
  var removed = [];
  for (var i = 0; i < legacyNames.length; i++) {
    var sh = ss.getSheetByName(legacyNames[i]);
    if (sh && ss.getSheets().length > 1) {
      ss.deleteSheet(sh);
      removed.push(legacyNames[i]);
    }
  }
  try {
    SpreadsheetApp.getUi().alert(removed.length > 0 ? ('Tab lama dihapus: ' + removed.join(', ')) : 'Tidak ada tab lama yang perlu dihapus.');
  } catch (e) {}
}