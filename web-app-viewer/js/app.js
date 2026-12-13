/**
 * app.js
 * Controller utama Web App & PWA Viewer: Auth/Magic Link bootstrap, PWA Install,
 * Search Proyek, Filter Bintang, Grid Foto, & Floating Action Bar.
 */

const App = {
  allProjects: [],
  projects: [],
  currentProject: null,
  currentSubFolder: null,
  photos: [],
  selectedIds: new Set(),
  onlyStarred: false,
  deferredPwaPrompt: null,
  projectPage: 1,
  projectsPerPage: 12,
  expandedProjectId: null,
  subPage: 1,
  subsPerPage: 5,
  _actionSheetHandlers: [],

  async init() {
    this.registerPwa();
    LightboxWorkstation.init();

    if (SessionState.magicToken) {
      this.showMainWorkspace();
      await this.loadProjects(true);
    } else if (SessionState.authToken) {
      this.showMainWorkspace();
      await this.loadProjects(false);
    } else {
      this.showLoginView();
    }
  },

  isPwaInstalled() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  },

  registerPwa() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    const btn = document.getElementById('btn-install-pwa');
    if (this.isPwaInstalled()) {
      if (btn) btn.classList.add('hidden');
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      if (this.isPwaInstalled()) {
        if (btn) btn.classList.add('hidden');
        return;
      }
      e.preventDefault();
      this.deferredPwaPrompt = e;
      if (btn) btn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      this.deferredPwaPrompt = null;
      if (btn) btn.classList.add('hidden');
    });
  },

  async installPwa() {
    if (!this.deferredPwaPrompt) return;
    this.deferredPwaPrompt.prompt();
    await this.deferredPwaPrompt.userChoice;
    this.deferredPwaPrompt = null;
    document.getElementById('btn-install-pwa')?.classList.add('hidden');
  },

  initIdleAutoLogout() {
    if (!SessionState.authToken || SessionState.magicToken) return;
    if (this._idleAutoLogoutInitialized) return;
    this._idleAutoLogoutInitialized = true;

    const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
    this._lastActivityAt = Date.now();

    const performAutoLogout = async () => {
      if (!SessionState.authToken || SessionState.magicToken) return;
      clearTimeout(this._idleTimer);
      SessionState.clear();
      if (window.UiFeedback && typeof UiFeedback.alert === 'function') {
        await UiFeedback.alert(
          'Sesi Anda otomatis keluar karena tidak ada aktivitas selama 15 menit.',
          'Auto Logout'
        );
      }
      window.location.reload();
    };

    const resetTimer = () => {
      this._lastActivityAt = Date.now();
      clearTimeout(this._idleTimer);
      this._idleTimer = setTimeout(performAutoLogout, IDLE_TIMEOUT_MS);
    };

    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach((evt) => {
      window.addEventListener(evt, resetTimer, { passive: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - this._lastActivityAt >= IDLE_TIMEOUT_MS) {
        performAutoLogout();
      }
    });

    resetTimer();
  },

  showLoginView() {
    document.getElementById('login-view').classList.remove('hidden');
    document.getElementById('workspace-view').classList.add('hidden');
  },

  toggleLoginPassword() {
    const input = document.getElementById('login-pin');
    const eyeOpen = document.getElementById('eye-open-icon');
    const eyeClosed = document.getElementById('eye-closed-icon');
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    if (eyeOpen) eyeOpen.classList.toggle('hidden', isPassword);
    if (eyeClosed) eyeClosed.classList.toggle('hidden', !isPassword);
  },

  showMainWorkspace() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('workspace-view').classList.remove('hidden');
    this.initIdleAutoLogout();
    this.startAutoRefresh();
    this.initBackNavigation();

    const isAdmin = SessionState.isAdmin();
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.classList.toggle('hidden', !isAdmin);
    });

    const userLabel = document.getElementById('header-user-label');
    const drawerUserLabel = document.getElementById('drawer-user-label');
    if (SessionState.magicToken) {
      if (userLabel) userLabel.textContent = 'Mode Tautan Klien';
      if (drawerUserLabel) drawerUserLabel.textContent = 'Mode Tautan Klien';
      document.getElementById('btn-logout')?.classList.add('hidden');
    } else if (SessionState.user) {
      const labelTxt = `${SessionState.user.username} (${SessionState.user.role})`;
      if (userLabel) userLabel.textContent = labelTxt;
      if (drawerUserLabel) drawerUserLabel.textContent = labelTxt;
      this.loadStorageStatus();
    }
  },

  toggleDrawer() {
    const drawer = document.getElementById('app-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    if (!drawer) return;
    if (window.innerWidth >= 768) {
      drawer.classList.toggle('desktop-collapsed');
      return;
    }
    const isOpen = !drawer.classList.contains('-translate-x-full');
    if (isOpen) {
      this.closeDrawer();
    } else {
      drawer.classList.remove('-translate-x-full');
      backdrop?.classList.remove('hidden');
      this.pushHistoryState('drawer');
    }
  },

  closeDrawer() {
    const drawer = document.getElementById('app-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    if (!drawer) return;
    if (window.innerWidth < 768) {
      drawer.classList.add('-translate-x-full');
      backdrop?.classList.add('hidden');
    }
  },

  openActionSheet(title, items) {
    const modal = document.getElementById('action-sheet-modal');
    const panel = document.getElementById('action-sheet-panel');
    const titleEl = document.getElementById('action-sheet-title');
    const listEl = document.getElementById('action-sheet-items');
    if (!modal || !panel || !listEl) return;

    this._actionSheetHandlers = items || [];
    if (titleEl) titleEl.textContent = title || 'Opsi';
    listEl.innerHTML = this._actionSheetHandlers
      .map((item, idx) => {
        const cls = item.danger
          ? 'text-red-600 hover:bg-red-50'
          : 'text-slate-800 hover:bg-slate-100';
        return `
          <button type="button" onclick="App.runActionSheetItem(${idx})" class="w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-semibold ${cls} transition text-left">
            <span class="text-base">${item.icon || '•'}</span>
            <span>${escapeHtml(item.label)}</span>
          </button>
        `;
      })
      .join('');

    modal.classList.remove('hidden');
    requestAnimationFrame(() => {
      panel.classList.remove('translate-y-4', 'opacity-0');
      panel.classList.add('translate-y-0', 'opacity-100');
    });
    this.pushHistoryState('sheet');
  },

  closeActionSheet() {
    const modal = document.getElementById('action-sheet-modal');
    const panel = document.getElementById('action-sheet-panel');
    if (!modal || modal.classList.contains('hidden')) return;
    panel?.classList.add('translate-y-4', 'opacity-0');
    panel?.classList.remove('translate-y-0', 'opacity-100');
    setTimeout(() => modal.classList.add('hidden'), 160);
  },

  runActionSheetItem(idx) {
    const item = this._actionSheetHandlers[idx];
    this.closeActionSheet();
    if (item && typeof item.onClick === 'function') {
      item.onClick();
    }
  },

  openProjectContextSheet(folderId) {
    const proj =
      this.allProjects.find((p) => p.folderId === folderId) ||
      this.projects.find((p) => p.folderId === folderId);
    if (!proj) return;
    const isArchived = proj.projectStatus === 'ARCHIVED';
    this.openActionSheet(`📁 ${proj.projectName}`, [
      {
        icon: '⬆️',
        label: 'Upload Foto ke Proyek Ini',
        onClick: () => {
          this.currentProject = proj;
          this.openWebUploadModal();
        }
      },
      {
        icon: '🔗',
        label: 'Buat Magic Link WA',
        onClick: () => AdminManager.openMagicLinkModal(this.allProjects.length ? this.allProjects : this.projects)
      },
      {
        icon: '✏️',
        label: 'Rename Proyek',
        onClick: async () => {
          if (await AdminManager.renameFolder(proj.folderId, proj.projectName)) {
            await this.loadProjects(false);
          }
        }
      },
      {
        icon: isArchived ? '📂' : '📦',
        label: isArchived ? 'Aktifkan Kembali Proyek' : 'Arsipkan Proyek',
        onClick: async () => {
          if (await AdminManager.toggleArchiveProject(proj.folderId, proj.projectStatus)) {
            if (this.currentProject?.folderId === proj.folderId) {
              this.currentProject = null;
              this.currentSubFolder = null;
            }
            await this.loadProjects(false);
          }
        }
      },
      {
        icon: '🗑️',
        label: 'Hapus Proyek',
        danger: true,
        onClick: async () => {
          if (await AdminManager.deleteFolder(proj.folderId, proj.projectName, true)) {
            if (this.currentProject?.folderId === proj.folderId) {
              this.currentProject = null;
              this.currentSubFolder = null;
              this.photos = [];
              this.selectedIds.clear();
              this.updateSelectionBar();
            }
            await this.loadProjects(false);
          }
        }
      }
    ]);
  },

  openCurrentContextSheet() {
    if (this.currentSubFolder) {
      this.openActionSheet(`📂 ${this.currentSubFolder.subName}`, [
        {
          icon: '⬆️',
          label: 'Upload Foto ke Folder Ini',
          onClick: () => this.openWebUploadModal()
        },
        {
          icon: '✏️',
          label: 'Rename Proyek',
          onClick: () => this.onRenameCurrentProject()
        },
        {
          icon: '🗑️',
          label: 'Hapus Folder Progres Ini',
          danger: true,
          onClick: () => this.onDeleteCurrentSubFolder()
        }
      ]);
    } else if (this.currentProject) {
      this.openProjectContextSheet(this.currentProject.folderId);
    }
  },

  setArchivedFilter(showArchived) {
    const chk = document.getElementById('toggle-archived');
    if (chk) chk.checked = Boolean(showArchived);
    const btnActive = document.getElementById('tab-proj-active');
    const btnArchived = document.getElementById('tab-proj-archived');
    if (btnActive && btnArchived) {
      btnActive.className = showArchived
        ? 'px-3 py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition'
        : 'px-3 py-1.5 rounded-lg bg-white text-slate-900 shadow-sm transition';
      btnArchived.className = showArchived
        ? 'px-3 py-1.5 rounded-lg bg-white text-slate-900 shadow-sm transition'
        : 'px-3 py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition';
    }
    this.projectPage = 1;
    this.loadProjects(false);
  },

  triggerGridAnimation() {
    const grid = document.getElementById('photo-grid');
    if (!grid) return;
    grid.classList.remove('view-animate');
    void grid.offsetWidth;
    grid.classList.add('view-animate');
  },

  renderSkeleton(mode = 'projects') {
    const grid = document.getElementById('photo-grid');
    if (!grid) return;
    if (mode === 'projects') {
      grid.className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3';
      grid.innerHTML = Array.from({ length: 6 })
        .map(() => `
          <div class="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-3 flex-1">
                <div class="w-11 h-11 rounded-xl skeleton-box shrink-0"></div>
                <div class="space-y-2 flex-1">
                  <div class="h-4 w-3/4 rounded-md skeleton-box"></div>
                  <div class="h-3 w-1/2 rounded-md skeleton-box"></div>
                </div>
              </div>
              <div class="w-14 h-5 rounded-full skeleton-box shrink-0"></div>
            </div>
            <div class="pt-2 border-t border-slate-100 flex items-center justify-between">
              <div class="h-3 w-1/3 rounded-md skeleton-box"></div>
              <div class="h-3 w-1/4 rounded-md skeleton-box"></div>
            </div>
          </div>
        `)
        .join('');
    } else {
      grid.className = 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3';
      grid.innerHTML = Array.from({ length: 8 })
        .map(() => `
          <div class="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div class="aspect-[4/3] skeleton-box"></div>
            <div class="p-2.5 space-y-2">
              <div class="h-3.5 w-4/5 rounded skeleton-box"></div>
              <div class="h-3 w-1/2 rounded skeleton-box"></div>
            </div>
          </div>
        `)
        .join('');
    }
  },

  initBackNavigation() {
    if (this._backNavInitialized) return;
    this._backNavInitialized = true;

    window.addEventListener('popstate', () => {
      const lightbox = document.getElementById('lightbox-modal');
      if (lightbox && !lightbox.classList.contains('hidden')) {
        LightboxWorkstation.close(true);
        return;
      }

      const splitModal = document.getElementById('split-compare-modal');
      if (splitModal && !splitModal.classList.contains('hidden')) {
        LightboxWorkstation.closeSplitCompare();
        return;
      }

      const sheetModal = document.getElementById('action-sheet-modal');
      if (sheetModal && !sheetModal.classList.contains('hidden')) {
        this.closeActionSheet();
        return;
      }

      const drawer = document.getElementById('app-drawer');
      if (drawer && window.innerWidth < 768 && !drawer.classList.contains('-translate-x-full')) {
        this.closeDrawer();
        return;
      }

      const magicModal = document.getElementById('magic-link-modal');
      if (magicModal && !magicModal.classList.contains('hidden')) {
        magicModal.classList.add('hidden');
        return;
      }

      const usersModal = document.getElementById('users-modal');
      if (usersModal && !usersModal.classList.contains('hidden')) {
        usersModal.classList.add('hidden');
        return;
      }

      const warnModal = document.getElementById('storage-warning-modal');
      if (warnModal && !warnModal.classList.contains('hidden')) {
        warnModal.classList.add('hidden');
        return;
      }

      const webUploadModal = document.getElementById('web-upload-modal');
      if (webUploadModal && !webUploadModal.classList.contains('hidden')) {
        webUploadModal.classList.add('hidden');
        return;
      }

      const auditModal = document.getElementById('audit-logs-modal');
      if (auditModal && !auditModal.classList.contains('hidden')) {
        auditModal.classList.add('hidden');
        return;
      }

      const mapModal = document.getElementById('map-view-modal');
      if (mapModal && !mapModal.classList.contains('hidden')) {
        this.closePhotoMapModal();
        return;
      }

      if (this.currentSubFolder || this.currentProject) {
        this.navigateBackLevel();
      }
    });
  },

  navigateBackLevel() {
    this.hideFolderTooltip();
    if (this.currentSubFolder) {
      this.currentSubFolder = null;
      this.photos = [];
      this.selectedIds.clear();
      this.updateSelectionBar();
      this.renderSubFolderCards();
      return;
    }
    if (this.currentProject) {
      this.goToProjectsDashboard();
    }
  },

  goToProjectsDashboard() {
    this.hideFolderTooltip();
    this.currentProject = null;
    this.currentSubFolder = null;
    this.expandedProjectId = null;
    this.photos = [];
    this.selectedIds.clear();
    if (typeof LightboxWorkstation !== 'undefined' && typeof LightboxWorkstation.clearCache === 'function') {
      LightboxWorkstation.clearCache();
    }
    this.updateSelectionBar();
    this.renderProjectsDashboard();
  },

  pushHistoryState(viewName) {
    try {
      if (window.history.state?.view !== viewName) {
        window.history.pushState({ view: viewName }, '');
      }
    } catch {
      // Abaikan jika browser membatasi history API
    }
  },

  startAutoRefresh() {
    if (this._autoRefreshStarted) return;
    this._autoRefreshStarted = true;
    this._lastChangeTs = null;
    this._isSilentSyncing = false;
    this._lastSyncActivityAt = Date.now();

    const markActive = () => {
      this._lastSyncActivityAt = Date.now();
    };
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach((evt) => {
      window.addEventListener(evt, markActive, { passive: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this._lastSyncActivityAt = Date.now();
        this.checkForUpdatesSilent();
      }
    });

    this._autoRefreshTimer = setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - this._lastSyncActivityAt > 5 * 60 * 1000) return;
      this.checkForUpdatesSilent();
    }, 35000);
  },

  async checkForUpdatesSilent() {
    if (this._isSilentSyncing) return;
    this._isSilentSyncing = true;
    try {
      const res = await callGasApi('CHECK_UPDATES', { _silent: true });
      if (!res || res.status !== 'success' || !res.lastChangeTs) return;
      if (this._lastChangeTs === null) {
        this._lastChangeTs = res.lastChangeTs;
        return;
      }
      if (res.lastChangeTs !== this._lastChangeTs) {
        this._lastChangeTs = res.lastChangeTs;
        await this.silentRefreshProjectsAndPhotos();
      }
    } catch {
      // Abaikan gangguan jaringan sementara saat background sync
    } finally {
      this._isSilentSyncing = false;
    }
  },

  async silentRefreshProjectsAndPhotos() {
    const includeArchived = Boolean(document.getElementById('toggle-archived')?.checked);
    const projRes = await callGasApi('SEARCH_PROJECTS', {
      query: '',
      includeArchived,
      limit: SessionState.isAdmin() ? 200 : 50,
      _silent: true
    });
    if (projRes && projRes.status === 'error' && projRes.code === 'MAGIC_INVALID') {
      this.showMagicInvalidLock(projRes.message);
      return;
    }
    if (projRes && projRes.status === 'success') {
      const nextAll = projRes.projects || [];
      const prevSig = JSON.stringify(this.allProjects);
      const nextSig = JSON.stringify(nextAll);
      if (prevSig !== nextSig) {
        this.allProjects = nextAll;
        const activeProjId = this.currentProject?.folderId || null;
        const activeSubId = this.currentSubFolder?.subId || null;
        this.filterProjectsLocally();
        if (activeProjId) {
          this.currentProject = this.allProjects.find((p) => p.folderId === activeProjId) || null;
          if (this.currentProject && activeSubId) {
            this.currentSubFolder =
              (this.currentProject.subFolders || []).find((s) => s.subId === activeSubId) || null;
          } else {
            this.currentSubFolder = null;
          }
          this.renderSidebarProjects();
          if (!this.currentSubFolder) {
            this.renderSubFolderCards();
          }
        }
      }
    }

    if (!this.currentSubFolder) return;
    const photoRes = await callGasApi('LIST_PHOTOS', {
      subFolderId: this.currentSubFolder.subId,
      onlyStarred: this.onlyStarred,
      _silent: true
    });
    if (!photoRes || photoRes.status !== 'success') return;

    const nextPhotos = photoRes.photos || [];
    const prevIds = this.photos.map((p) => p.id);
    const nextIds = nextPhotos.map((p) => p.id);
    const prevSet = new Set(prevIds);
    const addedPhotos = nextPhotos.filter((p) => !prevSet.has(p.id));

    const prevSig = JSON.stringify(this.photos.map((p) => [p.id, p.starred, p.caption]));
    const nextSig = JSON.stringify(nextPhotos.map((p) => [p.id, p.starred, p.caption]));
    if (prevSig === nextSig) return;

    const grid = document.getElementById('photo-grid');
    const isAppendOnly =
      addedPhotos.length > 0 &&
      prevIds.length > 0 &&
      prevIds.every((id, i) => nextIds[i] === id) &&
      nextPhotos.length === prevIds.length + addedPhotos.length;

    this.photos = nextPhotos;
    if (isAppendOnly && grid) {
      const isAdmin = SessionState.isAdmin();
      const addedHtml = addedPhotos
        .map((p) => {
          const idx = nextPhotos.findIndex((np) => np.id === p.id);
          return this.buildPhotoCardHtml(p, idx, isAdmin);
        })
        .join('');
      grid.insertAdjacentHTML('beforeend', addedHtml);
    } else {
      this.renderPhotoGrid();
    }

    if (addedPhotos.length > 0 && typeof UiFeedback !== 'undefined') {
      UiFeedback.toast(`📸 ${addedPhotos.length} foto baru masuk`, 'info');
    }
  },

  async loadStorageStatus() {
    if (SessionState.magicToken) return;
    const res = await callGasApi('GET_STORAGE_STATUS', {});
    if (res.status !== 'success' || !res.storage) return;

    const s = res.storage;
    const card = document.getElementById('storage-quota-card');
    const bar = document.getElementById('storage-quota-bar');
    const text = document.getElementById('storage-quota-text');
    const due = document.getElementById('storage-due-text');
    const banner = document.getElementById('storage-alert-banner');

    card.classList.remove('hidden');
    text.textContent = `${Number(s.usedGb || 0).toFixed(2)} / ${s.limitGb} GB (${s.percent}%)`;
    const dueFormatted = this.formatIndonesianDate(s.billingDueDate);
    due.textContent = dueFormatted ? `Jatuh tempo: ${dueFormatted}` : '';

    const pct = Math.min(100, Math.max(0, s.percent || 0));
    bar.style.width = `${pct}%`;
    bar.className = 'h-full transition-all ' + (pct >= 90 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500');

    const waLink = `https://wa.me/${s.vendorContactWa || ''}?text=${encodeURIComponent('Halo, saya mau perpanjang masa aktif / upgrade kapasitas aplikasi proyek.')}`;
    if (!s.allowed && s.code === 'SUBSCRIPTION_SUSPENDED') {
      if (s.webSuspended) {
        this.showWebSuspendedLock(s.message, s.vendorContactWa);
        return;
      }
      const remDays = typeof s.graceDaysRemaining === 'number' ? s.graceDaysRemaining : 7;
      const graceMsg = `⚠️ STATUS SUSPENDED (Jatuh tempo ${dueFormatted || s.billingDueDate}). Upload APK sudah dihentikan. Jika tidak diperpanjang dalam ${remDays} hari, Web App & PWA juga tidak bisa diakses!`;
      banner.className = 'bg-red-600 text-white px-4 py-2.5 text-xs font-bold text-center flex flex-wrap items-center justify-center gap-3 no-print';
      banner.innerHTML = `<span>${escapeHtml(graceMsg)}</span><a href="${waLink}" target="_blank" class="px-3 py-1 bg-white text-red-700 rounded-lg">📲 Perpanjang Sekarang</a>`;
      banner.classList.remove('hidden');
      if (!sessionStorage.getItem('dokproyek_warn_dismissed')) {
        this.showStorageWarningModal(graceMsg, waLink);
      }
      return;
    }

    if (!s.allowed || pct >= 100) {
      banner.className = 'bg-red-600 text-white px-4 py-2.5 text-xs font-bold text-center flex flex-wrap items-center justify-center gap-3 no-print';
      banner.innerHTML = `<span>${escapeHtml(s.message || '🚫 Kapasitas penyimpanan penuh!')}</span><a href="${waLink}" target="_blank" class="px-3 py-1 bg-white text-red-700 rounded-lg">📲 Hubungi Penyedia / Upgrade</a>`;
      banner.classList.remove('hidden');
    } else if (pct >= 85) {
      banner.className = 'bg-amber-400 text-slate-900 px-4 py-2 text-xs font-bold text-center flex flex-wrap items-center justify-center gap-3 no-print';
      banner.innerHTML = `<span>${escapeHtml(`⚠️ Penyimpanan hampir penuh (${Number(s.usedGb).toFixed(2)} GB / ${s.limitGb} GB). Segera hubungi penyedia sebelum upload terhenti.`)}</span><a href="${waLink}" target="_blank" class="px-3 py-1 bg-slate-900 text-white rounded-lg">📲 Upgrade</a>`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }

    const nearExpiry = typeof s.daysLeft === 'number' && s.daysLeft <= 7;
    const nearFull = !s.allowed || pct >= 85;
    if ((nearFull || nearExpiry) && !sessionStorage.getItem('dokproyek_warn_dismissed')) {
      const reasons = [];
      if (!s.allowed || pct >= 100) {
        reasons.push(s.message || `Kapasitas penyimpanan penuh (${Number(s.usedGb).toFixed(2)} GB / ${s.limitGb} GB).`);
      } else if (pct >= 85) {
        reasons.push(`Kapasitas penyimpanan hampir habis: ${Number(s.usedGb).toFixed(2)} GB / ${s.limitGb} GB (${pct}%).`);
      }
      if (nearExpiry) {
        if (s.daysLeft < 0) {
          reasons.push(`Masa aktif Cloud Server sudah melewati jatuh tempo (${dueFormatted || s.billingDueDate}).`);
        } else if (s.daysLeft === 0) {
          reasons.push(`Masa aktif Cloud Server jatuh tempo hari ini (${dueFormatted || s.billingDueDate}).`);
        } else {
          reasons.push(`Masa aktif Cloud Server tinggal ${s.daysLeft} hari lagi (jatuh tempo ${dueFormatted || s.billingDueDate}).`);
        }
      }
      this.showStorageWarningModal(reasons.join('\n\n'), waLink);
    }
  },

  showStorageWarningModal(message, waLink) {
    const modal = document.getElementById('storage-warning-modal');
    const msgEl = document.getElementById('storage-warning-message');
    const waEl = document.getElementById('storage-warning-wa');
    if (!modal || !msgEl) return;
    msgEl.textContent = message;
    msgEl.style.whiteSpace = 'pre-line';
    if (waEl) waEl.href = waLink;
    modal.classList.remove('hidden');
  },

  closeStorageWarningModal() {
    sessionStorage.setItem('dokproyek_warn_dismissed', '1');
    const modal = document.getElementById('storage-warning-modal');
    if (modal) modal.classList.add('hidden');
  },

  showWebSuspendedLock(message, vendorWa) {
    this.allProjects = [];
    this.projects = [];
    this.photos = [];
    let overlay = document.getElementById('web-suspended-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'web-suspended-overlay';
      overlay.className =
        'fixed inset-0 z-[70] bg-slate-950/95 flex items-center justify-center p-4 no-print';
      document.body.appendChild(overlay);
    }
    const waLink = `https://wa.me/${vendorWa || ''}?text=${encodeURIComponent('Halo, saya mau perpanjang masa aktif aplikasi DokProyek.')}`;
    const safeMsg = String(message || 'Masa aktif aplikasi & Web Viewer telah berakhir. Hubungi penyedia aplikasi.')
      .replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    overlay.innerHTML = `
      <div class="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-red-300">
        <div class="px-5 py-4 bg-red-600 text-white font-bold text-base flex items-center gap-2">
          <span>🔒 Akses Web App & PWA Ditangguhkan</span>
        </div>
        <div class="p-5 space-y-3 text-sm text-slate-700">
          <p class="leading-relaxed font-semibold text-red-700">${safeMsg}</p>
          <p class="text-xs text-slate-500">Data foto proyek Anda tetap tersimpan aman. Silakan hubungi penyedia aplikasi untuk mengaktifkan kembali akses.</p>
        </div>
        <div class="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button onclick="App.logout()" class="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold">Keluar</button>
          <a href="${waLink}" target="_blank" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">📲 Hubungi Penyedia</a>
        </div>
      </div>
    `;
    overlay.classList.remove('hidden');
  },

  async handleLoginSubmit(e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-pin').value.trim();
    const errEl = document.getElementById('login-error');
    errEl.classList.add('hidden');

    const res = await callGasApi('LOGIN', { username, password });
    if (res.status === 'success') {
      SessionState.saveUser(res.user);
      this.showMainWorkspace();
      await this.loadProjects(false);
    } else {
      errEl.textContent = res.message || 'Login gagal.';
      errEl.classList.remove('hidden');
    }
  },

  logout() {
    SessionState.clear();
    window.location.reload();
  },

  async configureGasUrl() {
    const current = localStorage.getItem('gas_api_url') || '';
    const next = await UiFeedback.prompt('Masukkan URL Web App Google Apps Script (/exec):', current, 'Pengaturan URL Server');
    if (next && next.trim()) {
      localStorage.setItem('gas_api_url', next.trim());
      window.location.reload();
    }
  },

  showMagicInvalidLock(message) {
    clearInterval(this._autoRefreshTimer);
    this._autoRefreshTimer = null;
    this.allProjects = [];
    this.projects = [];
    this.photos = [];
    this.currentProject = null;
    this.currentSubFolder = null;
    this.selectedIds.clear();
    if (typeof LightboxWorkstation !== 'undefined' && typeof LightboxWorkstation.clearCache === 'function') {
      LightboxWorkstation.clearCache();
    }
    this.updateSelectionBar();

    let overlay = document.getElementById('magic-invalid-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'magic-invalid-overlay';
      overlay.className = 'fixed inset-0 z-[70] bg-slate-950/95 flex items-center justify-center p-4 no-print';
      document.body.appendChild(overlay);
    }
    const safeMsg = escapeHtml(message || 'Tautan Magic Link sudah kadaluarsa atau telah dimatikan oleh Admin.');
    overlay.innerHTML = `
      <div class="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-amber-300">
        <div class="px-5 py-4 bg-slate-900 text-amber-400 font-bold text-base flex items-center gap-2">
          <span>⏳ Tautan Tidak Aktif</span>
        </div>
        <div class="p-5 space-y-3 text-sm text-slate-700">
          <p class="leading-relaxed font-semibold text-red-700">${safeMsg}</p>
          <p class="text-xs text-slate-500">Silakan hubungi Admin proyek untuk meminta tautan Magic Link baru.</p>
        </div>
      </div>
    `;
    overlay.classList.remove('hidden');
  },

  formatIndonesianDate(rawDate) {
    if (!rawDate) return '';
    const months = [
      'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
      'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
    ];
    const str = String(rawDate).trim();
    const dmy = str.match(/^(\d{1,2})-(\d{1,2})-(\d{4})(?:\s+(\d{1,2}:\d{2})(?::\d{2})?)?$/);
    if (dmy) {
      const mIdx = parseInt(dmy[2], 10) - 1;
      if (months[mIdx]) {
        const base = `${parseInt(dmy[1], 10)} ${months[mIdx]} ${dmy[3]}`;
        return dmy[4] ? `${base} ${dmy[4]} WIB` : base;
      }
    }
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
      return `${parsed.getDate()} ${months[parsed.getMonth()]} ${parsed.getFullYear()}`;
    }
    return str;
  },

  async loadProjects(incrementMagicView = false) {
    const includeArchived = document.getElementById('toggle-archived')?.checked || false;

    if (!this.currentProject && !this.currentSubFolder) {
      document.getElementById('level1-toolbar')?.classList.remove('hidden');
      document.getElementById('drilldown-toolbar')?.classList.add('hidden');
      this.renderSkeleton('projects');
    }

    const res = await callGasApi('SEARCH_PROJECTS', {
      query: '',
      includeArchived,
      limit: SessionState.isAdmin() ? 200 : 50,
      incrementView: incrementMagicView,
      _silent: !this.allProjects.length
    });

    if (res.status !== 'success') {
      if (res.code === 'MAGIC_INVALID') {
        this.showMagicInvalidLock(res.message);
        return;
      }
      UiFeedback.toast(res.message || 'Gagal memuat proyek.', 'error');
      this.renderProjectsDashboard();
      return;
    }

    if (res.magicLinkInfo) {
      const banner = document.getElementById('magic-banner');
      banner.classList.remove('hidden');
      const expLabel = this.formatIndonesianDate(res.magicLinkInfo.expiryDate) || res.magicLinkInfo.expiryDate;
      banner.textContent = `🔗 Akses Tamu: ${res.magicLinkInfo.labelPenerima} (Aktif s/d ${expLabel})`;
      if (String(res.magicLinkInfo.photoFilter || '').toUpperCase() === 'STARRED_ONLY') {
        document.getElementById('btn-filter-star')?.classList.add('hidden');
      }
    }

    const activeProjId = this.currentProject?.folderId || null;
    const activeSubId = this.currentSubFolder?.subId || null;
    this.allProjects = res.projects || [];
    if (activeProjId) {
      this.currentProject = this.allProjects.find((p) => p.folderId === activeProjId) || null;
      if (this.currentProject && activeSubId) {
        this.currentSubFolder =
          (this.currentProject.subFolders || []).find((s) => s.subId === activeSubId) || null;
      } else {
        this.currentSubFolder = null;
      }
    }
    this.filterProjectsLocally();

    if (this.currentProject && !this.currentSubFolder) {
      this.renderSubFolderCards();
    } else if (!this.currentProject) {
      this.renderProjectsDashboard();
    }
  },

  filterProjectsLocally() {
    const q = (document.getElementById('project-search-input')?.value || '').trim().toLowerCase();
    this.projectPage = 1;
    if (!q) {
      this.projects = [...this.allProjects];
    } else {
      this.projects = this.allProjects.filter((p) => {
        if ((p.projectName || '').toLowerCase().includes(q)) return true;
        return (p.subFolders || []).some(
          (s) =>
            (s.subName || '').toLowerCase().includes(q) ||
            (s.uploaders || []).some((u) => u.toLowerCase().includes(q))
        );
      });
    }
    if (!this.currentProject && !this.currentSubFolder) {
      this.renderProjectsDashboard();
    }
  },

  renderProjectsDashboard() {
    document.getElementById('level1-toolbar')?.classList.remove('hidden');
    document.getElementById('drilldown-toolbar')?.classList.add('hidden');
    document.getElementById('photo-level-controls')?.classList.add('hidden');

    const grid = document.getElementById('photo-grid');
    const pagEl = document.getElementById('projects-pagination');
    const subEl = document.getElementById('projects-count-subtitle');
    if (!grid) return;

    const total = this.projects.length;
    if (subEl) {
      subEl.textContent = total > 0
        ? `${total} proyek tersedia • Ketuk proyek untuk membuka folder progres`
        : 'Belum ada proyek ditemukan';
    }

    grid.className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3';

    if (!total) {
      grid.innerHTML = `
        <div class="col-span-full bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
          <div class="text-3xl">📁</div>
          <div class="text-sm font-bold text-slate-700">Tidak ada proyek ditemukan</div>
          <div class="text-xs text-slate-400">Coba ubah kata kunci pencarian atau filter status proyek.</div>
        </div>
      `;
      pagEl?.classList.add('hidden');
      this.triggerGridAnimation();
      return;
    }

    const totalProjPages = Math.max(1, Math.ceil(total / this.projectsPerPage));
    if (this.projectPage > totalProjPages) this.projectPage = totalProjPages;
    const startIdx = (this.projectPage - 1) * this.projectsPerPage;
    const pageProjects = this.projects.slice(startIdx, startIdx + this.projectsPerPage);
    const isAdmin = SessionState.isAdmin();

    grid.innerHTML = pageProjects.map((p) => {
      const subs = p.subFolders || [];
      const totalPhotos = subs.reduce((acc, s) => acc + Number(s.count || 0), 0);
      const statusBadge = p.projectStatus === 'ARCHIVED'
        ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 shrink-0">📦 ARSIP</span>'
        : '<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0">🟢 AKTIF</span>';
      const updatedLabel = p.lastUpdated ? this.formatIndonesianDate(p.lastUpdated) : '';

      return `
        <div onclick="App.selectProject('${p.folderId}', true)" class="group bg-white rounded-2xl border border-slate-200 hover:border-amber-500 hover:shadow-md active:scale-[0.99] p-4 cursor-pointer transition flex flex-col justify-between gap-3">
          <div class="flex items-start justify-between gap-2.5">
            <div class="flex items-start gap-3 min-w-0 flex-1">
              <div class="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-xl shrink-0 group-hover:bg-amber-100 transition">📁</div>
              <div class="min-w-0 flex-1">
                <div class="font-bold text-sm sm:text-[15px] text-slate-900 leading-snug line-clamp-2 break-words">${escapeHtml(p.projectName)}</div>
                <div class="mt-1 flex flex-wrap items-center gap-1.5">${statusBadge}</div>
              </div>
            </div>
            ${isAdmin ? `
              <button type="button" onclick="event.stopPropagation(); App.openProjectContextSheet('${p.folderId}')" aria-label="Menu proyek" class="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 flex items-center justify-center font-bold text-base shrink-0 transition">⋮</button>
            ` : ''}
          </div>
          <div class="pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-medium">
            <span>📂 ${subs.length} folder • 📷 ${totalPhotos} foto</span>
            <span class="text-slate-400 truncate ml-2">${updatedLabel ? `Update ${escapeHtml(updatedLabel)}` : 'Buka ›'}</span>
          </div>
        </div>
      `;
    }).join('');

    if (pagEl) {
      if (totalProjPages > 1) {
        pagEl.classList.remove('hidden');
        pagEl.innerHTML = `
          <button onclick="App.changeProjectPage(-1)" class="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 font-bold disabled:opacity-40" ${this.projectPage <= 1 ? 'disabled' : ''}>‹ Sebelumnya</button>
          <span class="text-slate-600 font-bold">Hal ${this.projectPage} / ${totalProjPages}</span>
          <button onclick="App.changeProjectPage(1)" class="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 font-bold disabled:opacity-40" ${this.projectPage >= totalProjPages ? 'disabled' : ''}>Berikutnya ›</button>
        `;
      } else {
        pagEl.classList.add('hidden');
      }
    }
    this.triggerGridAnimation();
  },

  renderSidebarProjects() {
    if (!this.currentProject && !this.currentSubFolder) {
      this.renderProjectsDashboard();
    }
  },

  changeProjectPage(delta) {
    this.projectPage = Math.max(1, this.projectPage + delta);
    this.renderProjectsDashboard();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  changeSubPage(delta) {
    this.subPage = Math.max(1, this.subPage + delta);
  },

  renderMobileProjectSwitcher() {
    // Digantikan oleh Dashboard Proyek Level 1 + Bottom Navigation (Opsi A)
  },

  selectProject(folderId, forceSelect = true) {
    this.expandedProjectId = folderId;
    this.subPage = 1;
    this.currentProject =
      this.projects.find((p) => p.folderId === folderId) ||
      this.allProjects.find((p) => p.folderId === folderId) ||
      null;
    this.currentSubFolder = null;
    this.photos = [];
    this.selectedIds.clear();
    if (typeof LightboxWorkstation !== 'undefined' && typeof LightboxWorkstation.clearCache === 'function') {
      LightboxWorkstation.clearCache();
    }
    this.updateSelectionBar();
    if (this.currentProject) {
      this.pushHistoryState('project');
      this.renderSubFolderCards();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      this.goToProjectsDashboard();
    }
  },

  renderSubFolderCards() {
    const grid = document.getElementById('photo-grid');
    const titleEl = document.getElementById('gallery-header-title');
    const crumbEl = document.getElementById('gallery-breadcrumb');
    const pagEl = document.getElementById('projects-pagination');
    if (!this.currentProject) {
      this.goToProjectsDashboard();
      return;
    }

    document.getElementById('level1-toolbar')?.classList.add('hidden');
    document.getElementById('drilldown-toolbar')?.classList.remove('hidden');
    document.getElementById('photo-level-controls')?.classList.add('hidden');
    pagEl?.classList.add('hidden');

    const subs = this.currentProject.subFolders || [];
    if (crumbEl) crumbEl.textContent = `Daftar Proyek • ${subs.length} folder progres`;
    if (titleEl) titleEl.textContent = `📁 ${this.currentProject.projectName}`;

    grid.className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3';

    if (!subs.length) {
      grid.innerHTML = `
        <div class="col-span-full bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
          <div class="text-3xl">📂</div>
          <div class="text-sm font-bold text-slate-700">Belum ada folder progres di proyek ini</div>
          <div class="text-xs text-slate-400">Unggah foto dari APK lapangan atau tombol Upload untuk membuat folder baru.</div>
        </div>
      `;
      this.triggerGridAnimation();
      return;
    }
    const isAdmin = SessionState.isAdmin();

    grid.innerHTML = subs.map((s) => {
      const m = String(s.subName || '').trim().match(/^(\d{2}-\d{2}-\d{4})(?:\s+(.+))?$/);
      const datePart = m ? m[1] : '';
      const notePart = m ? (m[2] || '').trim() : String(s.subName || '').trim();
      const titleText = notePart || datePart || s.subName;
      const metaLeft = datePart
        ? `📅 ${escapeHtml(datePart)} • 📷 ${s.count} foto`
        : `📷 ${s.count} foto`;
      const uploaderBadge =
        isAdmin && s.uploaders && s.uploaders.length
          ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">👤 ${escapeHtml(s.uploaders.join(', '))}</span>`
          : '';
      return `
      <div onclick="App.hideFolderTooltip(); App.selectSubFolder('${s.subId}')"
           onmouseenter="App.scheduleFolderTooltip(this)"
           onmouseleave="App.hideFolderTooltip()"
           data-tooltip-note="${escapeHtml(titleText)}"
           data-tooltip-date="${escapeHtml(datePart)}"
           class="bg-white rounded-2xl border border-slate-200 hover:border-amber-500 hover:shadow-md active:scale-[0.99] p-4 cursor-pointer transition flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-sm font-bold text-slate-900 leading-snug break-words line-clamp-2">📂 ${escapeHtml(titleText)}</div>
          <div class="flex flex-wrap items-center gap-2 mt-1.5">
            <span class="text-[11px] text-slate-500 font-medium">${metaLeft}</span>
            ${uploaderBadge}
          </div>
        </div>
        ${isAdmin ? `<button onclick="event.stopPropagation(); App.hideFolderTooltip(); App.onDeleteSubFolder('${s.subId}')" title="Hapus folder keterangan" class="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold shrink-0">🗑️</button>` : ''}
      </div>
    `;
    }).join('');
    this.triggerGridAnimation();
  },

  scheduleFolderTooltip(el) {
    this.hideFolderTooltip();
    const note = el?.dataset?.tooltipNote || '';
    const date = el?.dataset?.tooltipDate || '';
    if (!note && !date) return;

    this._folderTipTimer = setTimeout(() => {
      let tip = document.getElementById('smart-folder-tooltip');
      if (!tip) {
        tip = document.createElement('div');
        tip.id = 'smart-folder-tooltip';
        tip.className =
          'fixed z-50 pointer-events-none bg-slate-900/95 text-white border border-slate-700 shadow-2xl rounded-xl px-3.5 py-2.5 max-w-xs text-xs transition-opacity duration-150 opacity-0';
        document.body.appendChild(tip);
      }

      const escTip = (str) =>
        String(str || '').replace(/[&<>"']/g, (ch) => ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        }[ch]));

      tip.innerHTML = `
        <div class="font-bold text-white leading-snug break-words">📂 ${escTip(note)}</div>
        ${date ? `<div class="text-[11px] text-amber-400 font-semibold mt-1">📅 ${escTip(date)}</div>` : ''}
      `;
      tip.classList.remove('hidden');
      tip.style.opacity = '0';
      tip.style.left = '0px';
      tip.style.top = '0px';

      const rect = el.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const margin = 12;

      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

      let top = rect.top - tipRect.height - 8;
      if (top < margin) {
        top = Math.min(rect.bottom + 8, window.innerHeight - tipRect.height - margin);
      }

      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(top)}px`;
      tip.style.opacity = '1';
    }, 500);
  },

  hideFolderTooltip() {
    clearTimeout(this._folderTipTimer);
    const tip = document.getElementById('smart-folder-tooltip');
    if (tip) {
      tip.style.opacity = '0';
      tip.classList.add('hidden');
    }
  },

  toggleMobileSidebar() {
    this.toggleDrawer();
  },

  async selectSubFolder(subId) {
    if (!this.currentProject) return;
    this.currentSubFolder = this.currentProject.subFolders.find((s) => s.subId === subId) || null;
    if (this.currentSubFolder) {
      this.pushHistoryState('photos');
    }
    this.selectedIds.clear();
    if (typeof LightboxWorkstation !== 'undefined' && typeof LightboxWorkstation.clearCache === 'function') {
      LightboxWorkstation.clearCache();
    }
    this.updateSelectionBar();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    await this.loadPhotos();
  },

  async loadPhotos() {
    if (!this.currentSubFolder) return;
    document.getElementById('level1-toolbar')?.classList.add('hidden');
    document.getElementById('drilldown-toolbar')?.classList.remove('hidden');
    document.getElementById('photo-level-controls')?.classList.remove('hidden');
    document.getElementById('projects-pagination')?.classList.add('hidden');

    const uploaderSuffix =
      SessionState.isAdmin() && this.currentSubFolder.uploaders && this.currentSubFolder.uploaders.length
        ? ` • 👤 ${this.currentSubFolder.uploaders.join(', ')}`
        : '';
    const crumbEl = document.getElementById('gallery-breadcrumb');
    if (crumbEl) crumbEl.textContent = `📁 ${this.currentProject.projectName}${uploaderSuffix}`;
    document.getElementById('gallery-header-title').textContent = `📂 ${this.currentSubFolder.subName}`;
    this.renderSkeleton('photos');

    const res = await callGasApi('LIST_PHOTOS', {
      subFolderId: this.currentSubFolder.subId,
      onlyStarred: this.onlyStarred,
      _silent: true
    });

    if (res.status === 'success') {
      this.photos = res.photos || [];
      this.renderPhotoGrid();
    } else if (res.code === 'MAGIC_INVALID') {
      this.showMagicInvalidLock(res.message);
    } else {
      document.getElementById('photo-grid').innerHTML =
        `<div class="col-span-full text-center py-12 text-red-500">${escapeHtml(res.message || 'Gagal memuat foto.')}</div>`;
    }
  },

  toggleStarFilter() {
    this.onlyStarred = !this.onlyStarred;
    const btn = document.getElementById('btn-filter-star');
    btn.classList.toggle('bg-white', !this.onlyStarred);
    btn.classList.toggle('bg-amber-500', this.onlyStarred);
    btn.classList.toggle('text-slate-900', this.onlyStarred);
    this.loadPhotos();
  },

  buildPhotoCardHtml(p, idx, isAdmin) {
    const checked = this.selectedIds.has(p.id);
    const gpsBadge = p.gps
      ? '<span class="px-2 py-0.5 text-[11px] font-bold rounded-full bg-emerald-500 text-white">📍 GPS</span>'
      : '<span class="px-2 py-0.5 text-[11px] font-bold rounded-full bg-orange-500 text-white">⚠️ No GPS</span>';

    return `
      <div data-photo-id="${p.id}" class="bg-white rounded-xl border ${checked ? 'border-amber-500 ring-2 ring-amber-400' : 'border-slate-200'} overflow-hidden shadow-sm flex flex-col">
        <div class="relative aspect-[4/3] bg-slate-900 cursor-pointer" onclick="LightboxWorkstation.open(App.photos, ${idx})">
          <img src="${escapeHtml(p.thumbnailUrl || p.previewUrl)}" onerror="App.fallbackThumbnail(this, '${p.id}')" loading="lazy" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover">
          <div class="absolute top-2 left-2 flex gap-1" onclick="event.stopPropagation()">
            <input type="checkbox" ${checked ? 'checked' : ''} onchange="App.toggleSelect('${p.id}')" class="w-5 h-5 accent-amber-500 rounded cursor-pointer">
          </div>
          <div class="absolute top-2 right-2">${gpsBadge}</div>
          ${p.starred ? '<div class="absolute bottom-2 right-2 text-lg drop-shadow">⭐</div>' : ''}
        </div>
        <div class="p-2.5 flex-1 flex flex-col justify-between gap-1.5">
          <div>
            <div class="text-xs font-bold text-slate-800 truncate">${escapeHtml(p.name)}</div>
            <div class="text-[11px] font-mono-code text-slate-500">${escapeHtml(p.takenTime || '-')}</div>
            ${p.caption ? `<div class="text-xs text-slate-600 mt-1 line-clamp-2">📝 ${escapeHtml(p.caption)}</div>` : ''}
          </div>
          ${isAdmin ? `
            <div class="flex gap-1 pt-1 border-t border-slate-100">
              <button onclick="App.onToggleStar('${p.id}', ${p.starred})" class="flex-1 py-1 text-xs rounded bg-slate-100 hover:bg-amber-100">${p.starred ? '★ Bintang' : '☆ Bintang'}</button>
              <button onclick="App.onEditCaption('${p.id}')" class="flex-1 py-1 text-xs rounded bg-slate-100 hover:bg-slate-200">📝 Catatan</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  },

  renderPhotoGrid() {
    const grid = document.getElementById('photo-grid');
    grid.className = 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3';
    if (!this.photos.length) {
      grid.innerHTML = '<div class="col-span-full bg-white rounded-2xl border border-dashed border-slate-300 text-center py-12 text-slate-400">Belum ada foto di folder ini.</div>';
      this.triggerGridAnimation();
      return;
    }

    const isAdmin = SessionState.isAdmin();
    grid.innerHTML = this.photos.map((p, idx) => this.buildPhotoCardHtml(p, idx, isAdmin)).join('');
    this.triggerGridAnimation();
  },

  async fallbackThumbnail(imgEl, fileId) {
    if (imgEl.dataset.fallbackTried) return;
    imgEl.dataset.fallbackTried = '1';
    const dataUrl = await LightboxWorkstation.fetchPhotoDataUrl({ id: fileId });
    if (dataUrl) imgEl.src = dataUrl;
  },

  toggleSelect(fileId) {
    if (this.selectedIds.has(fileId)) {
      this.selectedIds.delete(fileId);
    } else {
      this.selectedIds.add(fileId);
    }
    this.updateSelectionBar();
    this.renderPhotoGrid();
  },

  toggleSelectAll() {
    if (!this.photos.length) return;
    if (this.selectedIds.size === this.photos.length) {
      this.selectedIds.clear();
    } else {
      this.photos.forEach((p) => this.selectedIds.add(p.id));
    }
    this.updateSelectionBar();
    this.renderPhotoGrid();
  },

  updateSelectionBar() {
    const bar = document.getElementById('floating-action-bar');
    const count = this.selectedIds.size;
    const btnAll = document.getElementById('btn-select-all');
    if (btnAll) {
      btnAll.textContent = (this.photos.length > 0 && count === this.photos.length)
        ? '☐ Batal Pilih'
        : '☑️ Pilih Semua';
    }
    if (count > 0) {
      bar.classList.remove('hidden');
      document.getElementById('selected-count-label').textContent = `${count} foto dipilih`;
    } else {
      bar.classList.add('hidden');
    }
  },

  getSelectedPhotos() {
    return this.photos.filter((p) => this.selectedIds.has(p.id));
  },

  async onToggleStar(fileId, currentStar) {
    if (await AdminManager.toggleStar(fileId, currentStar)) {
      await this.loadPhotos();
    }
  },

  async onEditCaption(fileId, currentCaption) {
    const caption = currentCaption !== undefined
      ? currentCaption
      : (this.photos.find((p) => p.id === fileId)?.caption || '');
    if (await AdminManager.editCaption(fileId, caption)) {
      await this.loadPhotos();
    }
  },

  async onRenameCurrentProject() {
    if (!this.currentProject) return;
    if (await AdminManager.renameFolder(this.currentProject.folderId, this.currentProject.projectName)) {
      await this.loadProjects(false);
    }
  },

  async onToggleArchiveCurrentProject() {
    if (!this.currentProject) return;
    if (await AdminManager.toggleArchiveProject(this.currentProject.folderId, this.currentProject.projectStatus)) {
      this.currentProject = null;
      await this.loadProjects(false);
    }
  },

  async onDeleteCurrentProject() {
    if (!this.currentProject) {
      UiFeedback.toast('Pilih proyek terlebih dahulu.', 'warning');
      return;
    }
    if (await AdminManager.deleteFolder(this.currentProject.folderId, this.currentProject.projectName, true)) {
      this.currentProject = null;
      this.currentSubFolder = null;
      this.expandedProjectId = null;
      this.photos = [];
      this.selectedIds.clear();
      this.updateSelectionBar();
      await this.loadProjects(false);
      this.renderSubFolderCards();
    }
  },

  async onDeleteCurrentSubFolder() {
    if (!this.currentSubFolder) {
      UiFeedback.toast('Pilih folder keterangan terlebih dahulu.', 'warning');
      return;
    }
    await this.onDeleteSubFolder(this.currentSubFolder.subId, this.currentSubFolder.subName);
  },

  async onDeleteSubFolder(subId, subName) {
    const resolvedName = subName ||
      (this.currentProject?.subFolders || []).find((s) => s.subId === subId)?.subName ||
      subId;
    if (await AdminManager.deleteFolder(subId, resolvedName, false)) {
      const activeProjId = this.currentProject?.folderId;
      this.currentSubFolder = null;
      this.photos = [];
      this.selectedIds.clear();
      this.updateSelectionBar();
      await this.loadProjects(false);
      if (activeProjId) {
        this.currentProject = this.allProjects.find((p) => p.folderId === activeProjId) || null;
        this.expandedProjectId = this.currentProject ? activeProjId : null;
      }
      this.renderSidebarProjects();
      this.renderSubFolderCards();
    }
  },

  async onBatchJpg() {
    const statusEl = document.getElementById('export-status');
    const withWatermark = Boolean(document.getElementById('chk-export-watermark')?.checked);
    await ExportEngine.downloadBatchJpg(
      this.getSelectedPhotos(),
      (msg) => { statusEl.textContent = msg; },
      withWatermark
    );
  },

  async onBatchZip() {
    const statusEl = document.getElementById('export-status');
    const withWatermark = Boolean(document.getElementById('chk-export-watermark')?.checked);
    await ExportEngine.downloadBatchZip(
      this.getSelectedPhotos(),
      this.currentProject?.projectName,
      this.currentSubFolder?.subName,
      (msg) => { statusEl.textContent = msg; },
      withWatermark
    );
  },

  async onBatchPdf() {
    const statusEl = document.getElementById('export-status');
    const withWatermark = Boolean(document.getElementById('chk-export-watermark')?.checked);
    await ExportEngine.generatePdfReport(
      this.getSelectedPhotos(),
      this.currentProject?.projectName,
      this.currentSubFolder?.subName,
      (msg) => { statusEl.textContent = msg; },
      withWatermark
    );
  },

  // ========================
  // UPLOAD FOTO DARI WEB (ADMIN)
  // ========================
  openWebUploadModal() {
    const modal = document.getElementById('web-upload-modal');
    if (!modal) return;
    const dl = document.getElementById('web-upload-project-list');
    if (dl) {
      dl.innerHTML = (this.allProjects || [])
        .map((p) => `<option value="${String(p.projectName || '').replace(/"/g, '&quot;')}"></option>`)
        .join('');
    }
    const projInput = document.getElementById('web-upload-project');
    if (projInput) {
      projInput.value = this.currentProject?.projectName || '';
    }
    const dateInput = document.getElementById('web-upload-date');
    const noteInput = document.getElementById('web-upload-note');
    if (this.currentSubFolder?.subName) {
      const m = String(this.currentSubFolder.subName).trim().match(/^(\d{2})-(\d{2})-(\d{4})(?:\s+(.+))?$/);
      if (m) {
        if (dateInput) dateInput.value = `${m[3]}-${m[2]}-${m[1]}`;
        if (noteInput) noteInput.value = (m[4] || '').trim();
      } else {
        if (noteInput) noteInput.value = String(this.currentSubFolder.subName).trim();
      }
    } else {
      if (dateInput && !dateInput.value) {
        const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
        dateInput.value = nowWib.toISOString().slice(0, 10);
      }
      if (noteInput) noteInput.value = '';
    }
    document.getElementById('web-upload-progress-wrap')?.classList.add('hidden');
    modal.classList.remove('hidden');
    this.pushHistoryState('modal');
  },

  closeWebUploadModal() {
    document.getElementById('web-upload-modal')?.classList.add('hidden');
  },

  fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx !== -1 ? res.slice(idx + 1) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  },

  async startWebUpload() {
    const projectName = (document.getElementById('web-upload-project')?.value || '').trim();
    const dateIso = (document.getElementById('web-upload-date')?.value || '').trim();
    const note = (document.getElementById('web-upload-note')?.value || '').trim();
    const filesInput = document.getElementById('web-upload-files');
    const files = Array.from(filesInput?.files || []);

    if (!projectName) {
      UiFeedback.toast('Nama proyek wajib diisi.', 'warning');
      return;
    }
    if (!files.length) {
      UiFeedback.toast('Pilih minimal 1 foto terlebih dahulu.', 'warning');
      return;
    }

    const dateDmy = dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso)
      ? dateIso.split('-').reverse().join('-')
      : '';
    const subFolderName = [dateDmy, note].filter(Boolean).join(' ').trim() || 'Upload Web';

    const btn = document.getElementById('btn-start-web-upload');
    const wrap = document.getElementById('web-upload-progress-wrap');
    const statusEl = document.getElementById('web-upload-status');
    const barEl = document.getElementById('web-upload-bar');

    if (btn) btn.disabled = true;
    wrap?.classList.remove('hidden');

    let okCount = 0;
    let skipCount = 0;
    let errMsg = '';

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const pct = Math.round((i / files.length) * 100);
      if (statusEl) statusEl.textContent = `⏳ Mengunggah ${i + 1}/${files.length}: ${f.name}...`;
      if (barEl) barEl.style.width = `${Math.max(5, pct)}%`;

      try {
        const base64Data = await this.fileToBase64(f);
        const res = await callGasApi('UPLOAD_PHOTO_RAW', {
          projectName,
          subFolderName,
          fileName: f.name,
          fileSize: f.size,
          mimeType: f.type || 'image/jpeg',
          base64Data,
          _silent: true
        });
        if (res.status === 'success') okCount++;
        else if (res.status === 'skipped_duplicate') skipCount++;
        else {
          errMsg = res.message || 'Gagal upload ke server.';
          break;
        }
      } catch (err) {
        errMsg = err?.message || 'Gangguan jaringan saat upload.';
        break;
      }
    }

    if (barEl) barEl.style.width = '100%';
    if (btn) btn.disabled = false;

    if (errMsg) {
      if (statusEl) statusEl.textContent = `⚠️ ${errMsg}`;
      await UiFeedback.alert(errMsg, 'Upload Terhenti');
    } else {
      const doneText = `✅ Selesai! ${okCount} foto masuk Cloud` + (skipCount ? ` (${skipCount} duplikat dilewati)` : '');
      if (statusEl) statusEl.textContent = doneText;
      if (filesInput) filesInput.value = '';
      if (document.getElementById('web-upload-note')) document.getElementById('web-upload-note').value = '';
      UiFeedback.toast(doneText, 'success');
      this.closeWebUploadModal();
      await this.loadProjects(false);
      await this.loadStorageStatus();
    }
  },

  // ========================
  // PETA LOKASI PROYEK (LEAFLET / OPENSTREETMAP)
  // ========================
  async openProjectMapModal() {
    if (typeof L === 'undefined') {
      UiFeedback.toast('Library peta Leaflet belum termuat.', 'warning');
      return;
    }
    const res = await callGasApi('LIST_PROJECTS_MAP', {});
    if (res.status !== 'success') {
      await UiFeedback.alert(res.message || 'Gagal memuat data peta proyek.', 'Peta Proyek');
      return;
    }
    const markers = res.projects || [];
    if (!markers.length) {
      UiFeedback.toast('Belum ada proyek yang memiliki foto ber-GPS.', 'warning');
      return;
    }
    document.getElementById('map-view-modal')?.classList.remove('hidden');
    this.pushHistoryState('modal');
    this.renderAllProjectsMap(markers);
  },

  renderAllProjectsMap(markers) {
    const subEl = document.getElementById('map-view-subtitle');
    if (subEl) subEl.textContent = `${markers.length} Proyek ber-GPS • Sentuh pin lalu klik Buka Proyek`;

    setTimeout(() => {
      if (this._leafletMap) {
        this._leafletMap.remove();
        this._leafletMap = null;
      }
      const map = L.map('photo-map-canvas');
      this._leafletMap = map;

      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(map);

      const bounds = [];
      const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      markers.forEach((m) => {
        const latlng = [m.gps.lat, m.gps.lng];
        bounds.push(latlng);
        const popupHtml = `
          <div style="min-width:185px">
            <div style="font-weight:700;font-size:13px;margin-bottom:4px">🏗️ ${esc(m.projectName)}</div>
            <div style="font-size:11px;color:#64748b;margin-bottom:8px">📂 ${m.subCount} folder • 📷 ${m.photoCount} foto</div>
            <button onclick="App.openProjectFromMap('${m.folderId}')" style="width:100%;padding:6px 10px;border-radius:8px;background:#f59e0b;color:#0f172a;font-weight:700;font-size:11px;border:none;cursor:pointer">📂 Buka Proyek</button>
          </div>
        `;
        const marker = L.marker(latlng).addTo(map).bindPopup(popupHtml);
        let closeTimer = null;
        const scheduleClose = () => {
          clearTimeout(closeTimer);
          closeTimer = setTimeout(() => marker.closePopup(), 250);
        };
        const cancelClose = () => clearTimeout(closeTimer);

        marker.on('mouseover', () => {
          cancelClose();
          marker.openPopup();
        });
        marker.on('mouseout', scheduleClose);
        marker.on('popupopen', (e) => {
          const el = e.popup?.getElement();
          if (!el) return;
          el.addEventListener('mouseenter', cancelClose);
          el.addEventListener('mouseleave', scheduleClose);
        });
      });

      if (bounds.length === 1) {
        map.setView(bounds[0], 15);
      } else {
        map.fitBounds(bounds, { padding: [44, 44] });
      }
      map.invalidateSize();
    }, 100);
  },

  openProjectFromMap(folderId) {
    this.closePhotoMapModal();
    this.selectProject(folderId, true);
  },

  closePhotoMapModal() {
    document.getElementById('map-view-modal')?.classList.add('hidden');
    if (this._leafletMap) {
      this._leafletMap.remove();
      this._leafletMap = null;
    }
  },

  onSplitCompare() {
    LightboxWorkstation.openSplitCompare(this.getSelectedPhotos());
  },

  async onMoveSelected() {
    const ids = Array.from(this.selectedIds);
    if (await AdminManager.moveFilesPrompt(ids, this.projects)) {
      this.selectedIds.clear();
      this.updateSelectionBar();
      await this.loadProjects(false);
      await this.loadPhotos();
    }
  },

  async onSoftDeleteSelected() {
    const ids = Array.from(this.selectedIds);
    if (await AdminManager.softDeleteFiles(ids)) {
      this.selectedIds.clear();
      this.updateSelectionBar();
      await this.loadProjects(false);
      await this.loadPhotos();
    }
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());
