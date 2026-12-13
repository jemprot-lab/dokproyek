/**
 * VendorNotifier.gs
 * Mesin Notifikasi Otomatis WhatsApp (via WAHA) untuk Alert Kuota >= 90% & Tagihan Bulanan H-3.
 */

function normalizeWaPhone_(phone) {
  var digits = String(phone || CONFIG.VENDOR_WA_NUMBER).replace(/[^\d]/g, '');
  if (digits.indexOf('0') === 0) {
    digits = '62' + digits.substring(1);
  }
  return digits;
}

function sendWhatsAppMessage(phone, messageText) {
  var apiKey = String(CONFIG.WA_API_KEY || '').trim();
  if (!apiKey || apiKey.indexOf('GANTI_') === 0) {
    Logger.log('WA_API_KEY belum diisi. Pesan dilewati: ' + messageText);
    return false;
  }

  var provider = String(CONFIG.WA_API_PROVIDER || 'WAHA').toUpperCase();
  var targetPhone = normalizeWaPhone_(phone);

  try {
    if (provider === 'WAHA') {
      var baseUrl = String(CONFIG.WAHA_URL || '').replace(/\/+$/, '');
      if (!baseUrl) {
        Logger.log('WAHA_URL belum diisi di Script Properties.');
        return false;
      }
      var res = UrlFetchApp.fetch(baseUrl + '/api/sendText', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Api-Key': apiKey },
        payload: JSON.stringify({
          session: String(CONFIG.WAHA_SESSION || 'default'),
          chatId: targetPhone + '@c.us',
          text: messageText
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      if (code >= 200 && code < 300) return true;
      Logger.log('WAHA error (' + code + '): ' + res.getContentText());
      return false;
    }

    if (provider === 'CALLMEBOT') {
      var url = 'https://api.callmebot.com/whatsapp.php?phone=' + encodeURIComponent(targetPhone)
        + '&text=' + encodeURIComponent(messageText)
        + '&apikey=' + encodeURIComponent(apiKey);
      UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      return true;
    }

    if (provider === 'FONNTE') {
      UrlFetchApp.fetch('https://api.fonnte.com/send', {
        method: 'post',
        headers: { Authorization: apiKey },
        payload: { target: targetPhone, message: messageText },
        muteHttpExceptions: true
      });
      return true;
    }

    if (provider === 'WABLAS') {
      UrlFetchApp.fetch('https://pati.wablas.com/api/send-message', {
        method: 'post',
        headers: { Authorization: apiKey },
        payload: { phone: targetPhone, message: messageText },
        muteHttpExceptions: true
      });
      return true;
    }
  } catch (err) {
    Logger.log('Gagal kirim WA (' + provider + '): ' + err.message);
  }
  return false;
}

function sendVendorEmail(subject, messageText) {
  var email = String(CONFIG.VENDOR_ALERT_EMAIL || '').trim();
  if (!email) return false;
  try {
    MailApp.sendEmail(email, subject, messageText);
    return true;
  } catch (err) {
    Logger.log('Gagal kirim Email: ' + err.message);
    return false;
  }
}

function sendVendorMultiAlert(subject, messageText) {
  var waOk = sendWhatsAppMessage(CONFIG.VENDOR_WA_NUMBER, messageText);
  var mailOk = sendVendorEmail(subject, messageText);
  return waOk || mailOk;
}

/**
 * Jalankan fungsi ini 1x dari editor Apps Script untuk tes WhatsApp (WAHA) + Email.
 */
function testVendorNotification() {
  var ok = sendVendorMultiAlert(
    '[DokProyek] Tes Notifikasi Vendor',
    '✅ Tes notifikasi WAHA DokProyek berhasil!\nPeringatan kuota >= 90% dan H-3 jatuh tempo akan dikirim otomatis ke WhatsApp ini.'
  );
  Logger.log('Hasil tes notifikasi: ' + ok);
  return ok;
}

function safeGbVal_(val, fallback) {
  if (typeof parseSafeGbNumber === 'function') return parseSafeGbNumber(val, fallback);
  var n = Number(val);
  return isNaN(n) ? fallback : n;
}

function sendQuota90Alert(tenant) {
  var usedNum = safeGbVal_(tenant.Used_Storage_GB, 0);
  var limitNum = safeGbVal_(tenant.Quota_Limit_GB, 1);
  var usedStr = usedNum.toFixed(2).replace('.', ',');
  var limitStr = limitNum.toFixed(2).replace('.', ',');
  var pctStr = (usedNum / (limitNum || 1) * 100).toFixed(1).replace('.', ',');
  var clientWa = String(tenant.No_WA_Kontraktor || '').replace(/[^\d]/g, '');
  var offerText = 'Halo Bapak/Ibu ' + tenant.Nama_Kontraktor
    + ', info kapasitas penyimpanan Cloud foto proyek sudah mencapai 90% (' + usedStr + ' GB dari ' + limitStr
    + ' GB). Apakah mau sekalian di-upgrade ke 10 GB agar upload di lapangan tidak terhenti?';

  var msg = '⚠️ PERINGATAN KUOTA 90% — APLIKASI PROYEK\n'
    + 'Konsumen: ' + tenant.Nama_Kontraktor + ' (' + tenant.Tenant_ID + ')\n'
    + 'Pemakaian: ' + usedStr + ' GB / ' + limitStr + ' GB (' + pctStr + '%)\n'
    + 'Status: Hampir penuh! Sistem akan otomatis berhenti di ' + limitStr + ' GB.\n\n'
    + '👉 Klik untuk tawarkan upgrade via WA Klien:\n'
    + 'https://wa.me/' + clientWa + '?text=' + encodeURIComponent(offerText);

  return sendVendorMultiAlert('[DokProyek] Peringatan Kuota 90% - ' + tenant.Nama_Kontraktor, msg);
}

function sendBillingReminderAlert(tenant) {
  var usedNum = safeGbVal_(tenant.Used_Storage_GB, 0);
  var limitNum = safeGbVal_(tenant.Quota_Limit_GB, 1);
  var usedStr = usedNum.toFixed(2).replace('.', ',');
  var limitStr = limitNum.toFixed(2).replace('.', ',');
  var pct = Math.round((usedNum / (limitNum || 1)) * 100);
  var fee = Number(tenant.Monthly_Fee_IDR || 200000).toLocaleString('id-ID');
  var clientWa = String(tenant.No_WA_Kontraktor || '').replace(/[^\d]/g, '');
  var dueStr = typeof formatDueDateDmy === 'function' ? formatDueDateDmy(tenant.Billing_Due_Date) : String(tenant.Billing_Due_Date || '');

  var billText = 'Halo Bapak/Ibu ' + tenant.Nama_Kontraktor
    + ', mengingatkan perpanjangan bulanan Cloud Server Aplikasi Proyek sebesar Rp ' + fee
    + ' (jatuh tempo ' + dueStr + '). Status penyimpanan saat ini: '
    + usedStr + ' GB dari ' + limitStr + ' GB. Terima kasih.';

  var msg = '🧾 PENGINGAT TAGIHAN BULANAN CLOUD SERVER\n'
    + 'Konsumen: ' + tenant.Nama_Kontraktor + ' (' + tenant.Tenant_ID + ')\n'
    + 'Jatuh Tempo: ' + dueStr + '\n'
    + 'Tagihan Cloud Server: Rp ' + fee + ' / bulan\n'
    + 'Status Penyimpanan Saat Ini: ' + usedStr + ' GB dari ' + limitStr + ' GB (' + pct + '%)\n\n'
    + '👉 Klik untuk kirim tagihan ke WA Klien:\n'
    + 'https://wa.me/' + clientWa + '?text=' + encodeURIComponent(billText);

  return sendVendorMultiAlert('[DokProyek] Pengingat Jatuh Tempo - ' + tenant.Nama_Kontraktor, msg);
}
