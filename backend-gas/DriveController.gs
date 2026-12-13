/**
 * DriveController.gs
 * Operasi Google Drive: Search Proyek, Upload Binary (EXIF Utuh + Anti-Duplikat),
 * List Foto + Metadata GPS, Proxy Blob (Anti-CORS), dan Operasi Admin.
 */

/**
 * Helper mencari atau membuat sub-folder berdasarkan nama di dalam parentFolder.
 */
function findOrCreateSubFolder(parentFolder, folderName) {
  var iter = parentFolder.getFoldersByName(folderName);
  while (iter.hasNext()) {
    var f = iter.next();
    if (!f.isTrashed()) return f;
  }
  return parentFolder.createFolder(folderName);
}

/**
 * Helper memvalidasi akses baik via authToken (User) maupun magicToken (Klien).
 */
function resolveViewerOrUploaderAccess(payload) {
  if (payload.magicToken) {
    var mRes = validateMagicToken(payload.magicToken, Boolean(payload.incrementView));
    if (!mRes.valid) return { valid: false, code: 'MAGIC_INVALID', message: mRes.message };
    var ml = mRes.magicLink;
    return {
      valid: true,
      mode: 'MAGIC_LINK',
      actor: ml.Label_Penerima,
      role: 'VIEWER',
      allowedProjects: String(ml.Allowed_Projects || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      photoFilter: String(ml.Photo_Filter || 'ALL').toUpperCase(),
      magicLinkInfo: {
        labelPenerima: ml.Label_Penerima,
        expiryDate: formatWibDateTimeStr(ml.Expiry_Date),
        photoFilter: ml.Photo_Filter
      }
    };
  }

  var uRes = validateAuthToken(payload.authToken || payload.adminToken);
  if (!uRes.valid) return uRes;
  var u = uRes.user;
  var allowed = String(u.Allowed_Projects || 'ALL').trim();
  return {
    valid: true,
    mode: 'USER',
    actor: u.Username,
    role: String(u.Role).toUpperCase(),
    allowedProjects: allowed === 'ALL' ? 'ALL' : allowed.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    photoFilter: 'ALL'
  };
}

/**
 * Memperbarui timestamp perubahan data di Cache RAM GAS (untuk auto-refresh ringan Web App).
 */
function bumpDataChangeTimestamp() {
  try {
    var ts = String(Date.now());
    CacheService.getScriptCache().put('LAST_DATA_CHANGE_TS', ts, 21600);
    return ts;
  } catch (e) {
    return String(Date.now());
  }
}

/**
 * Cek ringan apakah ada upload/perubahan baru tanpa menyentuh Drive atau Spreadsheet.
 * Action: CHECK_UPDATES
 */
function handleCheckUpdates(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var cache = CacheService.getScriptCache();
  var ts = cache.get('LAST_DATA_CHANGE_TS');
  if (!ts) {
    ts = String(Date.now());
    cache.put('LAST_DATA_CHANGE_TS', ts, 21600);
  }
  return { status: 'success', lastChangeTs: ts };
}

/**
 * Mengecek apakah Web App & PWA ikut tersuspend (lewat 7 hari dari jatuh tempo atau status SUSPENDED).
 */
function checkWebViewerSuspended() {
  var billing = checkTenantQuotaAndBilling(0);
  if (!billing.allowed && billing.code === 'SUBSCRIPTION_SUSPENDED' && billing.webSuspended) {
    return {
      status: 'error',
      code: 'WEB_SUBSCRIPTION_SUSPENDED',
      message: '🔒 Masa aktif aplikasi & Web Viewer telah berakhir lebih dari 7 hari (' + billing.billingDueDate + '). Hubungi penyedia aplikasi untuk perpanjangan.',
      storage: billing
    };
  }
  return null;
}

/**
 * Pencarian Proyek (dipanggil APK Uploader & Web App/PWA).
 * Action: SEARCH_PROJECTS
 */
function handleSearchProjects(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var webSuspendedErr = checkWebViewerSuspended();
  if (webSuspendedErr) return webSuspendedErr;

  var query = String(payload.query || '').trim().toLowerCase();
  var includeArchived = Boolean(payload.includeArchived) && access.role === 'ADMIN';
  var limit = Number(payload.limit || 5);

  var rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);

  // Jika cache masih kosong, sinkronkan dari Root Folder GDrive
  if (rows.length === 0) {
    var root = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
    var folders = root.getFolders();
    while (folders.hasNext()) {
      var pf = folders.next();
      if (!pf.isTrashed()) syncProjectCacheFromDrive(pf);
    }
    rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
  }

  rows.sort(function (a, b) {
    return String(b.Last_Updated || '').localeCompare(String(a.Last_Updated || ''));
  });

  var isAdmin = access.role === 'ADMIN';
  var auditUploaderMap = null;
  function getAuditUploaders(projectName, subName) {
    if (!auditUploaderMap) {
      auditUploaderMap = {};
      var logs = readSheetRows(CONFIG.SHEETS.AUDIT_LOGS);
      for (var li = 0; li < logs.length; li++) {
        if (String(logs[li].Action_Type || '') !== 'UPLOAD') continue;
        var detail = String(logs[li].Details || '');
        if (detail.indexOf('Tersimpan ke ') !== 0) continue;
        var key = detail.substring(13);
        var actor = String(logs[li].Actor || '').trim();
        if (!actor || actor === 'SYSTEM') continue;
        if (!auditUploaderMap[key]) auditUploaderMap[key] = [];
        if (auditUploaderMap[key].indexOf(actor) === -1) {
          auditUploaderMap[key].push(actor);
        }
      }
    }
    return auditUploaderMap[projectName + ' > ' + subName] || [];
  }

  var results = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var pStatus = String(r.Project_Status || 'ACTIVE').toUpperCase();
    if (!includeArchived && pStatus !== 'ACTIVE') continue;

    var subs = [];
    try {
      subs = JSON.parse(r.Sub_Folders_JSON || '[]');
    } catch (e) {
      subs = [];
    }

    if (access.allowedProjects !== 'ALL') {
      var projectAllowed = access.allowedProjects.indexOf(r.Folder_ID_GDrive) !== -1;
      if (!projectAllowed) {
        subs = subs.filter(function (s) {
          return access.allowedProjects.indexOf(s.id) !== -1;
        });
        if (subs.length === 0) continue;
      }
    }

    if (query) {
      var matchProj = String(r.Nama_Proyek).toLowerCase().indexOf(query) !== -1;
      var matchSub = subs.some(function (s) {
        return String(s.name || '').toLowerCase().indexOf(query) !== -1;
      });
      if (!matchProj && !matchSub) continue;
    }

    results.push({
      folderId: r.Folder_ID_GDrive,
      projectName: r.Nama_Proyek,
      projectStatus: pStatus,
      lastUpdated: r.Last_Updated,
      subFolders: subs.map(function (s) {
        var item = { subId: s.id, subName: s.name, count: s.count || 0 };
        if (isAdmin) {
          var list = (s.uploaders && s.uploaders.length)
            ? s.uploaders
            : getAuditUploaders(r.Nama_Proyek, s.name);
          if (list.length) item.uploaders = list;
        }
        return item;
      })
    });

    if (limit > 0 && results.length >= limit) break;
  }

  return {
    status: 'success',
    projects: results,
    magicLinkInfo: access.magicLinkInfo || null
  };
}

