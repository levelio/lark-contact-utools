# Lark Contact Hub for uTools

一个基于 **uTools** 与本机 **`lark-cli`** 的飞书（Feishu / Lark）联系人检索、引用复制与 **MCP 消息收发**插件。

在 uTools 中快速搜索并复制/粘贴带唯一标识的联系人或群聊引用，再通过 **uTools 内置 MCP Server** 让任意 AI Agent（pi、OpenCode、Claude Code、Codex、Cursor 等）直接读取会话、发送纯文本或飞书卡片消息——其他 Agent 无需在 UI 层做任何选人适配。

---

## 核心特性

### 1. uTools 毫秒级人/群混合搜索与引用粘贴
- **全维度拼音检索**：支持中文姓名、全拼、拼音首字母（如 `lxm`、`zs`）、英文名、邮箱以及 `#群名` 筛选，同时覆盖内部同事、外部联系人与群聊。
- **人 + 群按真实活跃时间统一混排**：本地缓存瞬时渲染，后台每 45 秒静默增量刷新近期活跃会话与最新一条消息预览（自动识别文本、`[图片]`、`[卡片]`、`[链接]`、`[文件]` 等），内置缓存上限自动裁剪。
- **一键粘贴规范引用**：选中目标按 `Enter` 直接粘贴到原应用光标处（独立窗口自动降级为复制），默认格式：
  - 联系人：`[张三](feishu:user/ou_xxxxxx)`
  - 群聊：`[项目对接群](feishu:chat/oc_xxxxxx)`
  - 可在设置页切换为 `Markdown` / `纯 URI` / `名称+URI` / `原始 ID`，并自定义回车动作。
- **右侧会话速览**：支持按需读取最近消息与查看群成员，无需切换飞书客户端。

### 2. 走 uTools 内置 MCP，零改造接入任意 AI Agent
- 通过 `plugin.json` 声明并通过 `utools.registerTool()` 注册 8 个标准 MCP 工具，由 uTools 本地 MCP Server 统一托管，无需插件自建端口或常驻守护进程。
- 以当前授权的**个人飞书身份**（`lark-cli --as user`）读写消息，无需自建企业机器人或管理 AppSecret。
- 默认发送纯文本；当你在 Agent 中要求发送飞书卡片时，Agent 可直接构造**飞书卡片 JSON 2.0** 传入 `card` 参数发送。

### 3. 一站式「授权与设置」
- 内置 `飞书设置` 视图，实时检测 `lark-cli` 安装状态、当前登录账号、缺失权限（含个人发消息权限 `im:message.send_as_user`）与本地缓存统计。
- 支持一键发起 Device Flow 扫码 / 浏览器个人授权，授权完成后自动触发联系人同步。
- 支持配置同步模式（后台更新 / 实时更新）、过滤免打扰群、默认读取消息条数以及本机自定义 `lark-cli` 路径与 Profile。

---

## 前置依赖

1. **uTools**（已安装并支持 AI / MCP 服务）
2. **Node.js 18+** 与飞书官方 CLI（`@larksuite/cli`）：

```bash
npm install -g @larksuite/cli
lark-cli config init --new
```

> 个人授权可在终端运行 `lark-cli auth login --domain im,contact --scope "im:message.send_as_user im:message:recall"`，也可安装插件后在「飞书设置 → 一键授权 / 扫码登录」中完成。

---

## 安装与使用

### 方式一：直接安装 `.upxs` 插件包（推荐）

从本仓库获取 [dist-upxs/LarkContact-1.0.0.upxs](./dist-upxs/LarkContact-1.0.0.upxs)，将其直接拖入 uTools 主搜索框或通过 uTools 插件安装入口导入即可。

### 方式二：通过 uTools 开发者工具从源码加载

```bash
git clone https://github.com/levelio/lark-contact-utools.git
cd lark-contact-utools
npm install
```

打开「uTools 开发者工具」，新建插件项目并选择仓库根目录下的 `plugin.json`，点击加载运行或自行打包。

---

## 接入外部 AI Agent（uTools MCP）

1. 在 uTools 中打开 **`设置 → AI 设置 → MCP 服务`**，开启本地 MCP 服务，复制服务地址与 `x-mcp-key`。
2. 在你的 AI Agent（如 pi、OpenCode、Claude Code、Codex、Cursor 等）的 MCP 配置中加入：

```json
{
  "mcpServers": {
    "utools": {
      "type": "http",
      "url": "http://127.0.0.1:3501/mcp",
      "headers": {
        "x-mcp-key": "<替换为你的 uTools MCP Key>"
      }
    }
  }
}
```

