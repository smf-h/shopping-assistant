const byId = id => document.getElementById(id);
const welcome = byId('welcome');
const workspace = byId('workspace');
const chatInput = byId('chat-input');
const startInput = byId('start-input');
const detail = byId('detail');
let state;
let sending = false;
let pollTimer;
let shownMessages = '';
let shownResult = '';
let shownStatus = '';
let resultMode = 'products';

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = value;
  return node;
}

function externalLink(href, label) {
  const a = element('a', '', label);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

function picture(product) {
  const box = element('div', 'product-visual');
  const placeholder = element('span', 'placeholder', '暂无商品图');
  if (!product.image) {
    box.append(placeholder);
    return box;
  }
  const img = element('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => box.replaceChildren(placeholder), { once: true });
  img.src = product.image;
  box.append(img);
  if (product.illustration) box.append(element('small', '', '图片示意'));
  return box;
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function openDetail(product) {
  const content = byId('detail-content');
  const overview = element('div', 'detail-overview');
  const summary = element('div');
  summary.append(element('h3', '', product.name), element('strong', 'price', product.priceLabel),
    element('span', 'price-caption', state.mode === 'demo' ? '历史展示价' : '页面展示价'));
  overview.append(picture(product), summary);
  const tabs = element('div', 'detail-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '商品资料');
  const parameterButton = element('button', '', '关键参数');
  const sourceButton = element('button', '', '来源与说明');
  const scroll = element('div', 'detail-scroll');
  const parameters = element('section');
  const sources = element('section');
  parameters.id = 'detail-parameters';
  sources.id = 'detail-sources';
  for (const [button, panel, id] of [[parameterButton, parameters, 'detail-parameter-tab'], [sourceButton, sources, 'detail-source-tab']]) {
    button.type = 'button';
    button.id = id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', id);
    button.addEventListener('click', () => {
      for (const [otherButton, otherPanel] of [[parameterButton, parameters], [sourceButton, sources]]) {
        const selected = otherButton === button;
        otherButton.setAttribute('aria-selected', String(selected));
        otherButton.tabIndex = selected ? 0 : -1;
        otherPanel.hidden = !selected;
      }
      scroll.scrollTop = 0;
    });
    tabs.append(button);
  }
  bindTabKeyboard([parameterButton, sourceButton]);
  if (product.specifications.length) {
    const facts = element('dl', 'detail-facts');
    for (const fact of product.specifications) {
      const item = element('div');
      item.append(element('dt', '', fact.name), element('dd', '', fact.value));
      facts.append(item);
    }
    parameters.append(facts);
  } else {
    parameters.append(element('p', 'detail-warning', '这件商品的基础参数未取得。'));
  }
  sources.append(element('h3', 'detail-source-title', '信息来源 · 苏宁商品页'), externalLink(product.url, product.url),
    element('p', 'provenance', product.collectedAt ? `资料采集于 ${timeFormat.format(new Date(product.collectedAt))}（北京时间）` : '采集时间未取得'),
    element('p', 'detail-original-title', `原始标题：${product.title}`));
  if (state.mode === 'demo') sources.append(element('p', 'detail-warning', '这是已保存的历史样例，展示价不代表当前价格。'));
  if (product.cached) sources.append(element('p', 'detail-warning', '此商品使用缓存快照，时间以上方采集记录为准。'));
  for (const warning of product.warnings) sources.append(element('p', 'detail-warning', warning));
  const footer = element('div', 'detail-footer');
  const original = externalLink(product.url, '查看商品原页 ↗');
  original.className = 'primary';
  footer.append(element('p', 'provenance', '价格、规格与可售情况，请以商品原页为准。'), original);
  scroll.append(parameters, sources);
  content.replaceChildren(overview, tabs, scroll, footer);
  parameterButton.click();
  detail.showModal();
}

function bindTabKeyboard(buttons) {
  for (const button of buttons) button.addEventListener('keydown', event => {
    const index = buttons.indexOf(button);
    const next = event.key === 'ArrowRight' ? (index + 1) % buttons.length
      : event.key === 'ArrowLeft' ? (index - 1 + buttons.length) % buttons.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next].click();
    buttons[next].focus();
  });
}

function setResultMode(mode) {
  resultMode = mode;
  const content = byId('results-content');
  content.dataset.view = mode;
  content.setAttribute('aria-labelledby', mode === 'products' ? 'tab-products' : 'tab-comparison');
  for (const [id, value] of [['tab-products', 'products'], ['tab-comparison', 'comparison']]) {
    byId(id).setAttribute('aria-selected', String(value === mode));
    byId(id).tabIndex = value === mode ? 0 : -1;
  }
  content.scrollTop = 0;
}

function renderMessages(messages) {
  const key = JSON.stringify(messages);
  if (key === shownMessages) return;
  shownMessages = key;
  const log = byId('messages');
  log.replaceChildren(...messages.map(message => {
    const row = element('li', message.role);
    const avatar = element('span', 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    if (message.role === 'assistant') {
      const mark = element('img');
      mark.src = '/assets/brand-mark.webp';
      mark.alt = '';
      avatar.append(mark);
    } else {
      avatar.textContent = '你';
    }
    const bubble = element('p', 'bubble');
    bubble.append(element('span', 'sr-only', message.role === 'assistant' ? '助手：' : '你：'), message.content);
    row.append(avatar, bubble);
    return row;
  }));
  log.scrollTop = log.scrollHeight;
}

function comparisonTable(dimensions, products) {
  const section = element('section', 'comparison');
  section.append(element('h2', '', '关键差异，一眼看清'));
  const wrap = element('div', 'table-wrap');
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const label of ['比较项', ...products.map(item => item.name)]) {
    const cell = element('th', '', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = table.createTBody();
  for (const row of dimensions) {
    const line = body.insertRow();
    const label = element('th', '', row.label);
    label.scope = 'row';
    line.append(label);
    row.values.forEach((value, index) => {
      const missing = products[index].evidence === 'card' ? '未读取详情' : '未取得';
      line.append(element('td', value == null ? 'unknown' : '', value ?? missing));
    });
  }
  wrap.append(table);
  section.append(wrap);
  return section;
}

function statsLine(view) {
  const stats = view.stats;
  const cardNote = stats.cardOnly ? `，${stats.cardOnly} 件仅核对列表` : '';
  const line = `已浏览 ${stats.cards} 张商品卡，核对 ${stats.details} 件详情，详情确认 ${stats.eligible} 件符合硬条件与价格范围${cardNote}。`;
  return view.stopText ? `${line} ${view.stopText}` : line;
}

function renderResult(view) {
  const key = JSON.stringify([view, state.mode]);
  if (shownResult === key) return;
  shownResult = key;
  const content = byId('results-content');
  content.replaceChildren();
  if (!view) return;
  if (view.products.length) {
    const cards = element('div', 'cards');
    for (const product of view.products) {
      const card = element('article', 'card');
      const title = element('h3', '', product.name);
      title.title = product.title;
      card.append(picture(product), title);
      const line = element('div', 'card-line');
      const actions = element('div', 'card-actions');
      const open = element('button', 'link-button', '查看详情');
      open.type = 'button';
      open.setAttribute('aria-label', `查看${product.name}详情`);
      open.addEventListener('click', () => openDetail(product));
      actions.append(externalLink(product.url, '商品来源 ↗'), open);
      line.append(element('strong', 'price', product.priceLabel),
        element('span', 'price-caption', state.mode === 'demo' ? '历史展示价' : '页面展示价'));
      card.append(line, actions);
      cards.append(card);
    }
    content.append(cards);
  }
  if (view.dimensions.length) content.append(comparisonTable(view.dimensions, view.products));
  if (view.stats) content.append(element('p', 'provenance', statsLine(view)));
  if (view.recommendation) {
    const recommendation = element('section', 'recommendation');
    recommendation.append(element('h2', '', '怎么选，更合适？'), element('p', '', view.recommendation));
    content.append(recommendation);
  }
  if (view.note) content.append(element('p', 'provenance', view.note));
}

function stateButton(label, route, primary = false) {
  const button = element('button', primary ? 'primary' : 'secondary', label);
  button.type = 'button';
  button.disabled = sending;
  button.addEventListener('click', () => void send(route));
  return button;
}

function renderStatus(snapshot) {
  const key = JSON.stringify([snapshot.status, snapshot.notice, snapshot.pending, snapshot.options, Boolean(snapshot.view?.products.length), sending]);
  if (shownStatus === key) return;
  shownStatus = key;
  const area = byId('result-state');
  area.hidden = !snapshot.notice;
  area.dataset.status = snapshot.status;
  area.replaceChildren();
  if (!snapshot.notice) return;
  const titles = {
    working: '正在把信息，整理清楚。',
    waiting_browser: snapshot.pending?.status === 'wrong_page' ? '请回到目标商品页。'
      : snapshot.pending?.status === 'not_ready' ? '页面尚未就绪，请稍等。' : '这一步，需要你来完成。',
    blocked: '暂时读不到这个来源。',
    empty: '这次，还没找到合适的。',
    error: '这次读取，出了点问题。',
    interrupted: '上次查询，停在了这里。',
  };
  if (!snapshot.view?.products.length && titles[snapshot.status]) {
    const illustration = element('img', 'state-illustration');
    illustration.alt = '';
    illustration.src = snapshot.status === 'working' || snapshot.status === 'interrupted' ? '/assets/start-leaf.webp'
      : `/assets/state-${snapshot.status === 'waiting_browser' ? 'verification' : snapshot.status === 'empty' ? 'empty' : 'blocked'}.webp`;
    area.append(illustration, element('h2', '', titles[snapshot.status]));
  }
  area.append(element('p', '', snapshot.notice));
  const actions = element('div', 'state-actions');
  if (snapshot.status === 'waiting_browser') {
    if (snapshot.pending?.status === 'wrong_page' && snapshot.pending.targetUrl) {
      area.append(element('p', 'provenance', `原窗口的目标地址：${snapshot.pending.targetUrl}`));
    }
    if (snapshot.pending?.expiresAt) area.append(element('p', 'provenance', `请在 ${timeFormat.format(new Date(snapshot.pending.expiresAt))} 前继续（北京时间）。`));
    actions.append(stateButton('已完成，继续', 'resume', true), stateButton('取消本次查询', 'cancel'));
  } else if (snapshot.status === 'working') {
    actions.append(stateButton('取消本次查询', 'cancel'));
  } else if (snapshot.status === 'clarify' && snapshot.options?.length) {
    for (const option of snapshot.options) {
      const button = element('button', 'secondary', option);
      button.type = 'button';
      button.disabled = sending;
      button.addEventListener('click', () => void send('message', { message: option }));
      actions.append(button);
    }
  }
  if (actions.childElementCount) area.append(actions);
}

function render(snapshot) {
  state = snapshot;
  const active = snapshot.status !== 'idle';
  welcome.hidden = active;
  workspace.hidden = !active;
  byId('setup').hidden = snapshot.aiReady;
  byId('setup').textContent = '本地模型待配置，可以先打开历史样例。';
  byId('results-title').textContent = snapshot.view?.title ?? '选购结果';
  document.querySelector('.results').dataset.hasView = String(Boolean(snapshot.view?.products.length));
  byId('result-tabs').hidden = !snapshot.view?.dimensions.length;
  if (!snapshot.view?.dimensions.length) resultMode = 'products';
  byId('source').textContent = snapshot.view ? `苏宁 · ${snapshot.mode === 'demo' ? '历史样例' : snapshot.view.cached ? '含缓存快照' : '本次查询'}` : '';
  renderMessages(snapshot.messages);
  renderStatus(snapshot);
  renderResult(snapshot.view);
  if (byId('results-content').dataset.view !== resultMode) setResultMode(resultMode);
  const locked = sending || snapshot.status === 'working' || snapshot.status === 'waiting_browser';
  for (const control of document.querySelectorAll('#start-form button, [data-demo]')) control.disabled = sending;
  byId('start-form').querySelector('button').disabled = sending || !snapshot.aiReady;
  byId('chat-form').querySelector('button').disabled = locked;
  chatInput.disabled = locked;
  byId('reset').disabled = sending;
  clearTimeout(pollTimer);
  if (snapshot.status === 'working') pollTimer = setTimeout(() => void refresh(), 650);
}

function showError(error) {
  byId('request-error').textContent = error.message;
  byId('request-error').hidden = false;
}

async function request(route, data) {
  const response = await fetch(`/api/${route}`, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '请求失败，请再试一次。');
  return result;
}

async function refresh() {
  try {
    const snapshot = await request('state');
    if (!sending && (!state || snapshot.revision >= state.revision)) render(snapshot);
  } catch (error) {
    showError(error);
    if (state?.status === 'working') pollTimer = setTimeout(() => void refresh(), 1500);
  }
}

async function send(route, data = {}) {
  if (sending) return false;
  sending = true;
  if (state) render(state);
  byId('request-error').hidden = true;
  try {
    const snapshot = await request(route, data);
    sending = false;
    render(snapshot);
    if (snapshot.status === 'idle') startInput.focus();
    else if (!chatInput.disabled && (route === 'message' || route === 'demo')) chatInput.focus();
    return true;
  } catch (error) {
    sending = false;
    if (state) render(state);
    showError(error);
    return false;
  }
}

for (const [form, input] of [[byId('start-form'), startInput], [byId('chat-form'), chatInput]]) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = input.value.trim();
    if (message && await send('message', { message })) input.value = '';
  });
}
for (const button of document.querySelectorAll('[data-demo]')) {
  button.addEventListener('click', () => void send('demo', { category: button.dataset.demo }));
}
byId('reset').addEventListener('click', async () => {
  if (await send('reset')) {
    startInput.value = '';
    chatInput.value = '';
  }
});
byId('close-detail').addEventListener('click', () => detail.close());
byId('tab-products').addEventListener('click', () => setResultMode('products'));
byId('tab-comparison').addEventListener('click', () => setResultMode('comparison'));
bindTabKeyboard([byId('tab-products'), byId('tab-comparison')]);

await refresh();