/**
 * Daftar ringan hanya nama proyek aktif untuk autocomplete APK lapangan.
 * Action: LIST_PROJECT_NAMES
 */
function handleListProjectNames(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
  if (rows.length === 0 && CONFIG.ROOT_FOLDER_ID) {
    var root = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
    var folders = root.getFolders();
    while (folders.hasNext()) {
      var pf = folders.next();
      if (!pf.isTrashed()) syncProjectCacheFromDrive(pf);
    }
    rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
  }

  rows.sort(function (a, b) {
    return String(b.Last_Updated || '').localeCompare(String(a.Last_Updated || ''));
  });

  var names = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.Project_Status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
    if (access.allowedProjects !== 'ALL') {
      var projAllowed = access.allowedProjects.indexOf(r.Folder_ID_GDrive) !== -1;
      if (!projAllowed) {
        var subs = [];
        try { subs = JSON.parse(r.Sub_Folders_JSON || '[]'); } catch (e) { subs = []; }
        var hasSubAllowed = subs.some(function (s) {
          return s && s.id && access.allowedProjects.indexOf(s.id) !== -1;
        });
        if (!hasSubAllowed) continue;
      }
    }
    if (r.Nama_Proyek) names.push(String(r.Nama_Proyek));
  }
  return { status: 'success', projectNames: names };
}