3. 在 uTools 中呼出 `飞书联系人`（或 `larkcontact`），搜索并回车粘贴联系人/群组引用到 Agent 输入框，直接用自然语言交互：
   - `给 [张三](feishu:user/ou_xxx) 发个消息，说下午三点评审`
   - `看看 [项目对接群](feishu:chat/oc_xxx) 最近聊了什么，帮我总结要点`
   - `把今天的发布进展做成飞书卡片发到 [项目对接群](feishu:chat/oc_xxx)`
   - `把刚才发错的那条消息撤回`

> **提示**：如果本机同时安装了飞书官方的 `lark-im` CLI Skill，建议在 Agent 规则或自定义 Skill 中声明「涉及 `feishu:user/...` / `feishu:chat/...` 引用或常规收发消息时优先调用 `utools` MCP 下的 `feishu_*` 工具」，避免被 CLI Skill 抢占路由。

---

## 功能指令与快捷键

| 触发词 / 快捷键 | 说明 |
| :--- | :--- |
| `飞书联系人` / `larkcontact` | 打开飞书联系人与群聊搜索界面 |
| `飞书设置` | 打开授权状态、复制偏好与同步设置 |
| `↑` / `↓` | 上下选择候选联系人或群聊 |
| `Enter` / 双击 | 执行主动作（默认隐藏窗口并粘贴引用到原应用） |
| `⌘C` / `Ctrl+C` | 复制规范引用到剪贴板 |
| `⌘⇧C` / `Ctrl+Shift+C` | 仅复制纯 URI（`feishu:user/...` 或 `feishu:chat/...`） |
| `Tab` | 在「全部 / 联系人 / 群聊」之间切换 |
| `#关键词` | 仅搜索群聊 |

---

## MCP 工具一览

uTools 会为每个插件工具自动加上应用前缀（例如 `utools_app_<id>_<tool_name>`），本插件提供以下 8 个工具：

| 工具名 | 用途 |
| :--- | :--- |
| `feishu_find_contact` | 按姓名、全拼、首字母、邮箱或 `#群名` 混合搜索联系人与群聊 |
| `feishu_read_conversation` | 以个人身份读取私聊或群聊最近历史消息（含 `message_id`） |
| `feishu_send_message` | 以个人身份发送纯文本或自定义飞书卡片 JSON 2.0 |
| `feishu_recall_message` | 以个人身份撤回指定 `message_id` 的飞书消息 |
| `feishu_list_chat_members` | 列出群聊成员并写入本地缓存 |
| `feishu_auth_status` | 检查 `lark-cli` 安装、登录态、缺失权限与本地缓存数 |
| `feishu_authorize` | 发起 Device Flow 个人授权，返回授权链接、确认码与二维码 |
| `feishu_sync_contacts` | 同步近期活跃联系人、群聊与最新一条消息预览到本地缓存 |

---

## 隐私与数据存储

- 飞书个人令牌完全由本机 `lark-cli` 管理，本插件不保存任何登录凭证或历史聊天记录。
- 严格遵循 uTools 分层存储规范：
  - **可同步用户偏好**（复制格式、回车动作、同步模式、免打扰过滤、默认读取条数）：存入 `utools.dbStorage`。
  - **本地缓存与本机配置**（`state.json`、`local-settings.json`，Unix 权限 `0600`）：存入 `utools.getPluginLocalDataPath()`，不参与云同步；缓存内置硬上限（最多 1,000 位联系人 / 800 个群 / 单条预览 160 字符）。
  - **临时登录二维码**：写入 `utools.getPluginTempPath()`，随插件退出自动清理。

---

## 项目结构

```text
.
├── plugin.json        # uTools 插件清单（功能入口与 8 个 MCP Tool Schema）
├── preload.js         # CommonJS 桥接层与 utools.registerTool 注册
├── index.html         # 主界面与设置页结构
├── styles.css         # 亮/暗色自适应样式
├── app.js             # 搜索、键盘导航、复制粘贴与设置交互逻辑
├── logo.png           # 插件图标
├── lib/
│   ├── pinyin.js      # 基于 pinyin-pro 的全拼/首字母/音节模糊匹配
│   ├── config.js      # 分层配置读写（dbStorage + 本地配置）
│   ├── store.js       # 统一活跃排序、引用解析与上限裁剪缓存
│   ├── feishu.js      # lark-cli 跨平台命令封装
│   ├── service.js     # 混合搜索、定时增量同步、会话读写与卡片发送
│   └── tools.js       # MCP Tool Handler 定义与注册
├── test/
│   └── core.test.js   # 核心模块与 MCP 工具单元测试
└── dist-upxs/         # 已打包的 uTools 插件文件
```

---

## 开发与测试

```bash
npm install
npm test
```
