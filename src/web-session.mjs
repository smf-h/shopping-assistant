import { demoMessages, demoView } from './web-products.mjs';

export class ShoppingWebSession {
  constructor({ aiReady = false } = {}) {
    this.aiReady = aiReady;
    this.revision = 0;
    this.reset();
  }

  snapshot() {
    return { revision: this.revision, aiReady: this.aiReady, mode: this.mode, status: this.status,
      messages: this.messages, view: this.view, notice: this.notice, pending: null };
  }

  update(patch) {
    Object.assign(this, patch);
    this.revision += 1;
  }

  addMessage(role, content) {
    this.update({ messages: [...this.messages, { role, content }].slice(-24) });
  }

  reset() {
    this.update({ mode: null, status: 'idle', messages: [], view: null, notice: null });
  }

  demo(category) {
    const budget = category === 'kettle' ? 85 : 100;
    this.update({ demoCategory: category, mode: 'demo', status: 'done', messages: demoMessages(category),
      view: demoView(category, budget), notice: null });
  }

  message(content) {
    if (this.mode !== 'demo') throw new Error('请先配置本地模型，或打开历史样例。');
    const budget = content.match(/预算\s*(?:改(?:成|为|到)?|降(?:到|为)?|提高到|上限(?:为)?|是|在|控制在)?\s*[：:¥￥]?\s*(\d+(?:\.\d{1,2})?)|[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*元(?:以内|以下|之内)/);
    this.addMessage('user', content);
    if (!budget) {
      this.addMessage('assistant', '这里使用固定的历史商品资料。你可以说“预算改到 80 元”，我会按新的预算重新对比这组商品。');
      return;
    }
    const maxPrice = Number(budget[1] ?? budget[2]);
    this.update({ view: demoView(this.demoCategory, maxPrice) });
    this.addMessage('assistant', `已按 ${maxPrice} 元预算重新比较这组历史样例。`);
  }
}