/**
 * Upload Foto Biner Murni dari APK Lapangan (EXIF 100% Utuh + Anti-Duplikat).
 * Action: UPLOAD_PHOTO_RAW
 */
function handleUploadPhotoRaw(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  if (access.role !== 'ADMIN' && access.role !== 'UPLOADER') {
    return { status: 'error', code: 'FORBIDDEN', message: 'Akun ini tidak memiliki izin upload.' };
  }

  var projectName = String(payload.projectName || '').trim();
  var subFolderName = String(payload.subFolderName || '').trim();
  var fileName = String(payload.fileName || '').trim();
  var fileSize = Number(payload.fileSize || 0);
  var mimeType = String(payload.mimeType || 'image/jpeg');
  var base64Data = String(payload.base64Data || '');

  if (!projectName || !subFolderName || !fileName || !base64Data) {
    return { status: 'error', code: 'INVALID_PAYLOAD', message: 'Data foto tidak lengkap.' };
  }

  // Cek kuota & status langganan (Hard Stop)
  var estimatedBytes = fileSize > 0 ? fileSize : Math.floor(base64Data.length * 0.75);
  var quotaCheck = checkTenantQuotaAndBilling(estimatedBytes);
  if (!quotaCheck.allowed) {
    return {
      status: 'error',
      code: quotaCheck.code,
      message: quotaCheck.message,
      storage: quotaCheck
    };
  }

  return withScriptLock(function () {
    var rootFolder = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
    var projectFolder = null;
    if (access.allowedProjects !== 'ALL') {
      var existingProjIter = rootFolder.getFoldersByName(projectName);
      while (existingProjIter.hasNext()) {
        var cand = existingProjIter.next();
        if (!cand.isTrashed()) {
          projectFolder = cand;
          break;
        }
      }
      if (!projectFolder || access.allowedProjects.indexOf(projectFolder.getId()) === -1) {
        return { status: 'error', code: 'FORBIDDEN', message: 'Anda tidak memiliki izin mengunggah foto ke proyek ini.' };
      }
    } else {
      projectFolder = findOrCreateSubFolder(rootFolder, projectName);
    }
    var subFolder = findOrCreateSubFolder(projectFolder, subFolderName);

    // Anti-Double Upload Check: fileName + fileSize (bytes)
    var existingIter = subFolder.getFilesByName(fileName);
    while (existingIter.hasNext()) {
      var existingFile = existingIter.next();
      if (!existingFile.isTrashed() && existingFile.getSize() === fileSize) {
        appendAuditLog(access.actor, 'SKIP_DUP', fileName, 'Dilewati karena duplikat di ' + projectName + ' > ' + subFolderName);
        return {
          status: 'skipped_duplicate',
          fileId: existingFile.getId(),
          message: 'Foto ini sudah pernah dikirim sebelumnya.'
        };
      }
    }

    // Dekode Base64 ke byte array murni tanpa re-encoding gambar (EXIF utuh)
    var rawBytes = Utilities.base64Decode(base64Data);
    var blob = Utilities.newBlob(rawBytes, mimeType, fileName);
    var savedFile = subFolder.createFile(blob);

    recordSubFolderUploader(subFolder, access.actor);
    if (payload.exifSummary && payload.exifSummary.lat !== undefined && payload.exifSummary.lng !== undefined) {
      saveProjectLoc_(projectFolder, Number(payload.exifSummary.lat), Number(payload.exifSummary.lng));
    }
    syncProjectCacheFromDrive(projectFolder);
    recordTenantUploadBytes(savedFile.getSize());
    appendAuditLog(access.actor, 'UPLOAD', fileName, 'Tersimpan ke ' + projectName + ' > ' + subFolderName);
    bumpDataChangeTimestamp();

    return {
      status: 'success',
      fileId: savedFile.getId(),
      folderId: projectFolder.getId(),
      subFolderId: subFolder.getId(),
      message: 'Foto berhasil tersimpan.'
    };
  });
}

/**
 * Mengambil daftar foto dalam sub-folder beserta metadata EXIF GPS (via Drive v3).
 * Action: LIST_PHOTOS
 */
