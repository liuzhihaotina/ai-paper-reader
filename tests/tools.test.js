import test from "node:test";
import assert from "node:assert/strict";
import { toolLoop } from "../src/core/tools.js";

test("toolLoop 区分论文模型与聊天模型（不把论文对象当 model 发给 API）", async () => {
  const paperModel = {
    title: "T",
    sections: [{ title: "Intro", page: 1 }],
    paragraphs: [{ page: 1, section: "Intro", text: "autoregressive self regression" }]
  };
  const chatModels = [];
  const toolOutputs = [];
  const client = {
    async chatRaw(opts) {
      chatModels.push(opts.model);
      if (chatModels.length === 1) {
        return { text: "", toolCalls: [{ id: "c1", function: { name: "read_paper", arguments: '{"query":"autoregressive"}' } }] };
      }
      return { text: "自回归是…" };
    }
  };
  const res = await toolLoop({
    client,
    messages: [{ role: "user", content: "什么是自回归" }],
    tools: [],
    paperModel,
    retriever: {
      index: null,
      search: () => { throw new Error("不应依赖 retriever 分支"); }
    }
  });
  assert.equal(res.text, "自回归是…");
  // 聊天 model 不应被论文对象覆盖（保持 undefined，交给服务端 settings.model）
  assert.deepEqual(chatModels, [undefined, undefined]);
  // 工具确实拿到了论文内容
  const toolMsg = res.history.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /autoregressive/);
  toolOutputs.push(toolMsg.content);
  assert.ok(toolOutputs.length);
});
