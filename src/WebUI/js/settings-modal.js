/* 设置弹窗与密码管理（支持快捷键冲突状态反馈、孤儿附件清理与软件更新） */
'use strict';

const SettingsModal = (function () {
  function create(ctx) {
    const softwareUpdate = { version: '', downloaded: false, busy: false, status: '', refresh: null };

    async function openChangePasswordModal() {
      const oldInp = h('input', { class: 'modal-input', type: 'password', placeholder: '当前密码' });
      const new1 = h('input', { class: 'modal-input', type: 'password', placeholder: '新密码' });
      const new2 = h('input', { class: 'modal-input', type: 'password', placeholder: '验证新密码' });
      const hintInp = h('input', { class: 'modal-input', type: 'text', value: Store.getPasswordHint(), placeholder: '新密码提示（选填）' });
      const body = h('div', { class: 'form-grid' }, oldInp, new1, new2, hintInp);
      const res = await UI.modal({
        icon: 'key',
        title: '更改备忘录密码',
        body,
        buttons: [{ label: '取消', value: null }, { label: '更改密码', primary: true, value: () => ({ oldPw: oldInp.value, new1: new1.value, new2: new2.value, hint: hintInp.value.trim() }) }],
        validate: async v => {
          if (!v.oldPw || !v.new1) return '请填写完整密码';
          if (v.new1 !== v.new2) return '两次输入的新密码不一致';
          try {
            v.warning = (await Store.changePassword(v.oldPw, v.new1, v.hint)).warning;
            return null;
          } catch (e) {
            if (e.code === 'PASSWORD_INVALID') {
              oldInp.focus();
              oldInp.select();
            }
            return e.message || '更改密码失败，请重试';
          }
        },
      });
      if (res && res.warning) UI.toast(res.warning, { type: 'error' });
      else if (res) UI.toast('密码已成功更新');
    }

    async function open() {
      if ($('.settings-sheet:not([inert])')) return;
      const s = Store.settings;
      const mkSel = (opts, cur) => {
        const sel = h('select');
        opts.forEach(([v, t]) => sel.appendChild(h('option', { value: v, text: t })));
        sel.value = String(cur);
        return sel;
      };

      const STYLE_PRESETS = [
        { id: 'pure-white', name: '纯净雪白', desc: '纯白极简界面' },
        { id: 'warm-paper', name: '素雅浅白', desc: '柔和浅白纸感' },
        { id: 'stationery', name: '手账纸韵', desc: '奶油米白手账' },
        { id: 'sage',       name: '鼠尾草林', desc: '鼠尾草绿森系' },
      ];
      const ACCENT_PRESETS = [
        { id: 'sage',       name: '鼠尾草绿', swatch: '#859483' },
        { id: 'sand',       name: '暖沙黄',   swatch: '#E5C27D' },
        { id: 'terracotta', name: '赤陶橘',   swatch: '#C85A3B' },
        { id: 'slate',      name: '雾凇蓝',   swatch: '#6E8594' },
      ];

      const themeChoices = h('fieldset', { class: 'theme-choices' }, h('legend', { text: '外观模式' }));
      for (const [value, name] of [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']]) {
        const input = h('input', { type: 'radio', name: 'settings-theme', value });
        input.checked = value === (s.theme || 'system');
        input.onchange = () => applySettings(false);
        const sample = h('span', { class: 'theme-sample sample-' + value, 'aria-hidden': 'true' },
          h('span', { class: 'sample-sidebar' }), h('span', { class: 'sample-list' }), h('span', { class: 'sample-page' }));
        themeChoices.appendChild(h('label', { class: 'theme-choice' }, input, sample, h('span', { text: name })));
      }

      const currentStyle = STYLE_PRESETS.some(p => p.id === s.themeStyle) ? s.themeStyle : 'pure-white';
      const styleChoices = h('fieldset', { class: 'style-choices' }, h('legend', { text: '主题风格' }));
      for (const preset of STYLE_PRESETS) {
        const input = h('input', { type: 'radio', name: 'settings-style', value: preset.id });
        input.checked = preset.id === currentStyle;
        input.onchange = () => applySettings(false);
        const swatches = h('span', { class: 'style-swatches style-sw-' + preset.id, 'aria-hidden': 'true' },
          h('span'), h('span'), h('span'));
        const card = h('span', { class: 'style-card' },
          swatches,
          h('span', { class: 'style-name', text: preset.name }),
          h('span', { class: 'style-desc', text: preset.desc }));
        styleChoices.appendChild(h('label', { class: 'style-choice' }, input, card));
      }

      const currentAccent = ACCENT_PRESETS.some(p => p.id === s.accentColor) ? s.accentColor : 'sage';
      const accentChoices = h('fieldset', { class: 'accent-choices' }, h('legend', { text: '强调色' }));
      const accentGrid = h('div', { class: 'accent-grid' });
      for (const acc of ACCENT_PRESETS) {
        const input = h('input', { type: 'radio', name: 'settings-accent', value: acc.id });
        input.checked = acc.id === currentAccent;
        input.onchange = () => applySettings(false);
        accentGrid.appendChild(h('label', { class: 'accent-choice' },
          input,
          h('span', { class: 'accent-dot', style: { background: acc.swatch }, 'aria-hidden': 'true' }),
          h('span', { text: acc.name })));
      }
      accentChoices.appendChild(accentGrid);
      const sortSel = mkSel([['edited', '编辑日期'], ['created', '创建日期'], ['title', '标题']], s.sortBy);
      const startSel = mkSel([['h1', '标题'], ['h2', '小标题'], ['h3', '副标题'], ['div', '正文']], s.newNoteStart);
      const fontSizeSel = mkSel([
        ['13.5', '偏小 (13.5px)'],
        ['14.5', '紧凑 (14.5px)'],
        ['15.5', '标准 (15.5px)'],
        ['17', '舒适 (17px)'],
        ['18.5', '大字 (18.5px)'],
        ['20', '超大 (20px)'],
      ], String(s.editorFontSize || 15.5));
      const widthSel = mkSel([
        ['standard', '标准页宽 (780px)'],
        ['wide', '宽屏页宽 (1040px)'],
        ['full', '全宽铺满'],
      ], s.editorWidth || 'standard');
      const groupSel = h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', checked: !!s.groupByDate });
      const checkSortSel = h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', checked: !!s.autoSortChecklist });
      const paperSel = mkSel(ctx.paperOptions.map(p => [p.id, p.label]), s.defaultPaper || 'none');
      const mathSel = mkSel([['suggest', '显示填入建议 (Tab)'], ['insert', '输入 = 后自动插入'], ['off', '关闭']], s.mathMode || 'suggest');
      const traySel = mkSel([['true', '最小化到系统托盘'], ['false', '退出应用']], String(s.closeToTray !== false));
      const desktopSwitch = h('input', { type: 'checkbox', role: 'switch', name: 'desktopNoteEnabled', class: 'settings-switch', checked: s.desktopNoteEnabled === true });
      const hkSel = mkSel([
        ['ctrl+alt+n', 'Ctrl + Alt + N（默认）'],
        ['win+alt+n', 'Win + Alt + N'],
        ['ctrl+shift+space', 'Ctrl + Shift + Space'],
        ['alt+q', 'Alt + Q'],
        ['off', '关闭全局快捷键'],
      ], s.quickNoteHotkey || 'ctrl+alt+n');
      const hkStatus = h('p', { class: 'settings-detail', hidden: true });
      const refreshHotkeyStatus = () => {
        const st = ctx.getHotkeyStatus();
        if (Bridge.isWV2 && hkSel.value !== 'off' && st && st.active === false) {
          hkStatus.textContent = '当前快捷键已被系统或其他应用占用，请切换其他组合键。';
          hkStatus.style.color = 'var(--danger)';
          hkStatus.hidden = false;
        } else {
          hkStatus.hidden = true;
        }
      };
      refreshHotkeyStatus();

      const lockTimeSel = mkSel([['0', '仅关闭软件时'], ['5', '闲置 5 分钟后'], ['15', '闲置 15 分钟后'], ['30', '闲置 30 分钟后']], String(s.autoLockMinutes || 0));

      const pwBtn = h('button', {
        class: 'pill-btn',
        text: Store.hasPassword() ? '更改密码…' : '设置密码…',
        onclick: async () => {
          if (!Store.hasPassword()) {
            await ctx.promptCreatePassword();
            pwBtn.textContent = Store.hasPassword() ? '更改密码…' : '设置密码…';
          } else {
            await openChangePasswordModal();
          }
        },
      });

      const pathLabel = h('div', { class: 'settings-detail settings-path', text: Store.dataPath || '本机目录' });
      const folderBtn = h('button', { class: 'pill-btn', text: '打开文件夹', onclick: () => Bridge.call('openDataFolder') });
      const changeFolderBtn = h('button', {
        class: 'pill-btn', text: '更改位置…',
        onclick: async () => {
          changeFolderBtn.disabled = true;
          try {
            await Editor.finishTransfers();
            await Store.flushForUpdate();
            const r = await Bridge.call('changeDataFolder');
            if (r && r.changed && r.dataPath) {
              Store.setDataPath(r.dataPath);
              ctx.syncDesktopNote();
              pathLabel.textContent = r.dataPath;
              UI.toast('数据存储路径已迁移并生效');
            }
          } catch (e) {
            UI.toast('更改存储位置失败：' + e.message);
          } finally {
            changeFolderBtn.disabled = false;
          }
        },
      });

      const cleanupBtn = h('button', {
        class: 'pill-btn', text: '清理未引用附件',
        hidden: !Bridge.isWV2,
        onclick: async () => {
          cleanupBtn.disabled = true;
          try {
            const res = await Store.cleanupOrphanMedia(true);
            const cnt = Number(res && res.deletedCount) || 0;
            const freed = Number(res && res.freedBytes) || 0;
            UI.toast(cnt > 0 ? ('已清理 ' + cnt + ' 个孤儿附件，释放 ' + fmtBytes(freed)) : '没有需要清理的冗余附件');
          } catch (e) {
            UI.toast(e.message);
          } finally {
            cleanupBtn.disabled = false;
          }
        },
      });

      const updateBtn = h('button', { class: 'pill-btn', type: 'button' });
      const updateStatus = h('div', { role: 'status', class: 'settings-detail' });
      let handingOff = false;
      const refreshUpdate = () => {
        updateBtn.disabled = softwareUpdate.busy || !Bridge.isWV2;
        updateBtn.textContent = softwareUpdate.downloaded ? '保存并重启更新' :
          softwareUpdate.version ? '下载 v' + softwareUpdate.version : '检查更新';
        updateStatus.textContent = Bridge.isWV2 ? softwareUpdate.status : '请在 Windows 桌面版中检查更新。';
        updateStatus.hidden = !updateStatus.textContent;
      };
      softwareUpdate.refresh = refreshUpdate;
      refreshUpdate();
      updateBtn.onclick = async () => {
        if (softwareUpdate.busy || !Bridge.isWV2) return;
        softwareUpdate.busy = true;
        const step = softwareUpdate.downloaded ? 'install' : softwareUpdate.version ? 'download' : 'check';
        const messages = { check: '正在检查 GitHub 上的最新版本…', download: '正在下载安装包并校验…', install: '正在保存笔记和设置…' };
        softwareUpdate.status = messages[step];
        refreshUpdate();
        let started = false;
        try {
          if (step === 'check') {
            const release = await Bridge.call('checkUpdate');
            softwareUpdate.version = release.available ? release.version : '';
            softwareUpdate.status = release.available ? '发现新版本 v' + release.version + '。' : '当前已是最新版本。';
          } else if (step === 'download') {
            await Bridge.call('downloadUpdate');
            softwareUpdate.downloaded = true;
            softwareUpdate.status = 'v' + softwareUpdate.version + ' 已就绪。重启后将继续使用当前笔记目录。';
          } else {
            handingOff = true;
            $('#app').inert = true;
            body.inert = true;
            await applySettings(false);
            const savedSequence = ctx.getQuickNoteSequence();
            await Editor.finishTransfers();
            await Store.flushForUpdate();
            softwareUpdate.status = '已保存，正在启动更新…';
            refreshUpdate();
            const result = await Bridge.call('installUpdate', { quickNoteSequence: savedSequence });
            if (result && result.downloadRequired) {
              softwareUpdate.downloaded = false;
              softwareUpdate.status = '安装包已失效，请重新下载。';
            } else {
              started = true;
            }
          }
        } catch (e) {
          softwareUpdate.status = '更新未完成：' + e.message;
        } finally {
          if (handingOff) $('#app').inert = started;
          handingOff = started;
          body.inert = started;
          softwareUpdate.busy = started;
          if (softwareUpdate.refresh) softwareUpdate.refresh();
        }
      };

      function row(label, control) {
        if (control.matches('select, input')) {
          control.id = uid();
          return h('div', { class: 'settings-row' }, h('label', { for: control.id, text: label }), control);
        }
        return h('div', { class: 'settings-row' }, h('span', { text: label }), control);
      }
      function group(title, ...rows) {
        return h('section', { class: 'settings-group' }, h('h3', { text: title }), h('div', { class: 'settings-rows' }, rows));
      }
      const aboutBrand = h('div', { class: 'about-brand' },
        h('img', { class: 'about-icon', src: 'assets/memo-icon.svg', alt: '备忘录应用图标' }),
        h('div', { class: 'about-info' },
          h('div', { class: 'about-name', text: 'Memo for Windows' }),
          h('div', { class: 'about-sub', text: '本地备忘录与桌面便利贴 · 无需账号，可离线使用' })));

      const categories = [
        ['appearance', '外观', 'appearance', [themeChoices, styleChoices, accentChoices, group('笔记列表', row('排序方式', sortSel), row('按日期分组', groupSel))]],
        ['editor', '编辑', 'compose', [
          group('文档尺寸与排版', row('正文字号', fontSizeSel), row('页面宽度', widthSel)),
          group('新建笔记', row('起始段落样式', startSel), row('信纸背景', paperSel)),
          group('编辑工具', row('已勾选项目移到底部', checkSortSel), row('数学计算结果', mathSel)),
        ]],
        ['quick', '快速备忘录', 'bolt', [
          group('窗口与快捷键', row('关闭窗口时', traySel), row('呼出快速备忘录', hkSel), hkStatus),
          Bridge.isWV2 ? group('桌面便利贴', row('启用桌面便利贴', desktopSwitch),
            h('p', { class: 'settings-detail', text: '常驻屏幕边缘的紧凑把手，点击即可展开编辑，切回其他窗口或按 Esc 自动收起；支持多便签切换、颜色主题、悬浮置顶与自由缩放。' })) : null,
        ]],
        ['privacy', '隐私与存储', 'lock', [
          group('密码保护', row('备忘录与文件夹密码', pwBtn), row('自动上锁', lockTimeSel)),
          group('数据目录', pathLabel, h('div', { class: 'settings-actions' }, folderBtn, changeFolderBtn, cleanupBtn),
            h('p', { class: 'settings-detail', text: '笔记和附件保存在此目录。备份时请先退出应用，再复制整个目录。' })),
          Bridge.isWV2 ? group('网络访问',
            h('p', { class: 'settings-detail', text: '记录和搜索可离线完成。生成网页预览会访问对应网址，检查和下载更新会访问 GitHub。' })) : null,
        ]],
        ['updates', '软件更新', 'download', [group('关于与更新', aboutBrand, row(Store.appVersion ? '当前版本 v' + Store.appVersion : '浏览器预览', updateBtn), updateStatus)]],
      ];

      const tabs = h('div', { class: 'settings-tabs', role: 'tablist', 'aria-label': '设置类别', 'aria-orientation': 'vertical' });
      const narrowSettings = window.matchMedia('(max-width: 600px)');
      const syncOrientation = () => tabs.setAttribute('aria-orientation', narrowSettings.matches ? 'horizontal' : 'vertical');
      syncOrientation();
      narrowSettings.addEventListener('change', syncOrientation);
      const content = h('div', { class: 'settings-content' });
      const body = h('div', { class: 'settings-layout' },
        h('div', { class: 'settings-aside' }, h('h1', { text: '设置' }), tabs), content);
      function showTab(index) {
        Array.from(tabs.children).forEach((tab, i) => {
          tab.setAttribute('aria-selected', String(i === index));
          tab.tabIndex = i === index ? 0 : -1;
          content.children[i].hidden = i !== index;
        });
        content.scrollTop = 0;
      }
      categories.forEach(([id, name, symbol, groups], index) => {
        const tabId = 'settings-tab-' + id, panelId = 'settings-panel-' + id;
        const tab = h('button', { id: tabId, type: 'button', role: 'tab', 'aria-controls': panelId, onclick: () => showTab(index) },
          h('span', { class: 'settings-symbol symbol-' + id, html: icon(symbol) }), h('span', { text: name }));
        tabs.appendChild(tab);
        content.appendChild(h('section', { id: panelId, role: 'tabpanel', 'aria-labelledby': tabId, class: 'settings-panel' }, h('h2', { text: name }), groups));
      });
      showTab(0);
      tabs.onkeydown = e => {
        const from = Array.from(tabs.children).indexOf(e.target);
        if (from < 0) return;
        const last = categories.length - 1;
        const next = { ArrowUp: (from + last) % categories.length, ArrowDown: (from + 1) % categories.length,
          ArrowLeft: (from + last) % categories.length, ArrowRight: (from + 1) % categories.length, Home: 0, End: last }[e.key];
        if (next == null) return;
        e.preventDefault();
        showTab(next);
        tabs.children[next].focus();
      };

      for (const ctrl of [sortSel, groupSel]) ctrl.addEventListener('change', () => applySettings(true));
      for (const ctrl of [fontSizeSel, widthSel, startSel, checkSortSel, paperSel, mathSel, traySel, hkSel, lockTimeSel]) {
        ctrl.addEventListener('change', () => applySettings(false, ctrl === hkSel));
      }
      desktopSwitch.addEventListener('change', () => {
        if (Bridge.isWV2) ctx.syncDesktopNote(desktopSwitch.checked);
      });

      await UI.modal({
        cls: 'settings-sheet',
        ariaLabel: '备忘录设置',
        initialFocus: tabs.firstElementChild,
        body,
        canClose: () => !handingOff,
        buttons: [{ label: '完成', primary: true, value: true }],
      });
      narrowSettings.removeEventListener('change', syncOrientation);
      if (softwareUpdate.refresh === refreshUpdate) softwareUpdate.refresh = null;

      async function applySettings(refreshList, announceHotkey) {
        s.theme = $('input:checked', themeChoices).value;
        const checkedStyle = $('input:checked', styleChoices);
        if (checkedStyle) s.themeStyle = checkedStyle.value;
        const checkedAccent = $('input:checked', accentChoices);
        if (checkedAccent) s.accentColor = checkedAccent.value;
        s.sortBy = sortSel.value;
        s.editorFontSize = Number(fontSizeSel.value) || 15.5;
        s.editorWidth = widthSel.value || 'standard';
        s.newNoteStart = startSel.value;
        s.groupByDate = groupSel.checked;
        s.autoSortChecklist = checkSortSel.checked;
        s.defaultPaper = paperSel.value;
        s.mathMode = mathSel.value;
        s.closeToTray = traySel.value === 'true';
        s.quickNoteHotkey = hkSel.value;
        Store.setAutoLockMinutes(Number(lockTimeSel.value) || 0);
        Store.save();
        await ctx.syncTraySettings(announceHotkey);
        refreshHotkeyStatus();
        ctx.applyTheme();
        if (ctx.applyEditorLayout) ctx.applyEditorLayout();
        ctx.pushDesktopNote(null, false);
        if (refreshList) ctx.renderAll(false);
      }
    }

    return { open };
  }

  return { create };
})();