function handleListPhotos(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var webSuspendedErr = checkWebViewerSuspended();
  if (webSuspendedErr) return webSuspendedErr;

  var subFolderId = String(payload.subFolderId || '').trim();
  if (!subFolderId) return { status: 'error', message: 'subFolderId wajib diisi.' };

  if (access.allowedProjects !== 'ALL') {
    var directAllowed = access.allowedProjects.indexOf(subFolderId) !== -1;
    if (!directAllowed) {
      var parents = DriveApp.getFolderById(subFolderId).getParents();
      var parentAllowed = false;
      while (parents.hasNext()) {
        if (access.allowedProjects.indexOf(parents.next().getId()) !== -1) {
          parentAllowed = true;
          break;
        }
      }
      if (!parentAllowed) {
        return { status: 'error', code: 'FORBIDDEN', message: 'Anda tidak memiliki izin membuka folder ini.' };
      }
    }
  }

  var onlyStarred = Boolean(payload.onlyStarred) || access.photoFilter === 'STARRED_ONLY';
  var q = "'" + subFolderId + "' in parents and trashed = false and mimeType contains 'image/'";
  if (onlyStarred) {
    q += ' and starred = true';
  }

  var allDriveFiles = [];
  var pageToken = null;
  do {
    var response = Drive.Files.list({
      q: q,
      pageSize: 200,
      pageToken: pageToken,
      orderBy: 'name',
      fields: 'nextPageToken, files(id,name,size,mimeType,description,starred,thumbnailLink,webContentLink,createdTime,imageMediaMetadata(time,width,height,cameraMake,cameraModel,exposureTime,aperture,isoSpeed,focalLength,flashUsed,lens,location(latitude,longitude,altitude)))'
    });
    if (response.files && response.files.length) {
      allDriveFiles = allDriveFiles.concat(response.files);
    }
    pageToken = response.nextPageToken;
  } while (pageToken);

  var files = allDriveFiles.map(function (f) {
    var meta = f.imageMediaMetadata || {};
    var loc = meta.location || {};
    return {
      id: f.id,
      name: f.name,
      size: Number(f.size || 0),
      mimeType: f.mimeType,
      caption: f.description || '',
      starred: Boolean(f.starred),
      thumbnailUrl: f.thumbnailLink ? f.thumbnailLink.replace(/=s\d+$/, '=s600') : '',
      previewUrl: 'https://drive.google.com/thumbnail?id=' + f.id + '&sz=w1600',
      takenTime: meta.time || f.createdTime || '',
      gps: (loc.latitude !== undefined && loc.longitude !== undefined) ? {
        lat: loc.latitude,
        lng: loc.longitude,
        alt: loc.altitude !== undefined ? loc.altitude : null
      } : null,
      exif: {
        width: meta.width || null,
        height: meta.height || null,
        cameraMake: meta.cameraMake || '',
        cameraModel: meta.cameraModel || '',
        exposureTime: meta.exposureTime || null,
        aperture: meta.aperture || null,
        isoSpeed: meta.isoSpeed || null,
        focalLength: meta.focalLength || null,
        flashUsed: meta.flashUsed,
        lens: meta.lens || ''
      }
    };
  });

  return {
    status: 'success',
    photos: files,
    role: access.role,
    photoFilter: access.photoFilter
  };
}

/**
 * Proxy biner foto untuk kebutuhan JSZip (Batch ZIP) & jsPDF (Laporan PDF)
 * agar bebas dari kendala CORS Google Drive di browser.
 * Action: GET_PHOTO_BLOB
 */
