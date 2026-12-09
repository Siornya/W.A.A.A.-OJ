# 本地启动与开发

所有命令从仓库根目录执行。完整评测使用 Linux；macOS 的页面开发步骤见下方「前端开发」。

## 在 Linux 启动完整站点

以下命令在装有 Vite+ CLI 的 Ubuntu 24.04 Linux 主机上执行。Web 和 worker 共用本地的 `OJ_HOME`（默认 `instance/`）。评测主机需要启用 cgroup v2，安装上游 isolate 2.7 并启动 isolate.service。安装说明见 [IOI isolate](https://github.com/ioi/isolate/tree/v2.7)。

```sh
sudo apt install curl unzip bzip2 build-essential cmake libsqlite3-dev nlohmann-json3-dev libyaml-cpp-dev
sudo bash judge/install-toolchains.sh
cmake -S judge -B judge/build -DCMAKE_BUILD_TYPE=Release
cmake --build judge/build --parallel
vp env install
vp install --frozen-lockfile
vp build
vp run admin admin
```

指定版本只安装在 Linux 评测机。脚本将出题工具链放在 `/usr/local/lib/waaa-author-1`，将选手的额外 JDK 放在 `/usr/local/lib/waaa-jdk-17.0.17`。macOS 上开发网页和业务后端只需项目的 Node/Vite+ 环境；本地测试真实评测时，在专用 Linux 虚拟机执行上述评测机步骤。

`vp run admin 用户名` 会将已有普通账号提升为管理员，保留原密码。对已有管理员重复执行时保留原邀请码。只有创建新账号时需要输入 8–256 位密码，按回车后在空行按 Ctrl-D 结束输入。管理命令和 Web 应使用同一个 `OJ_HOME`。

分别运行以下两个进程，浏览器打开 [本地站点](http://127.0.0.1:8080)。Web 端口使用 `PORT` 设置。worker 使用 `OJ_JUDGE` 指定其他位置的可执行文件。

```sh
vp run start
```

```sh
vp run worker
```

首次启动时，Web 服务在 `OJ_HOME` 中创建 SQLite 数据库，数据库格式版本为 1。

评测机的 box 文件系统开启磁盘配额后，设置 `OJ_BOX_QUOTA=块数,文件节点数` 可对每个隔离环境限制磁盘占用。该参数直接传给 isolate 的初始化步骤。

## 开发环境与依赖

本地可使用满足 `package.json` 中 `engines.node` 范围的 Node.js，运行 `vp env current` 可查看当前版本。CI 使用 Node.js 26.x。Vite+ 根据 `package.json` 选择 pnpm 12.23.0。依赖通过 `vp add`、`vp remove`、`vp update` 维护，复现安装使用 `vp install --frozen-lockfile` 和仓库的 `pnpm-lock.yaml`。

项目工具和任务集中配置在 [vite.config.ts](../vite.config.ts)。`vp run` 调用项目内的 `vpx`，由随 Vite+ 安装的 oxc-node 转换 Web、worker 和验收脚本的 TypeScript，开发监听使用 `vpx --watch`。`vp fmt` 使用 Oxfmt，`vp lint` 使用 Oxlint 及 Vue 插件，`vp test` 使用 Vitest，`vp build` 使用 Vite、Rolldown 和 Oxc 压缩 JavaScript。Vue 模板额外经过 vue-tsc 检查。执行 `vp toolchain` 可查看本机加载的版本，执行 `vp run verify` 可一次完成静态检查、Vue 类型检查、单元测试和前端构建。

## 前端开发

在仓库根目录分别执行 `vp run api:dev` 和 `vp dev`，打开开发服务器打印的回环地址（默认 5173），即可热更新 Vue 页面。Vite 将 /api 请求代理给本地 Express（默认 8080），登录和表单使用同源会话。要执行评测，还需启动 `vp run worker`。生产模式执行 `vp build` 后，`vp run start` 从同一 Express 端口提供页面与 API。

项目根目录使用 create-vue 的应用布局。浏览器从 `index.html` 加载 `src/main.ts`。页面放在 `src/views/`，可复用组件放在 `src/components/`，样式放在 `src/assets/`，按原名发布的静态文件放在 `public/`。Express 位于 `server/`，评测 worker 位于 `judge/`，跨端题目类型位于 `shared/`。

Vue 根组件在 [src/App.vue](../src/App.vue)，出题工作台在 [src/views/StudioView.vue](../src/views/StudioView.vue)，工具链配置在 [vite.config.ts](../vite.config.ts)。安装 vp 的步骤见 [Vite+ 官方指南](https://viteplus.dev/guide/)。

首次在 macOS 上启动 Web 时依次执行 `vp env install`、`vp install --frozen-lockfile`、`vp build`、`vp run admin admin`，然后运行上述两个开发进程。Web 单独运行时，验题和提交会停在队列中。要在浏览器走通真实评测，请连接同时运行 Web 与 worker 的 Linux 测试站。

在浏览器访问本地站点并登录刚创建的管理员，打开「选项」取内部邀请码。用另一个浏览器会话注册普通账号，回到管理员会话，在「选项」的「站点管理」区点击「管理用户」，授予该账号出题权限。随后可以按[整数平方教程](authoring.md)完成第一次出题与提交。

## 维护文档与站内帮助

面向仓库读者的项目文档放在 `docs/`，从[目录](README.md)进入。站内帮助由 [HelpView.vue](../src/views/HelpView.vue) 加载 `src/help/*.html`；每份内容的第一个 `h1` 是导航标题。新增帮助后重新构建前端，访问 `/help?doc=文件名`（省略扩展名）检查，默认入口 `/help` 展示评测说明。
