function createElement(tag, text, attributes = {}) {
  const element = document.createElement(tag);
  Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
  if (text) element.textContent = text;
  return element;
}

function createButton(text) {
  return createElement("button", text, { type: "button" });
}

function labeledCheckbox(text) {
  const label = createElement("label");
  const checkbox = createElement("input", "", { type: "checkbox" });
  label.append(checkbox, ` ${text}`);
  return { label, checkbox };
}

function gameLabel({ name, appId }) {
  return `${name}（AppID ${appId}）`;
}

function visibilityGroup(title, description, games) {
  const details = createElement("details");
  const list = createElement("ul");
  list.style.cssText = "max-height:30vh;overflow:auto";
  for (const game of games) {
    const label = gameLabel(game);
    list.append(createElement("li", game.message ? `${label}：${game.message}` : label));
  }
  details.append(createElement("summary", `${title}：${games.length} 款`), createElement("p", description), list);
  return details;
}

export function createFamilyLibrarySyncDialog({ preview, sync }) {
  const dialog = createElement("dialog", "", { "aria-label": "同步家庭库" });
  dialog.style.cssText = "box-sizing:border-box;width:min(42rem,94vw);max-height:90vh;overflow:auto;background:#171d25;color:#f5f6f7;border:1px solid #53626e;padding:1.25rem;color-scheme:dark;font:1rem/1.5 system-ui";
  const status = createElement("p", "", { role: "status" });
  const feedback = createElement("ul");
  const visibility = createElement("div");
  const options = createElement("fieldset");
  const selectAll = labeledCheckbox("全选");
  const list = createElement("ul");
  list.style.cssText = "max-height:42vh;overflow:auto;list-style:none;padding-inline-start:0";
  options.append(createElement("legend", "选择要忽略的游戏"), selectAll.label, list);

  const selection = createElement("p");
  const refresh = createButton("重新预览");
  const confirm = createButton("确认忽略");
  const close = createButton("关闭");
  const actions = createElement("div");
  actions.style.cssText = "display:flex;flex-wrap:wrap;gap:.75rem";
  actions.append(confirm, refresh, close);
  dialog.append(
    createElement("h2", "同步家庭库"),
    createElement("p", "将选中的共享游戏标记为「已在其他平台游玩」。跳过已拥有、愿望单内和已忽略的游戏；退出家庭库后不会撤销忽略。"),
    status, options, selection, visibility, feedback, actions,
  );
  document.body.append(dialog);

  let rows = [];
  let busy = false;
  let hasPreview = false;

  function updateSelection() {
    const selected = rows.filter(({ checkbox }) => checkbox.checked).length;
    selectAll.checkbox.checked = rows.length > 0 && selected === rows.length;
    selectAll.checkbox.indeterminate = selected > 0 && selected < rows.length;
    options.disabled = busy || !hasPreview;
    options.hidden = rows.length === 0;
    selection.textContent = hasPreview && rows.length ? `已选 ${selected} / ${rows.length} 款游戏` : "";
    confirm.disabled = busy || !hasPreview || selected === 0;
    refresh.disabled = busy;
    close.disabled = busy;
  }

  function setBusy(value) {
    busy = value;
    updateSelection();
  }

  function showVisibility({ countryRestricted, hidden, unknown }) {
    visibility.replaceChildren();
    if (countryRestricted.length) {
      visibility.append(visibilityGroup("当前商店地区受限", "Steam 确认这些游戏在当前地区不可见，已跳过。在地区限制未变时无需重复尝试。", countryRestricted));
    }
    if (hidden.length) {
      visibility.append(visibilityGroup("其他商店不可见", "Steam 确认这些游戏在当前商店不可见，已跳过。在可见性未变时无需重复尝试。", hidden));
    }
    if (unknown.length) {
      visibility.append(visibilityGroup("商店可见性未确认", "本轮未提交这些游戏。点击「重新预览」可以重查。", unknown));
    }
  }

  async function loadPreview() {
    hasPreview = false;
    rows = [];
    list.replaceChildren();
    visibility.replaceChildren();
    feedback.replaceChildren();
    setBusy(true);
    status.textContent = "正在读取 Steam 家庭库并查询商店可见性…";
    try {
      const groups = await preview();
      showVisibility(groups);
      rows = groups.visible.map((game) => {
        const { label, checkbox } = labeledCheckbox(gameLabel(game));
        const item = createElement("li");
        item.append(label);
        list.append(item);
        return { game, checkbox };
      });
      hasPreview = true;
      status.textContent = rows.length ? `找到 ${rows.length} 款可同步的共享游戏。` : "没有可同步的共享游戏。";
    } catch (error) {
      console.error("[Steam Family Library Sync] Preview failed", error);
      status.textContent = `预览失败：${error.message}。可点击「重新预览」重查。`;
    } finally {
      setBusy(false);
    }
  }

  refresh.addEventListener("click", loadPreview);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  list.addEventListener("change", updateSelection);
  selectAll.checkbox.addEventListener("change", () => {
    rows.forEach(({ checkbox }) => { checkbox.checked = selectAll.checkbox.checked; });
    updateSelection();
  });
  confirm.addEventListener("click", async () => {
    const selected = rows.filter(({ checkbox }) => checkbox.checked).map(({ game }) => game);
    setBusy(true);
    status.textContent = "正在刷新 Steam 家庭库并复查所选游戏的商店可见性…";
    try {
      const result = await sync(selected, ({ processed, verifying }) => {
        status.textContent = verifying
          ? "正在从 Steam 重新读取忽略状态…"
          : `正在同步：已处理 ${processed} / ${selected.length} 款游戏。`;
      });
      rows = [];
      list.replaceChildren();
      hasPreview = false;
      showVisibility(result.withheld);
      const summary = `已确认忽略 ${result.confirmed} 款，跳过 ${result.skipped} 款。`;
      status.textContent = result.verificationError
        ? `${summary}读回失败：${result.verificationError}。${result.unverified} 款待核实，请重新预览后再操作。`
        : `${summary}失败 ${result.failures.length} 款。`;
      for (const { game, message } of result.failures) {
        feedback.append(createElement("li", `${gameLabel(game)}：${message}`));
      }
    } catch (error) {
      console.error("[Steam Family Library Sync] Sync preparation failed", error);
      status.textContent = `无法开始同步，尚未写入：${error.message}。可点击「重新预览」重查。`;
    } finally {
      setBusy(false);
    }
  });

  return () => {
    if (dialog.open) return;
    dialog.showModal();
    void loadPreview();
  };
}