function handleGetPhotoBlob(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var webSuspendedErr = checkWebViewerSuspended();
  if (webSuspendedErr) return webSuspendedErr;

  var fileId = String(payload.fileId || '').trim();
  if (!fileId) return { status: 'error', message: 'fileId wajib diisi.' };

  var file = DriveApp.getFileById(fileId);
  if (file.isTrashed()) return { status: 'error', message: 'Foto sudah dihapus.' };

  if (access.allowedProjects !== 'ALL') {
    var allowed = false;
    var parents = file.getParents();
    while (parents.hasNext() && !allowed) {
      var sub = parents.next();
      if (access.allowedProjects.indexOf(sub.getId()) !== -1) {
        allowed = true;
        break;
      }
      var grandParents = sub.getParents();
      while (grandParents.hasNext()) {
        if (access.allowedProjects.indexOf(grandParents.next().getId()) !== -1) {
          allowed = true;
          break;
        }
      }
    }
    if (!allowed) {
      return { status: 'error', code: 'FORBIDDEN', message: 'Anda tidak memiliki izin mengakses foto ini.' };
    }
  }

  var blob = null;
  if (payload.preview) {
    try {
      var thumbResp = UrlFetchApp.fetch('https://lh3.googleusercontent.com/d/' + encodeURIComponent(fileId) + '=w1200', {
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        muteHttpExceptions: true
      });
      if (thumbResp.getResponseCode() === 200) {
        blob = thumbResp.getBlob();
      }
    } catch (e) {}
  }
  if (!blob) {
    blob = file.getBlob();
  }

  return {
    status: 'success',
    fileId: fileId,
    fileName: file.getName(),
    mimeType: blob.getContentType(),
    base64Data: Utilities.base64Encode(blob.getBytes())
  };
}

/**
 * Aksi Admin pada File & Folder:
 * MOVE_FILES | RENAME_FOLDER | SET_STAR | SET_CAPTION | SET_ARCHIVE_STATUS | SOFT_DELETE_TRASH
 * Action: ADMIN_FILE_OPS
 */
