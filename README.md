# Git Graph for Orca

在 Orca 中以图形方式查看仓库的 Git 提交历史,查看提交详情与文件变更列表。

本插件由 [mhutchie/vscode-git-graph](https://github.com/mhutchie/vscode-git-graph)(VS Code 扩展)移植而来,移除了 VS Code 依赖,改为 Orca 插件架构(自定义编辑器 + Node worker),界面为中文。

![Git Graph](resources/demo.gif)

## 安装与使用

### 安装

从官方插件目录安装(推荐,已收录至 [orca.dev](https://orca.dev/plugins/coderhyh/orca-git-graph)):

```bash
orca plugin install coderhyh/orca-git-graph --json
# 不带版本时安装最新的 vX.Y.Z 版本 tag;含可执行代码的插件首次安装会返回
# approval_required,按提示加 --approve <fingerprint> 重跑
```

从本地目录安装:

```bash
orca plugin install /path/to/orca-git-graph --json
```

开发调试时推荐用开发模式加载(改动后自动热重载):

```bash
orca plugin dev load . --json
```

### 使用

1. 点击 Orca 底部**状态栏**的 **Git Graph** 按钮,或在命令面板运行 **Git Graph: 打开当前项目的提交图**,即可新建一个 Git Graph 页签。
2. 顶部下拉可切换仓库(含 Orca 多仓库项目中已关联的本地 Git 仓库)与分支过滤。从多仓库文件夹打开时，可直接选择子仓库查看其提交历史。
3. 点击提交行展开提交详情(消息、作者、变更文件列表)。

## 功能

* 提交图形视图:本地/远程分支、标签、HEAD、未提交变更
* 界面语言:英文(默认)/中文,顶部工具栏语言按钮切换,偏好持久化保存
* 分支过滤下拉、远程分支显示开关
* 提交详情:完整消息、作者、日期、变更文件(新增/修改/删除/重命名标记与增删行数);点击变更文件可在 Orca 中打开工作区文件
* 提交对比视图
* 查找提交(支持正则与大小写)
* Git 操作:检出/创建/删除/重命名分支,添加/删除/推送标签,合并/变基/回退/拣选,贮藏管理,获取/拉取/推送等(通过提交/分支/标签的右键菜单)
* 随 Orca 主题自动适配明暗配色

## 架构

```
orca-plugin.json        插件清单(trusted-worker)
editor/                 frame 侧(自定义编辑器 UI,移植自原 web/)
  main.ts               入口:样式注入 + 初始数据 + 加载视图
  bridge.ts             与 worker 的通信桥(plugin.request / storage)
  view.ts               主视图(提交表、详情、右键菜单)
  graph.ts              SVG 提交图渲染算法
  ...
worker/                 Node worker(移植自原 src/ 主进程)
  main.ts               命令注册入口
  handlers.ts           命令编排(仓库列表/提交加载/git 操作)
  storage.ts            orca.storage 状态持久化
src/
  types.ts              共享类型(消息协议)
  protocol.ts           frame <-> worker 契约
  git/                  git 命令执行与解析(原 dataSource.ts)
```

## 开发

```bash
npm install                        # 安装类型依赖(typescript、@types/node)
orca plugin types .                # 生成 Orca API 类型到 .orca/types/(必须先执行,见下方说明)
npm run typecheck                  # TypeScript 检查(editor + worker 双 tsconfig)
node --test tests/multi-repo.test.cjs  # 多仓库/单仓库/worktree 回归测试
orca plugin dev watch . --check --json   # 开发热重载(首次加载需批准权限)
orca plugin shot . --editor <file>.gitgraph --json   # 截图验证
orca plugin check . --json         # 静态检查
```

> **注意**:`.orca/` 是 `orca` CLI 的本地工具产物(类型定义、截图等),已在 `.gitignore` 中忽略、不会随仓库推送,插件运行与发布也不依赖它。但 `tsconfig.json` 通过 `extends` 引用了 `.orca/types/tsconfig.json`,因此**克隆仓库后必须先运行 `orca plugin types .` 生成类型**,否则 `npm run typecheck` 会失败。`orca plugin dev load` 也会自动生成该目录。

## 与原版的功能差异

* 头像:不访问网络,使用本地生成的首字母头像
* 文件差异查看:原版调用 VS Code Diff 编辑器,本版暂未内置差异查看器(计划迭代);点击变更文件可在 Orca 中打开工作区文件替代
* Code Review、VS Code 集成终端/源代码管理跳转、扩展设置项:已移除
* 仓库发现:来自 Orca 的 workspace 列表(而非工作区递归扫描)

## 许可

见 [LICENSE](LICENSE)(沿用原项目许可);`licenses/` 内为所用图标的第三方许可。
