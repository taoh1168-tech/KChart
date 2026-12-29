/**
 * “AI 翻译 Pine 脚本”对话框：粘贴 Pine 源码，请求主进程调用 AI，
 * 再用沙箱试算生成的代码；通过校验后把结果交回调用方保存。
 */
import type { IndicatorBar, IndicatorOutput, IndicatorParam } from './indicators';
import { parseTimeframes, timeframeWarnings } from './indicators';
import { skippedNotes } from './custom-indicators';
import { runCustomIndicator } from './indicator-sandbox';

export interface AiDialogResult {
  pine: string;
  code: string;
  model: string;
  output: IndicatorOutput;
  params: IndicatorParam[];
}

export interface AiDialogOptions {
  /** 当前活动视图的 K 线，用来试算生成的代码。 */
  getBars(): BarRow[];
  /** 取同一代码的其它周期 K 线（参数是 Pine 周期字符串，如 '60'、'1D'），给 request.security 试算用。 */
  getMtfBars?(pineTf: string): IndicatorBar[] | null;
}

const CLOSE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

export function openAiTranslateDialog(opts: AiDialogOptions): Promise<AiDialogResult | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'ai-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const modal = document.createElement('div');
    modal.className = 'ai-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'ai-modal-title');
    modal.addEventListener('click', (event) => event.stopPropagation());

    const head = document.createElement('header');
    head.className = 'ai-modal-head';
    const title = document.createElement('h2');
    title.id = 'ai-modal-title';
    title.textContent = 'AI 翻译 Pine 脚本';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn icon-btn-sm ai-close';
    closeBtn.title = '关闭';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.innerHTML = CLOSE_ICON;
    head.append(title, closeBtn);

    const desc = document.createElement('p');
    desc.className = 'ai-modal-desc';
    desc.textContent =
      '粘贴 TradingView 的 Pine Script 代码。AI 会把它转成应用内的指标代码，先在沙箱里试算当前视图的 K 线，通过校验后才会保存。';

    const statusBox = document.createElement('div');
    statusBox.className = 'ai-status';
    statusBox.textContent = '正在读取 AI 接口配置…';

    const textarea = document.createElement('textarea');
    textarea.className = 'ai-pine';
    textarea.spellcheck = false;
    textarea.setAttribute('aria-label', 'Pine Script 源码');
    textarea.placeholder = '@version=5\nindicator("EMA Cross", overlay=true)\nfast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nplot(fast, color=color.new(color.yellow, 0))\nplot(slow, color=color.new(color.blue, 0))';

    const progress = document.createElement('div');
    progress.className = 'ai-progress';
    progress.hidden = true;

    const errorBox = document.createElement('div');
    errorBox.className = 'ai-error';
    errorBox.setAttribute('role', 'alert');
    errorBox.hidden = true;

    const foot = document.createElement('footer');
    foot.className = 'ai-modal-foot';
    const note = document.createElement('span');
    note.className = 'ai-note';
    note.textContent = '原始源码和生成代码会保存在本机。';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ai-btn';
    cancelBtn.textContent = '取消';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'btn-primary ai-btn-primary';
    runBtn.textContent = '开始翻译';
    foot.append(note, cancelBtn, runBtn);

    modal.append(head, desc, statusBox, textarea, progress, errorBox, foot);
    backdrop.append(modal);
    document.body.append(backdrop);
    textarea.focus();

    let busy = false;
    let finished = false;

    const showError = (message: string): void => {
      errorBox.textContent = message;
      errorBox.hidden = false;
    };
    const hideError = (): void => {
      errorBox.textContent = '';
      errorBox.hidden = true;
    };
    const setBusy = (value: boolean, label: string): void => {
      busy = value;
      runBtn.disabled = value;
      cancelBtn.disabled = value;
      closeBtn.disabled = value;
      progress.hidden = !value;
      progress.textContent = label;
    };
    const close = (result: AiDialogResult | null): void => {
      if (finished) {
        return;
      }
      finished = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      resolve(result);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          close(null);
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    backdrop.addEventListener('click', () => {
      if (!busy) {
        close(null);
      }
    });
    closeBtn.addEventListener('click', () => {
      if (!busy) {
        close(null);
      }
    });
    cancelBtn.addEventListener('click', () => {
      if (!busy) {
        close(null);
      }
    });

    const run = async (): Promise<void> => {
      if (busy) {
        return;
      }
      const pine = textarea.value.trim();
      if (!pine) {
        showError('请先粘贴 Pine 代码。');
        textarea.focus();
        return;
      }
      const bars = opts.getBars();
      if (!bars || bars.length === 0) {
        showError('当前视图还没有 K 线。请先关闭这个窗口，在图表里打开一个代码，再回来翻译。');
        return;
      }
      hideError();
      runBtn.textContent = '翻译中…';
      setBusy(true, '正在请求 AI 翻译，通常需要几秒到几十秒…');
      try {
        const result = await window.kchart.translatePine(pine);
        if (finished) {
          return;
        }
        if (!result.ok) {
          setBusy(false, '');
          runBtn.textContent = '重新翻译';
          showError(result.error);
          return;
        }
        setBusy(true, '正在沙箱里试算生成的代码…');
        const mtf: Record<string, IndicatorBar[]> = {};
        if (opts.getMtfBars) {
          for (const tf of parseTimeframes(result.code)) {
            const list = opts.getMtfBars(tf);
            if (list && list.length > 0) {
              mtf[tf] = list;
            }
          }
        }
        const testRun = await runCustomIndicator(result.code, {}, bars, mtf);
        if (finished) {
          return;
        }
        setBusy(false, '');
        if (!testRun.ok) {
          runBtn.textContent = '重新翻译';
          showError(`生成的代码没有通过试算：${testRun.error}。可以点“重新翻译”再试一次。`);
          return;
        }
        const hasValue = testRun.output.series.some((series) =>
          series.data.some((point) => point.value !== null),
        );
        if (!hasValue) {
          runBtn.textContent = '重新翻译';
          showError('生成的代码试算后没有任何数值，可能翻译有误。请点“重新翻译”再试一次。');
          return;
        }
        close({
          pine,
          code: result.code,
          model: result.model,
          output: testRun.output,
          params: testRun.params,
        });
      } catch (error) {
        if (finished) {
          return;
        }
        setBusy(false, '');
        runBtn.textContent = '重新翻译';
        showError(error instanceof Error ? error.message : String(error));
      }
    };
    runBtn.addEventListener('click', () => {
      void run();
    });
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void run();
      }
    });

    // 读取 AI 接口配置状态；未配置时主进程返回的说明里已经有设置方法。
    void window.kchart
      .aiStatus()
      .then((status) => {
        if (finished) {
          return;
        }
        statusBox.dataset.state = status.configured ? 'ok' : 'warn';
        statusBox.textContent = status.text;
      })
      .catch(() => {
        if (!finished) {
          statusBox.dataset.state = 'warn';
          statusBox.textContent = '读不到 AI 接口配置。';
        }
      });
  });
}