function handleAdminFileOps(payload) {
  var auth = requireAdmin(payload.adminToken || payload.authToken);
  if (!auth.valid) return { status: 'error', code: auth.code, message: auth.message };

  var op = String(payload.operation || '').toUpperCase();
  var fileIds = payload.fileIds || [];

  return withScriptLock(function () {
    var opResult = (function () {
      if (op === 'MOVE_FILES') {
      var targetProject = DriveApp.getFolderById(payload.targetProjectId);
      var targetSub = findOrCreateSubFolder(targetProject, String(payload.targetSubFolderName).trim());
      var movedNames = [];
      var sourceProjectIds = {};

      fileIds.forEach(function (fid) {
        var file = DriveApp.getFileById(fid);
        movedNames.push(file.getName());
        var parents = file.getParents();
        while (parents.hasNext()) {
          var p = parents.next();
          var grand = p.getParents();
          if (grand.hasNext()) {
            sourceProjectIds[grand.next().getId()] = true;
          }
        }
        file.moveTo(targetSub);
      });

      Object.keys(sourceProjectIds).forEach(function (srcId) {
        if (srcId !== targetProject.getId()) {
          try {
            syncProjectCacheFromDrive(DriveApp.getFolderById(srcId));
          } catch (e) {}
        }
      });
      syncProjectCacheFromDrive(targetProject);
      appendAuditLog(auth.user.Username, 'MOVE', movedNames.join(', '), 'Dipindahkan ke ' + targetProject.getName() + ' > ' + targetSub.getName());
      return { status: 'success', message: movedNames.length + ' foto berhasil dipindahkan.' };
    }

    if (op === 'RENAME_FOLDER') {
      var folder = DriveApp.getFolderById(payload.targetFolderId);
      var oldName = folder.getName();
      var newName = String(payload.newName || '').trim();
      if (!newName) return { status: 'error', message: 'Nama baru wajib diisi.' };

      folder.setName(newName);
      var parents = folder.getParents();
      var parent = parents.hasNext() ? parents.next() : null;
      if (parent && parent.getId() === CONFIG.ROOT_FOLDER_ID) {
        syncProjectCacheFromDrive(folder);
      } else if (parent) {
        syncProjectCacheFromDrive(parent);
      }
      appendAuditLog(auth.user.Username, 'RENAME', oldName, 'Diubah menjadi: ' + newName);
      return { status: 'success', message: 'Folder diubah menjadi ' + newName };
    }

    if (op === 'SET_STAR') {
      var starVal = Boolean(payload.starState);
      fileIds.forEach(function (fid) {
        Drive.Files.update({ starred: starVal }, fid);
      });
      appendAuditLog(auth.user.Username, 'STAR', fileIds.join(','), 'Starred = ' + starVal);
      return { status: 'success', starred: starVal };
    }

    if (op === 'SET_CAPTION') {
      var caption = String(payload.captionText || '');
      fileIds.forEach(function (fid) {
        DriveApp.getFileById(fid).setDescription(caption);
      });
      appendAuditLog(auth.user.Username, 'CAPTION', fileIds.join(','), caption);
      return { status: 'success', caption: caption };
    }

    if (op === 'SET_ARCHIVE_STATUS') {
      var newStatus = String(payload.archiveStatus || 'ARCHIVED').toUpperCase();
      var sheet = getSheetOrInit(CONFIG.SHEETS.PROJECT_CACHE);
      var rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].Folder_ID_GDrive === payload.targetProjectId) {
          sheet.getRange(rows[i]._rowIndex, 3).setValue(newStatus);
          appendAuditLog(auth.user.Username, 'ARCHIVE', rows[i].Nama_Proyek, 'Status diubah ke ' + newStatus);
          return { status: 'success', projectStatus: newStatus };
        }
      }
      return { status: 'error', message: 'Proyek tidak ditemukan di cache.' };
    }

    if (op === 'SOFT_DELETE_TRASH') {
      var deletedNames = [];
      var touchedProjects = {};
      fileIds.forEach(function (fid) {
        var f = DriveApp.getFileById(fid);
        deletedNames.push(f.getName());
        var parents = f.getParents();
        if (parents.hasNext()) {
          var sub = parents.next();
          var grand = sub.getParents();
          if (grand.hasNext()) touchedProjects[grand.next().getId()] = true;
        }
        f.setTrashed(true);
      });

      Object.keys(touchedProjects).forEach(function (pid) {
        syncProjectCacheFromDrive(DriveApp.getFolderById(pid));
      });
      appendAuditLog(auth.user.Username, 'DELETE', deletedNames.join(', '), 'Dipindahkan ke Trash (Soft Delete)');
      return { status: 'success', message: deletedNames.length + ' foto dipindahkan ke Trash.' };
    }

    if (op === 'EMPTY_TRASH_PERMANENT') {
      var purgedCount = 0;
      var queue = [CONFIG.ROOT_FOLDER_ID];
      while (queue.length > 0) {
        var parentId = queue.shift();
        var pageToken = null;
        do {
          var res = Drive.Files.list({
            q: "'" + parentId + "' in parents",
            pageSize: 500,
            pageToken: pageToken,
            fields: 'nextPageToken, files(id, mimeType, trashed)'
          });
          (res.files || []).forEach(function (f) {
            if (f.trashed) {
              if (typeof Drive.Files.remove === 'function') {
                Drive.Files.remove(f.id);
              } else if (typeof Drive.Files['delete'] === 'function') {
                Drive.Files['delete'](f.id);
              } else {
                throw new Error('Fungsi hapus permanen Drive API tidak tersedia.');
              }
              purgedCount++;
            } else if (f.mimeType === 'application/vnd.google-apps.folder') {
              queue.push(f.id);
            }
          });
          pageToken = res.nextPageToken;
        } while (pageToken);
      }

      // Hitung ulang ukuran penyimpanan aktual setelah sampah dikosongkan
      if (CONFIG.MASTER_VENDOR_SPREADSHEET_ID && CONFIG.MASTER_VENDOR_SPREADSHEET_ID.indexOf('GANTI_') !== 0) {
        var row = findTenantRow(CONFIG.TENANT_ID);
        if (row) {
          var actualBytes = calculateFolderSizeBytesV3(CONFIG.ROOT_FOLDER_ID);
          var actualGb = Number((actualBytes / BYTES_PER_GB).toFixed(4));
          row._sheet.getRange(row._rowIndex, 6).setValue(actualGb);
          var limitGb = parseSafeGbNumber(row.Quota_Limit_GB, 5);
          var curStatus = String(row.Subscription_Status || '').toUpperCase();
          if (actualGb < limitGb) {
            if (curStatus === 'QUOTA_FULL') {
              row._sheet.getRange(row._rowIndex, 10).setValue('ACTIVE');
            }
            if (limitGb > 0 && (actualGb / limitGb) < 0.90) {
              row._sheet.getRange(row._rowIndex, 11).setValue(false);
            }
          }
          CacheService.getScriptCache().remove('TENANT_STATUS_' + CONFIG.TENANT_ID);
        }
      }

      appendAuditLog(auth.user.Username, 'EMPTY_TRASH', purgedCount + ' item', 'Sampah dikosongkan permanen');
      bumpDataChangeTimestamp();
      return { status: 'success', purgedCount: purgedCount, message: purgedCount + ' item di Trash berhasil dihapus permanen.' };
    }

    if (op === 'GET_STORAGE_STATUS') {
      var statusInfo = checkTenantQuotaAndBilling(0);
      return { status: 'success', storage: statusInfo };
    }

    if (op === 'DELETE_FOLDER') {
      var targetFolder = DriveApp.getFolderById(payload.targetFolderId);
      var folderName = targetFolder.getName();
      var parents = targetFolder.getParents();
      var parent = parents.hasNext() ? parents.next() : null;
      targetFolder.setTrashed(true);

      if (parent && parent.getId() === CONFIG.ROOT_FOLDER_ID) {
        var cacheSheet = getSheetOrInit(CONFIG.SHEETS.PROJECT_CACHE);
        var rows = cacheSheet.getDataRange().getValues();
        for (var i = 1; i < rows.length; i++) {
          if (String(rows[i][0]) === String(payload.targetFolderId)) {
            cacheSheet.deleteRow(i + 1);
            break;
          }
        }
      } else if (parent) {
        syncProjectCacheFromDrive(parent);
      }

      appendAuditLog(
        auth.user.Username,
        'ADMIN_DELETE_FOLDER',
        folderName,
        'ID: ' + payload.targetFolderId
      );
      return { status: 'success', message: 'Folder "' + folderName + '" dipindahkan ke Sampah.' };
    }

    return { status: 'error', message: 'Operasi admin tidak dikenali: ' + op };
    })();
    if (opResult && opResult.status === 'success') {
      bumpDataChangeTimestamp();
    }
    return opResult;
  });
}

