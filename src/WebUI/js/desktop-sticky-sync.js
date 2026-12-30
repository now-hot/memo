/* 桌面便利贴协同模块：负责与 DesktopNoteForm 的增量同步与多便签状态管理 */
'use strict';

const DesktopStickySync = (function () {
  function create(ctx) {
    let desktopNoteRequest = 0;
    let desktopSent = null;
    let desktopAckSeq = 0;
    let pendingDesktopSave = null;
    let desktopMigration = null;

    // The Store owns the debounce and the disk write. Only acknowledge the latest
    // edit after that write finishes; retain a failed edit for an explicit retry.
    window.addEventListener('memo:save-status', ({ detail }) => {
      if (!pendingDesktopSave || !detail || !['saved', 'error'].includes(detail.status)) return;
      const saved = detail.status === 'saved';
      Bridge.call('setDesktopNoteStatus', { ...pendingDesktopSave, saved }).catch(() => { });
      if (saved) pendingDesktopSave = null;
    });

    function getDesktopNote() {
      const note = Store.getNote(Store.settings.desktopNoteId);
      return note && !note.deletedAt ? note : null;
    }

    function desktopBlockReason(note) {
      if (note.locked || Store.isFolderProtected(note.folderId)) return '加密的备忘录不会显示在桌面';
      return '';
    }

    function getDesktopStickyIds() {
      const raw = Array.isArray(Store.settings.desktopStickyIds) ? Store.settings.desktopStickyIds : [];
      const seen = new Set();
      const out = [];
      for (const id of raw) {
        const n = Store.getNote(id);
        if (n && !n.deletedAt && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      const active = getDesktopNote();
      if (active && !seen.has(active.id)) out.unshift(active.id);
      return out;
    }

    function getDesktopStickySet() {
      return new Set(getDesktopStickyIds());
    }

    function isDesktopStickyNote(note, cachedSet) {
      if (!note || note.deletedAt || desktopBlockReason(note)) return false;
      if (Store.settings.desktopNoteId === note.id) return true;
      return cachedSet ? cachedSet.has(note.id) : getDesktopStickySet().has(note.id);
    }

    function addDesktopStickyId(id) {
      if (!id) return;
      const list = getDesktopStickyIds().filter(x => x !== id);
      list.unshift(id);
      Store.settings.desktopStickyIds = list.slice(0, 20);
    }

    function removeDesktopStickyId(id) {
      const list = getDesktopStickyIds().filter(x => x !== id);
      Store.settings.desktopStickyIds = list;
      if (Store.settings.desktopNoteId === id) {
        Store.settings.desktopNoteId = list[0] || null;
      }
    }

    function buildDesktopNotesIndex() {
      const stickySet = getDesktopStickySet();
      const unlocked = Store.data.notes.filter(n => !n.deletedAt && !desktopBlockReason(n));
      unlocked.sort((a, b) => {
        const ap = stickySet.has(a.id) ? 1 : 0;
        const bp = stickySet.has(b.id) ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return (b.modified || 0) - (a.modified || 0);
      });
      return unlocked.slice(0, 500).map(n => {
        const folder = Store.getFolder(n.folderId);
        return {
          id: n.id,
          title: n.title || '新备忘录',
          preview: n.preview || '无附加文本',
          folderName: folder ? folder.name : '',
          color: n.stickyColor || 'auto',
          pinned: stickySet.has(n.id),
          todoDone: Number(n.todoDone) || 0,
          todoTotal: Number(n.todoTotal) || 0,
          modified: n.modified || 0,
        };
      });
    }

    async function syncDesktopNote(enabled = Store.settings.desktopNoteEnabled === true) {
      if (!Bridge.isWV2) return;
      const request = ++desktopNoteRequest;
      let actual = enabled, error, legacyDraft = null;
      try {
        const result = await Bridge.call('setDesktopNote', {
          enabled,
          pinned: Store.settings.desktopStickyPinned === true,
        });
        if (result && typeof result.enabled === 'boolean') actual = result.enabled;
        error = result && result.error;
        legacyDraft = result && result.legacyDraft;
      } catch (e) {
        actual = Store.settings.desktopNoteEnabled;
        error = e.message;
      }
      if (request !== desktopNoteRequest) return;
      if (actual !== Store.settings.desktopNoteEnabled) {
        Store.settings.desktopNoteEnabled = actual;
        Store.save();
      }
      if (actual !== enabled) {
        for (const control of $$('input[name="desktopNoteEnabled"]')) control.checked = actual;
      }
      if (error) UI.toast('桌面便利贴设置失败：' + error);
      if (!actual) return;
      desktopSent = null;
      try {
        if (typeof legacyDraft === 'string') await migrateDesktopDraft(legacyDraft);
      } catch (e) {
        UI.toast('旧版便利贴迁移失败，原文件已保留：' + e.message);
      }
      pushDesktopNote(null, true);
    }

    function pinNoteToDesktop(note, removeId) {
      if (note) {
        if (desktopBlockReason(note)) { UI.toast(desktopBlockReason(note)); return; }
        Store.settings.desktopNoteId = note.id;
        addDesktopStickyId(note.id);
      } else {
        const targetId = removeId || Store.settings.desktopNoteId;
        if (targetId) removeDesktopStickyId(targetId);
      }
      Store.save();
      if (note && Store.settings.desktopNoteEnabled !== true) {
        Store.settings.desktopNoteEnabled = true;
        syncDesktopNote(true);
      } else {
        pushDesktopNote(null, true);
      }
      ctx.renderNoteList();
      ctx.renderNoteSelectionClasses();
      ctx.updateToolbarDisabledState();
      UI.toast(note ? '已钉到桌面便利贴' : '已取消钉到桌面');
    }

    // includeIndex=false sends only the active sticky payload during typing, avoiding sorting/serializing 60 notes per keystroke.
    function pushDesktopNote(ackSeq, includeIndex = true) {
      if (!Bridge.isWV2 || Store.settings.desktopNoteEnabled !== true) return;
      const note = getDesktopNote();
      const sealed = Store.isFolderSealed('notes');
      const pinnedOnTop = Store.settings.desktopStickyPinned === true;
      let notePayload;
      let activeColor = Store.settings.desktopPendingColor || 'auto';
      let todoPending = 0;

      if (!note) {
        notePayload = {
          id: null,
          title: '桌面便利贴',
          html: '',
          color: activeColor,
          editable: !sealed,
          lockedBlocked: sealed,
          hint: sealed ? '“备忘录”文件夹已锁定，请先在主窗口解锁' : '',
          ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
        };
      } else if (desktopBlockReason(note)) {
        notePayload = {
          id: note.id,
          title: '桌面便利贴',
          html: '',
          color: note.stickyColor || 'auto',
          editable: false,
          lockedBlocked: true,
          hint: desktopBlockReason(note),
          ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
        };
      } else {
        activeColor = note.stickyColor || 'auto';
        const total = Number(note.todoTotal) || 0;
        const done = Number(note.todoDone) || 0;
        todoPending = Math.max(0, total - done);
        notePayload = {
          id: note.id,
          title: note.title || '新备忘录',
          html: note.html || '',
          color: activeColor,
          editable: true,
          lockedBlocked: false,
          hint: '',
          ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
        };
      }

      const state = {
        type: 'state',
        note: notePayload,
        pinned: pinnedOnTop,
        sealed,
        autoSortChecklist: Store.settings.autoSortChecklist !== false,
      };
      if (includeIndex) state.notes = buildDesktopNotesIndex();
      const stateJson = JSON.stringify(state);
      if (stateJson === desktopSent) return;
      desktopSent = stateJson;
      Bridge.call('setDesktopNoteState', {
        stateJson,
        color: activeColor,
        todoPending,
        pinned: pinnedOnTop,
        title: notePayload.title || '',
      }).catch(() => { desktopSent = null; });
    }

    async function handleDesktopNoteAction(msg) {
      const type = msg && msg.type;
      if (type === 'editHtml') {
        await handleDesktopNoteEdit(msg);
      } else if (type === 'requestNotesIndex') {
        desktopSent = null;
        pushDesktopNote(null, true);
      } else if (type === 'selectNote') {
        const target = msg.noteId ? Store.getNote(msg.noteId) : null;
        if (!target || target.deletedAt || desktopBlockReason(target)) { pushDesktopNote(null, true); return; }
        desktopAckSeq = 0;
        Store.settings.desktopNoteId = target.id;
        addDesktopStickyId(target.id);
        Store.save();
        ctx.renderNoteList();
        ctx.renderNoteSelectionClasses();
        ctx.updateToolbarDisabledState();
        pushDesktopNote(null, true);
      } else if (type === 'createNote') {
        if (Store.isFolderSealed('notes')) {
          await Bridge.call('showMainWindow');
          if (!(await ctx.ensureUnlockedSession())) { pushDesktopNote(null, true); return; }
        }
        desktopAckSeq = 0;
        const note = Store.createNote('notes', '<div><br></div>');
        note.stickyColor = String(msg.color || Store.settings.desktopPendingColor || 'auto');
        Store.settings.desktopNoteId = note.id;
        addDesktopStickyId(note.id);
        Store.save();
        ctx.renderAll(false);
        pushDesktopNote(null, true);
      } else if (type === 'unpinNote') {
        if (msg.noteId) {
          removeDesktopStickyId(msg.noteId);
          Store.save();
          ctx.renderNoteList();
          ctx.renderNoteSelectionClasses();
          ctx.updateToolbarDisabledState();
          pushDesktopNote(null, true);
        }
      } else if (type === 'setColor') {
        const color = String(msg.color || 'auto');
        const target = msg.noteId ? Store.getNote(msg.noteId) : getDesktopNote();
        if (target && !target.deletedAt) {
          target.stickyColor = color;
          Store.save();
        } else {
          Store.settings.desktopPendingColor = color;
          Store.save();
        }
        pushDesktopNote(null, true);
      } else if (type === 'togglePinOnTop') {
        Store.settings.desktopStickyPinned = !!msg.pinned;
        Store.save();
        pushDesktopNote(null, false);
      } else if (type === 'pasteImage') {
        const reqId = String(msg.reqId || '');
        const target = msg.noteId ? Store.getNote(msg.noteId) : getDesktopNote();
        const folderId = target ? target.folderId : 'notes';
        try {
          if (!msg.base64) throw new Error('图片数据为空');
          if (Store.isFolderSealed(folderId)) throw new Error('目标文件夹已锁定');
          const res = await Bridge.call('saveMedia', {
            base64: String(msg.base64),
            ext: String(msg.ext || 'png'),
            privateMedia: Store.isFolderProtected(folderId),
          });
          await Bridge.call('postDesktopNoteMessage', {
            messageJson: JSON.stringify({ type: 'imageSaved', reqId, url: res.url, fileName: res.fileName }),
          });
        } catch (e) {
          Bridge.call('postDesktopNoteMessage', {
            messageJson: JSON.stringify({ type: 'imageSaved', reqId, error: e && e.message ? e.message : '图片保存失败' }),
          }).catch(() => { });
        }
      } else if (type === 'copyImage') {
        const reqId = String(msg.reqId || '');
        const postToast = (message) => Bridge.call('postDesktopNoteMessage', {
          messageJson: JSON.stringify({ type: 'toast', message }),
        }).catch(() => { });
        const postCopyResult = (ok) => {
          if (!reqId) return;
          Bridge.call('postDesktopNoteMessage', {
            messageJson: JSON.stringify({ type: 'copyImageResult', reqId, ok: !!ok }),
          }).catch(() => { });
        };
        try {
          const res = await Bridge.call('copyMediaImage', { fileName: String(msg.fileName || ''), base64: String(msg.base64 || '') });
          const copied = !!(res && res.copied);
          postCopyResult(copied);
          postToast(copied ? '已复制图片到剪贴板' : '复制图片失败');
        } catch (e) {
          postCopyResult(false);
          postToast('复制图片失败：' + (e && e.message ? e.message : '未知错误'));
        }
      } else if (type === 'saveMediaAs') {
        const postToast = (message) => Bridge.call('postDesktopNoteMessage', {
          messageJson: JSON.stringify({ type: 'toast', message }),
        }).catch(() => { });
        try {
          const res = await Bridge.call('saveMediaAs', { fileName: String(msg.fileName || ''), name: String(msg.name || ''), base64: String(msg.base64 || '') });
          if (res && res.saved) postToast('已保存至本机');
        } catch (e) {
          postToast('另存为失败：' + (e && e.message ? e.message : '未知错误'));
        }
      } else if (type === 'openMediaFile' || type === 'revealMediaFile') {
        const postToast = (message) => Bridge.call('postDesktopNoteMessage', {
          messageJson: JSON.stringify({ type: 'toast', message }),
        }).catch(() => { });
        try {
          await Bridge.call(type, { fileName: String(msg.fileName || ''), name: String(msg.name || '') });
        } catch (e) {
          postToast('打开附件失败：' + (e && e.message ? e.message : '未知错误'));
        }
      } else if (type === 'open') {
        const targetId = msg.noteId || Store.settings.desktopNoteId;
        const note = targetId ? Store.getNote(targetId) : getDesktopNote();
        if (note && !note.deletedAt) {
          ctx.openNoteById(note.id);
          if (note.locked && !Store.isUnlockedSession()) $('#lock-pw').focus();
        } else {
          UI.toast('桌面便利贴还没有内容');
        }
      }
    }

    async function handleDesktopNoteEdit(msg) {
      const html = String(msg.html || '<div><br></div>');
      const seq = typeof msg.seq === 'number' ? msg.seq : 0;
      let note = msg.noteId ? Store.getNote(msg.noteId) : getDesktopNote();
      pendingDesktopSave = null;
      // 被锁定、已删除或目录已封存时这次编辑无法写入。仍确认这个序号，
      // 否则便利贴会一直带着未确认编号，导致每次退出都被拒绝。
      if ((msg.noteId && !note) || (note && (note.deletedAt || desktopBlockReason(note)))) {
        desktopAckSeq = seq;
        pushDesktopNote(null, true);
        return;
      }

      let created = false;
      try {
        if (!note) {
          if (Store.isFolderSealed('notes')) { desktopAckSeq = seq; pushDesktopNote(null, true); return; }
          if (!htmlToText(html).trim() && !/<img\b/i.test(html)) {
            desktopAckSeq = seq;
            pushDesktopNote(seq, false);
            return;
          }
          note = Store.createNote('notes', html);
          note.stickyColor = Store.settings.desktopPendingColor || 'auto';
          Store.settings.desktopNoteId = note.id;
          addDesktopStickyId(note.id);
          created = true;
        } else {
          await Store.updateNoteHtml(note, html, true);
        }
      } catch (e) {
        await Bridge.call('setDesktopNoteStatus', { saved: false, seq, noteId: msg.noteId || null }).catch(() => { });
        return;
      }

      pendingDesktopSave = { seq, noteId: note.id };
      desktopAckSeq = seq;
      if (created) {
        ctx.renderNoteList();
        ctx.renderNoteSelectionClasses();
        ctx.updateToolbarDisabledState();
      } else {
        ctx.refreshNoteRowInList(note);
      }
      if (Editor.currentNoteId === note.id) {
        if (Editor.syncExternalHtml) Editor.syncExternalHtml(note, html);
        else if (Editor.getCleanHtml() !== html) ctx.openEditorForSelection();
      }
      // Only include full 60-note index when a brand-new note was created; regular edits send lightweight ack.
      if (created || seq > 0) pushDesktopNote(seq, created);
    }

    function migrateDesktopDraft(text) {
      if (!desktopMigration) desktopMigration = (async () => {
        if (text.trim()) {
          if (Store.isFolderSealed('notes')) return;
          const note = Store.createNote('notes', textToHtml(text));
          note.stickyColor = 'auto';
          if (!getDesktopNote()) Store.settings.desktopNoteId = note.id;
          addDesktopStickyId(note.id);
          await Store.flushForUpdate();
          ctx.renderAll(false);
        }
        await Bridge.call('retireDesktopDraft');
      })().finally(() => { desktopMigration = null; });
      return desktopMigration;
    }

    return {
      get acknowledgedEdit() { return desktopAckSeq; },
      syncDesktopNote,
      getDesktopNote,
      getDesktopStickyIds,
      getDesktopStickySet,
      isDesktopStickyNote,
      desktopBlockReason,
      pinNoteToDesktop,
      pushDesktopNote,
      handleDesktopNoteAction,
    };
  }

  return { create };
})();
