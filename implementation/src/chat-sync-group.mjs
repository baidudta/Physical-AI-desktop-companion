import { ChatSync, isThreadId, sessionsRoot } from './chat-sync.mjs';

export class ChatSyncGroup {
  constructor({ store, dataDir, root = sessionsRoot(), listThreads, lookupThread, maxChats = 20 }) {
    Object.assign(this, { store, dataDir, root, listThreads, lookupThread, maxChats });
    this.syncs = new Map(); this.catalog = new Map(); this.operations = new Map(); this.generations = new Map(); this.pendingIds = new Set();
    this.defaultSync = new ChatSync({ store, dataDir, root });
  }
  async initialize() {
    await this.defaultSync.initialize();
    if (!this.defaultId && this.defaultSync.binding) {
      const binding = this.defaultSync.binding;
      this.defaultId = binding.threadId; this.catalog.set(binding.threadId, binding);
      this.defaultSync.explicitBinding = binding;
      this.syncs.set(binding.threadId, this.defaultSync);
    }
  }
  get state() {
    return { ...this.defaultSync.state, selectedCount: [...this.syncs.values()].filter(s => s.enabled).length,
      maxChats: this.maxChats, chats: [...this.syncs.entries()].map(([threadId, sync]) => ({
        threadId, title: sync.binding?.title || this.catalog.get(threadId)?.title || 'Codex 聊天',
        cwd: sync.binding?.cwd || this.catalog.get(threadId)?.cwd || '',
        enabled: sync.enabled, status: sync.state.status, message: sync.state.message,
        taskId: `chat:${threadId}`, isCurrent: threadId === this.defaultId,
      })) };
  }
  get task() { return this.defaultSync.task; }
  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('同步开关需要 true 或 false。');
    if (!this.defaultId) {
      if (!enabled) return this.state;
      await this.initialize();
      if (!this.defaultId) throw new Error('尚未绑定当前聊天，请先绑定或从列表选择聊天。');
    }
    await this.setChat(this.defaultId, enabled); return this.state;
  }
  async list({ search = '', cursor } = {}) {
    const result = await this.listThreads({ search, cursor });
    for (const chat of result.chats) if (isThreadId(chat.threadId)) this.catalog.set(chat.threadId, { ...chat, displayPrefix: chat.threadId === this.defaultId ? '当前聊天' : '聊天' });
    const matches = chat => !search || `${chat.title} ${chat.cwd || ''}`.toLowerCase().includes(search.toLowerCase());
    const entries = new Map();
    // Keep selections visible when searching or paging. Nothing is selected automatically.
    for (const item of this.state.chats) if (item.enabled) entries.set(item.threadId, item);
    if (!cursor && this.defaultId && matches(this.catalog.get(this.defaultId))) entries.set(this.defaultId, this.catalog.get(this.defaultId));
    for (const chat of result.chats) if (isThreadId(chat.threadId)) entries.set(chat.threadId, chat);
    return { chats: [...entries.values()].map(chat => ({
      threadId: chat.threadId, title: chat.title || '未命名聊天', cwd: chat.cwd || '', updatedAt: chat.updatedAt,
      isCurrent: chat.threadId === this.defaultId, enabled: this.syncs.get(chat.threadId)?.enabled || false,
      status: this.syncs.get(chat.threadId)?.state.status || 'disabled',
    })), nextCursor: result.nextCursor || null };
  }
  async setChat(threadId, enabled) {
    if (!isThreadId(threadId) || typeof enabled !== 'boolean') throw new Error('聊天选择参数无效。');
    if (!enabled) {
      this.generations.set(threadId, (this.generations.get(threadId) || 0) + 1);
      this.pendingIds.delete(threadId); this.operations.delete(threadId);
      await this.syncs.get(threadId)?.setEnabled(false); return null;
    }
    if (this.operations.has(threadId)) return this.operations.get(threadId);
    const active = new Set([...this.syncs.entries()].filter(([, s]) => s.enabled || s.state.status === 'loading').map(([id]) => id).concat([...this.pendingIds]));
    if (!active.has(threadId) && active.size >= this.maxChats) throw new Error(`同时最多同步 ${this.maxChats} 个聊天，请先取消勾选一个。`);
    const generation = (this.generations.get(threadId) || 0) + 1;
    this.generations.set(threadId, generation); this.pendingIds.add(threadId);
    const operation = (async () => {
      let sync = this.syncs.get(threadId);
      if (sync?.enabled) return sync.task;
      if (!sync) {
        let binding = this.catalog.get(threadId);
        if (!binding) {
          binding = await this.lookupThread(threadId);
          if (binding?.threadId !== threadId) throw new Error('聊天身份不匹配。');
          this.catalog.set(threadId, binding);
        }
        if (this.generations.get(threadId) !== generation) return null;
        sync = new ChatSync({ store: this.store, dataDir: this.dataDir, root: this.root, binding: { ...binding, displayPrefix: '聊天' } });
        this.syncs.set(threadId, sync);
      }
      await sync.setEnabled(true);
      if (this.generations.get(threadId) !== generation) return null;
      return sync.task;
    })();
    this.operations.set(threadId, operation);
    try { return await operation; }
    finally { if (this.operations.get(threadId) === operation) this.operations.delete(threadId); if (this.generations.get(threadId) === generation) this.pendingIds.delete(threadId); }
  }
  async poll() { await Promise.allSettled([...this.syncs.values()].map(sync => sync.poll())); }
  close() { for (const id of this.generations.keys()) this.generations.set(id, this.generations.get(id) + 1); for (const sync of this.syncs.values()) sync.close(); }
}