/**
 * Mengambil status kuota penyimpanan & jatuh tempo untuk Web App & APK.
 * Action: GET_STORAGE_STATUS
 */
function handleGetStorageStatus(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };
  var statusInfo = checkTenantQuotaAndBilling(0);
  return { status: 'success', storage: statusInfo };
}

function parseProjectLoc_(desc) {
  var raw = String(desc || '').trim();
  if (!raw) return null;
  try {
    var parsed = JSON.parse(raw);
    if (parsed && parsed.loc && typeof parsed.loc.lat === 'number' && typeof parsed.loc.lng === 'number') {
      return { lat: parsed.loc.lat, lng: parsed.loc.lng };
    }
  } catch (e) {}
  return null;
}

function saveProjectLoc_(projectFolder, lat, lng) {
  if (!projectFolder || isNaN(lat) || isNaN(lng)) return;
  try {
    if (parseProjectLoc_(projectFolder.getDescription())) return;
    projectFolder.setDescription(JSON.stringify({ loc: { lat: lat, lng: lng } }));
  } catch (e) {}
}

/**
 * Mengambil daftar proyek beserta 1 titik GPS representatif per proyek untuk Peta Proyek.
 * Action: LIST_PROJECTS_MAP
 */
function handleListProjectsMap(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var webSuspendedErr = checkWebViewerSuspended();
  if (webSuspendedErr) return webSuspendedErr;

  var rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
  var markers = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.Project_Status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;

    var subs = [];
    try { subs = JSON.parse(r.Sub_Folders_JSON || '[]'); } catch (e) { subs = []; }

    if (access.allowedProjects !== 'ALL') {
      var projAllowed = access.allowedProjects.indexOf(r.Folder_ID_GDrive) !== -1;
      if (!projAllowed) {
        subs = subs.filter(function (s) { return access.allowedProjects.indexOf(s.id) !== -1; });
        if (!subs.length) continue;
      }
    }

    var totalPhotos = subs.reduce(function (acc, s) { return acc + Number(s.count || 0); }, 0);
    if (totalPhotos === 0) continue;

    var pf = DriveApp.getFolderById(r.Folder_ID_GDrive);
    var loc = parseProjectLoc_(pf.getDescription());
    if (!loc) {
      for (var si = 0; si < subs.length && !loc; si++) {
        var res = Drive.Files.list({
          q: "'" + subs[si].id + "' in parents and trashed = false and mimeType contains 'image/'",
          pageSize: 10,
          fields: 'files(imageMediaMetadata(location(latitude,longitude)))'
        });
        var flist = res.files || [];
        for (var fi = 0; fi < flist.length; fi++) {
          var l = (flist[fi].imageMediaMetadata || {}).location;
          if (l && l.latitude !== undefined && l.longitude !== undefined) {
            loc = { lat: l.latitude, lng: l.longitude };
            saveProjectLoc_(pf, loc.lat, loc.lng);
            break;
          }
        }
      }
    }

    if (loc) {
      markers.push({
        folderId: r.Folder_ID_GDrive,
        projectName: r.Nama_Proyek,
        subCount: subs.length,
        photoCount: totalPhotos,
        gps: loc
      });
    }
  }

  return { status: 'success', projects: markers };
}

