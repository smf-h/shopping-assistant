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
  content.replaceChildren(picture(product), element('h3', '', product.title), element('strong', 'price', product.priceLabel));
  const origin = element('p', 'provenance', product.collectedAt ? `苏宁 · ${timeFormat.format(new Date(product.collectedAt))}（北京时间）` : '苏宁');
  origin.append(' · ', externalLink(product.url, '查看商品原页 ↗'));
  content.append(origin);
  if (product.specifications.length) {
    const facts = element('dl', 'detail-facts');
    for (const fact of product.specifications) {
      const item = element('div');
      item.append(element('dt', '', fact.name), element('dd', '', fact.value));
      facts.append(item);
    }
    content.append(element('h3', '', '已读取参数'), facts);
  } else {
    content.append(element('p', 'detail-warning', '这件商品的基础参数未取得。'));
  }
  for (const warning of product.warnings) content.append(element('p', 'detail-warning', warning));
  detail.showModal();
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
  section.append(element('h2', '', '参数对比'));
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
    for (const value of row.values) line.append(element('td', value == null ? 'unknown' : '', value ?? '未取得'));
  }
  wrap.append(table);
  section.append(wrap);
  return section;
}

function renderResult(view) {
  const key = JSON.stringify(view);
  if (shownResult === key) return;
  shownResult = key;
  const content = byId('results-content');
  content.replaceChildren();
  if (!view) return;
  if (view.products.length) {
    const cards = element('div', 'cards');
    for (const product of view.products) {
      const card = element('article', 'card');
      card.append(picture(product), element('h3', '', product.name));
      const line = element('div', 'card-line');
      const actions = element('div', 'card-actions');
      const open = element('button', 'link-button', '详情');
      open.type = 'button';
      open.setAttribute('aria-label', `查看${product.name}详情`);
      open.addEventListener('click', () => openDetail(product));
      actions.append(open, externalLink(product.url, '苏宁商品页 ↗'));
      line.append(element('strong', 'price', product.priceLabel), actions);
      card.append(line);
      cards.append(card);
    }
    content.append(cards);
  }
  if (view.dimensions.length) content.append(comparisonTable(view.dimensions, view.products));
  if (view.recommendation) content.append(element('p', 'recommendation', view.recommendation));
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
  const key = JSON.stringify([snapshot.status, snapshot.notice, snapshot.pending, sending]);
  if (shownStatus === key) return;
  shownStatus = key;
  const area = byId('result-state');
  area.hidden = !snapshot.notice;
  area.dataset.status = snapshot.status;
  area.replaceChildren();
  if (!snapshot.notice) return;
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
  byId('source').textContent = snapshot.view ? `苏宁 · ${snapshot.mode === 'demo' ? '历史样例' : snapshot.view.cached ? '含缓存快照' : '本次查询'}` : '';
  renderMessages(snapshot.messages);
  renderStatus(snapshot);
  renderResult(snapshot.view);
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

await refresh();
