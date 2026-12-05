/**
 * Config.gs
 * Konstanta konfigurasi utama backend Google Apps Script.
 * Seluruh GDrive & GAS berjalan terpusat di 1 Akun Google Vendor.
 */

/**
 * Mengambil nilai rahasia dari Properti Skrip (Script Properties) GAS
 * agar tidak terekspos di repositori GitHub.
 */
function getScriptProp_(key, fallback) {
  try {
    var val = PropertiesService.getScriptProperties().getProperty(key);
    return (val !== null && String(val).trim() !== '') ? String(val).trim() : (fallback || '');
  } catch (e) {
    return fallback || '';
  }
}

var CONFIG = {
  // Konfigurasi Tenant (Konsumen) - dibaca dari Script Properties
  TENANT_ID: getScriptProp_('TENANT_ID', 'KLIEN-001'),
  ROOT_FOLDER_ID: getScriptProp_('ROOT_FOLDER_ID', ''),
  SPREADSHEET_ID: getScriptProp_('SPREADSHEET_ID', ''),
  ADMIN_SECRET: getScriptProp_('ADMIN_SECRET', ''),
  WEB_APP_URL: 'https://jemprot-lab.github.io/dokproyek',
  TIMEZONE: 'Asia/Jakarta',

  // Konfigurasi Master Vendor (SaaS) - dibaca dari Script Properties
  MASTER_VENDOR_SPREADSHEET_ID: getScriptProp_('MASTER_VENDOR_SPREADSHEET_ID', ''),
  VENDOR_WA_NUMBER: '6282135800288',       // Nomor WA Owner penerima alert otomatis
  VENDOR_CONTACT_WA: '6282135800288',      // Nomor WA CS untuk tombol Upgrade di Web/APK
  WA_API_PROVIDER: 'WAHA',                 // WAHA | CALLMEBOT | FONNTE | WABLAS
  WAHA_URL: getScriptProp_('WAHA_URL', ''),
  WAHA_SESSION: getScriptProp_('WAHA_SESSION', 'default'),
  WA_API_KEY: getScriptProp_('WAHA_API_KEY', ''),
  VENDOR_ALERT_EMAIL: 'sigit.bayu.aji@gmail.com',

  // Kredensial Admin bawaan saat pertama kali setupDatabase() dijalankan
  DEFAULT_ADMIN_USERNAME: 'admin',
  DEFAULT_ADMIN_PIN: '123456',

  SHEETS: {
    USERS: 'Users',
    MAGIC_LINKS: 'Magic_Links',
    PROJECT_CACHE: 'Project_Cache',
    AUDIT_LOGS: 'Audit_Logs',
    TENANTS_MASTER: 'Tenants_Master'
  }
};