/**
 * Mengambil seluruh titik foto ber-GPS dalam 1 proyek untuk drill-down Peta Proyek.
 * Action: LIST_PROJECT_GEO_PHOTOS
 */
function handleListProjectGeoPhotos(payload) {
  var access = resolveViewerOrUploaderAccess(payload);
  if (!access.valid) return { status: 'error', code: access.code, message: access.message };

  var webSuspendedErr = checkWebViewerSuspended();
  if (webSuspendedErr) return webSuspendedErr;

  var projectId = String(payload.projectId || '').trim();
  if (!projectId) return { status: 'error', message: 'projectId wajib diisi.' };

  var rows = readSheetRows(CONFIG.SHEETS.PROJECT_CACHE);
  var projRow = null;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].Folder_ID_GDrive === projectId) {
      projRow = rows[i];
      break;
    }
  }
  if (!projRow) return { status: 'error', message: 'Proyek tidak ditemukan.' };

  var subs = [];
  try { subs = JSON.parse(projRow.Sub_Folders_JSON || '[]'); } catch (e) { subs = []; }

  if (access.allowedProjects !== 'ALL' && access.allowedProjects.indexOf(projectId) === -1) {
    subs = subs.filter(function (s) { return access.allowedProjects.indexOf(s.id) !== -1; });
    if (!subs.length) return { status: 'error', code: 'FORBIDDEN', message: 'Tidak ada izin membuka proyek ini.' };
  }

  var onlyStarred = access.photoFilter === 'STARRED_ONLY';
  var photos = [];

  for (var si = 0; si < subs.length; si++) {
    var s = subs[si];
    var q = "'" + s.id + "' in parents and trashed = false and mimeType contains 'image/'";
    if (onlyStarred) q += ' and starred = true';

    var response = Drive.Files.list({
      q: q,
      pageSize: 100,
      orderBy: 'name',
      fields: 'files(id,name,size,mimeType,description,starred,thumbnailLink,createdTime,imageMediaMetadata(time,width,height,cameraMake,cameraModel,exposureTime,aperture,isoSpeed,focalLength,flashUsed,lens,location(latitude,longitude,altitude)))'
    });

    (response.files || []).forEach(function (f) {
      var meta = f.imageMediaMetadata || {};
      var loc = meta.location || {};
      if (loc.latitude === undefined || loc.longitude === undefined) return;
      photos.push({
        id: f.id,
        name: f.name,
        size: Number(f.size || 0),
        mimeType: f.mimeType,
        caption: f.description || '',
        starred: Boolean(f.starred),
        subName: s.name,
        thumbnailUrl: f.thumbnailLink ? f.thumbnailLink.replace(/=s\d+$/, '=s600') : '',
        previewUrl: 'https://drive.google.com/thumbnail?id=' + f.id + '&sz=w1600',
        takenTime: meta.time || f.createdTime || '',
        gps: {
          lat: loc.latitude,
          lng: loc.longitude,
          alt: loc.altitude !== undefined ? loc.altitude : null
        },
        exif: {
          width: meta.width || null,
          height: meta.height || null,
          cameraMake: meta.cameraMake || '',
          cameraModel: meta.cameraModel || '',
          exposureTime: meta.exposureTime || null,
          aperture: meta.aperture || null,
          isoSpeed: meta.isoSpeed || null,
          focalLength: meta.focalLength || null,
          flashUsed: meta.flashUsed,
          lens: meta.lens || ''
        }
      });
    });
  }

  return { status: 'success', projectName: projRow.Nama_Proyek, photos: photos };
}
