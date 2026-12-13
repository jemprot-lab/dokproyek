/**
 * export-engine.js
 * Integrasi JSZip (Batch ZIP via GET_PHOTO_BLOB proxy), jsPDF (Laporan PDF 1-Klik), & WhatsApp Share.
 */

const ExportEngine = {
  loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  },

  async preparePhotoImage(base64Data, mimeType, photo, withWatermark, forceJpeg = false) {
    const safeMime = mimeType || 'image/jpeg';
    const rawDataUrl = `data:${safeMime};base64,${base64Data}`;
    const img = await this.loadImageElement(rawDataUrl);
    const isJpeg = /image\/jpe?g/i.test(safeMime);
    if (!withWatermark && (!forceJpeg || isJpeg)) {
      return { dataUrl: rawDataUrl, width: img.naturalWidth || 4, height: img.naturalHeight || 3 };
    }

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);

    if (withWatermark) {
      const lines = [];
      if (photo.takenTime) lines.push(`Waktu: ${photo.takenTime}`);
      if (photo.gps) lines.push(`GPS: ${photo.gps.lat.toFixed(5)}, ${photo.gps.lng.toFixed(5)}`);
      if (!lines.length) lines.push(photo.name || 'DokProyek');

      const fontSize = Math.max(14, Math.round(Math.min(canvas.width, canvas.height) * 0.024));
      const padX = Math.round(fontSize * 0.7);
      const padY = Math.round(fontSize * 0.5);
      const lineH = Math.round(fontSize * 1.35);
      ctx.font = `bold ${fontSize}px sans-serif`;

      const maxTextW = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const boxW = maxTextW + padX * 2;
      const boxH = lines.length * lineH + padY * 2;
      const margin = Math.round(fontSize * 0.8);
      const bx = margin;
      const by = canvas.height - boxH - margin;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.fillStyle = '#F8FAFC';
      ctx.textBaseline = 'top';
      lines.forEach((line, idx) => {
        ctx.fillText(line, bx + padX, by + padY + idx * lineH);
      });
    }

    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.92),
      width: canvas.width,
      height: canvas.height
    };
  },

  async downloadBatchJpg(selectedPhotos, onProgress, withWatermark = false) {
    if (!selectedPhotos.length) return;
    for (let i = 0; i < selectedPhotos.length; i++) {
      const p = selectedPhotos[i];
      if (onProgress) onProgress(`Mengunduh JPG ${i + 1}/${selectedPhotos.length}: ${p.name}...`);
      const res = await callGasApi('GET_PHOTO_BLOB', { fileId: p.id });
      if (res.status === 'success' && res.base64Data) {
        let blob;
        if (withWatermark) {
          const prepped = await this.preparePhotoImage(res.base64Data, res.mimeType, p, true);
          const respBlob = await fetch(prepped.dataUrl);
          blob = await respBlob.blob();
        } else {
          const byteChars = atob(res.base64Data);
          const byteNumbers = new Array(byteChars.length);
          for (let j = 0; j < byteChars.length; j++) {
            byteNumbers[j] = byteChars.charCodeAt(j);
          }
          blob = new Blob([new Uint8Array(byteNumbers)], { type: res.mimeType || 'image/jpeg' });
        }
        const a = document.createElement('a');
        const blobUrl = URL.createObjectURL(blob);
        a.href = blobUrl;
        a.download = res.fileName || p.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    if (onProgress) onProgress('');
  },

  async downloadBatchZip(selectedPhotos, projectName, subFolderName, onProgress, withWatermark = false) {
    if (!selectedPhotos.length) return;
    if (typeof JSZip === 'undefined') {
      alert('Library JSZip belum termuat.');
      return;
    }

    const zip = new JSZip();
    for (let i = 0; i < selectedPhotos.length; i++) {
      const p = selectedPhotos[i];
      if (onProgress) onProgress(`Mengunduh ${i + 1}/${selectedPhotos.length}: ${p.name}...`);
      const res = await callGasApi('GET_PHOTO_BLOB', { fileId: p.id });
      if (res.status === 'success' && res.base64Data) {
        if (withWatermark) {
          const prepped = await this.preparePhotoImage(res.base64Data, res.mimeType, p, true, true);
          const b64 = prepped.dataUrl.split(',')[1] || res.base64Data;
          zip.file(res.fileName || p.name, b64, { base64: true });
        } else {
          zip.file(res.fileName || p.name, res.base64Data, { base64: true });
        }
      }
    }

    if (onProgress) onProgress('Membungkus file .ZIP...');
    const blob = await zip.generateAsync({ type: 'blob' });
    const safeName = `${projectName || 'Proyek'}_${subFolderName || 'Foto'}.zip`.replace(/[^\w.-]+/g, '_');

    const a = document.createElement('a');
    const blobUrl = URL.createObjectURL(blob);
    a.href = blobUrl;
    a.download = safeName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    if (onProgress) onProgress('');
  },

  async generatePdfReport(selectedPhotos, projectName, subFolderName, onProgress, withWatermark = false) {
    if (!selectedPhotos.length) return;
    if (typeof window.jspdf === 'undefined') {
      alert('Library jsPDF belum termuat.');
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    // Kop Laporan
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, 210, 26, 'F');
    doc.setTextColor(245, 158, 11);
    doc.setFontSize(14);
    doc.text('LAPORAN DOKUMENTASI PROYEK KONSTRUKSI', 14, 11);
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(10);
    doc.text(`Proyek: ${projectName || '-'}  |  Progres: ${subFolderName || '-'}`, 14, 19);

    let y = 34;
    let col = 0;
    const boxW = 86;
    const boxH = 62;

    for (let i = 0; i < selectedPhotos.length; i++) {
      const p = selectedPhotos[i];
      if (onProgress) onProgress(`Menyusun PDF ${i + 1}/${selectedPhotos.length}...`);

      const res = await callGasApi('GET_PHOTO_BLOB', { fileId: p.id });
      if (res.status !== 'success') continue;

      const x = col === 0 ? 14 : 110;
      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(248, 250, 252);
      doc.rect(x, y, boxW, boxH, 'FD');

      try {
        const prepped = await this.preparePhotoImage(res.base64Data, res.mimeType, p, withWatermark, true);
        const ratio = prepped.width / Math.max(1, prepped.height);
        let drawW = boxW;
        let drawH = boxW / ratio;
        if (drawH > boxH) {
          drawH = boxH;
          drawW = boxH * ratio;
        }
        const offsetX = x + (boxW - drawW) / 2;
        const offsetY = y + (boxH - drawH) / 2;
        doc.addImage(prepped.dataUrl, 'JPEG', offsetX, offsetY, drawW, drawH);
      } catch {
        doc.rect(x, y, boxW, boxH);
      }

      doc.setTextColor(15, 23, 42);
      doc.setFontSize(8.5);
      doc.text(`${p.name}`, x, y + 67, { maxWidth: 86 });
      doc.setTextColor(100, 116, 139);
      doc.text(`Waktu: ${p.takenTime || '-'}`, x, y + 72);

      if (p.gps) {
        const mapsUrl = `https://maps.google.com/?q=${p.gps.lat},${p.gps.lng}`;
        doc.setTextColor(16, 185, 129);
        doc.textWithLink(`GPS: ${p.gps.lat.toFixed(5)}, ${p.gps.lng.toFixed(5)}`, x, y + 77, { url: mapsUrl });
      } else {
        doc.setTextColor(249, 115, 22);
        doc.text('GPS: Tidak tersedia', x, y + 77);
      }

      if (p.caption) {
        doc.setTextColor(51, 65, 85);
        doc.text(`Catatan: ${p.caption}`, x, y + 82, { maxWidth: 86 });
      }

      col++;
      if (col === 2) {
        col = 0;
        y += 96;
        if (y + 88 > 280 && i < selectedPhotos.length - 1) {
          doc.addPage();
          y = 18;
        }
      }
    }

    // Footer Tanggal Cetak & Nomor Halaman di setiap halaman
    const totalPages = doc.internal.getNumberOfPages();
    const printedAt = new Date().toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    for (let pg = 1; pg <= totalPages; pg++) {
      doc.setPage(pg);
      doc.setDrawColor(226, 232, 240);
      doc.line(14, 285, 196, 285);
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`Dicetak: ${printedAt} WIB • DokProyek`, 14, 290);
      doc.text(`Halaman ${pg} / ${totalPages}`, 196, 290, { align: 'right' });
    }

    const pdfName = `Laporan_${projectName || 'Proyek'}_${subFolderName || 'Foto'}.pdf`.replace(/[^\w.-]+/g, '_');
    doc.save(pdfName);
    if (onProgress) onProgress('');
  },

  shareToWhatsApp(messageText) {
    if (typeof UiFeedback !== 'undefined') {
      UiFeedback.showWaShareModal(messageText);
    } else {
      const url = `https://web.whatsapp.com/send?text=${encodeURIComponent(messageText)}`;
      window.open(url, '_blank');
    }
  }
};
