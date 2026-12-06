import { CodexRPC } from '../src/codex-rpc.mjs';
import { Companion } from '../src/companion.mjs';

const rpc = new CodexRPC();
const app = new Companion(rpc, { cwd: process.cwd() });
try {
  const connection = await app.connect();
  console.log('连接:', connection.status, '认证类型:', connection.accountType);
  const history = await app.history();
  console.log('本机历史读取成功:', history.length, '个会话（不输出内容）');
  if (process.argv.includes('--turn') || process.argv.includes('--plan')) {
    const task = await app.create({ title: '伴伴连接自检' });
    const finished = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('模型自检超时')), 90000);
      app.store.on('change', t => {
        if (t.id !== task.id || !['completed', 'failed', 'interrupted'].includes(t.status)) return;
        clearTimeout(timer); t.status === 'completed' ? resolve(t) : reject(new Error(t.error || t.status));
      });
    });
    // Test only the transport/model path. No filesystem mutations or shell tools.
    await app.send(task.id, { text: process.argv.includes('--plan')
      ? '这是助手的事件链路自检。不要读写任何文件，不要调用 shell 或其他工具。请仅使用 update_plan 建立三个步骤：1. 发布结构化计划；2. 发布一条公开进度摘要；3. 回复连接成功。按顺序完成这些动作并更新计划状态，最后将三步都标为 completed，再回复“连接成功”。'
      : '这是连接自检。不要调用任何工具、不要读写文件。请仅回复“连接成功”。' });
    const done = await finished;
    console.log('真实模型回合:', done.status);
    console.log('公开回复:', done.items.filter(i => i.type === 'agentMessage').map(i => i.text).join('\n'));
    if (process.argv.includes('--plan')) {
      if (done.plan.length !== 3 || done.plan.some(s => s.status !== 'completed')) throw new Error('未收到三个已完成的真实计划步骤。');
      console.log('结构化计划事件: 3/3 completed');
    }
  }
} catch (error) { console.error('自检失败:', error.message); process.exitCode = 1; }
finally { app.close(); }