export interface IndicatorSourceInfo {
  name: string;
  pine: string;
  code: string;
  model?: string;
}

/** 只读查看已保存自定义指标的原始 Pine 源码和生成代码，方便排查翻译问题。 */
export function openIndicatorSourceDialog(item: IndicatorSourceInfo): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'ai-backdrop';
  backdrop.setAttribute('role', 'presentation');

  const modal = document.createElement('div');
  modal.className = 'ai-modal ai-source-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'ai-source-title');
  modal.addEventListener('click', (event) => event.stopPropagation());

  const head = document.createElement('header');
  head.className = 'ai-modal-head';
  const title = document.createElement('h2');
  title.id = 'ai-source-title';
  title.textContent = `指标源码：${item.name}`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-btn icon-btn-sm ai-close';
  closeBtn.title = '关闭';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.innerHTML = CLOSE_ICON;
  head.append(title, closeBtn);

  const desc = document.createElement('p');
  desc.className = 'ai-modal-desc';
  const meta = [`原始 Pine 源码 ${item.pine.length} 字符`, `生成代码 ${item.code.length} 字符`];
  if (item.model) {
    meta.unshift(`模型：${item.model}`);
  }
  const skipped = skippedNotes(item.code);
  const tfWarnings = timeframeWarnings(item.code);
  desc.textContent = `${meta.join(' · ')}。内容只读，保存在本机。${skipped.length > 0 ? `已跳过：${skipped.join('；')}。` : ''}${tfWarnings.length > 0 ? `${tfWarnings.join('；')}。` : ''}`;

  const codeBlock = (label: string, text: string, empty: string): HTMLElement => {
    const section = document.createElement('section');
    section.className = 'ai-source';
    const labelEl = document.createElement('div');
    labelEl.className = 'ai-source-label';
    labelEl.textContent = label;
    const box = document.createElement('textarea');
    box.className = 'ai-pine ai-source-code';
    box.readOnly = true;
    box.spellcheck = false;
    box.value = text.trim() ? text : empty;
    box.setAttribute('aria-label', label);
    section.append(labelEl, box);
    return section;
  };

  const foot = document.createElement('footer');
  foot.className = 'ai-modal-foot';
  const note = document.createElement('span');
  note.className = 'ai-note';
  note.textContent = '可以在这里选中并复制代码。';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'ai-btn';
  doneBtn.textContent = '关闭';
  foot.append(note, doneBtn);

  modal.append(
    head,
    desc,
    codeBlock('原始 Pine 源码', item.pine, '这条记录没有保存 Pine 源码。'),
    codeBlock('生成的代码', item.code, '这条记录没有保存生成的代码。'),
    foot,
  );
  backdrop.append(modal);
  document.body.append(backdrop);
  doneBtn.focus();

  const close = (): void => {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('click', close);
  closeBtn.addEventListener('click', close);
  doneBtn.addEventListener('click', close);
}
