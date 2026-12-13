/**
 * ============================================================================
 * PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM (RMMS)
 * FILE: Config.gs — Konfigurasi Global, Konstanta Sheet, & Matriks RBAC
 * ============================================================================
 */

const RMMS_CONFIG = {
  APP_NAME: 'PENGGILINGAN PADI MUBAROK MANAGEMENT SYSTEM',
  APP_SHORT_NAME: 'RMMS Mubarok',
  VERSION: '2.0.0',
  TIMEZONE: 'Asia/Jakarta',
  DATE_FORMAT: 'yyyy-MM-dd',
  DATETIME_FORMAT: 'yyyy-MM-dd HH:mm:ss',
  LOCK_TIMEOUT_MS: 30000,
  SESSION_TTL_SECONDS: 28800,

  SHEETS: {
    SETTINGS: 'SETTINGS',
    USERS: 'USERS',
    SUPPLIERS: 'SUPPLIERS',
    CUSTOMERS: 'CUSTOMERS',
    PRODUCTS: 'PRODUCTS',
    WAREHOUSES: 'WAREHOUSES',
    PURCHASES: 'PURCHASES',
    PURCHASE_DETAILS: 'PURCHASE_DETAILS',
    PRODUCTION: 'PRODUCTION',
    PRODUCTION_COSTS: 'PRODUCTION_COSTS',
    PRODUCTION_OUTPUTS: 'PRODUCTION_OUTPUTS',
    INVENTORY: 'INVENTORY',
    STOCK_LEDGER: 'STOCK_LEDGER',
    COST_ALLOCATION: 'COST_ALLOCATION',
    COST_HISTORY: 'COST_HISTORY',
    SALES: 'SALES',
    SALES_DETAILS: 'SALES_DETAILS',
    PAYMENTS: 'PAYMENTS',
    CASH_BANK: 'CASH_BANK',
    EXPENSES: 'EXPENSES',
    RECEIVABLES: 'RECEIVABLES',
    PAYABLES: 'PAYABLES',
    JOURNAL: 'JOURNAL',
    AUDIT_LOG: 'AUDIT_LOG'
  },

  PRIMARY_KEYS: {
    SETTINGS: 'setting_key',
    USERS: 'user_id',
    SUPPLIERS: 'supplier_id',
    CUSTOMERS: 'customer_id',
    PRODUCTS: 'product_id',
    WAREHOUSES: 'warehouse_id',
    PURCHASES: 'purchase_id',
    PURCHASE_DETAILS: 'purchase_detail_id',
    PRODUCTION: 'production_id',
    PRODUCTION_COSTS: 'prod_cost_id',
    PRODUCTION_OUTPUTS: 'prod_output_id',
    INVENTORY: 'inventory_id',
    STOCK_LEDGER: 'ledger_id',
    COST_ALLOCATION: 'allocation_id',
    COST_HISTORY: 'cost_history_id',
    SALES: 'sales_id',
    SALES_DETAILS: 'sales_detail_id',
    PAYMENTS: 'payment_id',
    CASH_BANK: 'account_id',
    EXPENSES: 'expense_id',
    RECEIVABLES: 'receivable_id',
    PAYABLES: 'payable_id',
    JOURNAL: 'journal_id',
    AUDIT_LOG: 'log_id'
  },

  ROLES: {
    ADMIN: 'ADMIN',
    OWNER: 'OWNER',
    KASIR: 'KASIR',
    OPERATOR_PRODUKSI: 'OPERATOR_PRODUKSI'
  },

  ROLE_PERMISSIONS: {
    ADMIN: ['*'],
    OWNER: [
      'DASHBOARD_VIEW',
      'PURCHASE_VIEW', 'PURCHASE_CREATE', 'PURCHASE_VOID',
      'INVENTORY_VIEW', 'INVENTORY_ADJUST', 'INVENTORY_TRANSFER',
      'PRODUCTION_VIEW', 'PRODUCTION_CREATE', 'PRODUCTION_VOID',
      'COSTING_VIEW', 'COSTING_CONFIG',
      'SALES_VIEW', 'SALES_CREATE', 'SALES_VOID',
      'FINANCE_VIEW', 'FINANCE_CREATE',
      'RECEIVABLE_VIEW', 'RECEIVABLE_PAY',
      'PAYABLE_VIEW', 'PAYABLE_PAY',
      'REPORT_VIEW',
      'MASTER_VIEW', 'MASTER_EDIT',
      'SETTINGS_VIEW', 'SETTINGS_EDIT',
      'USER_VIEW', 'USER_MANAGE',
      'AUDIT_VIEW'
    ],
    KASIR: [
      'DASHBOARD_VIEW',
      'PURCHASE_VIEW', 'PURCHASE_CREATE',
      'INVENTORY_VIEW',
      'COSTING_VIEW',
      'SALES_VIEW', 'SALES_CREATE',
      'FINANCE_VIEW', 'FINANCE_CREATE',
      'RECEIVABLE_VIEW', 'RECEIVABLE_PAY',
      'PAYABLE_VIEW', 'PAYABLE_PAY',
      'REPORT_VIEW',
      'MASTER_VIEW', 'MASTER_EDIT'
    ],
    OPERATOR_PRODUKSI: [
      'DASHBOARD_VIEW',
      'PURCHASE_VIEW',
      'INVENTORY_VIEW', 'INVENTORY_TRANSFER',
      'PRODUCTION_VIEW', 'PRODUCTION_CREATE',
      'COSTING_VIEW',
      'REPORT_VIEW',
      'MASTER_VIEW'
    ]
  }
};

/**
 * Mengembalikan nama fisik sheet dari key konfigurasi.
 * Fallback hanya untuk nama tabel yang memang didefinisikan di atas.
 */
function rmmsGetSheetName_(key) {
  var normalized = String(key || '').trim().toUpperCase();
  if (!normalized || !Object.prototype.hasOwnProperty.call(RMMS_CONFIG.SHEETS, normalized)) {
    throw new Error('Konfigurasi sheet RMMS tidak dikenal: "' + key + '".');
  }
  return RMMS_CONFIG.SHEETS[normalized];
}
